import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { TtlCache } from './cache.ts';

// Reads Cloudflare Access applications, their policies and recent sign-ins with
// a read-only API token, so Minder can say who is allowed through each hostname.
// The token stays on the server; nothing here is sent to the browser.

export type AccessRule = string;

export type AccessPolicy = {
  id: string;
  // A reusable policy can be attached to several applications.
  reusable: boolean;
  sharedWith: string[];
  name: string;
  decision: string; // allow, deny, bypass, non_identity
  include: AccessRule[];
  require: AccessRule[];
  exclude: AccessRule[];
};

export type AccessApp = {
  id: string;
  name: string;
  aud?: string;
  domains: string[];
  sessionDuration?: string;
  policies: AccessPolicy[];
};

export type SignIn = {
  at: string;
  email: string;
  domain: string;
  allowed: boolean;
  action: string;
  country?: string;
  ip?: string;
};

export type AccessSnapshot = {
  configured: boolean;
  tokenFile: string;
  tokenFileLoose?: boolean;
  error?: string;
  apps: AccessApp[];
  signIns: SignIn[];
  signInsError?: string;
  checkedAt?: string;
};

export type FetchFn = (
  url: string,
  init: { headers: Record<string, string>; signal?: AbortSignal; method?: string; body?: string },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}>;

const API = 'https://api.cloudflare.com/client/v4';

export function defaultTokenFile(): string {
  return join(homedir(), '.config/minder/cloudflare-token');
}

type Raw = Record<string, unknown>;

function obj(v: unknown): Raw {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Raw) : {};
}

// Turns one Access rule object into a short phrase a person can read.
export function describeRule(rule: unknown, groups: Map<string, string>): AccessRule {
  const r = obj(rule);
  const [kind] = Object.keys(r);
  const v = obj(r[kind]);
  switch (kind) {
    case 'email':
      return String(v.email ?? 'an email address');
    case 'email_domain':
      return `anyone @${String(v.domain ?? '?')}`;
    case 'everyone':
      return 'everyone';
    case 'group': {
      const id = String(v.id ?? '');
      return `group ${groups.get(id) ?? id}`;
    }
    case 'email_list':
      return `email list ${String(v.id ?? '')}`;
    case 'ip':
      return `IP ${String(v.ip ?? '?')}`;
    case 'ip_list':
      return `IP list ${String(v.id ?? '')}`;
    case 'geo':
      return `country ${String(v.country_code ?? '?')}`;
    case 'any_valid_service_token':
      return 'any service token';
    case 'service_token':
      return 'a service token';
    case 'certificate':
      return 'a client certificate';
    case 'common_name':
      return `certificate ${String(v.common_name ?? '')}`;
    case 'login_method':
      return 'a specific login method';
    case 'github-organization':
      return `GitHub org ${String(v.name ?? '?')}${v.team ? ` / ${String(v.team)}` : ''}`;
    case 'gsuite':
      return `Google Workspace ${String(v.email ?? '')}`;
    case 'okta':
      return `Okta ${String(v.name ?? '')}`;
    case 'azureAD':
      return `Entra ID group ${String(v.id ?? '')}`;
    case 'device_posture':
      return 'a device posture check';
    case 'auth_method':
      return `auth method ${String(v.auth_method ?? '')}`;
    default:
      return kind ? kind.replace(/_/g, ' ') : 'unknown rule';
  }
}

export function mapPolicy(p: unknown, groups: Map<string, string>, reusable: Map<string, Raw>): AccessPolicy {
  let raw = obj(p);
  // An application can list a reusable policy by reference only.
  if (!Array.isArray(raw.include) && typeof raw.id === 'string' && reusable.has(raw.id)) raw = { ...raw, ...reusable.get(raw.id) };
  const rules = (key: string) => (Array.isArray(raw[key]) ? (raw[key] as unknown[]).map((r) => describeRule(r, groups)) : []);
  const id = String(raw.id ?? '');
  return {
    id,
    reusable: raw.reusable === true || reusable.has(id),
    sharedWith: [],
    name: String(raw.name ?? 'Unnamed policy'),
    decision: String(raw.decision ?? 'allow'),
    include: rules('include'),
    require: rules('require'),
    exclude: rules('exclude'),
  };
}

