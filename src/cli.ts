// `bin/minder add|remove|list|logs`: the shortest path for a person or a Claude
// session to run something on this Mac as a proper service, and optionally put
// it on the tailnet or on a public hostname behind Cloudflare Access.

import { access, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { connect } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { CloudflareAccess, appFor } from './cloudflare.ts';
import { configPath, loadConfig, type Config } from './config.ts';
import { makeRunner, type Runner } from './exec.ts';
import { collectLaunchd } from './collectors/launchd.ts';
import { addRule, hasRule, removeRule } from './ingress.ts';
import { readRegistry, writeRegistry, type Registered } from './registry.ts';
import { tailFile } from './logs.ts';

const HOME = homedir();
const uid = process.getuid?.() ?? 501;

type Args = { _: string[]; flags: Map<string, string[]> };

export function parseArgs(argv: string[]): Args {
  const out: Args = { _: [], flags: new Map() };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const eq = a.indexOf('=');
      const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
      let value = eq > 0 ? a.slice(eq + 1) : 'true';
      if (eq < 0 && i + 1 < argv.length && !argv[i + 1].startsWith('--') && !BOOLEAN_FLAGS.has(key)) value = argv[++i];
      out.flags.set(key, [...(out.flags.get(key) ?? []), value]);
    } else {
      out._.push(a);
    }
  }
  return out;
}

const BOOLEAN_FLAGS = new Set(['tailnet', 'open', 'json', 'keep-access', 'dns', 'help']);

const flag = (args: Args, key: string) => args.flags.get(key)?.at(-1);
const has = (args: Args, key: string) => args.flags.has(key);

function fail(message: string): never {
  console.error(`minder: ${message}`);
  process.exit(1);
}

