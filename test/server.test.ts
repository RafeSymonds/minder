import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { request, type Server } from 'node:http';
import { ActivityLog } from '../src/actions.ts';
import { mergeConfig } from '../src/config.ts';
import type { Runner } from '../src/exec.ts';
import { App } from '../src/server.ts';
import { CloudflareAccess } from '../src/cloudflare.ts';

// A fake machine: no services, so the server can be exercised without touching
// launchd or Docker.
const calls: string[][] = [];
const fakeRun: Runner = async (cmd, args) => {
  calls.push([cmd, ...args]);
  if (cmd.endsWith('tailscale') && args[0] === 'status') {
    return { code: 0, stdout: JSON.stringify({ BackendState: 'Running', Self: { HostName: 'mini', DNSName: 'mini.tail.ts.net.', TailscaleIPs: ['100.1.1.1'] }, Peer: {} }), stderr: '', timedOut: false };
  }
  if (cmd.endsWith('tailscale') && args[0] === 'serve' && args[1] === 'status') return { code: 0, stdout: '{}', stderr: '', timedOut: false };
  if (cmd.endsWith('docker')) return { code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon', timedOut: false };
  if (cmd.endsWith('cloudflared')) return { code: 0, stdout: '[]', stderr: '', timedOut: false };
  if (cmd.endsWith('brew')) return { code: 0, stdout: '[]', stderr: '', timedOut: false };
  if (cmd.endsWith('tmux')) return { code: 1, stdout: '', stderr: 'no server', timedOut: false };
  return { code: 0, stdout: '', stderr: '', timedOut: false };
};

let server: Server;
let base: string;

before(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'minder-web-'));
  await writeFile(join(dir, 'index.html'), '<!doctype html><title>Minder</title>');
  const cfg = mergeConfig({ launchd: { systemInclude: [], userExclude: ['*'] } });
  const app = new App({
    cfg,
    run: fakeRun,
    webDir: dir,
    configFile: join(dir, 'config.json'),
    activity: new ActivityLog(join(dir, 'activity.jsonl')),
    log: () => {},
    cloudflare: new CloudflareAccess({ tokenFile: join(dir, 'no-token') }),
  });
  await app.warm();
  server = app.server();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => server.close());

// fetch() drops a custom Host header, so host-sensitive checks use node:http.
function rawGet(path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(`${base}${path}`, { headers }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

test('serves the page with security headers', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'self'/);
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
});

test('refuses path traversal and unknown files', async () => {
  assert.equal((await fetch(`${base}/..%2Fpackage.json`)).status, 404);
  assert.equal((await fetch(`${base}/secret.json`)).status, 404);
});

test('inventory reports collector problems instead of failing', async () => {
  const res = await fetch(`${base}/api/inventory`);
  assert.equal(res.status, 200);
  const body = (await res.json()) as { issues: { title: string }[]; machine: { dockerAvailable: boolean }; viewer: { via: string } };
  assert.equal(body.machine.dockerAvailable, false);
  assert.ok(body.issues.some((i) => i.title === 'Could not read docker'));
  assert.equal(body.viewer.via, 'local');
});

test('the tailnet name is learned from tailscale status', async () => {
  assert.equal(await rawGet('/api/health', { host: 'mini.tail.ts.net:8790' }), 200);
  assert.equal(await rawGet('/api/health', { host: 'evil.example' }), 421);
});

test('POST without the Minder header is refused', async () => {
  const res = await fetch(`${base}/api/action`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'x', action: 'restart' }),
  });
  assert.equal(res.status, 403);
});

test('unknown services and actions are rejected cleanly', async () => {
  const headers = { 'content-type': 'application/json', 'x-minder-request': '1' };
  const unknown = await fetch(`${base}/api/action`, { method: 'POST', headers, body: JSON.stringify({ id: 'agent:nope', action: 'restart' }) });
  assert.equal(unknown.status, 404);
  const badAction = await fetch(`${base}/api/action`, { method: 'POST', headers, body: JSON.stringify({ id: 'agent:nope', action: 'rm -rf' }) });
  assert.equal(badAction.status, 400);
  const notJson = await fetch(`${base}/api/action`, { method: 'POST', headers, body: '[1,2]' });
  assert.equal(notJson.status, 400);
});

test('settings validate Cloudflare Access before saving', async () => {
  const headers = { 'content-type': 'application/json', 'x-minder-request': '1' };
  const incomplete = await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ access: { cloudflare: { enabled: true, teamDomain: '', aud: '' } } }),
  });
  assert.equal(incomplete.status, 400);
  const ok = await fetch(`${base}/api/settings`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      cloudflareHosts: ['minder.example.com'],
      access: { cloudflare: { enabled: true, teamDomain: 'https://team.cloudflareaccess.com/', aud: 'abc' } },
      refreshSeconds: 15,
    }),
  });
  assert.equal(ok.status, 200);
  const body = (await ok.json()) as { access: { cloudflare: { teamDomain: string } }; refreshSeconds: number };
  assert.equal(body.access.cloudflare.teamDomain, 'team.cloudflareaccess.com');
  assert.equal(body.refreshSeconds, 15);
  // Now the public hostname needs a token.
  assert.equal(await rawGet('/api/health', { host: 'minder.example.com' }), 401);
  assert.equal(await rawGet('/api/health', { host: '127.0.0.1', 'cf-ray': 'x' }), 421);
});

test('adding a tailscale serve entry runs the exact command', async () => {
  calls.length = 0;
  const res = await fetch(`${base}/api/serve`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-minder-request': '1' },
    body: JSON.stringify({ httpsPort: 8790, targetPort: 8790 }),
  });
  assert.equal(res.status, 200);
  assert.ok(calls.some((c) => c.join(' ') === '/opt/homebrew/bin/tailscale serve --bg --https=8790 http://127.0.0.1:8790'));
});
