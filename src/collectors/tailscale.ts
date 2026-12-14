import type { BinMap, Runner } from '../exec.ts';

export type TailnetPeer = { name: string; os: string; online: boolean; lastSeen?: string; ips: string[] };

export type ServeEntry = {
  httpsPort: number;
  host: string;
  path: string;
  proxy?: string;
  text?: string;
  funnel: boolean;
  targetPort?: number;
};

export type TailscaleSnapshot = {
  available: boolean;
  error?: string;
  backendState?: string;
  self?: { name: string; dnsName: string; ips: string[]; online: boolean };
  peers: TailnetPeer[];
  serve: ServeEntry[];
};

type StatusJson = {
  BackendState?: string;
  Self?: { HostName?: string; DNSName?: string; TailscaleIPs?: string[]; Online?: boolean };
  Peer?: Record<string, { HostName?: string; DNSName?: string; OS?: string; Online?: boolean; LastSeen?: string; TailscaleIPs?: string[] }>;
};

type ServeJson = {
  TCP?: Record<string, { HTTPS?: boolean; TCPForward?: string }>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string; Text?: string; Path?: string }> }>;
  AllowFunnel?: Record<string, boolean>;
};

export function parseServe(json: ServeJson): ServeEntry[] {
  const out: ServeEntry[] = [];
  for (const [hostPort, web] of Object.entries(json.Web ?? {})) {
    const idx = hostPort.lastIndexOf(':');
    const host = hostPort.slice(0, idx);
    const httpsPort = Number(hostPort.slice(idx + 1));
    for (const [path, handler] of Object.entries(web.Handlers ?? {})) {
      let targetPort: number | undefined;
      if (handler.Proxy) {
        try {
          const url = new URL(handler.Proxy.includes('://') ? handler.Proxy : `http://${handler.Proxy}`);
          targetPort = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
        } catch {
          targetPort = undefined;
        }
      }
      out.push({
        httpsPort,
        host,
        path,
        proxy: handler.Proxy,
        text: handler.Text,
        funnel: json.AllowFunnel?.[hostPort] === true,
        targetPort,
      });
    }
  }
  return out.sort((a, b) => a.httpsPort - b.httpsPort);
}

export function parseStatus(json: StatusJson): Omit<TailscaleSnapshot, 'available' | 'serve'> {
  const self = json.Self;
  return {
    backendState: json.BackendState,
    self: self
      ? {
          name: self.HostName ?? '',
          dnsName: (self.DNSName ?? '').replace(/\.$/, ''),
          ips: self.TailscaleIPs ?? [],
          online: self.Online !== false,
        }
      : undefined,
    peers: Object.values(json.Peer ?? {})
      .map((p) => ({
        name: p.HostName ?? (p.DNSName ?? '').split('.')[0],
        os: p.OS ?? '',
        online: p.Online === true,
        lastSeen: p.LastSeen && !p.LastSeen.startsWith('0001') ? p.LastSeen : undefined,
        ips: p.TailscaleIPs ?? [],
      }))
      .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name)),
  };
}

export async function collectTailscale(run: Runner, bin: BinMap): Promise<TailscaleSnapshot> {
  const status = await run(bin.tailscale, ['status', '--json'], { timeoutMs: 6000 });
  if (status.code !== 0 && !status.stdout.trim().startsWith('{')) {
    return { available: false, error: status.stderr.trim() || 'tailscale status failed', peers: [], serve: [] };
  }
  let parsed: Omit<TailscaleSnapshot, 'available' | 'serve'>;
  try {
    parsed = parseStatus(JSON.parse(status.stdout));
  } catch {
    return { available: false, error: 'Could not read tailscale status', peers: [], serve: [] };
  }
  let serve: ServeEntry[] = [];
  const serveRes = await run(bin.tailscale, ['serve', 'status', '--json'], { timeoutMs: 6000 });
  if (serveRes.code === 0) {
    try {
      serve = parseServe(JSON.parse(serveRes.stdout || '{}'));
    } catch {
      serve = [];
    }
  }
  return { available: true, ...parsed, serve };
}