export function appDomains(app: Raw): string[] {
  const out = new Set<string>();
  if (typeof app.domain === 'string' && app.domain) out.add(app.domain);
  if (Array.isArray(app.self_hosted_domains)) for (const d of app.self_hosted_domains) if (typeof d === 'string') out.add(d);
  if (Array.isArray(app.destinations)) {
    for (const d of app.destinations) {
      const dest = obj(d);
      if (dest.type === 'public' && typeof dest.uri === 'string') out.add(dest.uri);
    }
  }
  return [...out].map((d) => d.toLowerCase());
}

// Finds the Access application covering a hostname. An exact domain wins over a
// wildcard, and a path-scoped domain (host/path) still covers its host.
export function appFor(hostname: string, apps: AccessApp[]): AccessApp | undefined {
  const host = hostname.toLowerCase().split('/')[0];
  const hostOf = (d: string) => d.split('/')[0];
  const exact = apps.find((a) => a.domains.some((d) => hostOf(d) === host));
  if (exact) return exact;
  return apps.find((a) =>
    a.domains.some((d) => {
      const h = hostOf(d);
      return h.startsWith('*.') && host.endsWith(h.slice(1)) && host !== h.slice(2);
    }),
  );
}

// A one-line answer to "who can open this", for the Addresses list.
export function whoCanOpen(app: AccessApp): string {
  const allow = app.policies.filter((p) => p.decision === 'allow' || p.decision === 'non_identity');
  const bypass = app.policies.find((p) => p.decision === 'bypass' && p.include.includes('everyone'));
  if (bypass) return 'Everyone (bypass policy)';
  const people = [...new Set(allow.flatMap((p) => p.include))];
  if (!people.length) return 'Nobody: no allow policy';
  if (people.includes('everyone')) return 'Everyone who signs in';
  return people.length <= 2 ? people.join(', ') : `${people.slice(0, 2).join(', ')} +${people.length - 2}`;
}

export class CloudflareAccess {
  private fetchFn: FetchFn;
  private tokenFile: string;
  private accountId?: string;
  private cache = new TtlCache<AccessSnapshot>(5 * 60 * 1000);
  private account?: string;

  constructor(opts: { tokenFile?: string; accountId?: string; fetchFn?: FetchFn } = {}) {
    this.tokenFile = opts.tokenFile ?? defaultTokenFile();
    this.accountId = opts.accountId;
    this.fetchFn = opts.fetchFn ?? ((url, init) => fetch(url, init));
  }

  private async token(): Promise<{ token?: string; loose?: boolean }> {
    try {
      const [text, info] = await Promise.all([readFile(this.tokenFile, 'utf8'), stat(this.tokenFile)]);
      const token = text.trim();
      return { token: token || undefined, loose: (info.mode & 0o077) !== 0 };
    } catch {
      return {};
    }
  }

  private async get(token: string, path: string): Promise<{ ok: true; result: unknown } | { ok: false; status: number; message: string }> {
    return this.call(token, 'GET', path);
  }

