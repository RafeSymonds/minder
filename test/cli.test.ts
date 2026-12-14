import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addRule, hasRule, removeRule } from '../src/ingress.ts';
import { parseArgs, parseSchedule, plistFor } from '../src/cli.ts';

const yaml = `tunnel: abc
protocol: http2

ingress:
  # Minder itself.
  - hostname: minder.example.com
    service: http://127.0.0.1:8790
  # Everything else goes to Traefik.
  - hostname: "*.example.com"
    service: http://localhost:8081
  - service: http_status:404

logfile: /tmp/x.log
`;

test('a new route goes before the wildcard and its comment, and comes out cleanly', () => {
  const added = addRule(yaml, 'demo.example.com', 'http://127.0.0.1:9000', 'demo');
  const lines = added.split('\n');
  const at = lines.indexOf('  - hostname: demo.example.com');
  assert.ok(at > lines.indexOf('    service: http://127.0.0.1:8790'));
  assert.ok(at < lines.indexOf('  # Everything else goes to Traefik.'));
  assert.equal(lines[at + 1], '    service: http://127.0.0.1:9000');
  assert.ok(hasRule(added, 'demo.example.com'));
  assert.throws(() => addRule(added, 'demo.example.com', 'http://127.0.0.1:1', 'again'), /already routes/);
  assert.equal(removeRule(added, 'demo.example.com'), yaml);
  assert.equal(removeRule(yaml, 'nothing.example.com'), yaml);
});

test('without a wildcard the route goes before the catch-all', () => {
  const plain = 'ingress:\n  - hostname: a.example.com\n    service: http://localhost:1\n  - service: http_status:404\n';
  assert.equal(
    addRule(plain, 'b.example.com', 'http://127.0.0.1:2', 'b'),
    'ingress:\n  - hostname: a.example.com\n    service: http://localhost:1\n  # Added by Minder: b\n  - hostname: b.example.com\n    service: http://127.0.0.1:2\n  - service: http_status:404\n',
  );
});

test('argument parsing', () => {
  const a = parseArgs(['add', 'my-api', '--run', 'node server.js', '--port', '9000', '--tailnet', '--env', 'A=1', '--env=B=2']);
  assert.deepEqual(a._, ['add', 'my-api']);
  assert.equal(a.flags.get('run')?.[0], 'node server.js');
  assert.equal(a.flags.get('port')?.[0], '9000');
  assert.equal(a.flags.get('tailnet')?.[0], 'true');
  assert.deepEqual(a.flags.get('env'), ['A=1', 'B=2']);
});

test('schedules', () => {
  assert.deepEqual(parseSchedule('every 5m'), { interval: 300 });
  assert.deepEqual(parseSchedule('daily 04:30'), { hour: 4, minute: 30 });
  assert.deepEqual(parseSchedule('hourly :15'), { minute: 15 });
  assert.throws(() => parseSchedule('sometimes'), /Cannot read schedule/);
});

test('plist escapes the command and keeps services alive unless scheduled', () => {
  const p = plistFor({ label: 'com.rafe.x', run: 'python3 a.py --q "a&b" <in', dir: '/tmp', log: '/tmp/x.log', env: { PORT: '9000' } });
  assert.ok(p.includes('<string>exec python3 a.py --q "a&amp;b" &lt;in</string>'));
  assert.ok(p.includes('<key>KeepAlive</key>'));
  assert.ok(p.includes('<key>PORT</key>'));
  const s = plistFor({ label: 'com.rafe.x', run: 'true', dir: '/tmp', log: '/tmp/x.log', env: {}, schedule: { interval: 300 } });
  assert.ok(s.includes('<key>StartInterval</key>') && !s.includes('KeepAlive'));
});
