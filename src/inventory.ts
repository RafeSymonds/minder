import { hostname as osHostname } from 'node:os';
import { basename } from 'node:path';
import type { Config } from './config.ts';
import { formatCommand, type Runner } from './exec.ts';
import { collectCloudflared, type CloudflaredSnapshot, type Connector } from './collectors/cloudflared.ts';
import { collectDocker, type Container, type DockerSnapshot } from './collectors/docker.ts';
import { collectLaunchd, exitMeaning, type LaunchdJob, type Schedule } from './collectors/launchd.ts';
import { collectBrew, collectSessions, type BrewService, type SessionsSnapshot } from './collectors/sessions.ts';
import {
  collectListeners,
  collectProcesses,
  etimeSeconds,
  firewallEnabled,
  type Exposure,
  type Listener,
  type Proc,
} from './collectors/system.ts';
import { collectTailscale, type ServeEntry, type TailscaleSnapshot } from './collectors/tailscale.ts';
import { checkHostname, type PublicCheck } from './probe.ts';
import { appFor, whoCanOpen, type AccessPolicy, type AccessSnapshot, type CloudflareAccess, type SignIn } from './cloudflare.ts';
import { containerVerdict, launchdVerdict, worst, type Severity, type State, type Verdict } from './status.ts';

export type Kind = 'agent' | 'daemon' | 'compose' | 'container' | 'tunnel' | 'serve' | 'session' | 'brew';
export type ActionName = 'start' | 'stop' | 'restart' | 'enable' | 'disable' | 'remove';
export type Unit = { port: number; address: string; exposure: Exposure };
export type Fact = { label: string; value: string; mono?: boolean };

export type Service = {
  id: string;
  kind: Kind;
  group: string;
  name: string;
  subtitle?: string;
  state: State;
  severity: Severity;
  status: string;
  pid?: number;
  startedAt?: string;
  units: Unit[];
  actions: ActionName[];
  sudo: { label: string; command: string }[];
  logs: boolean;
  facts: Fact[];
  parent?: string;
  members?: string[];
  related?: string[];
  commands?: { action: ActionName; command: string }[];
};

export type Hop = { label: string; value: string; ok: boolean | null; ref?: string };

export type Route = {
  id: string;
  hostname: string;
  wildcard: boolean;
  tunnel?: string;
  origin: string;
  hops: Hop[];
  severity: Severity;
  status: string;
  check?: PublicCheck;
  // Who Cloudflare Access lets through, when Minder has an API token.
  access?: { app?: string; appId?: string; aud?: string; who: string; sessionDuration?: string; policies: AccessPolicy[]; signIns: SignIn[] };
};

export type Issue = { id: string; severity: Severity; title: string; detail: string; ref?: string };

export type PortRow = Listener & { owner?: string; ownerName: string; expected: boolean };

export type Inventory = {
  generatedAt: string;
  machine: {
    hostname: string;
    tailnetName?: string;
    tailnetIps: string[];
    firewall: boolean | null;
    dockerAvailable: boolean;
  };
  services: Service[];
  routes: Route[];
  ports: PortRow[];
  tailnet: { available: boolean; error?: string; peers: TailscaleSnapshot['peers']; backendState?: string };
  issues: Issue[];
  errors: { source: string; message: string }[];
  access: {
    configured: boolean;
    tokenFile: string;
    tokenFileLoose?: boolean;
    error?: string;
    apps: number;
    signInsError?: string;
    checkedAt?: string;
  };
};

export type Snapshot = {
  procs: Proc[];
  listeners: Listener[];
  firewall: boolean | null;
  jobs: LaunchdJob[];
  docker: DockerSnapshot;
  tailscale: TailscaleSnapshot;
  cloudflared: CloudflaredSnapshot;
  sessions: SessionsSnapshot;
  brew: { services: BrewService[]; error?: string };
  checks: Map<string, PublicCheck>;
  access: AccessSnapshot;
  errors: { source: string; message: string }[];
};

