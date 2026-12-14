import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { AccessVerifier } from './access.ts';
import { CloudflareAccess } from './cloudflare.ts';
import { ActionError, ActivityLog, planAction, planServeAdd, runSteps, type ActivityEntry, type Step } from './actions.ts';
import { authorize, checkMutation, type AuthResult } from './auth.ts';
import { mergeConfig, normalizeTeamDomain, saveConfig, type Config } from './config.ts';
import { formatCommand, type Runner } from './exec.ts';
import { buildInventory, collectSnapshot, type ActionName, type Inventory, type Snapshot } from './inventory.ts';
import { readLogs } from './logs.ts';

const STATIC_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

const ACTIONS: ActionName[] = ['start', 'stop', 'restart', 'enable', 'disable', 'remove'];

export type AppOptions = {
  cfg: Config;
  run: Runner;
  webDir: string;
  configFile?: string;
  verifier?: AccessVerifier;
  activity?: ActivityLog;
  uid?: number;
  log?: (msg: string) => void;
  cloudflare?: CloudflareAccess;
};

export class App {
  cfg: Config;
  private run: Runner;
  private webDir: string;
  private configFile?: string;
  private verifier: AccessVerifier;
  activity: ActivityLog;
  private uid: number;
  private log: (msg: string) => void;
  private snapshot?: { snap: Snapshot; inv: Inventory; at: number };
  private collecting?: Promise<{ snap: Snapshot; inv: Inventory; at: number }>;
  private tailnetNames = new Set<string>();
  private cloudflare: CloudflareAccess;

  constructor(opts: AppOptions) {
    this.cfg = opts.cfg;
    this.run = opts.run;
    this.webDir = opts.webDir;
    this.configFile = opts.configFile;
    this.verifier = opts.verifier ?? new AccessVerifier();
    this.activity = opts.activity ?? new ActivityLog();
    this.uid = opts.uid ?? process.getuid?.() ?? 501;
    this.log = opts.log ?? ((msg) => console.log(msg));
    this.cloudflare = opts.cloudflare ?? new CloudflareAccess({ tokenFile: this.cfg.cloudflare.tokenFile, accountId: this.cfg.cloudflare.accountId || undefined });
  }

  async inventory(force = false): Promise<{ snap: Snapshot; inv: Inventory; at: number }> {
    const fresh = this.snapshot && Date.now() - this.snapshot.at < 4000;
    if (!force && fresh) return this.snapshot!;
    if (this.collecting) return this.collecting;
    this.collecting = (async () => {
      const snap = await collectSnapshot(this.run, this.cfg, force, this.cloudflare);
      const inv = buildInventory(snap, this.cfg);
      // Show the exact commands behind each button (principle: Minder shows what it runs).
      for (const service of inv.services) {
        const job = snap.jobs.find((j) => j.domain === 'gui' && `agent:${j.label}` === service.id);
        service.commands = service.actions.flatMap((action) => {
          try {
            const steps = planAction(action, { uid: this.uid, cfg: this.cfg, job, service });
            return [{ action, command: steps.map((st) => formatCommand(st.argv)).join(' && ') }];
          } catch {
            return [];
          }
        });
      }
      if (snap.tailscale.self?.dnsName) this.tailnetNames = new Set([snap.tailscale.self.dnsName.toLowerCase()]);
      this.snapshot = { snap, inv, at: Date.now() };
      return this.snapshot;
    })().finally(() => {
      this.collecting = undefined;
    });
    return this.collecting;
  }

  // Learns the tailnet name before the first request arrives, so the first
  // visit over `tailscale serve` is not refused as an unknown host.
  async warm(): Promise<void> {
    try {
      await this.inventory(true);
    } catch (error) {
      this.log(`first inventory failed: ${(error as Error).message}`);
    }
  }

