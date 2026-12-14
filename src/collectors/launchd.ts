import { access, readdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { mapLimit, type BinMap, type Runner } from '../exec.ts';
import { matchesAny } from '../config.ts';
import { redactArgs } from '../redact.ts';

export type Schedule =
  | { type: 'interval'; seconds: number }
  | { type: 'calendar'; entries: Record<string, number>[] }
  | { type: 'watch'; paths: string[] };

export type LaunchdJob = {
  label: string;
  domain: 'gui' | 'system';
  plistPath: string;
  // A plist renamed to *.plist.disabled is kept on disk but launchd ignores it.
  retired: boolean;
  parseError?: string;
  program?: string;
  args: string[];
  workingDirectory?: string;
  runAtLoad: boolean;
  keepAlive: boolean;
  schedule?: Schedule;
  stdoutPath?: string;
  stderrPath?: string;
  envNames: string[];
  userName?: string;
  loaded: boolean;
  launchState?: string;
  pid?: number;
  runs?: number;
  lastExitCode?: number | null;
  lastExitText?: string;
  disabledOverride: boolean;
  programExists: boolean;
};

export type LaunchdSources = { userAgents: string; systemDirs: string[] };

export const DEFAULT_SOURCES: LaunchdSources = {
  userAgents: join(homedir(), 'Library/LaunchAgents'),
  systemDirs: ['/Library/LaunchDaemons', '/Library/LaunchAgents'],
};

type PlistFile = { path: string; domain: 'gui' | 'system'; retired: boolean; fileLabel: string };

async function listPlists(dir: string, domain: 'gui' | 'system'): Promise<PlistFile[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  return names
    .filter((n) => n.endsWith('.plist') || n.endsWith('.plist.disabled'))
    .map((n) => ({
      path: join(dir, n),
      domain,
      retired: n.endsWith('.disabled'),
      fileLabel: n.replace(/\.plist(\.disabled)?$/, ''),
    }));
}

// Parses the top-level "key = value" lines of `launchctl print`. Nested blocks
// such as the environment are skipped on purpose: they can hold secrets.
export function parseLaunchctlPrint(text: string): {
  state?: string;
  pid?: number;
  runs?: number;
  lastExitCode?: number | null;
  lastExitText?: string;
} {
  const out: ReturnType<typeof parseLaunchctlPrint> = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\t([a-z][a-z ]*?) = (.*)$/);
    if (!m) continue;
    const [, key, value] = m;
    if (key === 'state') out.state = value.trim();
    else if (key === 'pid') out.pid = Number(value);
    else if (key === 'runs') out.runs = Number(value);
    else if (key === 'last exit code') {
      if (value.startsWith('(never')) {
        out.lastExitCode = null;
        out.lastExitText = 'never exited';
      } else {
        const em = value.match(/^(-?\d+)(?::\s*(.*))?$/);
        out.lastExitCode = em ? Number(em[1]) : null;
        out.lastExitText = em?.[2]?.trim() || value.trim();
      }
    }
  }
  return out;
}

// `launchctl print-disabled` lists overrides as "label" => disabled|enabled.
export function parsePrintDisabled(text: string): Map<string, boolean> {
  const map = new Map<string, boolean>();
  for (const m of text.matchAll(/"([^"]+)"\s*=>\s*(disabled|enabled|true|false)/g)) {
    map.set(m[1], m[2] === 'disabled' || m[2] === 'true');
  }
  return map;
}

function toBool(value: unknown): boolean {
  return value === true || (typeof value === 'object' && value !== null);
}

export function scheduleOf(plist: Record<string, unknown>): Schedule | undefined {
  if (typeof plist.StartInterval === 'number') return { type: 'interval', seconds: plist.StartInterval };
  const cal = plist.StartCalendarInterval;
  if (cal && typeof cal === 'object') {
    const entries = (Array.isArray(cal) ? cal : [cal]).filter((e) => e && typeof e === 'object') as Record<string, number>[];
    return { type: 'calendar', entries };
  }
  if (Array.isArray(plist.WatchPaths)) return { type: 'watch', paths: plist.WatchPaths.map(String) };
  return undefined;
}

const INTERPRETERS = /\/(bash|sh|zsh|python3?|node|ruby|perl)$/;

// For `bash /path/script.sh` the script, not the shell, is what can go missing.
export function scriptArg(program: string | undefined, args: string[]): string | undefined {
  if (!program || !INTERPRETERS.test(program)) return undefined;
  const first = args.slice(1).find((a) => !a.startsWith('-'));
  return first && first.startsWith('/') && !first.includes(' ') ? first : undefined;
}

async function exists(path: string | undefined): Promise<boolean> {
  if (!path || !path.startsWith('/')) return true;
  try {
    await access(path, constants.F_OK);
    return true;
  } catch (error) {
    // A file inside another user's home is unreadable to us, not missing.
    return (error as NodeJS.ErrnoException).code !== 'ENOENT';
  }
}