function humanSchedule(s: Schedule | undefined): string {
  if (!s) return 'None';
  if (s.type === 'interval') {
    const m = s.seconds / 60;
    return s.seconds % 3600 === 0 ? `Every ${s.seconds / 3600} h` : Number.isInteger(m) ? `Every ${m} min` : `Every ${s.seconds} s`;
  }
  if (s.type === 'watch') return `When ${s.paths.map((p) => basename(p)).join(', ')} changes`;
  return s.entries
    .map((e) => {
      const hour = e.Hour;
      const minute = e.Minute ?? 0;
      const weekday = e.Weekday !== undefined ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][e.Weekday % 7] + ' ' : '';
      if (hour === undefined) return `${weekday}Hourly at :${String(minute).padStart(2, '0')}`;
      return `${weekday || 'Daily '}at ${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    })
    .join('; ');
}

export async function collectSnapshot(run: Runner, cfg: Config, force = false, cloudflare?: CloudflareAccess): Promise<Snapshot> {
  const errors: { source: string; message: string }[] = [];
  const safe = async <T>(source: string, fn: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await fn();
    } catch (error) {
      errors.push({ source, message: (error as Error).message });
      return fallback;
    }
  };
  const bin = cfg.bin;
  const uid = process.getuid?.() ?? 501;

  const [procs, tailscale, docker, firewall, jobs] = await Promise.all([
    safe('processes', () => collectProcesses(run, bin), [] as Proc[]),
    safe('tailscale', () => collectTailscale(run, bin), { available: false, peers: [], serve: [] } as TailscaleSnapshot),
    safe('docker', () => collectDocker(run, bin), { available: false, containers: [], projects: [] } as DockerSnapshot),
    safe('firewall', () => firewallEnabled(run, bin), null),
    safe(
      'launchd',
      () => collectLaunchd(run, bin, { uid, systemInclude: cfg.launchd.systemInclude, userExclude: cfg.launchd.userExclude }),
      [] as LaunchdJob[],
    ),
  ]);
  const listeners = await safe('ports', () => collectListeners(run, bin, tailscale.self?.ips ?? []), [] as Listener[]);
  const [cloudflared, sessions, brew] = await Promise.all([
    safe('cloudflared', () => collectCloudflared(run, bin, procs, listeners, docker.containers, force), {
      connectors: [],
      tunnels: [],
    } as CloudflaredSnapshot),
    safe('sessions', () => collectSessions(run, bin, procs), { tmux: [], remoteControls: [] } as SessionsSnapshot),
    safe('brew', () => collectBrew(run, bin, force), { services: [] as BrewService[] }),
  ]);

  const hostnames = new Set<string>(cfg.hostnames);
  for (const c of cloudflared.connectors) {
    for (const r of c.ingress) if (r.hostname && !r.hostname.includes('*')) hostnames.add(r.hostname);
  }
  const checks = new Map<string, PublicCheck>();
  const noAccess: AccessSnapshot = { configured: false, tokenFile: cfg.cloudflare.tokenFile, apps: [], signIns: [] };
  const [access] = await Promise.all([
    cloudflare ? safe('cloudflare access', () => cloudflare.snapshot(force), noAccess) : Promise.resolve(noAccess),
    ...[...hostnames].map(async (h) => checks.set(h, await checkHostname(h, force))),
  ]);

  if (!docker.available && docker.error) errors.push({ source: 'docker', message: docker.error });
  if (!tailscale.available && tailscale.error) errors.push({ source: 'tailscale', message: tailscale.error });
  if (cloudflared.tunnelsError) errors.push({ source: 'cloudflared', message: cloudflared.tunnelsError });
  if (brew.error) errors.push({ source: 'brew', message: brew.error });

  return { procs, listeners, firewall, jobs, docker, tailscale, cloudflared, sessions, brew, checks, access, errors };
}

export function buildInventory(snap: Snapshot, cfg: Config, now = new Date()): Inventory {
  const services: Service[] = [];
  const pidOwner = new Map<number, string>();
  const children = new Map<number, number[]>();
  for (const p of snap.procs) {
    const list = children.get(p.ppid) ?? [];
    list.push(p.pid);
    children.set(p.ppid, list);
  }
  const claimTree = (pid: number, owner: string) => {
    const queue: [number, number][] = [[pid, 0]];
    while (queue.length) {
      const [current, depth] = queue.shift()!;
      if (!pidOwner.has(current)) pidOwner.set(current, owner);
      if (depth < 4) for (const child of children.get(current) ?? []) queue.push([child, depth + 1]);
    }
  };
  const procByPid = new Map(snap.procs.map((p) => [p.pid, p]));

  // launchd jobs
  for (const job of snap.jobs) {
    const kind: Kind = job.domain === 'gui' ? 'agent' : 'daemon';
    const id = `${kind}:${job.label}`;
    const v = launchdVerdict(job);
    if (job.pid) claimTree(job.pid, id);
    const isSelf = job.label === cfg.selfLabel;
    let actions: ActionName[] = [];
    if (kind === 'agent' && !job.retired && !job.parseError) {
      if (job.disabledOverride) actions = ['enable'];
      else if (job.pid) actions = ['restart', 'stop', 'disable'];
      else if (job.loaded) actions = ['start', 'stop', 'disable'];
      else actions = ['start', 'disable'];
      if (isSelf) actions = actions.filter((a) => a === 'restart');
    }
    const sudo =
      kind === 'daemon' && !job.retired
        ? [
            { label: 'Restart', command: `sudo launchctl kickstart -k system/${job.label}` },
            { label: 'Stop', command: `sudo launchctl bootout system/${job.label}` },
            { label: 'Start', command: `sudo launchctl bootstrap system ${job.plistPath}` },
          ]
        : [];
    const facts: Fact[] = [
      { label: 'Label', value: job.label, mono: true },
      { label: 'Plist', value: job.plistPath, mono: true },
    ];
    if (job.args.length || job.program) facts.push({ label: 'Runs', value: job.args.length ? formatCommand(job.args) : job.program!, mono: true });
    if (job.workingDirectory) facts.push({ label: 'Working folder', value: job.workingDirectory, mono: true });
    facts.push({ label: 'Starts', value: [job.runAtLoad ? 'At login' : '', job.keepAlive ? 'kept alive' : '', job.schedule ? humanSchedule(job.schedule) : ''].filter(Boolean).join(', ') || 'Only when asked' });
    if (job.userName) facts.push({ label: 'Runs as', value: job.userName });
    if (job.stdoutPath) facts.push({ label: 'Output log', value: job.stdoutPath, mono: true });
    if (job.stderrPath && job.stderrPath !== job.stdoutPath) facts.push({ label: 'Error log', value: job.stderrPath, mono: true });
    if (job.envNames.length) facts.push({ label: 'Environment', value: `${job.envNames.join(', ')} (values hidden)` });
    if (job.loaded) {
      facts.push({ label: 'Launches', value: String(job.runs ?? 0) });
      facts.push({ label: 'Last exit', value: job.lastExitCode === null || job.lastExitCode === undefined ? 'Never exited' : `${job.lastExitCode}: ${exitMeaning(job.lastExitCode, job.lastExitText)}` });
    }
    const proc = job.pid ? procByPid.get(job.pid) : undefined;
    services.push({
      id,
      kind,
      group: kind === 'agent' ? 'Agents' : 'System daemons',
      name: job.label,
      subtitle: job.program ? basename(job.program) : undefined,
      ...v,
      pid: job.pid,
      startedAt: proc ? new Date(now.getTime() - etimeSeconds(proc.etime) * 1000).toISOString() : undefined,
      units: [],
      actions,
      sudo,
      logs: Boolean(job.stdoutPath || job.stderrPath),
      facts,
    });
  }

  // containers and compose projects
  const containerId = (c: Container) => `container:${c.name}`;
  for (const c of snap.docker.containers) {
    const v = containerVerdict(c);
    const facts: Fact[] = [
      { label: 'Image', value: c.image, mono: true },
      { label: 'Container', value: c.id, mono: true },
      { label: 'Restart policy', value: c.autoRemove ? 'Removed when it exits' : c.restartPolicy },
    ];
    if (c.project) facts.push({ label: 'Compose', value: `${c.project} / ${c.service ?? c.name}` });
    if (c.command.length) facts.push({ label: 'Command', value: formatCommand(c.command), mono: true });
    if (c.ports.length) facts.push({ label: 'Published', value: c.ports.map((p) => `${p.hostIp}:${p.hostPort} → ${p.containerPort}`).join(', '), mono: true });
    if (c.networks.length) facts.push({ label: 'Networks', value: c.networks.join(', ') });
    if (c.restartCount) facts.push({ label: 'Restarts', value: String(c.restartCount) });
    if (c.state === 'exited') facts.push({ label: 'Exit code', value: String(c.exitCode) });
    const actions: ActionName[] = c.state === 'running' || c.state === 'restarting' ? (c.autoRemove ? ['stop'] : ['restart', 'stop']) : c.autoRemove ? [] : ['start'];
    services.push({
      id: containerId(c),
      kind: 'container',
      group: c.autoRemove ? 'One-off containers' : 'Containers',
      name: c.project && c.service ? c.service : c.name,
      subtitle: c.image,
      ...v,
      startedAt: c.state === 'running' ? c.startedAt : undefined,
      units: c.ports.map((p) => ({ port: p.hostPort, address: p.hostIp, exposure: exposureFor(p.hostIp, snap) })),
      actions,
      sudo: [],
      logs: true,
      facts,
      parent: c.project ? `compose:${c.project}` : undefined,
    });
  }
  for (const p of snap.docker.projects) {
    const members = snap.docker.containers.filter((c) => c.project === p.name && !c.oneOff);
    const verdicts = members.map(containerVerdict);
    const running = members.filter((c) => c.state === 'running').length;
    // A finished init container does not make the project unhealthy.
    const sev = worst(verdicts);
    const state: State = running === 0 ? 'stopped' : sev >= 3 ? 'failed' : sev === 2 ? 'degraded' : 'running';
    const finished = members.filter((c) => c.state === 'exited' && c.exitCode === 0 && c.restartPolicy === 'no').length;
    const status =
      running + finished === members.length
        ? `${running} running${finished ? `, ${finished} finished` : ''}`
        : `${running} of ${members.length - finished} running`;
    const actions: ActionName[] = running ? ['restart', 'stop'] : ['start'];
    if (running && running < members.filter((c) => c.restartPolicy !== 'no').length) actions.unshift('start');
    services.push({
      id: `compose:${p.name}`,
      kind: 'compose',
      group: 'Containers',
      name: p.name,
      subtitle: 'Compose project',
      state,
      severity: running === 0 && members.length ? Math.max(sev, 1) as Severity : sev,
      status,
      units: [],
      actions,
      sudo: [],
      logs: members.length > 0,
      facts: [
        { label: 'Config', value: p.configFiles.join(', ') || 'Unknown', mono: true },
        ...(members[0]?.workingDir ? [{ label: 'Folder', value: members[0].workingDir, mono: true }] : []),
        { label: 'Containers', value: String(members.length) },
      ],
      members: members.map(containerId),
    });
  }

  // which service owns each listening port
  const serveByPort = new Map<number, ServeEntry>();
  for (const s of snap.tailscale.serve) serveByPort.set(s.httpsPort, s);
  const ownerOf = (l: Listener): { owner?: string; ownerName: string } => {
    const fromPid = pidOwner.get(l.pid);
    if (fromPid) return { owner: fromPid, ownerName: fromPid.split(':').slice(1).join(':') };
    if (l.process.startsWith('com.docker')) {
      const c = snap.docker.containers.find((ct) => ct.ports.some((p) => p.hostPort === l.port));
      if (c) return { owner: containerId(c), ownerName: c.project && c.service ? `${c.project}/${c.service}` : c.name };
    }
    if (l.process === 'tailscaled' && serveByPort.has(l.port)) return { owner: `serve:${l.port}`, ownerName: `tailscale serve :${l.port}` };
    // netstat cuts process names at 16 characters; ps has the full path.
    const proc = procByPid.get(l.pid);
    const name = l.process.length < 16 || !proc ? l.process : basename(proc.command.split(/\s-/)[0].trim());
    return { ownerName: name };
  };
  const ports: PortRow[] = snap.listeners.map((l) => {
    const o = ownerOf(l);
    const expected = l.exposure === 'loopback' || l.exposure === 'tailnet' || cfg.expectedOpenProcesses.includes(l.process);
    return { ...l, ...o, expected };
  });
  for (const row of ports) {
    const svc = row.owner ? services.find((s) => s.id === row.owner) : undefined;
    if (svc && svc.kind !== 'container' && !svc.units.some((u) => u.port === row.port && u.address === row.address)) {
      svc.units.push({ port: row.port, address: row.address, exposure: row.exposure });
    }
  }

  // tunnels
  const routes: Route[] = [];
  const connectorsByTunnel = new Map<string, Connector[]>();
  for (const c of snap.cloudflared.connectors) {
    const key = c.tunnelName ?? c.id;
    connectorsByTunnel.set(key, [...(connectorsByTunnel.get(key) ?? []), c]);
  }
  const tunnelNames = new Set<string>([...snap.cloudflared.tunnels.map((t) => t.name), ...connectorsByTunnel.keys()]);
  for (const name of tunnelNames) {
    const tunnel = snap.cloudflared.tunnels.find((t) => t.name === name);
    const connectors = connectorsByTunnel.get(name) ?? [];
    const healthy = connectors.filter((c) => c.healthy);
    const connectorRefs = connectors.map((c) => (c.kind === 'host' ? pidOwner.get(c.pid!) : `container:${c.container}`)).filter(Boolean) as string[];
    let verdict: Verdict;
    if (connectors.length === 0) {
      verdict = tunnel && tunnel.connections > 0
        ? { state: 'running', severity: 0, status: `Connected from another machine (${tunnel.connections} connections)` }
        : { state: 'stopped', severity: 1, status: 'No connector is running' };
    } else if (healthy.length === connectors.length) {
      verdict = { state: 'running', severity: 0, status: `${connectors.length === 1 ? 'Connected' : `${connectors.length} connectors up`}` };
    } else if (healthy.length) {
      verdict = { state: 'degraded', severity: 2, status: `${healthy.length} of ${connectors.length} connectors up` };
    } else {
      verdict = { state: 'failed', severity: 3, status: 'Connector is not connected to Cloudflare' };
    }
    const ingressCount = new Set(connectors.flatMap((c) => c.ingress.filter((r) => r.hostname).map((r) => r.hostname))).size;
    services.push({
      id: `tunnel:${name}`,
      kind: 'tunnel',
      group: 'Tunnels',
      name,
      subtitle: connectors.some((c) => c.managed === 'remote') ? 'Routes set in Cloudflare' : 'Routes set in a local config',
      ...verdict,
      units: [],
      actions: [],
      sudo: [],
      logs: false,
      facts: [
        ...(tunnel ? [{ label: 'Tunnel ID', value: tunnel.id, mono: true }] : []),
        ...connectors.map((c) => ({
          label: c.kind === 'host' ? 'Connector' : 'Connector container',
          value: `${c.kind === 'host' ? connectorRefs.find((r) => r.startsWith('agent:'))?.slice(6) ?? `pid ${c.pid}` : c.container} · ${c.healthy ? `${c.readyConnections ?? 0} edge connections` : c.error ?? 'not connected'}`,
        })),
        ...connectors.filter((c) => c.configPath).map((c) => ({ label: 'Config', value: c.configPath!, mono: true })),
        { label: 'Hostnames', value: String(ingressCount) },
      ],
      related: connectorRefs,
    });

    // routes for this tunnel
    const seen = new Set<string>();
    for (const connector of connectors) {
      for (const rule of connector.ingress) {
        if (!rule.hostname) continue;
        const key = `${rule.hostname}${rule.path ?? ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        routes.push(buildRoute(rule.hostname, rule.service, rule.path, name, connectors, snap, services, ports));
      }
    }
  }
  for (const h of cfg.hostnames) {
    if (routes.some((r) => r.hostname === h)) continue;
    const check = snap.checks.get(h);
    routes.push({
      id: `route:${h}`,
      hostname: h,
      wildcard: false,
      origin: 'Not routed through a tunnel on this machine',
      hops: [{ label: 'Public', value: check?.summary ?? 'Not checked yet', ok: check ? check.ok : null }],
      severity: check && !check.ok ? 2 : 0,
      status: check?.summary ?? 'Not checked yet',
      check,
    });
  }

  // Who Cloudflare Access lets through each public hostname
  if (snap.access.configured && !snap.access.error) {
    for (const route of routes) {
      const host = route.hostname.split('/')[0];
      const app = appFor(host, snap.access.apps);
      if (route.wildcard && !app) continue;
      const signIns = snap.access.signIns.filter((e) => e.domain.split('/')[0] === host).slice(0, 25);
      route.access = app
        ? { app: app.name, appId: app.id, aud: app.aud, who: whoCanOpen(app), sessionDuration: app.sessionDuration, policies: app.policies, signIns }
        : { who: 'Anyone. No Access application covers it.', policies: [], signIns };
      const pub = route.hops.find((h) => h.label === 'Public');
      if (pub && app && route.check?.behindAccess) pub.value = `Access: ${route.access.who}`;
    }
  }

  // tailscale serve
  const dns = snap.tailscale.self?.dnsName;
  for (const entry of snap.tailscale.serve) {
    const target = entry.targetPort ? ports.find((p) => p.port === entry.targetPort && (p.exposure === 'loopback' || p.exposure === 'all')) : undefined;
    const ok = entry.text !== undefined || Boolean(target);
    services.push({
      id: `serve:${entry.httpsPort}`,
      kind: 'serve',
      group: 'Tailscale serve',
      name: `${dns ?? entry.host}:${entry.httpsPort}${entry.path === '/' ? '' : entry.path}`,
      subtitle: entry.funnel ? 'Public through Funnel' : 'Tailnet only',
      state: ok ? 'running' : 'failed',
      severity: ok ? 0 : 2,
      status: ok ? `Serving ${target?.ownerName ?? entry.proxy ?? 'text'}` : `Nothing listens on ${entry.proxy}`,
      units: [{ port: entry.httpsPort, address: snap.tailscale.self?.ips[0] ?? '', exposure: entry.funnel ? 'all' : 'tailnet' }],
      actions: ['remove'],
      sudo: [],
      logs: false,
      facts: [
        { label: 'Address', value: `https://${dns ?? entry.host}:${entry.httpsPort}${entry.path}`, mono: true },
        { label: 'Proxies to', value: entry.proxy ?? entry.text ?? '', mono: true },
        { label: 'Funnel', value: entry.funnel ? 'On, reachable from the internet' : 'Off' },
      ],
      related: target?.owner ? [target.owner] : [],
    });
  }

  // Claude remote-control spawners and tmux sessions
  for (const rc of snap.sessions.remoteControls) {
    services.push({
      id: `session:rc:${rc.prefix || rc.pid}`,
      kind: 'session',
      group: 'Claude sessions',
      name: rc.prefix || `remote-control ${rc.pid}`,
      subtitle: rc.tmuxWindow ? `tmux ${rc.tmuxWindow}` : undefined,
      state: 'running',
      severity: 0,
      status: rc.activeSessions === 1 ? '1 session open' : `${rc.activeSessions} sessions open`,
      pid: rc.pid,
      startedAt: new Date(now.getTime() - rc.uptimeSeconds * 1000).toISOString(),
      units: [],
      actions: [],
      sudo: [],
      logs: false,
      facts: [
        { label: 'Folder', value: rc.cwd ?? 'Unknown', mono: true },
        { label: 'New sessions', value: rc.spawn === 'worktree' ? 'Each in its own git worktree' : rc.spawn === 'same-dir' ? 'In the same folder' : 'Default' },
        { label: 'Chrome', value: rc.chrome ? 'Connected' : 'Off' },
        { label: 'PID', value: String(rc.pid) },
      ],
    });
  }
  for (const t of snap.sessions.tmux) {
    services.push({
      id: `session:tmux:${t.name}`,
      kind: 'session',
      group: 'Claude sessions',
      name: `tmux ${t.name}`,
      subtitle: `${t.windows.length} windows`,
      state: 'running',
      severity: 0,
      status: t.attached ? 'Attached' : 'Detached',
      startedAt: new Date(t.created * 1000).toISOString(),
      units: [],
      actions: [],
      sudo: [],
      logs: false,
      facts: t.windows.map((w) => ({ label: `Window ${w.index}`, value: `${w.name} · ${w.path}`, mono: false })),
    });
  }

  for (const b of snap.brew.services) {
    if (b.status === 'none') continue;
    const bad = b.status === 'error' || (b.exitCode !== null && b.exitCode !== 0);
    services.push({
      id: `brew:${b.name}`,
      kind: 'brew',
      group: 'Homebrew',
      name: b.name,
      subtitle: b.user ? `as ${b.user}` : undefined,
      state: bad ? 'failed' : b.status === 'started' ? 'running' : 'stopped',
      severity: bad ? 2 : 0,
      status: `Homebrew says ${b.status}`,
      units: [],
      actions: [],
      sudo: [],
      logs: false,
      facts: [{ label: 'Service file', value: b.file, mono: true }],
    });
  }

  // issues, worst first
  const issues: Issue[] = [];
  for (const s of services) {
    if (s.severity >= 2) issues.push({ id: `issue:${s.id}`, severity: s.severity, title: s.name, detail: s.status, ref: s.id });
  }
  for (const r of routes) {
    if (r.severity >= 2) issues.push({ id: `issue:${r.id}`, severity: r.severity, title: r.hostname, detail: r.status, ref: r.id });
  }
  for (const p of ports) {
    if (p.expected) continue;
    issues.push({
      id: `issue:port:${p.address}:${p.port}`,
      severity: snap.firewall === false ? 2 : 1,
      title: `Port ${p.port} is open to ${p.exposure === 'all' ? 'every network' : `the local network (${p.address})`}`,
      detail: `${p.ownerName} listens on ${p.address === '*' ? 'all interfaces' : p.address}${snap.firewall === false ? ', and the macOS firewall is off' : ''}`,
      ref: p.owner,
    });
  }
  for (const e of snap.errors) issues.push({ id: `issue:collector:${e.source}`, severity: 2, title: `Could not read ${e.source}`, detail: e.message });
  issues.sort((a, b) => b.severity - a.severity || a.title.localeCompare(b.title));

  return {
    generatedAt: now.toISOString(),
    machine: {
      hostname: osHostname().replace(/\.local$/, ''),
      tailnetName: dns,
      tailnetIps: snap.tailscale.self?.ips ?? [],
      firewall: snap.firewall,
      dockerAvailable: snap.docker.available,
    },
    services,
    routes: routes.sort((a, b) => Number(a.wildcard) - Number(b.wildcard) || a.hostname.localeCompare(b.hostname)),
    ports,
    tailnet: {
      available: snap.tailscale.available,
      error: snap.tailscale.error,
      peers: snap.tailscale.peers,
      backendState: snap.tailscale.backendState,
    },
    issues,
    errors: snap.errors,
    access: {
      configured: snap.access.configured,
      tokenFile: snap.access.tokenFile,
      tokenFileLoose: snap.access.tokenFileLoose,
      error: snap.access.error,
      apps: snap.access.apps.length,
      signInsError: snap.access.signInsError,
      checkedAt: snap.access.checkedAt,
    },
  };
}