  server(): Server {
    return createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        this.log(`error ${req.method} ${req.url}: ${(error as Error).stack ?? error}`);
        if (!res.headersSent) this.json(res, 500, { error: 'Minder hit an internal error. Check its log.' });
        else res.end();
      });
    });
  }

  private json(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  }

  private async readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 64 * 1024) throw new ActionError('Request body is too large.', 413);
      chunks.push(chunk as Buffer);
    }
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error('not an object');
      return parsed as Record<string, unknown>;
    } catch {
      throw new ActionError('Request body must be a JSON object.');
    }
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://minder.invalid');
    const auth = await authorize(req.headers, this.cfg, this.tailnetNames, this.verifier);
    if (!auth.ok) {
      if (url.pathname.startsWith('/api/')) return this.json(res, auth.status, { error: auth.reason });
      res.writeHead(auth.status, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
      res.end(`${auth.reason}\n`);
      return;
    }

    if (req.method === 'GET' || req.method === 'HEAD') {
      if (url.pathname.startsWith('/api/')) return this.handleGet(url, auth, res);
      return this.serveStatic(url.pathname, res, req.method === 'HEAD');
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const problem = checkMutation(req.headers);
      if (problem) return this.json(res, 403, { error: problem });
      try {
        const body = await this.readBody(req);
        return await this.handlePost(url.pathname, body, auth, res);
      } catch (error) {
        if (error instanceof ActionError) return this.json(res, error.status, { error: error.message });
        throw error;
      }
    }
    res.writeHead(405, { ...SECURITY_HEADERS, allow: 'GET, HEAD, POST' });
    res.end();
  }

  private async handleGet(url: URL, auth: Extract<AuthResult, { ok: true }>, res: ServerResponse): Promise<void> {
    switch (url.pathname) {
      case '/api/health':
        return this.json(res, 200, { ok: true });
      case '/api/inventory': {
        const { inv } = await this.inventory(url.searchParams.get('fresh') === '1');
        return this.json(res, 200, { ...inv, viewer: { via: auth.via, user: auth.user }, refreshSeconds: this.cfg.refreshSeconds });
      }
      case '/api/logs': {
        const id = url.searchParams.get('id') ?? '';
        const { inv, snap } = await this.inventory();
        const service = inv.services.find((s) => s.id === id);
        if (!service) return this.json(res, 404, { error: 'Unknown service.' });
        const job = snap.jobs.find((j) => `${j.domain === 'gui' ? 'agent' : 'daemon'}:${j.label}` === id);
        const logs = await readLogs(this.run, this.cfg, service, job, Number(url.searchParams.get('lines') ?? 200));
        return this.json(res, 200, { id, logs });
      }
      case '/api/activity':
        return this.json(res, 200, { entries: this.activity.list() });
      case '/api/settings':
        await this.inventory();
        return this.json(res, 200, this.settingsView());
      default:
        return this.json(res, 404, { error: 'Unknown endpoint.' });
    }
  }

  private settingsView() {
    const cf = this.cfg.access.cloudflare;
    return {
      listen: this.cfg.listen,
      cloudflareHosts: this.cfg.cloudflareHosts,
      access: { cloudflare: { enabled: cf.enabled, teamDomain: cf.teamDomain, aud: cf.aud, allowedEmails: cf.allowedEmails } },
      refreshSeconds: this.cfg.refreshSeconds,
      hostnames: this.cfg.hostnames,
      tailnetName: [...this.tailnetNames][0] ?? null,
      cloudflareAccountId: this.cfg.cloudflare.accountId || null,
      detected: this.detectPublic(this.cfg.cloudflareHosts[0]),
    };
  }

  // What Minder can see about its own public hostname: whether a tunnel routes it
  // here, which Access application guards it, and that application's team and AUD.
  private detectPublic(host: string | undefined) {
    const inv = this.snapshot?.inv;
    if (!host || !inv) return null;
    const route = inv.routes.find((r) => r.hostname === host);
    const port = this.cfg.listen.port;
    const toMinder = Boolean(route && new RegExp(`(127\\.0\\.0\\.1|localhost):${port}(/|$)`).test(route.origin));
    return {
      host,
      routed: toMinder,
      tunnel: route?.tunnel ?? null,
      routeOrigin: route?.origin ?? null,
      behindAccess: route?.check?.behindAccess ?? null,
      teamDomain: route?.check?.accessHost ?? null,
      app: route?.access?.app ?? null,
      appId: route?.access?.appId ?? null,
      aud: route?.access?.aud ?? null,
      who: route?.access?.who ?? null,
      tokenReady: inv.access.configured && !inv.access.error,
    };
  }

  private async record(
    serviceId: string,
    action: string,
    steps: Step[],
    auth: Extract<AuthResult, { ok: true }>,
  ): Promise<ActivityEntry> {
    const result = await runSteps(this.run, steps);
    const entry: ActivityEntry = {
      at: new Date().toISOString(),
      service: serviceId,
      action,
      via: auth.via,
      user: auth.user,
      ok: result.ok,
      steps: result.steps,
    };
    await this.activity.add(entry);
    this.log(`${action} ${serviceId} via ${auth.via}: ${result.ok ? 'ok' : 'failed'}`);
    return entry;
  }

  private async handlePost(path: string, body: Record<string, unknown>, auth: Extract<AuthResult, { ok: true }>, res: ServerResponse) {
    if (path === '/api/action') {
      const id = String(body.id ?? '');
      const action = String(body.action ?? '') as ActionName;
      if (!ACTIONS.includes(action)) throw new ActionError('Unknown action.');
      const { inv, snap } = await this.inventory(true);
      const service = inv.services.find((s) => s.id === id);
      if (!service) throw new ActionError('Unknown service. It may have gone away.', 404);
      const job = snap.jobs.find((j) => j.domain === 'gui' && `agent:${j.label}` === id);
      const steps = planAction(action, { uid: this.uid, cfg: this.cfg, job, service });

      // Restarting Minder kills this process, so answer first and act after.
      // The log entry is written first because the restart ends this process.
      if (job && job.label === this.cfg.selfLabel) {
        await this.activity.add({
          at: new Date().toISOString(),
          service: id,
          action,
          via: auth.via,
          user: auth.user,
          ok: true,
          steps: steps.map((st) => ({ command: formatCommand(st.argv), code: 0, output: '' })),
        });
        this.json(res, 202, { ok: true, restarting: true });
        setTimeout(() => void runSteps(this.run, steps), 300);
        return;
      }
      const entry = await this.record(id, action, steps, auth);
      this.snapshot = undefined;
      return this.json(res, entry.ok ? 200 : 500, { ok: entry.ok, entry, error: entry.ok ? undefined : lastOutput(entry) });
    }

    if (path === '/api/serve') {
      const steps = planServeAdd(this.cfg, Number(body.httpsPort), Number(body.targetPort));
      const entry = await this.record(`serve:${Number(body.httpsPort)}`, 'add', steps, auth);
      this.snapshot = undefined;
      return this.json(res, entry.ok ? 200 : 500, { ok: entry.ok, entry, error: entry.ok ? undefined : lastOutput(entry) });
    }

    if (path === '/api/access/email') {
      const host = String(body.host ?? '').toLowerCase();
      const email = String(body.email ?? '').trim().toLowerCase();
      const add = body.action === 'add';
      if (body.action !== 'add' && body.action !== 'remove') throw new ActionError('Unknown action.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ActionError('Enter a full email address.');
      const { inv } = await this.inventory(true);
      const route = inv.routes.find((r) => r.hostname === host);
      const access = route?.access;
      if (!access?.appId) throw new ActionError(`No Access application covers ${host}.`, 404);
      // Edit the allow policy that already lists people by email, else the first allow policy.
      const allow = access.policies.filter((p) => p.decision === 'allow');
      const policy = allow.find((p) => p.include.some((r) => r.includes('@') && !r.startsWith('anyone @'))) ?? allow[0];
      if (!policy) throw new ActionError('This Access application has no allow policy to add people to.');
      if (!add && auth.via === 'cloudflare' && auth.user === email) {
        throw new ActionError('You are signed in through Cloudflare as this email, so removing it would lock you out. Do it from the tailnet or on the Mac.', 409);
      }
      const result = await this.cloudflare.changeEmail({ appId: access.appId, policyId: policy.id, reusable: policy.reusable, email, add });
      const entry: ActivityEntry = {
        at: new Date().toISOString(),
        service: `access:${access.app}`,
        action: add ? 'grant' : 'revoke',
        via: auth.via,
        user: auth.user,
        ok: result.ok,
        steps: [
          {
            command: `Cloudflare API: ${add ? 'add' : 'remove'} ${email} ${add ? 'to' : 'from'} Access policy "${policy.name}"${policy.sharedWith.length ? ` (also used by ${policy.sharedWith.join(', ')})` : ''}`,
            code: result.ok ? 0 : 1,
            output: result.ok ? '' : result.message,
          },
        ],
      };
      await this.activity.add(entry);
      this.snapshot = undefined;
      if (!result.ok) return this.json(res, 400, { ok: false, error: result.message });
      return this.json(res, 200, { ok: true, policy: policy.name, sharedWith: policy.sharedWith });
    }

    if (path === '/api/settings') {
      const next = mergeConfig({ ...structuredClone(this.cfg), ...pickSettings(body, this.cfg) });
      next.bin = this.cfg.bin;
      const cf = next.access.cloudflare;
      if (cf.enabled && (!cf.teamDomain || !cf.aud)) {
        throw new ActionError('To turn on Cloudflare Access, fill in both the team domain and the AUD tag.');
      }
      if (cf.enabled && !next.cloudflareHosts.length) {
        throw new ActionError('Add the public hostname Minder answers on before turning on Cloudflare Access.');
      }
      if (auth.via === 'cloudflare' && (!cf.enabled || !next.cloudflareHosts.length)) {
        throw new ActionError('You are connected through Cloudflare, so this change would lock you out. Make it from the tailnet or on the mini.', 409);
      }
      await saveConfig(next, this.configFile);
      this.cfg = next;
      this.snapshot = undefined;
      this.log(`settings changed via ${auth.via}`);
      return this.json(res, 200, this.settingsView());
    }

    throw new ActionError('Unknown endpoint.', 404);
  }

  private async serveStatic(pathname: string, res: ServerResponse, headOnly: boolean): Promise<void> {
    const name = pathname === '/' ? 'index.html' : pathname.slice(1);
    if (!/^[\w.-]+$/.test(name) || !(extname(name) in STATIC_TYPES)) {
      res.writeHead(404, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found\n');
      return;
    }
    try {
      const body = await readFile(join(this.webDir, name));
      res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': STATIC_TYPES[extname(name)], 'cache-control': 'no-cache' });
      res.end(headOnly ? undefined : body);
    } catch {
      res.writeHead(404, { ...SECURITY_HEADERS, 'content-type': 'text/plain; charset=utf-8' });
      res.end('Not found\n');
    }
  }
}

function lastOutput(entry: ActivityEntry): string {
  const failed = entry.steps.find((s) => s.code !== 0) ?? entry.steps[entry.steps.length - 1];
  return failed ? failed.output || `${failed.command} exited with code ${failed.code}` : 'The action failed.';
}

function pickSettings(body: Record<string, unknown>, current: Config): Partial<Config> {
  const out: Partial<Config> = {};
  const access = body.access as { cloudflare?: Record<string, unknown> } | undefined;
  if (access?.cloudflare && typeof access.cloudflare === 'object') {
    const cf = access.cloudflare;
    out.access = {
      cloudflare: {
        enabled: cf.enabled === true,
        teamDomain: typeof cf.teamDomain === 'string' ? normalizeTeamDomain(cf.teamDomain) : current.access.cloudflare.teamDomain,
        aud: typeof cf.aud === 'string' ? cf.aud.trim() : current.access.cloudflare.aud,
        allowedEmails: Array.isArray(cf.allowedEmails)
          ? cf.allowedEmails.filter((e): e is string => typeof e === 'string')
          : current.access.cloudflare.allowedEmails,
      },
    };
  }
  if (Array.isArray(body.cloudflareHosts)) {
    out.cloudflareHosts = body.cloudflareHosts
      .filter((h): h is string => typeof h === 'string')
      .map((h) => h.trim().toLowerCase())
      .filter((h) => /^[a-z0-9.-]+$/.test(h));
  }
  if (Array.isArray(body.hostnames)) {
    out.hostnames = body.hostnames
      .filter((h): h is string => typeof h === 'string')
      .map((h) => h.trim().toLowerCase())
      .filter((h) => /^[a-z0-9.-]+$/.test(h));
  }
  if (body.refreshSeconds !== undefined) out.refreshSeconds = Number(body.refreshSeconds);
  return out;
}
