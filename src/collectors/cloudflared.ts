import { TtlCache } from '../cache.ts';
import type { BinMap, Runner } from '../exec.ts';
import type { Container } from './docker.ts';
import type { Listener, Proc } from './system.ts';

export type IngressRule = { hostname: string; service: string; path?: string };

export type Connector = {
  id: string; // stable id for Minder: host:<pid> or container:<name>
  kind: 'host' | 'container';
  pid?: number;
  container?: string;
  project?: string;
  configPath?: string;
  tunnelName?: string;
  tunnelId?: string;
  connectorId?: string;
  readyConnections?: number;
  healthy: boolean;
  managed: 'local' | 'remote' | 'unknown';
  ingress: IngressRule[];
  error?: string;
};

export type Tunnel = { id: string; name: string; connections: number; connectorIds: string[] };

export type CloudflaredSnapshot = { connectors: Connector[]; tunnels: Tunnel[]; tunnelsError?: string };

type ConfigJson = { version?: number; config?: { ingress?: { hostname?: string; service?: string; path?: string }[] } };
type ReadyJson = { status?: number; readyConnections?: number; connectorId?: string };

export function parseIngress(json: ConfigJson): IngressRule[] {
  return (json.config?.ingress ?? [])
    .filter((r) => typeof r.service === 'string')
    .map((r) => ({ hostname: r.hostname ?? '', service: r.service as string, ...(r.path ? { path: r.path } : {}) }));
}

// Parses `cloudflared tunnel --config X run NAME` style arguments.
export function parseConnectorArgs(command: string): { configPath?: string; tunnelName?: string } {
  const tokens = command.split(/\s+/);
  const out: { configPath?: string; tunnelName?: string } = {};
  for (let i = 0; i < tokens.length; i++) {
    if (tokens[i] === '--config' && tokens[i + 1]) out.configPath = tokens[i + 1];
    else if (tokens[i].startsWith('--config=')) out.configPath = tokens[i].slice(9);
    if (tokens[i] === 'run') {
      const next = tokens.slice(i + 1).find((t) => !t.startsWith('-'));
      if (next) out.tunnelName = next;
    }
  }
  return out;
}

const tunnelCache = new TtlCache<{ tunnels: Tunnel[]; error?: string }>(5 * 60 * 1000);
const sidecarCache = new TtlCache<{ config?: ConfigJson; ready?: ReadyJson; error?: string }>(10 * 60 * 1000);

async function fetchJson<T>(url: string): Promise<T | undefined> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(3000) });
    return (await res.json()) as T;
  } catch {
    return undefined;
  }
}

async function listTunnels(run: Runner, bin: BinMap): Promise<{ tunnels: Tunnel[]; error?: string }> {
  const list = await run(bin.cloudflared, ['tunnel', 'list', '--output', 'json'], { timeoutMs: 20_000 });
  if (list.code !== 0) {
    return { tunnels: [], error: /cert\.pem|origin cert/i.test(list.stderr) ? 'cloudflared is not logged in (no cert.pem).' : 'cloudflared tunnel list failed.' };
  }
  let raw: { id: string; name: string; connections?: unknown[] }[] = [];
  try {
    raw = JSON.parse(list.stdout || '[]');
  } catch {
    return { tunnels: [], error: 'Could not read cloudflared tunnel list.' };
  }
  const tunnels: Tunnel[] = [];
  for (const t of raw) {
    const tunnel: Tunnel = { id: t.id, name: t.name, connections: t.connections?.length ?? 0, connectorIds: [] };
    if (tunnel.connections > 0) {
      const info = await run(bin.cloudflared, ['tunnel', 'info', '--output', 'json', t.id], { timeoutMs: 20_000 });
      try {
        const parsed = JSON.parse(info.stdout || '{}') as { conns?: { id: string }[] };
        tunnel.connectorIds = (parsed.conns ?? []).map((c) => c.id);
      } catch {
        // Leave connectorIds empty; the connector still shows, only unmatched to a name.
      }
    }
    tunnels.push(tunnel);
  }
  return { tunnels };
}