function xml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function plistFor(opts: {
  label: string;
  run: string;
  dir: string;
  log: string;
  env: Record<string, string>;
  schedule?: { interval?: number; hour?: number; minute?: number };
}): string {
  const env = { PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', ...opts.env };
  const envXml = Object.entries(env)
    .map(([k, v]) => `\t\t<key>${xml(k)}</key>\n\t\t<string>${xml(v)}</string>`)
    .join('\n');
  let when = '\t<key>RunAtLoad</key>\n\t<true/>\n\t<key>KeepAlive</key>\n\t<true/>\n\t<key>ThrottleInterval</key>\n\t<integer>10</integer>';
  if (opts.schedule?.interval) when = `\t<key>StartInterval</key>\n\t<integer>${opts.schedule.interval}</integer>`;
  else if (opts.schedule && opts.schedule.minute !== undefined) {
    const parts = [opts.schedule.hour !== undefined ? `\t\t<key>Hour</key>\n\t\t<integer>${opts.schedule.hour}</integer>` : '', `\t\t<key>Minute</key>\n\t\t<integer>${opts.schedule.minute}</integer>`].filter(Boolean);
    when = `\t<key>StartCalendarInterval</key>\n\t<dict>\n${parts.join('\n')}\n\t</dict>`;
  }
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${xml(opts.label)}</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>/bin/zsh</string>
\t\t<string>-lc</string>
\t\t<string>${xml(`exec ${opts.run}`)}</string>
\t</array>
\t<key>WorkingDirectory</key>
\t<string>${xml(opts.dir)}</string>
\t<key>EnvironmentVariables</key>
\t<dict>
${envXml}
\t</dict>
${when}
\t<key>StandardOutPath</key>
\t<string>${xml(opts.log)}</string>
\t<key>StandardErrorPath</key>
\t<string>${xml(opts.log)}</string>
</dict>
</plist>
`;
}

// "every 5m", "every 2h", "daily 04:30", "hourly :15"
export function parseSchedule(text: string): { interval?: number; hour?: number; minute?: number } {
  const every = text.match(/^every\s+(\d+)\s*([smh])$/i);
  if (every) return { interval: Number(every[1]) * { s: 1, m: 60, h: 3600 }[every[2].toLowerCase() as 's' | 'm' | 'h'] };
  const daily = text.match(/^daily\s+(\d{1,2}):(\d{2})$/i);
  if (daily) return { hour: Number(daily[1]), minute: Number(daily[2]) };
  const hourly = text.match(/^hourly\s+:?(\d{1,2})$/i);
  if (hourly) return { minute: Number(hourly[1]) };
  throw new Error(`Cannot read schedule "${text}". Use "every 5m", "daily 04:30" or "hourly :15".`);
}

function waitForPort(port: number, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  return new Promise((done) => {
    const attempt = () => {
      const sock = connect({ host: '127.0.0.1', port });
      sock.once('connect', () => {
        sock.destroy();
        done(true);
      });
      sock.once('error', () => {
        sock.destroy();
        if (Date.now() > deadline) done(false);
        else setTimeout(attempt, 500);
      });
    };
    attempt();
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function step(run: Runner, label: string, cmd: string, args: string[], allowFail = false): Promise<{ ok: boolean; out: string }> {
  const res = await run(cmd, args, { timeoutMs: 60_000 });
  const out = `${res.stdout}${res.stderr}`.trim();
  if (res.code !== 0 && !allowFail) fail(`${label} failed: ${out || `exit ${res.code}`}`);
  return { ok: res.code === 0, out };
}

// Finds the cloudflared launch agent on this Mac and the config file it runs.
async function hostConnector(run: Runner, cfg: Config): Promise<{ config: string; label: string } | null> {
  const jobs = await collectLaunchd(run, cfg.bin, { uid, systemInclude: [], userExclude: cfg.launchd.userExclude });
  for (const job of jobs) {
    if (!job.program?.endsWith('cloudflared') || job.retired) continue;
    const i = job.args.indexOf('--config');
    if (i >= 0 && job.args[i + 1]) return { config: job.args[i + 1], label: job.label };
  }
  return null;
}

async function editTunnel(run: Runner, cfg: Config, configFile: string, edit: (yaml: string) => string): Promise<void> {
  const before = await readFile(configFile, 'utf8');
  const after = edit(before);
  if (after === before) return;
  const tmp = join(dirname(configFile), `.minder-${process.pid}.yml`);
  await writeFile(tmp, after, { mode: 0o644 });
  const check = await run(cfg.bin.cloudflared, ['tunnel', '--config', tmp, 'ingress', 'validate'], { timeoutMs: 20_000 });
  if (check.code !== 0) {
    await rm(tmp, { force: true });
    fail(`the edited tunnel config did not validate: ${`${check.stdout}${check.stderr}`.trim()}`);
  }
  await writeFile(`${configFile}.bak-minder`, before);
  await rename(tmp, configFile);
}

async function add(args: Args, cfg: Config, run: Runner): Promise<void> {
  const name = args._[1];
  if (!name || !/^[a-z0-9][a-z0-9-]{0,40}$/.test(name)) fail('give a service name: lowercase letters, digits and dashes, such as "my-api".');
  const runCmd = flag(args, 'run');
  if (!runCmd) fail('give the command to run with --run "…".');
  const dir = resolve(flag(args, 'dir') ?? process.cwd());
  if (!(await exists(dir))) fail(`the folder ${dir} does not exist.`);
  const portText = flag(args, 'port');
  const port = portText ? Number(portText) : undefined;
  if (port !== undefined && !(Number.isInteger(port) && port > 0 && port < 65536)) fail('--port must be a number from 1 to 65535.');
  const publicHost = flag(args, 'public')?.toLowerCase();
  if ((has(args, 'tailnet') || publicHost) && !port) fail('--tailnet and --public need --port, the local port the service listens on.');
  if (publicHost && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(publicHost)) fail(`"${publicHost}" is not a hostname.`);
  const env: Record<string, string> = {};
  for (const pair of args.flags.get('env') ?? []) {
    const eq = pair.indexOf('=');
    if (eq < 1) fail(`--env needs KEY=VALUE, got "${pair}".`);
    env[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  let schedule: ReturnType<typeof parseSchedule> | undefined;
  try {
    schedule = flag(args, 'schedule') ? parseSchedule(flag(args, 'schedule')!) : undefined;
  } catch (error) {
    fail((error as Error).message);
  }

  const registry = await readRegistry();
  const label = `${cfg.servicePrefix}.${name}`;
  const plist = join(HOME, 'Library/LaunchAgents', `${label}.plist`);
  if (registry.some((r) => r.name === name) || (await exists(plist))) fail(`${label} already exists. Remove it first with: bin/minder remove ${name}`);
  const log = join(HOME, 'Library/Logs', `${label}.log`);

  const entry: Registered = { name, label, plist, run: runCmd, dir, port, log, description: flag(args, 'about'), createdAt: new Date().toISOString() };
  const lines: string[] = [];

  // 1. The launchd agent
  await writeFile(plist, plistFor({ label, run: runCmd, dir, log, env, schedule }));
  await step(run, 'plutil', cfg.bin.plutil, ['-lint', plist]);
  await step(run, 'launchctl bootstrap', cfg.bin.launchctl, ['bootstrap', `gui/${uid}`, plist]);
  registry.push(entry);
  await writeRegistry(registry);
  lines.push(`Started ${label}. Logs: ${log}`);
  if (port && !schedule) {
    const up = await waitForPort(port, 20_000);
    lines.push(up ? `Listening on 127.0.0.1:${port}.` : `Nothing listens on 127.0.0.1:${port} yet. Check the log: bin/minder logs ${name}`);
  }

  // 2. Tailnet
  if (has(args, 'tailnet') && port) {
    const httpsPort = Number(flag(args, 'tailnet-port') ?? port);
    await step(run, 'tailscale serve', cfg.bin.tailscale, ['serve', '--bg', `--https=${httpsPort}`, `http://127.0.0.1:${port}`]);
    const status = await run(cfg.bin.tailscale, ['status', '--json']);
    const dns = (JSON.parse(status.stdout || '{}').Self?.DNSName ?? '').replace(/\.$/, '');
    entry.tailnet = { httpsPort, url: `https://${dns}:${httpsPort}` };
    await writeRegistry(registry);
    lines.push(`On the tailnet at ${entry.tailnet.url}`);
  }

  // 3. Public hostname through the tunnel, behind Cloudflare Access unless --open
  if (publicHost && port) {
    const connector = await hostConnector(run, cfg);
    if (!connector) fail('no cloudflared launch agent with a --config file runs on this Mac, so Minder cannot add a public hostname.');
    await editTunnel(run, cfg, connector.config, (yaml) => addRule(yaml, publicHost, `http://127.0.0.1:${port}`, name));
    entry.public = { host: publicHost, tunnelConfig: connector.config, connectorLabel: connector.label, open: has(args, 'open') };
    await writeRegistry(registry);
    if (has(args, 'dns')) {
      const tunnelName = (await readFile(connector.config, 'utf8')).match(/^tunnel:\s*(\S+)/m)?.[1];
      if (tunnelName) await step(run, 'cloudflared tunnel route dns', cfg.bin.cloudflared, ['tunnel', 'route', 'dns', tunnelName, publicHost], true);
    }
    await step(run, 'restart the tunnel', cfg.bin.launchctl, ['kickstart', '-k', `gui/${uid}/${connector.label}`]);
    lines.push(`Routed https://${publicHost} to 127.0.0.1:${port} through ${connector.label}.`);

    if (!has(args, 'open')) {
      const cf = new CloudflareAccess({ tokenFile: cfg.cloudflare.tokenFile, accountId: cfg.cloudflare.accountId || undefined });
      const snap = await cf.snapshot(true);
      if (!snap.configured || snap.error) fail(`the route is in place, but Minder cannot reach Cloudflare Access (${snap.error ?? 'no token'}), so ${publicHost} is open to anyone. Fix the token, then run: bin/minder remove ${name} and add it again.`);
      let policyId: string | undefined;
      const allow = (flag(args, 'allow') ?? '').split(/[\s,]+/).filter(Boolean).map((e) => e.toLowerCase());
      if (allow.length) {
        const created = await cf.createPolicy(`${name} users`, allow);
        if (!created.ok) fail(`could not create an Access policy: ${created.message}`);
        policyId = created.id;
        entry.public.accessPolicyId = created.id;
      } else {
        // Same people as Minder itself: reuse the policy on Minder's own Access application.
        const own = appFor(cfg.cloudflareHosts[0] ?? '', snap.apps);
        policyId = own?.policies.find((p) => p.decision === 'allow' && p.reusable)?.id;
        if (!policyId) fail('Minder\'s own Access application has no reusable allow policy to share. Pass --allow you@example.com instead.');
      }
      const app = await cf.createApp(name, publicHost, policyId!);
      if (!app.ok) fail(`could not create the Access application: ${app.message}. ${publicHost} is routed but open to anyone until this is fixed.`);
      entry.public.accessAppId = app.id;
      await writeRegistry(registry);
      lines.push(allow.length ? `Behind Cloudflare Access. Only ${allow.join(', ')} can sign in.` : 'Behind Cloudflare Access, with the same people who can open Minder.');
    } else {
      lines.push(`Open to anyone, with no sign-in.`);
    }
  }

  if (has(args, 'json')) console.log(JSON.stringify(entry, null, 2));
  else console.log(lines.join('\n'));
}

