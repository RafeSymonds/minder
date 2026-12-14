import type { AccessVerifier } from './access.ts';
import type { Config } from './config.ts';

export type Via = 'local' | 'tailnet' | 'cloudflare';

export type AuthResult =
  | { ok: true; via: Via; user?: string }
  | { ok: false; status: number; reason: string };

export type Headers = Record<string, string | string[] | undefined>;

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export function header(headers: Headers, name: string): string | undefined {
  const value = headers[name.toLowerCase()];
  return Array.isArray(value) ? value[0] : value;
}

export function hostnameOf(hostHeader: string | undefined): string {
  if (!hostHeader) return '';
  const host = hostHeader.trim().toLowerCase();
  if (host.startsWith('[')) return host.slice(0, host.indexOf(']') + 1);
  return host.replace(/:\d+$/, '');
}

function cookie(headers: Headers, name: string): string | undefined {
  const raw = header(headers, 'cookie');
  if (!raw) return undefined;
  for (const part of raw.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return v.join('=');
  }
  return undefined;
}

// Decides who may use Minder. Minder only listens on loopback, so every request
// comes from a local process, `tailscale serve`, or cloudflared. Requests that
// passed through Cloudflare carry Cf-Ray, which the edge always adds, so they
// must present a valid Access token whatever Host header they claim.
export async function authorize(
  headers: Headers,
  cfg: Config,
  tailnetNames: Set<string>,
  verifier: AccessVerifier,
): Promise<AuthResult> {
  const host = hostnameOf(header(headers, 'host'));
  const viaCloudflare =
    Boolean(header(headers, 'cf-ray') || header(headers, 'cf-connecting-ip')) || cfg.cloudflareHosts.includes(host);

  if (viaCloudflare) {
    const access = cfg.access.cloudflare;
    if (!access.enabled) {
      return { ok: false, status: 403, reason: 'Requests through Cloudflare are turned off in Minder settings.' };
    }
    if (!cfg.cloudflareHosts.includes(host)) {
      return { ok: false, status: 421, reason: `Minder does not answer for ${host || 'this host'}.` };
    }
    const token = header(headers, 'cf-access-jwt-assertion') || cookie(headers, 'CF_Authorization');
    if (!token) return { ok: false, status: 401, reason: 'Missing Cloudflare Access token.' };
    try {
      const identity = await verifier.verify(token, access.teamDomain, access.aud);
      if (access.allowedEmails.length && !(identity.email && access.allowedEmails.includes(identity.email))) {
        return { ok: false, status: 403, reason: `${identity.email ?? 'This identity'} is not on Minder's allowlist.` };
      }
      return { ok: true, via: 'cloudflare', user: identity.email };
    } catch (error) {
      return { ok: false, status: 401, reason: (error as Error).message };
    }
  }

  if (tailnetNames.has(host)) {
    return { ok: true, via: 'tailnet', user: header(headers, 'tailscale-user-login') };
  }
  if (LOCAL_HOSTS.has(host)) return { ok: true, via: 'local' };

  // Anything else is a request for a name Minder does not serve, such as a DNS
  // rebinding attempt from a web page.
  return { ok: false, status: 421, reason: `Minder does not answer for ${host || 'requests without a Host header'}.` };
}

// Changes must come from Minder's own page. A cross-site form cannot set a
// custom header without a CORS preflight, which Minder never approves.
export function checkMutation(headers: Headers): string | null {
  if (header(headers, 'x-minder-request') !== '1') return 'Missing X-Minder-Request header.';
  const type = header(headers, 'content-type') ?? '';
  if (!type.startsWith('application/json')) return 'Requests must be JSON.';
  const origin = header(headers, 'origin');
  if (origin) {
    let originHost = '';
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      return 'Bad Origin header.';
    }
    if (originHost !== (header(headers, 'host') ?? '').toLowerCase()) return 'Cross-site request refused.';
  }
  return null;
}
