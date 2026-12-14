import type { BinMap, Runner } from '../exec.ts';

export type Proc = { pid: number; ppid: number; user: string; etime: string; command: string };

export type Exposure = 'loopback' | 'tailnet' | 'all' | 'lan';

export type Listener = {
  address: string;
  port: number;
  family: 'tcp4' | 'tcp6' | 'tcp46';
  process: string;
  pid: number;
  exposure: Exposure;
};

export async function collectProcesses(run: Runner, bin: BinMap): Promise<Proc[]> {
  const res = await run(bin.ps, ['-axww', '-o', 'pid=,ppid=,user=,etime=,command=']);
  if (res.code !== 0) throw new Error(`ps failed: ${res.stderr.trim()}`);
  return parsePs(res.stdout);
}

export function parsePs(text: string): Proc[] {
  const procs: Proc[] = [];
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    procs.push({ pid: Number(m[1]), ppid: Number(m[2]), user: m[3], etime: m[4], command: m[5] });
  }
  return procs;
}

// ps prints elapsed time as [[DD-]HH:]MM:SS.
export function etimeSeconds(etime: string): number {
  const m = etime.match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  if (!m) return 0;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

export async function collectListeners(run: Runner, bin: BinMap, tailnetIps: string[]): Promise<Listener[]> {
  const res = await run(bin.netstat, ['-anv', '-p', 'tcp']);
  if (res.code !== 0) throw new Error(`netstat failed: ${res.stderr.trim()}`);
  return parseNetstat(res.stdout, tailnetIps);
}

const NETSTAT_LISTEN =
  /^(tcp46|tcp4|tcp6)\s+\d+\s+\d+\s+(\S+)\s+\S+\s+LISTEN\s+\d+\s+\d+\s+\d+\s+\d+\s+(.+?):(\d+)\s+[0-9a-f]{5}\s/;

export function classifyAddress(address: string, tailnetIps: string[]): Exposure {
  if (address === '*' || address === '0.0.0.0' || address === '::') return 'all';
  if (address.startsWith('127.') || address === '::1') return 'loopback';
  if (tailnetIps.includes(address)) return 'tailnet';
  // netstat truncates long IPv6 addresses; Tailscale's IPv6 range is fd7a:115c:a1e0::/48.
  if (address.toLowerCase().startsWith('fd7a:115c:a1e0:')) return 'tailnet';
  return 'lan';
}

export function parseNetstat(text: string, tailnetIps: string[]): Listener[] {
  const seen = new Set<string>();
  const out: Listener[] = [];
  for (const line of text.split('\n')) {
    const m = line.match(NETSTAT_LISTEN);
    if (!m) continue;
    const local = m[2];
    const dot = local.lastIndexOf('.');
    if (dot < 0) continue;
    const address = local.slice(0, dot);
    const port = Number(local.slice(dot + 1));
    const pid = Number(m[4]);
    const key = `${address}|${port}|${pid}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      address,
      port,
      family: m[1] as Listener['family'],
      process: m[3],
      pid,
      exposure: classifyAddress(address, tailnetIps),
    });
  }
  return out.sort((a, b) => a.port - b.port || a.address.localeCompare(b.address));
}

export async function firewallEnabled(run: Runner, bin: BinMap): Promise<boolean | null> {
  const res = await run(bin.socketfilterfw, ['--getglobalstate']);
  if (res.code !== 0) return null;
  if (/disabled/i.test(res.stdout)) return false;
  if (/enabled/i.test(res.stdout)) return true;
  return null;
}