// Container connectors have no published metrics port, so Minder asks from inside
// the container's network namespace with a short-lived alpine container.
async function sidecarProbe(run: Runner, bin: BinMap, container: string) {
  const script =
    'for p in 20241 20242 20243 20244 20245 2000; do ' +
    'c=$(wget -qO- -T 2 http://127.0.0.1:$p/config 2>/dev/null) && ' +
    'r=$(wget -qO- -T 2 http://127.0.0.1:$p/ready 2>/dev/null); ' +
    '[ -n "$c" ] && { echo "$c"; echo "@@READY@@"; echo "$r"; exit 0; }; done; exit 1';
  const res = await run(
    bin.docker,
    ['run', '--rm', '--network', `container:${container}`, '--pull', 'never', 'alpine', 'sh', '-c', script],
    { timeoutMs: 30_000 },
  );
  if (res.code !== 0) return { error: 'Could not reach the connector metrics endpoint.' };
  const [configText, readyText] = res.stdout.split('@@READY@@');
  try {
    return { config: JSON.parse(configText) as ConfigJson, ready: readyText?.trim() ? (JSON.parse(readyText) as ReadyJson) : undefined };
  } catch {
    return { error: 'Connector metrics returned unreadable data.' };
  }
}

export async function collectCloudflared(
  run: Runner,
  bin: BinMap,
  procs: Proc[],
  listeners: Listener[],
  containers: Container[],
  force = false,
): Promise<CloudflaredSnapshot> {
  const connectors: Connector[] = [];

  for (const p of procs) {
    if (!/(^|\/)cloudflared\s/.test(p.command) || !/\stunnel\b/.test(p.command) || !/\srun(\s|$)/.test(p.command)) continue;
    const args = parseConnectorArgs(p.command);
    const metrics = listeners.find((l) => l.pid === p.pid && l.exposure === 'loopback');
    const connector: Connector = {
      id: `host:${p.pid}`,
      kind: 'host',
      pid: p.pid,
      configPath: args.configPath,
      tunnelName: args.tunnelName,
      healthy: false,
      managed: 'unknown',
      ingress: [],
    };
    if (metrics) {
      const base = `http://127.0.0.1:${metrics.port}`;
      const [config, ready] = await Promise.all([fetchJson<ConfigJson>(`${base}/config`), fetchJson<ReadyJson>(`${base}/ready`)]);
      if (config) {
        connector.ingress = parseIngress(config);
        connector.managed = (config.version ?? -1) >= 0 ? 'remote' : 'local';
      }
      connector.connectorId = ready?.connectorId;
      connector.readyConnections = ready?.readyConnections;
      connector.healthy = ready?.status === 200 && (ready.readyConnections ?? 0) > 0;
    } else {
      connector.error = 'No metrics port found for this connector.';
    }
    connectors.push(connector);
  }

  for (const c of containers) {
    if (!c.image.startsWith('cloudflare/cloudflared') || c.state !== 'running') continue;
    const probe = await sidecarCache.get(c.name, () => sidecarProbe(run, bin, c.name), force);
    const connector: Connector = {
      id: `container:${c.name}`,
      kind: 'container',
      container: c.name,
      project: c.project,
      healthy: probe.ready?.status === 200 && (probe.ready.readyConnections ?? 0) > 0,
      managed: probe.config ? ((probe.config.version ?? -1) >= 0 ? 'remote' : 'local') : 'unknown',
      ingress: probe.config ? parseIngress(probe.config) : [],
      connectorId: probe.ready?.connectorId,
      readyConnections: probe.ready?.readyConnections,
      error: probe.error,
    };
    connectors.push(connector);
  }

  const { tunnels, error } = await tunnelCache.get('list', () => listTunnels(run, bin), force);
  for (const connector of connectors) {
    const tunnel =
      tunnels.find((t) => connector.connectorId && t.connectorIds.includes(connector.connectorId)) ??
      tunnels.find((t) => t.name === connector.tunnelName || t.id === connector.tunnelName);
    if (tunnel) {
      connector.tunnelName = tunnel.name;
      connector.tunnelId = tunnel.id;
    }
  }
  return { connectors, tunnels, tunnelsError: error };
}