async function remove(args: Args, cfg: Config, run: Runner): Promise<void> {
  const name = args._[1];
  if (!name) fail('give the name of the service to remove.');
  const registry = await readRegistry();
  const entry = registry.find((r) => r.name === name);
  if (!entry) fail(`Minder did not add "${name}". It only removes services it added; see bin/minder list.`);
  const lines: string[] = [];

  if (entry.public) {
    if (entry.public.accessAppId && !has(args, 'keep-access')) {
      const cf = new CloudflareAccess({ tokenFile: cfg.cloudflare.tokenFile, accountId: cfg.cloudflare.accountId || undefined });
      const res = await cf.deleteApp(entry.public.accessAppId);
      lines.push(res.ok ? `Deleted the Access application for ${entry.public.host}.` : `Could not delete the Access application: ${res.message}`);
      if (entry.public.accessPolicyId) {
        const pol = await cf.deletePolicy(entry.public.accessPolicyId);
        if (!pol.ok) lines.push(`Could not delete the Access policy: ${pol.message}`);
      }
    }
    if (hasRule(await readFile(entry.public.tunnelConfig, 'utf8'), entry.public.host)) {
      await editTunnel(run, cfg, entry.public.tunnelConfig, (yaml) => removeRule(yaml, entry.public!.host));
      if (entry.public.connectorLabel) await step(run, 'restart the tunnel', cfg.bin.launchctl, ['kickstart', '-k', `gui/${uid}/${entry.public.connectorLabel}`], true);
      lines.push(`Removed the tunnel route for ${entry.public.host}.`);
    }
  }
  if (entry.tailnet) {
    await step(run, 'tailscale serve off', cfg.bin.tailscale, ['serve', `--https=${entry.tailnet.httpsPort}`, 'off'], true);
    lines.push(`Removed ${entry.tailnet.url} from the tailnet.`);
  }
  await step(run, 'launchctl bootout', cfg.bin.launchctl, ['bootout', `gui/${uid}/${entry.label}`], true);
  await rm(entry.plist, { force: true });
  lines.push(`Stopped ${entry.label} and deleted its plist. Its log stays at ${entry.log}.`);
  await writeRegistry(registry.filter((r) => r !== entry));
  console.log(lines.join('\n'));
}

