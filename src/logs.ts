import { open } from 'node:fs/promises';
import type { Config } from './config.ts';
import type { Runner } from './exec.ts';
import type { LaunchdJob } from './collectors/launchd.ts';
import type { Service } from './inventory.ts';
import { redactText } from './redact.ts';

export type LogResult = { source: string; lines: string[]; note?: string };

const MAX_BYTES = 512 * 1024;

export async function tailFile(path: string, lines: number): Promise<string[]> {
  const handle = await open(path, 'r');
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - MAX_BYTES);
    const buf = Buffer.alloc(size - start);
    await handle.read(buf, 0, buf.length, start);
    const all = buf.toString('utf8').split('\n');
    if (start > 0) all.shift(); // first line is probably cut
    while (all.length && all[all.length - 1] === '') all.pop();
    return all.slice(-lines);
  } finally {
    await handle.close();
  }
}

// docker logs writes the container's stdout and stderr to separate streams.
// With --timestamps each line starts with an RFC 3339 time, so they can be merged.
export function mergeTimestamped(a: string, b: string): string[] {
  const lines = [...a.split('\n'), ...b.split('\n')].filter(Boolean);
  return lines.sort((x, y) => x.slice(0, 30).localeCompare(y.slice(0, 30)));
}

export async function readLogs(
  run: Runner,
  cfg: Config,
  service: Service,
  job: LaunchdJob | undefined,
  lines: number,
): Promise<LogResult[]> {
  const n = Math.max(10, Math.min(2000, Math.floor(lines) || 200));
  if ((service.kind === 'agent' || service.kind === 'daemon') && job) {
    const paths = [...new Set([job.stdoutPath, job.stderrPath].filter(Boolean) as string[])];
    if (!paths.length) return [{ source: 'launchd', lines: [], note: 'This job does not write a log file.' }];
    const out: LogResult[] = [];
    for (const path of paths) {
      try {
        out.push({ source: path, lines: (await tailFile(path, n)).map(redactText) });
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        out.push({
          source: path,
          lines: [],
          note: code === 'ENOENT' ? 'The log file does not exist yet.' : code === 'EACCES' ? 'Minder cannot read this file.' : (error as Error).message,
        });
      }
    }
    return out;
  }
  if (service.kind === 'container') {
    const name = service.id.slice('container:'.length);
    const res = await run(cfg.bin.docker, ['logs', '--tail', String(n), '--timestamps', name], { timeoutMs: 15_000 });
    if (res.code !== 0 && !res.stdout) return [{ source: `docker logs ${name}`, lines: [], note: res.stderr.trim() }];
    return [{ source: `docker logs ${name}`, lines: mergeTimestamped(res.stdout, res.stderr).slice(-n).map(redactText) }];
  }
  if (service.kind === 'compose') {
    const project = service.id.slice('compose:'.length);
    const res = await run(cfg.bin.docker, ['compose', '-p', project, 'logs', '--tail', String(Math.ceil(n / 4)), '--no-color'], {
      timeoutMs: 20_000,
    });
    const text = `${res.stdout}${res.stderr}`.split('\n').filter(Boolean);
    return [{ source: `docker compose -p ${project} logs`, lines: text.slice(-n).map(redactText), note: res.code !== 0 ? 'docker compose logs failed.' : undefined }];
  }
  return [{ source: service.kind, lines: [], note: 'Minder has no log source for this.' }];
}
