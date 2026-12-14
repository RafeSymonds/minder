import { createPublicKey, verify as cryptoVerify, type JsonWebKey } from 'node:crypto';

// Verifies the JWT that Cloudflare Access adds to every request it lets through
// (Cf-Access-Jwt-Assertion). Checking it at the origin means a request that
// reaches Minder through the tunnel without passing Access is still refused.

export type AccessIdentity = { email?: string; sub?: string };

type Jwk = JsonWebKey & { kid?: string };

type FetchJson = (url: string) => Promise<unknown>;

const LEEWAY_SECONDS = 60;
const KEY_TTL_MS = 60 * 60 * 1000;
const MIN_REFETCH_MS = 30 * 1000;

function b64urlJson(part: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

export class AccessVerifier {
  private fetchJson: FetchJson;
  private now: () => number;
  private keys = new Map<string, { keys: Jwk[]; fetchedAt: number }>();

  constructor(fetchJson?: FetchJson, now?: () => number) {
    this.fetchJson =
      fetchJson ??
      (async (url) => {
        const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
        if (!res.ok) throw new Error(`Fetching Access keys failed with HTTP ${res.status}`);
        return res.json();
      });
    this.now = now ?? (() => Date.now());
  }

  private async keysFor(teamDomain: string, kid: string): Promise<Jwk[]> {
    const cached = this.keys.get(teamDomain);
    const age = cached ? this.now() - cached.fetchedAt : Infinity;
    const hasKid = cached?.keys.some((k) => k.kid === kid);
    if (cached && age < KEY_TTL_MS && (hasKid || age < MIN_REFETCH_MS)) return cached.keys;
    const body = (await this.fetchJson(`https://${teamDomain}/cdn-cgi/access/certs`)) as { keys?: Jwk[] };
    const keys = Array.isArray(body?.keys) ? body.keys : [];
    this.keys.set(teamDomain, { keys, fetchedAt: this.now() });
    return keys;
  }

  async verify(token: string, teamDomain: string, aud: string): Promise<AccessIdentity> {
    if (!teamDomain || !aud) throw new Error('Cloudflare Access is on, but the team domain or AUD tag is missing');
    const parts = token.split('.');
    if (parts.length !== 3) throw new Error('Malformed Access token');
    let header: Record<string, unknown>;
    let payload: Record<string, unknown>;
    try {
      header = b64urlJson(parts[0]);
      payload = b64urlJson(parts[1]);
    } catch {
      throw new Error('Malformed Access token');
    }
    if (header.alg !== 'RS256') throw new Error('Unexpected Access token algorithm');
    const kid = typeof header.kid === 'string' ? header.kid : '';
    const keys = await this.keysFor(teamDomain, kid);
    const jwk = keys.find((k) => k.kid === kid);
    if (!jwk) throw new Error('Access token signed with an unknown key');

    const key = createPublicKey({ key: jwk, format: 'jwk' });
    const ok = cryptoVerify(
      'RSA-SHA256',
      Buffer.from(`${parts[0]}.${parts[1]}`),
      key,
      Buffer.from(parts[2], 'base64url'),
    );
    if (!ok) throw new Error('Access token signature is invalid');

    const nowSec = Math.floor(this.now() / 1000);
    if (payload.iss !== `https://${teamDomain}`) throw new Error('Access token issuer does not match the team domain');
    const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!audiences.includes(aud)) throw new Error('Access token was issued for another application');
    if (typeof payload.exp !== 'number' || payload.exp + LEEWAY_SECONDS < nowSec) throw new Error('Access token expired');
    if (typeof payload.nbf === 'number' && payload.nbf - LEEWAY_SECONDS > nowSec) throw new Error('Access token not valid yet');

    return {
      email: typeof payload.email === 'string' ? payload.email.toLowerCase() : undefined,
      sub: typeof payload.sub === 'string' ? payload.sub : undefined,
    };
  }
}
