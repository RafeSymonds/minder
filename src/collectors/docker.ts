import type { BinMap, Runner } from '../exec.ts';
import { redactArgs } from '../redact.ts';

export type PortBinding = { hostIp: string; hostPort: number; containerPort: string };

export type Container = {
  id: string;
  name: string;
  image: string;
  state: string; // running, exited, restarting, paused, created, dead
  health?: string; // healthy, unhealthy, starting
  exitCode: number;
  startedAt?: string;
  finishedAt?: string;
  restartPolicy: string;
  restartCount: number;
  autoRemove: boolean;
  ports: PortBinding[];
  project?: string;
  service?: string;
  workingDir?: string;
  oneOff: boolean;
  networks: string[];
  command: string[];
};

export type ComposeProject = { name: string; status: string; configFiles: string[] };

export type DockerSnapshot = { available: boolean; error?: string; containers: Container[]; projects: ComposeProject[] };

type Inspect = {
  Id: string;
  Name: string;
  Config?: { Image?: string; Labels?: Record<string, string>; Cmd?: string[] | null; Entrypoint?: string[] | null };
  State?: {
    Status?: string;
    ExitCode?: number;
    StartedAt?: string;
    FinishedAt?: string;
    Health?: { Status?: string };
  };
  HostConfig?: { RestartPolicy?: { Name?: string }; AutoRemove?: boolean };
  RestartCount?: number;
  NetworkSettings?: {
    Ports?: Record<string, { HostIp: string; HostPort: string }[] | null>;
    Networks?: Record<string, unknown>;
  };
};

const ZERO_TIME = '0001-01-01T00:00:00Z';

export function mapInspect(items: Inspect[]): Container[] {
  return items.map((c) => {
    const labels = c.Config?.Labels ?? {};
    const ports: PortBinding[] = [];
    for (const [containerPort, bindings] of Object.entries(c.NetworkSettings?.Ports ?? {})) {
      for (const b of bindings ?? []) {
        const hostPort = Number(b.HostPort);
        if (!Number.isFinite(hostPort)) continue;
        // Docker reports the same binding for IPv4 and IPv6; keep one per address family.
        if (ports.some((p) => p.hostPort === hostPort && p.containerPort === containerPort && (p.hostIp === b.HostIp || (isAny(p.hostIp) && isAny(b.HostIp))))) continue;
        ports.push({ hostIp: b.HostIp || '0.0.0.0', hostPort, containerPort });
      }
    }
    const started = c.State?.StartedAt;
    const finished = c.State?.FinishedAt;
    return {
      id: c.Id.slice(0, 12),
      name: c.Name.replace(/^\//, ''),
      image: c.Config?.Image ?? '',
      state: c.State?.Status ?? 'unknown',
      health: c.State?.Health?.Status,
      exitCode: c.State?.ExitCode ?? 0,
      startedAt: started && !started.startsWith(ZERO_TIME.slice(0, 4)) ? started : undefined,
      finishedAt: finished && !finished.startsWith(ZERO_TIME.slice(0, 4)) ? finished : undefined,
      restartPolicy: c.HostConfig?.RestartPolicy?.Name || 'no',
      restartCount: c.RestartCount ?? 0,
      autoRemove: c.HostConfig?.AutoRemove === true,
      ports,
      project: labels['com.docker.compose.project'],
      service: labels['com.docker.compose.service'],
      workingDir: labels['com.docker.compose.project.working_dir'],
      oneOff: labels['com.docker.compose.oneoff'] === 'True',
      networks: Object.keys(c.NetworkSettings?.Networks ?? {}),
      command: redactArgs([...(c.Config?.Entrypoint ?? []), ...(c.Config?.Cmd ?? [])]),
    };
  });
}

function isAny(ip: string): boolean {
  return ip === '' || ip === '0.0.0.0' || ip === '::';
}

export async function collectDocker(run: Runner, bin: BinMap): Promise<DockerSnapshot> {
  const ids = await run(bin.docker, ['ps', '-aq', '--no-trunc'], { timeoutMs: 8000 });
  if (ids.code !== 0) {
    const msg = ids.stderr.trim();
    return {
      available: false,
      error: /Cannot connect|Is the docker daemon running|no such file/i.test(msg)
        ? 'Docker is not running.'
        : msg || 'docker ps failed',
      containers: [],
      projects: [],
    };
  }
  const idList = ids.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
  let containers: Container[] = [];
  if (idList.length) {
    const inspect = await run(bin.docker, ['inspect', ...idList], { timeoutMs: 10_000 });
    // A container can vanish between ps and inspect (one-off runs); inspect still
    // prints the rest and exits non-zero, so parse whatever came back.
    try {
      containers = mapInspect(JSON.parse(inspect.stdout || '[]'));
    } catch {
      containers = [];
    }
  }
  const projects: ComposeProject[] = [];
  const ls = await run(bin.docker, ['compose', 'ls', '-a', '--format', 'json'], { timeoutMs: 8000 });
  if (ls.code === 0) {
    try {
      for (const p of JSON.parse(ls.stdout || '[]') as { Name: string; Status: string; ConfigFiles: string }[]) {
        projects.push({ name: p.Name, status: p.Status, configFiles: p.ConfigFiles ? p.ConfigFiles.split(',') : [] });
      }
    } catch {
      // Older compose versions print a table; projects still come from labels below.
    }
  }
  for (const c of containers) {
    if (c.project && !projects.some((p) => p.name === c.project)) {
      projects.push({ name: c.project, status: '', configFiles: [] });
    }
  }
  return { available: true, containers, projects };
}