  private async call(token: string, method: string, path: string, body?: unknown): Promise<{ ok: true; result: unknown } | { ok: false; status: number; message: string }> {
    const res = await this.fetchFn(`${API}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(10_000),
    });
    let reply: Raw = {};
    try {
      reply = obj(await res.json());
    } catch {
      reply = {};
    }
    if (!res.ok || reply.success === false) {
      const errors = Array.isArray(reply.errors) ? reply.errors.map((e) => String(obj(e).message ?? '')).filter(Boolean) : [];
      return { ok: false, status: res.status, message: errors[0] || `Cloudflare answered ${res.status}` };
    }
    return { ok: true, result: reply.result };
  }

  async snapshot(force = false): Promise<AccessSnapshot> {
    return this.cache.get('access', () => this.load(), force);
  }

  private async load(): Promise<AccessSnapshot> {
    const base: AccessSnapshot = { configured: false, tokenFile: this.tokenFile, apps: [], signIns: [] };
    const { token, loose } = await this.token();
    if (!token) return base;
    const snap: AccessSnapshot = { ...base, configured: true, tokenFileLoose: loose, checkedAt: new Date().toISOString() };
    try {
      let account = this.accountId;
      if (!account) {
        const accounts = await this.get(token, '/accounts?per_page=5');
        if (!accounts.ok) return { ...snap, error: `Could not list accounts: ${accounts.message}` };
        const list = Array.isArray(accounts.result) ? accounts.result : [];
        if (!list.length) {
          return { ...snap, error: 'The token cannot list accounts. Set cloudflare.accountId in ~/.config/minder/config.json to your account ID.' };
        }
        account = String(obj(list[0]).id);
      }
      const [apps, policies, groups] = await Promise.all([
        this.get(token, `/accounts/${account}/access/apps?per_page=200`),
        this.get(token, `/accounts/${account}/access/policies?per_page=200`),
        this.get(token, `/accounts/${account}/access/groups?per_page=200`),
      ]);
      if (!apps.ok) {
        return {
          ...snap,
          error: apps.status === 403 || /auth/i.test(apps.message) ? 'The token cannot read Access applications. Give it "Access: Apps and Policies Read".' : apps.message,
        };
      }
      const groupNames = new Map<string, string>();
      if (groups.ok && Array.isArray(groups.result)) {
        for (const g of groups.result) groupNames.set(String(obj(g).id), String(obj(g).name ?? ''));
      }
      const reusable = new Map<string, Raw>();
      if (policies.ok && Array.isArray(policies.result)) for (const p of policies.result) reusable.set(String(obj(p).id), obj(p));
      this.account = account;
      snap.apps = (Array.isArray(apps.result) ? apps.result : []).map((a) => {
        const app = obj(a);
        return {
          id: String(app.id ?? ''),
          name: String(app.name ?? ''),
          aud: typeof app.aud === 'string' ? app.aud : undefined,
          domains: appDomains(app),
          sessionDuration: typeof app.session_duration === 'string' ? app.session_duration : undefined,
          policies: (Array.isArray(app.policies) ? app.policies : []).map((p) => mapPolicy(p, groupNames, reusable)),
        };
      });

      // Note which applications share each reusable policy, so editing one can say so.
      for (const app of snap.apps) {
        for (const policy of app.policies) {
          policy.sharedWith = snap.apps.filter((other) => other.id !== app.id && other.policies.some((p) => p.id === policy.id)).map((other) => other.name);
        }
      }

      const logs = await this.get(token, `/accounts/${account}/access/logs/access_requests?limit=100&direction=desc`);
      if (logs.ok && Array.isArray(logs.result)) {
        snap.signIns = logs.result.map((l) => {
          const e = obj(l);
          return {
            at: String(e.created_at ?? ''),
            email: String(e.user_email ?? ''),
            domain: String(e.app_domain ?? '').toLowerCase(),
            allowed: e.allowed === true,
            action: String(e.action ?? ''),
            country: typeof e.country === 'string' ? e.country : undefined,
            ip: typeof e.ip_address === 'string' ? e.ip_address : undefined,
          };
        });
      } else if (!logs.ok) {
        snap.signInsError = logs.status === 403 || /auth/i.test(logs.message) ? 'Add "Access: Audit Logs Read" to the token to see sign-ins.' : logs.message;
      }
      return snap;
    } catch (error) {
      return { ...snap, error: `Could not reach the Cloudflare API: ${(error as Error).message}` };
    }
  }

  // Adds or removes one email in an Access policy. Reads the policy fresh first,
  // changes only its include list, and writes it back.
  async changeEmail(opts: { appId: string; policyId: string; reusable: boolean; email: string; add: boolean }): Promise<{ ok: true } | { ok: false; message: string }> {
    const { token } = await this.token();
    if (!token) return { ok: false, message: 'Minder has no Cloudflare token.' };
    const account = this.accountId ?? this.account;
    if (!account) return { ok: false, message: 'Minder does not know the Cloudflare account yet. Refresh and try again.' };
    const path = opts.reusable
      ? `/accounts/${account}/access/policies/${opts.policyId}`
      : `/accounts/${account}/access/apps/${opts.appId}/policies/${opts.policyId}`;
    const current = await this.get(token, path);
    if (!current.ok) return { ok: false, message: current.message };
    const policy = { ...obj(current.result) };
    const include = Array.isArray(policy.include) ? [...(policy.include as unknown[])] : [];
    const email = opts.email.trim().toLowerCase();
    const isThis = (rule: unknown) => String(obj(obj(rule).email).email ?? '').toLowerCase() === email;
    let next: unknown[];
    if (opts.add) {
      if (include.some(isThis)) return { ok: false, message: `${email} is already on the list.` };
      next = [...include, { email: { email } }];
    } else {
      next = include.filter((rule) => !isThis(rule));
      if (next.length === include.length) return { ok: false, message: `${email} is not on the list.` };
      if (!next.length) return { ok: false, message: 'That would leave nobody able to sign in. Add someone else first.' };
    }
    for (const key of ['id', 'uid', 'created_at', 'updated_at', 'app_count', 'reusable', 'precedence_in_app']) delete policy[key];
    policy.include = next;
    const saved = await this.call(token, 'PUT', path, policy);
    if (!saved.ok) {
      return {
        ok: false,
        message: saved.status === 403 || /auth/i.test(saved.message)
          ? 'The Cloudflare token can only read. Give it "Access: Apps and Policies" Edit to change who can sign in.'
          : saved.message,
      };
    }
    this.cache.clear();
    return { ok: true };
  }

  private async accountAndToken(): Promise<{ token: string; account: string } | { error: string }> {
    const { token } = await this.token();
    if (!token) return { error: 'Minder has no Cloudflare token.' };
    if (!this.accountId && !this.account) await this.snapshot(true);
    const account = this.accountId ?? this.account;
    if (!account) return { error: 'Minder does not know the Cloudflare account.' };
    return { token, account };
  }

  // Creates a reusable allow policy for a list of emails.
  async createPolicy(name: string, emails: string[]): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
    const ctx = await this.accountAndToken();
    if ('error' in ctx) return { ok: false, message: ctx.error };
    const res = await this.call(ctx.token, 'POST', `/accounts/${ctx.account}/access/policies`, {
      name,
      decision: 'allow',
      include: emails.map((email) => ({ email: { email } })),
      exclude: [],
      require: [],
    });
    if (!res.ok) return { ok: false, message: res.message };
    this.cache.clear();
    return { ok: true, id: String(obj(res.result).id) };
  }

  // Puts a hostname behind Cloudflare Access with an existing reusable policy.
  async createApp(name: string, host: string, policyId: string): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
    const ctx = await this.accountAndToken();
    if ('error' in ctx) return { ok: false, message: ctx.error };
    const res = await this.call(ctx.token, 'POST', `/accounts/${ctx.account}/access/apps`, {
      name,
      domain: host,
      type: 'self_hosted',
      session_duration: '24h',
      policies: [{ id: policyId, precedence: 1 }],
    });
    if (!res.ok) {
      return {
        ok: false,
        message: res.status === 403 || /auth/i.test(res.message) ? 'The Cloudflare token cannot create Access applications. It needs "Access: Apps and Policies" Edit.' : res.message,
      };
    }
    this.cache.clear();
    return { ok: true, id: String(obj(res.result).id) };
  }

  async deleteApp(id: string): Promise<{ ok: boolean; message?: string }> {
    const ctx = await this.accountAndToken();
    if ('error' in ctx) return { ok: false, message: ctx.error };
    const res = await this.call(ctx.token, 'DELETE', `/accounts/${ctx.account}/access/apps/${id}`);
    this.cache.clear();
    return res.ok ? { ok: true } : { ok: false, message: res.message };
  }

  async deletePolicy(id: string): Promise<{ ok: boolean; message?: string }> {
    const ctx = await this.accountAndToken();
    if ('error' in ctx) return { ok: false, message: ctx.error };
    const res = await this.call(ctx.token, 'DELETE', `/accounts/${ctx.account}/access/policies/${id}`);
    this.cache.clear();
    return res.ok ? { ok: true } : { ok: false, message: res.message };
  }
}
