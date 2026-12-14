import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ActionError, ActivityLog, planAction, planServeAdd } from '../src/actions.ts';
import { mergeConfig } from '../src/config.ts';
import type { LaunchdJob } from '../src/collectors/launchd.ts';
import type { Service } from '../src/inventory.ts';
import { containerVerdict, launchdVerdict } from '../src/status.ts';

const cfg = mergeConfig({});

function job(over: Partial<LaunchdJob> = {}): LaunchdJob {
  return {
    label: 'com.rafe.thing',
    domain: 'gui',
    plistPath: '/Users/rafe/Library/LaunchAgents/com.rafe.thing.plist',
    retired: false,
    args: [],
    runAtLoad: true,
    keepAlive: true,
    envNames: [],
    loaded: true,
    disabledOverride: false,
    programExists: true,
    ...over,
  };
}

function service(over: Partial<Service> = {}): Service {
  return {
    id: 'agent:com.rafe.thing',
    kind: 'agent',
    group: 'Agents',
    name: 'com.rafe.thing',
    state: 'running',
    severity: 0,
    status: 'Running',
    units: [],
    actions: ['restart', 'stop', 'disable', 'start', 'enable'],
    sudo: [],
    logs: true,
    facts: [],
    ...over,
  };
}

test('launchd verdicts', () => {
  assert.equal(launchdVerdict(job({ pid: 10 })).state, 'running');
  const loop = launchdVerdict(job({ lastExitCode: 78, lastExitText: 'EX_CONFIG', runs: 90947 }));
  assert.equal(loop.state, 'crashloop');
  assert.equal(loop.severity, 3);
  assert.match(loop.status, /configuration error/);
  const missing = launchdVerdict(job({ programExists: false, keepAlive: false, schedule: { type: 'interval', seconds: 3600 } }));
  assert.equal(missing.severity, 3);
  const cron = launchdVerdict(job({ keepAlive: false, runAtLoad: false, schedule: { type: 'calendar', entries: [{ Minute: 40 }] }, lastExitCode: 127 }));
  assert.equal(cron.state, 'failed');
  assert.match(cron.status, /command not found/);
  assert.equal(launchdVerdict(job({ retired: true, loaded: false })).state, 'retired');
  assert.equal(launchdVerdict(job({ disabledOverride: true, loaded: false })).state, 'disabled');
  assert.equal(launchdVerdict(job({ loaded: false })).severity, 2);
  assert.equal(launchdVerdict(job({ keepAlive: false, lastExitCode: 0 })).state, 'idle');
});

test('container verdicts', () => {
  const base = { id: 'x', name: 'x', image: 'i', health: undefined, exitCode: 0, restartPolicy: 'unless-stopped', restartCount: 0, autoRemove: false, ports: [], oneOff: false, networks: [], command: [] };
  assert.equal(containerVerdict({ ...base, state: 'running', health: 'unhealthy' }).severity, 2);
  assert.equal(containerVerdict({ ...base, state: 'restarting' }).state, 'crashloop');
  assert.equal(containerVerdict({ ...base, state: 'exited', exitCode: 1 }).severity, 3);
  assert.equal(containerVerdict({ ...base, state: 'exited', exitCode: 143 }).state, 'stopped');
  assert.equal(containerVerdict({ ...base, state: 'exited', exitCode: 0, restartPolicy: 'no' }).state, 'idle');
});

test('agent actions map to launchctl commands', () => {
  const uid = 502;
  assert.deepEqual(planAction('restart', { uid, cfg, job: job({ pid: 1 }), service: service() }), [
    { argv: ['/bin/launchctl', 'kickstart', '-k', 'gui/502/com.rafe.thing'] },
  ]);
  assert.deepEqual(planAction('start', { uid, cfg, job: job({ loaded: false }), service: service() }), [
    { argv: ['/bin/launchctl', 'bootstrap', 'gui/502', '/Users/rafe/Library/LaunchAgents/com.rafe.thing.plist'] },
    { argv: ['/bin/launchctl', 'kickstart', 'gui/502/com.rafe.thing'], allowFail: true },
  ]);
  assert.deepEqual(planAction('stop', { uid, cfg, job: job(), service: service() }), [
    { argv: ['/bin/launchctl', 'bootout', 'gui/502/com.rafe.thing'] },
  ]);
  assert.equal(planAction('disable', { uid, cfg, job: job(), service: service() }).length, 2);
});

test('actions the service does not offer, and stopping Minder itself, are refused', () => {
  assert.throws(() => planAction('stop', { uid: 502, cfg, job: job(), service: service({ actions: ['restart'] }) }), ActionError);
  const self = job({ label: 'com.rafe.minder' });
  assert.throws(
    () => planAction('stop', { uid: 502, cfg, job: self, service: service({ id: 'agent:com.rafe.minder', actions: ['stop', 'restart'] }) }),
    /cannot stop or disable itself/,
  );
  assert.equal(planAction('restart', { uid: 502, cfg, job: self, service: service({ id: 'agent:com.rafe.minder', actions: ['restart'] }) }).length, 1);
});

test('container, compose and serve actions', () => {
  const c = service({ id: 'container:screeps-server-portal-1', kind: 'container', actions: ['restart'] });
  assert.deepEqual(planAction('restart', { uid: 502, cfg, service: c }), [
    { argv: ['/opt/homebrew/bin/docker', 'restart', 'screeps-server-portal-1'] },
  ]);
  const p = service({ id: 'compose:screeps-server', kind: 'compose', actions: ['stop'] });
  assert.deepEqual(planAction('stop', { uid: 502, cfg, service: p }), [
    { argv: ['/opt/homebrew/bin/docker', 'compose', '-p', 'screeps-server', 'stop'] },
  ]);
  const s = service({ id: 'serve:8643', kind: 'serve', actions: ['remove'] });
  assert.deepEqual(planAction('remove', { uid: 502, cfg, service: s }), [
    { argv: ['/opt/homebrew/bin/tailscale', 'serve', '--https=8643', 'off'] },
  ]);
  assert.deepEqual(planServeAdd(cfg, 8790, 8790), [
    { argv: ['/opt/homebrew/bin/tailscale', 'serve', '--bg', '--https=8790', 'http://127.0.0.1:8790'] },
  ]);
  assert.throws(() => planServeAdd(cfg, 0, 80), /1 to 65535/);
  assert.throws(() => planServeAdd(cfg, 443, Number.NaN), /1 to 65535/);
});

test('activity log persists entries newest first', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'minder-'));
  const log = new ActivityLog(join(dir, 'a.jsonl'), 2);
  for (const n of [1, 2, 3]) {
    await log.add({ at: String(n), service: 's', action: 'restart', via: 'local', ok: true, steps: [] });
  }
  assert.deepEqual(log.list().map((e) => e.at), ['3', '2']);
  const again = new ActivityLog(join(dir, 'a.jsonl'), 2);
  await again.load();
  assert.deepEqual(again.list().map((e) => e.at), ['3', '2']);
  assert.equal((await readFile(join(dir, 'a.jsonl'), 'utf8')).trim().split('\n').length, 3);
});
