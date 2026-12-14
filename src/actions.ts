import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Config } from './config.ts';
import { formatCommand, type Runner } from './exec.ts';
import type { LaunchdJob } from './collectors/launchd.ts';
import type { ActionName, Service } from './inventory.ts';
import { redactText } from './redact.ts';

export type Step = { argv: string[]; allowFail?: boolean };

export type ActivityEntry = {
  at: string;
  service: string;
  action: string;
  via: string;
  user?: string;
  ok: boolean;
  steps: { command: string; code: number; output: string }[];
};

export type ActionContext = { uid: number; cfg: Config; job?: LaunchdJob; service: Service };

export class ActionError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

// Turns a requested action into the exact commands Minder will run. Pure, so the
// UI can show the commands and tests can check them without running anything.
export function planAction(action: ActionName, ctx: ActionContext): Step[] {
  const { service, cfg } = ctx;
  if (!service.actions.includes(action)) {
    throw new ActionError(`${service.name} does not support "${action}" right now.`);
  }
  const bin = cfg.bin;
  switch (service.kind) {
    case 'agent': {
      const job = ctx.job;
      if (!job) throw new ActionError('This agent is no longer on disk.', 404);
      const target = `gui/${ctx.uid}/${job.label}`;
      const domain = `gui/${ctx.uid}`;
      if (job.label === cfg.selfLabel && action !== 'restart') {
        throw new ActionError('Minder cannot stop or disable itself from its own page. Use bin/minder stop.');
      }
      switch (action) {
        case 'start':
          return job.loaded
            ? [{ argv: [bin.launchctl, 'kickstart', target] }]
            : [{ argv: [bin.launchctl, 'bootstrap', domain, job.plistPath] }, { argv: [bin.launchctl, 'kickstart', target], allowFail: true }];
        case 'restart':
          return job.loaded
            ? [{ argv: [bin.launchctl, 'kickstart', '-k', target] }]
            : [{ argv: [bin.launchctl, 'bootstrap', domain, job.plistPath] }];
        case 'stop':
          return [{ argv: [bin.launchctl, 'bootout', target] }];
        case 'disable':
          return [
            { argv: [bin.launchctl, 'disable', target] },
            ...(job.loaded ? [{ argv: [bin.launchctl, 'bootout', target] }] : []),
          ];
        case 'enable':
          return [{ argv: [bin.launchctl, 'enable', target] }, { argv: [bin.launchctl, 'bootstrap', domain, job.plistPath] }];
      }
      break;
    }
    case 'container': {
      const name = service.id.slice('container:'.length);
      if (action === 'start' || action === 'stop' || action === 'restart') return [{ argv: [bin.docker, action, name] }];
      break;
    }
    case 'compose': {
      const project = service.id.slice('compose:'.length);
      if (action === 'start' || action === 'stop' || action === 'restart') {
        return [{ argv: [bin.docker, 'compose', '-p', project, action] }];
      }
      break;
    }
    case 'serve': {
      const port = Number(service.id.slice('serve:'.length));
      if (action === 'remove' && Number.isInteger(port)) return [{ argv: [bin.tailscale, 'serve', `--https=${port}`, 'off'] }];
      break;
    }
  }
  throw new ActionError(`"${action}" is not available for ${service.name}.`);
}

export function planServeAdd(cfg: Config, httpsPort: number, targetPort: number): Step[] {
  for (const [name, value] of [['Tailnet port', httpsPort], ['Local port', targetPort]] as const) {
    if (!Number.isInteger(value) || value < 1 || value > 65535) throw new ActionError(`${name} must be a number from 1 to 65535.`);
  }
  return [{ argv: [cfg.bin.tailscale, 'serve', '--bg', `--https=${httpsPort}`, `http://127.0.0.1:${targetPort}`] }];
}

export async function runSteps(run: Runner, steps: Step[]): Promise<{ ok: boolean; steps: ActivityEntry['steps'] }> {
  const results: ActivityEntry['steps'] = [];
  for (const step of steps) {
    const res = await run(step.argv[0], step.argv.slice(1), { timeoutMs: 60_000 });
    const output = redactText(`${res.stdout}${res.stderr}`.trim()).slice(0, 4000);
    results.push({ command: formatCommand(step.argv), code: res.code, output });
    if (res.code !== 0 && !step.allowFail) return { ok: false, steps: results };
  }
  return { ok: true, steps: results };
}

// The activity log is what Minder ran, kept in memory and appended to a file so
// it survives restarts.
export class ActivityLog {
  private entries: ActivityEntry[] = [];
  private path: string;
  private limit: number;

  constructor(path = join(homedir(), '.local/state/minder/activity.jsonl'), limit = 300) {
    this.path = path;
    this.limit = limit;
  }

  async load(): Promise<void> {
    try {
      const text = await readFile(this.path, 'utf8');
      this.entries = text
        .split('\n')
        .filter(Boolean)
        .slice(-this.limit)
        .map((line) => JSON.parse(line) as ActivityEntry);
    } catch {
      this.entries = [];
    }
  }

  async add(entry: ActivityEntry): Promise<void> {
    this.entries.push(entry);
    if (this.entries.length > this.limit) this.entries.splice(0, this.entries.length - this.limit);
    try {
      await mkdir(join(this.path, '..'), { recursive: true });
      await appendFile(this.path, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    } catch {
      // The in-memory log still has it; a full disk must not break actions.
    }
  }

  list(): ActivityEntry[] {
    return [...this.entries].reverse();
  }
}
