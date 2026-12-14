import { execFile } from 'node:child_process';

export type ExecResult = {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
};

export type RunOptions = {
  timeoutMs?: number;
  maxBuffer?: number;
};

// Every external command goes through a Runner so collectors and actions can be
// tested with a fake one. Commands always run as argv arrays, never through a shell.
export type Runner = (cmd: string, args: string[], opts?: RunOptions) => Promise<ExecResult>;

export const DEFAULT_BIN = {
  launchctl: '/bin/launchctl',
  plutil: '/usr/bin/plutil',
  netstat: '/usr/sbin/netstat',
  ps: '/bin/ps',
  docker: '/opt/homebrew/bin/docker',
  tailscale: '/opt/homebrew/bin/tailscale',
  cloudflared: '/opt/homebrew/bin/cloudflared',
  brew: '/opt/homebrew/bin/brew',
  tmux: '/opt/homebrew/bin/tmux',
  socketfilterfw: '/usr/libexec/ApplicationFirewall/socketfilterfw',
};

export type BinMap = typeof DEFAULT_BIN;

export function makeRunner(env: Record<string, string | undefined>): Runner {
  return (cmd, args, opts = {}) =>
    new Promise((resolve) => {
      execFile(
        cmd,
        args,
        {
          env,
          timeout: opts.timeoutMs ?? 15_000,
          maxBuffer: opts.maxBuffer ?? 16 * 1024 * 1024,
          encoding: 'utf8',
        },
        (error, stdout, stderr) => {
          const err = error as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
          let code = 0;
          if (err) {
            code = typeof err.code === 'number' ? err.code : 1;
          }
          const errText = String(stderr ?? '');
          resolve({
            code,
            stdout: String(stdout ?? ''),
            stderr: errText || (err ? err.message : ''),
            timedOut: Boolean(err && err.killed),
          });
        },
      );
    });
}

// Runs async tasks with a concurrency cap. Used where one collector spawns one
// process per item (plutil and launchctl print per job).
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const index = next++;
      results[index] = await fn(items[index]);
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

export function formatCommand(argv: string[]): string {
  return argv
    .map((part) => (/^[\w@%+=:,./-]+$/.test(part) ? part : `'${part.replace(/'/g, `'\\''`)}'`))
    .join(' ');
}