async function list(args: Args, cfg: Config): Promise<void> {
  const registry = await readRegistry();
  let services: { id: string; kind: string; name: string; state: string; status: string; units: { port: number }[] }[] = [];
  try {
    const res = await fetch(`http://127.0.0.1:${cfg.listen.port}/api/inventory`, { signal: AbortSignal.timeout(20_000) });
    services = ((await res.json()) as { services: typeof services }).services;
  } catch {
    // Minder may be stopped; the registry still answers what Minder added.
  }
  if (has(args, 'json')) {
    console.log(JSON.stringify({ added: registry, running: services.map((s) => ({ id: s.id, kind: s.kind, name: s.name, state: s.state, status: s.status, ports: [...new Set(s.units.map((u) => u.port))] })) }, null, 2));
    return;
  }
  if (registry.length) {
    console.log('Added with bin/minder add:');
    for (const r of registry) {
      const live = services.find((s) => s.id === `agent:${r.label}`);
      const where = [r.port ? `127.0.0.1:${r.port}` : '', r.tailnet?.url ?? '', r.public ? `https://${r.public.host}${r.public.open ? ' (open)' : ' (sign-in)'}` : ''].filter(Boolean).join('  ');
      console.log(`  ${r.name.padEnd(20)} ${(live?.status ?? 'unknown').padEnd(28)} ${where}`);
    }
    console.log('');
  }
  if (services.length) {
    console.log('Everything Minder sees:');
    for (const s of services) {
      const ports = [...new Set(s.units.map((u) => u.port))].join(',');
      console.log(`  ${s.kind.padEnd(10)} ${s.name.slice(0, 40).padEnd(40)} ${s.status.slice(0, 40).padEnd(40)} ${ports}`);
    }
  } else if (!registry.length) {
    console.log('Minder is not running, and it has not added any services. Start it with bin/minder start.');
  }
}

