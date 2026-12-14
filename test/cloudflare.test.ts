import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appFor, CloudflareAccess, describeRule, mapPolicy, whoCanOpen, type AccessApp } from '../src/cloudflare.ts';

const groups = new Map([['g1', 'Family']]);

test('rules read as plain phrases', () => {
  assert.equal(describeRule({ email: { email: 'me@example.com' } }, groups), 'me@example.com');
  assert.equal(describeRule({ email_domain: { domain: 'example.com' } }, groups), 'anyone @example.com');
  assert.equal(describeRule({ everyone: {} }, groups), 'everyone');
  assert.equal(describeRule({ group: { id: 'g1' } }, groups), 'group Family');
  assert.equal(describeRule({ ip: { ip: '1.2.3.0/24' } }, groups), 'IP 1.2.3.0/24');
  assert.equal(describeRule({ something_new: {} }, groups), 'something new');
});

test('reusable policies referenced by id get their rules', () => {
  const reusable = new Map([['p1', { id: 'p1', name: 'email', decision: 'allow', include: [{ email: { email: 'me@example.com' } }] }]]);
  const p = mapPolicy({ id: 'p1', precedence: 1 }, groups, reusable);
  assert.deepEqual(p, { id: 'p1', reusable: true, sharedWith: [], name: 'email', decision: 'allow', include: ['me@example.com'], require: [], exclude: [] });
});

const apps: AccessApp[] = [
  { id: 'a', name: 'screeps', domains: ['screeps.example.com'], policies: [{ name: 'email', decision: 'allow', include: ['me@example.com'], require: [], exclude: [] }] },
  { id: 'b', name: 'wild', domains: ['*.example.com'], policies: [{ name: 'all', decision: 'allow', include: ['everyone'], require: [], exclude: [] }] },
  { id: 'c', name: 'docs', domains: ['docs.example.org/admin'], policies: [{ name: 'open', decision: 'bypass', include: ['everyone'], require: [], exclude: [] }] },
];

test('hostnames map to the most specific Access application', () => {
  assert.equal(appFor('screeps.example.com', apps)?.name, 'screeps');
  assert.equal(appFor('other.example.com', apps)?.name, 'wild');
  assert.equal(appFor('example.com', apps), undefined);
  assert.equal(appFor('docs.example.org', apps)?.name, 'docs');
  assert.equal(appFor('nothing.test', apps), undefined);
});

test('who can open it', () => {
  assert.equal(whoCanOpen(apps[0]), 'me@example.com');
  assert.equal(whoCanOpen(apps[1]), 'Everyone who signs in');
  assert.equal(whoCanOpen(apps[2]), 'Everyone (bypass policy)');
  assert.equal(whoCanOpen({ ...apps[0], policies: [] }), 'Nobody: no allow policy');
});

test('the API client reads apps, keeps going without audit logs, and never needs a token in config', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'minder-cf-'));
  const tokenFile = join(dir, 'token');
  await writeFile(tokenFile, 'test-token\n');
  await chmod(tokenFile, 0o644);
  const seen: string[] = [];
  const fetchFn = async (url: string, init: { headers: Record<string, string> }) => {
    seen.push(url);
    assert.equal(init.headers.authorization, 'Bearer test-token');
    const ok = (result: unknown) => ({ ok: true, status: 200, json: async () => ({ success: true, result }) });
    if (url.includes('/access/apps')) {
      return ok([{ id: 'a', name: 'minder', domain: 'minder.example.com', session_duration: '24h', policies: [{ id: 'p1' }] }]);
    }
    if (url.includes('/access/policies')) return ok([{ id: 'p1', name: 'email', decision: 'allow', include: [{ email: { email: 'me@example.com' } }] }]);
    if (url.includes('/access/groups')) return ok([]);
    if (url.includes('/access/logs')) return { ok: false, status: 403, json: async () => ({ success: false, errors: [{ message: 'Authentication error' }] }) };
    throw new Error(`unexpected ${url}`);
  };
  const cf = new CloudflareAccess({ tokenFile, accountId: 'acc', fetchFn });
  const snap = await cf.snapshot();
  assert.equal(snap.configured, true);
  assert.equal(snap.tokenFileLoose, true);
  assert.equal(snap.error, undefined);
  assert.equal(snap.apps.length, 1);
  assert.deepEqual(snap.apps[0].policies[0].include, ['me@example.com']);
  assert.match(snap.signInsError ?? '', /Audit Logs Read/);
  assert.ok(seen.every((u) => u.startsWith('https://api.cloudflare.com/client/v4/accounts/acc/')));

  const missing = await new CloudflareAccess({ tokenFile: join(dir, 'nope'), fetchFn }).snapshot();
  assert.equal(missing.configured, false);
});

test('a token without Access permission explains what to add', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'minder-cf-'));
  const tokenFile = join(dir, 'token');
  await writeFile(tokenFile, 't', { mode: 0o600 });
  const fetchFn = async () => ({ ok: false, status: 403, json: async () => ({ success: false, errors: [{ message: 'Authentication error' }] }) });
  const snap = await new CloudflareAccess({ tokenFile, accountId: 'acc', fetchFn }).snapshot();
  assert.match(snap.error ?? '', /Apps and Policies Read/);
  assert.equal(snap.tokenFileLoose, false);
});

test('adding and removing an email rewrites only the include list', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'minder-cf-'));
  const tokenFile = join(dir, 'token');
  await writeFile(tokenFile, 't', { mode: 0o600 });
  let stored: Record<string, unknown> = {
    id: 'p1',
    name: 'email',
    decision: 'allow',
    reusable: true,
    created_at: 'x',
    include: [{ email: { email: 'a@example.com' } }],
    exclude: [],
    require: [],
  };
  const puts: Record<string, unknown>[] = [];
  const fetchFn = async (url: string, init: { method?: string; body?: string }) => {
    assert.ok(url.endsWith('/accounts/acc/access/policies/p1'));
    if (init.method === 'PUT') {
      const body = JSON.parse(init.body!);
      puts.push(body);
      stored = { ...stored, ...body };
    }
    return { ok: true, status: 200, json: async () => ({ success: true, result: stored }) };
  };
  const cf = new CloudflareAccess({ tokenFile, accountId: 'acc', fetchFn });
  assert.deepEqual(await cf.changeEmail({ appId: 'a', policyId: 'p1', reusable: true, email: 'B@Example.com', add: true }), { ok: true });
  assert.deepEqual(puts[0].include, [{ email: { email: 'a@example.com' } }, { email: { email: 'b@example.com' } }]);
  assert.equal('id' in puts[0], false);
  assert.equal('created_at' in puts[0], false);
  assert.match((await cf.changeEmail({ appId: 'a', policyId: 'p1', reusable: true, email: 'b@example.com', add: true }) as { message: string }).message, /already/);
  assert.deepEqual(await cf.changeEmail({ appId: 'a', policyId: 'p1', reusable: true, email: 'a@example.com', add: false }), { ok: true });
  assert.match((await cf.changeEmail({ appId: 'a', policyId: 'p1', reusable: true, email: 'b@example.com', add: false }) as { message: string }).message, /nobody/);
});