export async function collectLaunchd(
  run: Runner,
  bin: BinMap,
  opts: { uid: number; systemInclude: string[]; userExclude: string[]; sources?: LaunchdSources },
): Promise<LaunchdJob[]> {
  const sources = opts.sources ?? DEFAULT_SOURCES;
  const files = [
    ...(await listPlists(sources.userAgents, 'gui')).filter((f) => !matchesAny(f.fileLabel, opts.userExclude)),
    ...(await Promise.all(sources.systemDirs.map((d) => listPlists(d, 'system'))))
      .flat()
      .filter((f) => matchesAny(f.fileLabel, opts.systemInclude)),
  ];

  const [guiDisabled, systemDisabled] = await Promise.all([
    run(bin.launchctl, ['print-disabled', `gui/${opts.uid}`]),
    run(bin.launchctl, ['print-disabled', 'system']),
  ]);
  const overrides = {
    gui: parsePrintDisabled(guiDisabled.stdout),
    system: parsePrintDisabled(systemDisabled.stdout),
  };

  const jobs = await mapLimit(files, 8, async (file): Promise<LaunchdJob> => {
    const job: LaunchdJob = {
      label: file.fileLabel,
      domain: file.domain,
      plistPath: file.path,
      retired: file.retired,
      args: [],
      runAtLoad: false,
      keepAlive: false,
      envNames: [],
      loaded: false,
      disabledOverride: false,
      programExists: true,
    };
    const conv = await run(bin.plutil, ['-convert', 'json', '-o', '-', file.path]);
    if (conv.code === 0) {
      try {
        const plist = JSON.parse(conv.stdout) as Record<string, unknown>;
        if (typeof plist.Label === 'string') job.label = plist.Label;
        const args = Array.isArray(plist.ProgramArguments) ? plist.ProgramArguments.map(String) : [];
        job.program = typeof plist.Program === 'string' ? plist.Program : args[0];
        job.args = redactArgs(args);
        if (typeof plist.WorkingDirectory === 'string') job.workingDirectory = plist.WorkingDirectory;
        job.runAtLoad = plist.RunAtLoad === true;
        job.keepAlive = toBool(plist.KeepAlive);
        job.schedule = scheduleOf(plist);
        if (typeof plist.StandardOutPath === 'string') job.stdoutPath = plist.StandardOutPath;
        if (typeof plist.StandardErrorPath === 'string') job.stderrPath = plist.StandardErrorPath;
        if (plist.EnvironmentVariables && typeof plist.EnvironmentVariables === 'object') {
          job.envNames = Object.keys(plist.EnvironmentVariables as object).sort();
        }
        if (typeof plist.UserName === 'string') job.userName = plist.UserName;
      } catch (error) {
        job.parseError = (error as Error).message;
      }
    } else {
      job.parseError = conv.stderr.trim() || 'plutil could not read this file';
    }

    job.disabledOverride = overrides[file.domain].get(job.label) ?? false;
    job.programExists = (await exists(job.program)) && (await exists(scriptArg(job.program, job.args)));

    const target = file.domain === 'gui' ? `gui/${opts.uid}/${job.label}` : `system/${job.label}`;
    const printed = await run(bin.launchctl, ['print', target]);
    if (printed.code === 0) {
      const p = parseLaunchctlPrint(printed.stdout);
      job.loaded = true;
      job.launchState = p.state;
      job.pid = p.pid;
      job.runs = p.runs;
      job.lastExitCode = p.lastExitCode;
      job.lastExitText = p.lastExitText;
    }
    return job;
  });

  // A retired file and an active file with the same label: keep the active one.
  const byLabel = new Map<string, LaunchdJob>();
  for (const job of jobs) {
    const key = `${job.domain}:${job.label}`;
    const existing = byLabel.get(key);
    if (!existing || (existing.retired && !job.retired)) byLabel.set(key, job);
  }
  return [...byLabel.values()].sort((a, b) => a.label.localeCompare(b.label));
}

const EXIT_MEANINGS: Record<number, string> = {
  1: 'general error',
  2: 'misuse or bad arguments',
  64: 'bad usage (EX_USAGE)',
  69: 'service unavailable (EX_UNAVAILABLE)',
  70: 'internal error (EX_SOFTWARE)',
  71: 'system error (EX_OSERR)',
  75: 'temporary failure (EX_TEMPFAIL)',
  78: 'configuration error (EX_CONFIG)',
  126: 'program is not executable',
  127: 'command not found',
  137: 'killed (SIGKILL)',
  143: 'terminated (SIGTERM)',
};

export function exitMeaning(code: number | null | undefined, launchText?: string): string {
  if (code === null || code === undefined) return 'never exited';
  if (code === 0) return 'exited cleanly';
  return EXIT_MEANINGS[code] ?? launchText ?? `exit code ${code}`;
}
