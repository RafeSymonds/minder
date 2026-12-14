import { TtlCache } from './cache.ts';

export type PublicCheck = {
  status: number | null;
  behindAccess: boolean;
  // Host of the Access login page the hostname redirects to, such as team.cloudflareaccess.com.
  accessHost?: string;
  ok: boolean;
  summary: string;
  checkedAt: string;
};

const cache = new TtlCache<PublicCheck>(2 * 60 * 1000);

// Cloudflare answers 530 when the tunnel has no healthy connector (error 1033)
// and 502 when the connector cannot reach the origin.
export function classify(status: number | null, location: string | null): PublicCheck {
  const checkedAt = new Date().toISOString();
  if (status === null) return { status, behindAccess: false, ok: false, summary: 'No response', checkedAt };
  const behindAccess = Boolean(location && /cloudflareaccess\.com/.test(location));
  if (behindAccess) {
    let accessHost: string | undefined;
    try {
      accessHost = new URL(location!).host;
    } catch {
      accessHost = undefined;
    }
    return { status, behindAccess, accessHost, ok: true, summary: 'Behind Cloudflare Access', checkedAt };
  }
  if (status === 530) return { status, behindAccess, ok: false, summary: 'Tunnel has no connector (530)', checkedAt };
  if (status === 502 || status === 503 || status === 504) {
    return { status, behindAccess, ok: false, summary: `Origin unreachable (${status})`, checkedAt };
  }
  if (status === 404) return { status, behindAccess, ok: false, summary: 'Not found (404)', checkedAt };
  if (status >= 500) return { status, behindAccess, ok: false, summary: `Server error (${status})`, checkedAt };
  return { status, behindAccess, ok: true, summary: `Answering (${status})`, checkedAt };
}

export async function checkHostname(hostname: string, force = false): Promise<PublicCheck> {
  return cache.get(
    hostname,
    async () => {
      try {
        const res = await fetch(`https://${hostname}/`, {
          method: 'GET',
          redirect: 'manual',
          signal: AbortSignal.timeout(6000),
          headers: { 'user-agent': 'Minder health check' },
        });
        await res.body?.cancel();
        return classify(res.status, res.headers.get('location'));
      } catch {
        return classify(null, null);
      }
    },
    force,
  );
}
