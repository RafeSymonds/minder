import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { AccessVerifier } from '../src/access.ts';
import { authorize, checkMutation } from '../src/auth.ts';
import { mergeConfig } from '../src/config.ts';
import { HIDDEN, looksLikeSecretValue, redactArgs, redactText } from '../src/redact.ts';

const TEAM = 'team.cloudflareaccess.com';
const AUD = 'aud-tag-123';
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };

function makeToken(payload: Record<string, unknown>, kid = 'k1'): string {
  const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid })).toString('base64url');
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const s = sign('RSA-SHA256', Buffer.from(`${h}.${p}`), privateKey).toString('base64url');
  return `${h}.${p}.${s}`;
}

const nowMs = Date.UTC(2026, 11, 13, 12, 0, 0);
const nowSec = nowMs / 1000;
const verifier = () => new AccessVerifier(async () => ({ keys: [jwk] }), () => nowMs);
const goodPayload = { iss: `https://${TEAM}`, aud: [AUD], exp: nowSec + 600, email: 'Rafe@Example.com', sub: 'u1' };

const cfg = mergeConfig({
  cloudflareHosts: ['minder.example.com'],
  access: { cloudflare: { enabled: true, teamDomain: TEAM, aud: AUD, allowedEmails: [] } },
});
const tailnet = new Set(['mini.tail.ts.net']);

test('Access JWT: valid token passes and lowercases the email', async () => {
  const id = await verifier().verify(makeToken(goodPayload), TEAM, AUD);
  assert.equal(id.email, 'rafe@example.com');
});

test('Access JWT: wrong audience, issuer, expiry, signature and key are refused', async () => {
  const v = verifier();
  await assert.rejects(v.verify(makeToken({ ...goodPayload, aud: ['other'] }), TEAM, AUD), /another application/);
  await assert.rejects(v.verify(makeToken({ ...goodPayload, iss: 'https://evil.cloudflareaccess.com' }), TEAM, AUD), /issuer/);
  await assert.rejects(v.verify(makeToken({ ...goodPayload, exp: nowSec - 3600 }), TEAM, AUD), /expired/);
  const token = makeToken(goodPayload);
  const tampered = `${token.split('.')[0]}.${Buffer.from(JSON.stringify({ ...goodPayload, email: 'x@y.z' })).toString('base64url')}.${token.split('.')[2]}`;
  await assert.rejects(v.verify(tampered, TEAM, AUD), /signature/);
  await assert.rejects(v.verify(makeToken(goodPayload, 'unknown'), TEAM, AUD), /unknown key/);
  await assert.rejects(v.verify('not-a-jwt', TEAM, AUD), /Malformed/);
});

test('authorize: loopback and tailnet hosts pass, unknown hosts are refused', async () => {
  assert.deepEqual(await authorize({ host: '127.0.0.1:8790' }, cfg, tailnet, verifier()), { ok: true, via: 'local' });
  const ts = await authorize({ host: 'mini.tail.ts.net:8790', 'tailscale-user-login': 'me@x' }, cfg, tailnet, verifier());
  assert.deepEqual(ts, { ok: true, via: 'tailnet', user: 'me@x' });
  const rebinding = await authorize({ host: 'attacker.example:8790' }, cfg, tailnet, verifier());
  assert.equal(rebinding.ok, false);
  assert.equal(!rebinding.ok && rebinding.status, 421);
});

test('authorize: anything that came through Cloudflare needs a valid Access token', async () => {
  const noToken = await authorize({ host: 'minder.example.com' }, cfg, tailnet, verifier());
  assert.equal(noToken.ok, false);
  // Cf-Ray proves the request crossed Cloudflare even if Host claims localhost.
  const spoofed = await authorize({ host: '127.0.0.1', 'cf-ray': 'abc' }, cfg, tailnet, verifier());
  assert.equal(spoofed.ok, false);
  const ok = await authorize(
    { host: 'minder.example.com', 'cf-ray': 'abc', 'cf-access-jwt-assertion': makeToken(goodPayload) },
    cfg,
    tailnet,
    verifier(),
  );
  assert.deepEqual(ok, { ok: true, via: 'cloudflare', user: 'rafe@example.com' });
  const viaCookie = await authorize(
    { host: 'minder.example.com', cookie: `a=b; CF_Authorization=${makeToken(goodPayload)}` },
    cfg,
    tailnet,
    verifier(),
  );
  assert.equal(viaCookie.ok, true);
});

test('authorize: allowlist and disabled Access', async () => {
  const strict = mergeConfig({ ...cfg, access: { cloudflare: { ...cfg.access.cloudflare, allowedEmails: ['someone@else.com'] } } });
  const res = await authorize(
    { host: 'minder.example.com', 'cf-access-jwt-assertion': makeToken(goodPayload) },
    strict,
    tailnet,
    verifier(),
  );
  assert.equal(res.ok, false);
  const off = mergeConfig({ ...cfg, access: { cloudflare: { ...cfg.access.cloudflare, enabled: false } } });
  const offRes = await authorize({ host: 'minder.example.com', 'cf-ray': '1' }, off, tailnet, verifier());
  assert.equal(!offRes.ok && offRes.status, 403);
});

test('mutations need the custom header, JSON, and a same-origin Origin', () => {
  const base = { host: '127.0.0.1:8790', 'content-type': 'application/json', 'x-minder-request': '1' };
  assert.equal(checkMutation(base), null);
  assert.equal(checkMutation({ ...base, origin: 'http://127.0.0.1:8790' }), null);
  assert.match(checkMutation({ ...base, origin: 'https://evil.example' })!, /Cross-site/);
  assert.match(checkMutation({ ...base, 'x-minder-request': undefined })!, /X-Minder-Request/);
  assert.match(checkMutation({ ...base, 'content-type': 'text/plain' })!, /JSON/);
});

test('redaction hides secrets but keeps paths, UUIDs and ordinary words', () => {
  assert.deepEqual(redactArgs(['--token', 'abc123XYZsecretvalue', '--token-file', '/Users/r/.claude/token']), [
    '--token',
    HIDDEN,
    '--token-file',
    '/Users/r/.claude/token',
  ]);
  assert.deepEqual(redactArgs(['--api-key=sk_live_123']), [`--api-key=${HIDDEN}`]);
  assert.deepEqual(redactArgs(['run', '5e8ce13d-a3f2-4217-a135-d9b0b3a35ba5']), ['run', '5e8ce13d-a3f2-4217-a135-d9b0b3a35ba5']);
  assert.equal(looksLikeSecretValue('aB3dE5gH7jK9mN1pQ3sT5vX7zA9cE1gI3kM5'), true);
  assert.equal(looksLikeSecretValue('/Users/rafe/games/rocket-league/rocket-league'), false);
  const text = redactText('TUNNEL_TOKEN=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N password: hunter2 postgres://app:pw123@db:5432/x Authorization: Bearer abcdefghijkl');
  assert.ok(!text.includes('hunter2'));
  assert.ok(!text.includes('pw123'));
  assert.ok(!text.includes('abcdefghijkl'));
  assert.ok(!text.includes('dozjgNryP4J3jVmNHl0w5N'));
  assert.equal(redactText('Starting metrics server on [::]:20241/metrics'), 'Starting metrics server on [::]:20241/metrics');
});