function exposureFor(hostIp: string, snap: Snapshot): Exposure {
  if (hostIp === '0.0.0.0' || hostIp === '::' || hostIp === '') return 'all';
  if (hostIp.startsWith('127.') || hostIp === '::1') return 'loopback';
  if (snap.tailscale.self?.ips.includes(hostIp)) return 'tailnet';
  return 'lan';
}

function buildRoute(
  hostname: string,
  origin: string,
  path: string | undefined,
  tunnelName: string,
  connectors: Connector[],
  snap: Snapshot,
  services: Service[],
  ports: PortRow[],
): Route {
  const wildcard = hostname.includes('*');
  const check = wildcard ? undefined : snap.checks.get(hostname);
  const healthy = connectors.some((c) => c.healthy);
  const hops: Hop[] = [
    {
      label: 'Public',
      value: wildcard ? 'Wildcard, not checked' : check?.summary ?? 'Not checked yet',
      ok: wildcard ? null : check ? check.ok : null,
    },
    { label: 'Tunnel', value: healthy ? `${tunnelName}, connected` : `${tunnelName}, not connected`, ok: healthy, ref: `tunnel:${tunnelName}` },
  ];

  let originOk: boolean | null = null;
  let owner: Service | undefined;
  let originNote = origin;
  if (/^http_status:/.test(origin)) {
    originNote = `Answers ${origin.split(':')[1]} itself`;
  } else {
    let url: URL | undefined;
    try {
      url = new URL(origin);
    } catch {
      url = undefined;
    }
    if (url) {
      const host = url.hostname.replace(/^\[|\]$/g, '');
      const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
      const containerConnector = connectors.find((c) => c.kind === 'container');
      const local = ['localhost', '127.0.0.1', '::1', 'host.docker.internal'].includes(host);
      if (local) {
        const listener = ports.find((p) => p.port === port && (p.exposure === 'loopback' || p.exposure === 'all'));
        originOk = Boolean(listener);
        originNote = listener ? `${origin}` : `${origin}, nothing listens on port ${port}`;
        if (listener?.owner) owner = services.find((s) => s.id === listener.owner);
      } else if (containerConnector) {
        const c = snap.docker.containers.find(
          (ct) => ct.project === containerConnector.project && (ct.service === host || ct.name === host),
        );
        originOk = Boolean(c && c.state === 'running');
        originNote = c ? origin : `${origin}, no container named ${host}`;
        if (c) owner = services.find((s) => s.id === `container:${c.name}`);
      } else {
        const listener = ports.find((p) => p.port === port && p.address === host);
        originOk = listener ? true : null;
        if (listener?.owner) owner = services.find((s) => s.id === listener.owner);
      }
    }
  }
  hops.push({ label: 'Origin', value: originNote, ok: originOk });
  if (owner) hops.push({ label: 'Answered by', value: owner.name, ok: owner.severity < 2, ref: owner.id });

  const broken = hops.find((h) => h.ok === false);
  let severity: Severity = 0;
  let status = 'Working';
  if (broken) {
    severity = wildcard ? 2 : 3;
    status = broken.label === 'Public' ? broken.value : broken.label === 'Origin' ? broken.value : `${broken.label}: ${broken.value}`;
  } else if (check && !check.ok) {
    severity = 1;
    status = check.summary;
  } else if (wildcard) {
    status = 'Catches every other subdomain';
  }
  return {
    id: `route:${hostname}${path ?? ''}`,
    hostname: `${hostname}${path ?? ''}`,
    wildcard,
    tunnel: tunnelName,
    origin,
    hops,
    severity,
    status,
    check,
  };
}

