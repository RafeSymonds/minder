import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { TtlCache } from './cache.ts';

// Reads Cloudflare Access applications, their policies and recent sign-ins with
// a read-only API token, so Minder can say who is allowed through each hostname.
// The token stays on the server; nothing here is sent to the browser.

export type AccessRule = string;

export type AccessPolicy = {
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

export type FetchFn = (url: string, init: { headers: Record<string, string>; signal?: AbortSignal }) => Promise<{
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
  return {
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
    const res = await this.fetchFn(`${API}${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/json' },
      signal: AbortSignal.timeout(10_000),
    });
    let body: Raw = {};
    try {
      body = obj(await res.json());
    } catch {
      body = {};
    }
    if (!res.ok || body.success === false) {
      const errors = Array.isArray(body.errors) ? body.errors.map((e) => String(obj(e).message ?? '')).filter(Boolean) : [];
      return { ok: false, status: res.status, message: errors[0] || `Cloudflare answered ${res.status}` };
    }
    return { ok: true, result: body.result };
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
}