async function logs(args: Args): Promise<void> {
  const name = args._[1];
  if (!name) fail('give the service name.');
  const entry = (await readRegistry()).find((r) => r.name === name || r.label === name);
  const log = entry?.log ?? join(HOME, 'Library/Logs', `${name}.log`);
  const n = Number(flag(args, 'lines') ?? 100);
  try {
    console.log((await tailFile(log, n)).join('\n'));
  } catch {
    fail(`no log at ${log}.`);
  }
}

const HELP = `bin/minder add NAME --run "COMMAND" [options]   Run COMMAND as a launchd service.
  --dir PATH            Folder to run in (default: current folder)
  --port N              Local port it listens on (127.0.0.1)
  --env KEY=VALUE       Environment variable (repeatable)
  --schedule "every 5m" | "daily 04:30" | "hourly :15"   Run on a schedule instead of keeping it alive
  --tailnet             Serve it on the tailnet at https://<this-mac>:N
  --public HOST         Route https://HOST to it through this Mac's Cloudflare tunnel
  --allow a@x.com,b@y   Only these emails can sign in (default: the same people as Minder)
  --open                Public with no sign-in
  --dns                 Also create the DNS record (not needed under a wildcard like *.lobslab.com)
  --about "TEXT"        One-line description
  --json                Print the result as JSON
bin/minder remove NAME    Undo everything add did (agent, tailnet, tunnel route, Access app)
bin/minder list [--json]  What Minder added, and everything it sees
bin/minder logs NAME [--lines 100]`;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];
  if (!cmd || has(args, 'help')) {
    console.log(HELP);
    return;
  }
  const cfg = await loadConfig(configPath());
  const run = makeRunner({
    HOME,
    USER: process.env.USER,
    LANG: 'en_US.UTF-8',
    PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    DOCKER_HOST: process.env.DOCKER_HOST || cfg.dockerHost,
  });
  if (cmd === 'add') return add(args, cfg, run);
  if (cmd === 'remove') return remove(args, cfg, run);
  if (cmd === 'list') return list(args, cfg);
  if (cmd === 'logs') return logs(args);
  fail(`unknown command "${cmd}".\n${HELP}`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => fail((error as Error).message));
}
