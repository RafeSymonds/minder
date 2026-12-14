import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULT_BIN, type BinMap } from './exec.ts';

export type CloudflareAccessConfig = {
  enabled: boolean;
  // Team domain such as "example.cloudflareaccess.com".
  teamDomain: string;
  // Application audience (AUD) tag from the Access application.
  aud: string;
  // Optional allowlist. Empty means any identity Access lets through.
  allowedEmails: string[];
};

export type Config = {
  listen: { host: string; port: number };
  // Public hostnames that reach Minder through a Cloudflare tunnel.
  cloudflareHosts: string[];
  access: { cloudflare: CloudflareAccessConfig };
  refreshSeconds: number;
  selfLabel: string;
  // Launchd label prefix for services added with `bin/minder add`.
  servicePrefix: string;
  launchd: {
    // Labels from /Library/LaunchDaemons and /Library/LaunchAgents to show.
    systemInclude: string[];
    // Labels from ~/Library/LaunchAgents to hide (vendor updaters and the like).
    userExclude: string[];
  };
  // Extra public hostnames to check besides the ones found in tunnel configs.
  hostnames: string[];
  // Process names whose all-interface listeners are expected (Apple services).
  expectedOpenProcesses: string[];
  dockerHost: string;
  // Read-only Cloudflare API access, for showing who can open each hostname.
  cloudflare: { tokenFile: string; accountId: string };
  bin: BinMap;
};

export const DEFAULT_CONFIG: Config = {
  listen: { host: '127.0.0.1', port: 8790 },
  cloudflareHosts: [],
  access: { cloudflare: { enabled: false, teamDomain: '', aud: '', allowedEmails: [] } },
  refreshSeconds: 10,
  selfLabel: 'com.rafe.minder',
  servicePrefix: 'com.rafe',
  launchd: {
    systemInclude: ['com.rafe.*', 'com.lobs.*', 'homebrew.mxcl.*'],
    userExclude: ['com.valvesoftware.*', 'com.google.*', 'com.microsoft.*', 'com.adobe.*'],
  },
  hostnames: [],
  expectedOpenProcesses: ['launchd', 'kdc', 'rapportd', 'symptomsd', 'ControlCenter', 'sharingd'],
  dockerHost: `unix://${join(homedir(), '.docker/run/docker.sock')}`,
  cloudflare: { tokenFile: join(homedir(), '.config/minder/cloudflare-token'), accountId: '' },
  bin: { ...DEFAULT_BIN },
};

export function configPath(): string {
  return process.env.MINDER_CONFIG || join(homedir(), '.config/minder/config.json');
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringList(value: unknown, fallback: string[]): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : fallback;
}

export function normalizeTeamDomain(value: string): string {
  return value.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '').toLowerCase();
}

// Builds a full config from partial JSON, keeping defaults for anything missing
// or malformed. Never throws on bad input; a broken file must not stop Minder.
export function mergeConfig(raw: unknown): Config {
  const cfg: Config = structuredClone(DEFAULT_CONFIG);
  if (!isObject(raw)) return cfg;

  if (isObject(raw.listen)) {
    if (typeof raw.listen.host === 'string') cfg.listen.host = raw.listen.host;
    const port = Number(raw.listen.port);
    if (Number.isInteger(port) && port > 0 && port < 65536) cfg.listen.port = port;
  }
  cfg.cloudflareHosts = stringList(raw.cloudflareHosts, cfg.cloudflareHosts).map((h) => h.toLowerCase());
  if (isObject(raw.access) && isObject(raw.access.cloudflare)) {
    const cf = raw.access.cloudflare;
    cfg.access.cloudflare = {
      enabled: cf.enabled === true,
      teamDomain: typeof cf.teamDomain === 'string' ? normalizeTeamDomain(cf.teamDomain) : '',
      aud: typeof cf.aud === 'string' ? cf.aud.trim() : '',
      allowedEmails: stringList(cf.allowedEmails, []).map((e) => e.trim().toLowerCase()).filter(Boolean),
    };
  }
  const refresh = Number(raw.refreshSeconds);
  if (Number.isFinite(refresh) && refresh >= 3 && refresh <= 600) cfg.refreshSeconds = Math.round(refresh);
  if (typeof raw.selfLabel === 'string') cfg.selfLabel = raw.selfLabel;
  if (typeof raw.servicePrefix === 'string' && /^[a-z0-9.-]+$/i.test(raw.servicePrefix)) cfg.servicePrefix = raw.servicePrefix;
  if (isObject(raw.launchd)) {
    cfg.launchd.systemInclude = stringList(raw.launchd.systemInclude, cfg.launchd.systemInclude);
    cfg.launchd.userExclude = stringList(raw.launchd.userExclude, cfg.launchd.userExclude);
  }
  cfg.hostnames = stringList(raw.hostnames, cfg.hostnames).map((h) => h.toLowerCase());
  cfg.expectedOpenProcesses = stringList(raw.expectedOpenProcesses, cfg.expectedOpenProcesses);
  if (typeof raw.dockerHost === 'string' && raw.dockerHost) cfg.dockerHost = raw.dockerHost;
  if (isObject(raw.cloudflare)) {
    if (typeof raw.cloudflare.tokenFile === 'string' && raw.cloudflare.tokenFile.startsWith('/')) cfg.cloudflare.tokenFile = raw.cloudflare.tokenFile;
    if (typeof raw.cloudflare.accountId === 'string' && /^[a-f0-9]{32}$/.test(raw.cloudflare.accountId)) cfg.cloudflare.accountId = raw.cloudflare.accountId;
  }
  if (isObject(raw.bin)) {
    for (const key of Object.keys(cfg.bin) as (keyof BinMap)[]) {
      const value = raw.bin[key];
      if (typeof value === 'string' && value.startsWith('/')) cfg.bin[key] = value;
    }
  }
  return cfg;
}

export async function loadConfig(path = configPath()): Promise<Config> {
  try {
    return mergeConfig(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return mergeConfig({});
    throw new Error(`Could not read ${path}: ${(error as Error).message}`);
  }
}

// Writes atomically so a crash mid-write never leaves a half file behind.
export async function saveConfig(cfg: Config, path = configPath()): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}`;
  const { bin, ...rest } = cfg;
  // Only paths that differ from the defaults are stored, so new defaults still apply.
  const binOverrides = Object.fromEntries(
    Object.entries(bin).filter(([key, value]) => DEFAULT_BIN[key as keyof BinMap] !== value),
  );
  const out = Object.keys(binOverrides).length ? { ...rest, bin: binOverrides } : rest;
  await writeFile(tmp, `${JSON.stringify(out, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, path);
}

export function globToRegExp(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

export function matchesAny(value: string, patterns: string[]): boolean {
  return patterns.some((p) => globToRegExp(p).test(value));
}
