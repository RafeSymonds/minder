import { TtlCache } from '../cache.ts';
import type { BinMap, Runner } from '../exec.ts';
import { etimeSeconds, type Proc } from './system.ts';

export type RemoteControl = {
  pid: number;
  prefix: string;
  spawn: string;
  chrome: boolean;
  activeSessions: number;
  uptimeSeconds: number;
  tmuxWindow?: string;
  cwd?: string;
};

export type TmuxSession = {
  name: string;
  attached: boolean;
  created: number;
  windows: { index: number; name: string; path: string; command: string; panePid: number }[];
};

export type SessionsSnapshot = { tmux: TmuxSession[]; remoteControls: RemoteControl[] };

export type BrewService = { name: string; status: string; user: string | null; file: string; exitCode: number | null };

export async function collectSessions(run: Runner, bin: BinMap, procs: Proc[]): Promise<SessionsSnapshot> {
  const tmux: TmuxSession[] = [];
  const ls = await run(bin.tmux, ['list-sessions', '-F', '#{session_name}|#{session_attached}|#{session_created}']);
  if (ls.code === 0) {
    const windows = await run(bin.tmux, [
      'list-windows',
      '-a',
      '-F',
      '#{session_name}|#{window_index}|#{window_name}|#{pane_current_command}|#{pane_pid}|#{pane_current_path}',
    ]);
    for (const line of ls.stdout.split('\n').filter(Boolean)) {
      const parts = line.split('|');
      const created = parts.pop() ?? '0';
      const attached = parts.pop() ?? '0';
      const name = parts.join('|');
      tmux.push({ name, attached: attached !== '0', created: Number(created), windows: [] });
    }
    for (const line of windows.stdout.split('\n').filter(Boolean)) {
      const [session, index, name, command, panePid, ...rest] = line.split('|');
      const path = rest.join('|');
      tmux.find((s) => s.name === session)?.windows.push({
        index: Number(index),
        name,
        path,
        command,
        panePid: Number(panePid),
      });
    }
  }

  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const remoteControls: RemoteControl[] = [];
  for (const p of procs) {
    if (!/(^|\/)claude remote-control(\s|$)/.test(p.command)) continue;
    const flag = (name: string) => p.command.match(new RegExp(`--${name}(?:=|\\s+)(\\S+)`))?.[1];
    const children = procs.filter((c) => c.ppid === p.pid && /--sdk-url\s/.test(c.command));
    // The spawner's parent is the shell in a tmux pane; walk up to find which window.
    let window: string | undefined;
    let cwd: string | undefined;
    for (let ancestor = byPid.get(p.ppid), hops = 0; ancestor && hops < 4; ancestor = byPid.get(ancestor.ppid), hops++) {
      for (const s of tmux) {
        const w = s.windows.find((win) => win.panePid === ancestor!.pid);
        if (w) {
          window = `${s.name}:${w.name}`;
          cwd = w.path;
        }
      }
      if (window) break;
    }
    remoteControls.push({
      pid: p.pid,
      prefix: flag('remote-control-session-name-prefix') ?? '',
      spawn: flag('spawn') ?? 'default',
      chrome: /--chrome(\s|$)/.test(p.command),
      activeSessions: children.length,
      uptimeSeconds: etimeSeconds(p.etime),
      tmuxWindow: window,
      cwd,
    });
  }
  return { tmux, remoteControls: remoteControls.sort((a, b) => a.prefix.localeCompare(b.prefix)) };
}

const brewCache = new TtlCache<{ services: BrewService[]; error?: string }>(60 * 1000);

export async function collectBrew(run: Runner, bin: BinMap, force = false) {
  return brewCache.get(
    'services',
    async () => {
      const res = await run(bin.brew, ['services', 'list', '--json'], { timeoutMs: 30_000 });
      if (res.code !== 0) return { services: [], error: 'brew services list failed.' };
      try {
        const raw = JSON.parse(res.stdout || '[]') as { name: string; status: string; user: string | null; file: string; exit_code: number | null }[];
        return {
          services: raw.map((s) => ({ name: s.name, status: s.status, user: s.user, file: s.file, exitCode: s.exit_code })),
        };
      } catch {
        return { services: [], error: 'Could not read brew services output.' };
      }
    },
    force,
  );
}
