import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLaunchctlPrint, parsePrintDisabled, scheduleOf, scriptArg } from '../src/collectors/launchd.ts';
import { classifyAddress, etimeSeconds, parseNetstat, parsePs } from '../src/collectors/system.ts';
import { parseServe, parseStatus } from '../src/collectors/tailscale.ts';
import { parseConnectorArgs, parseIngress } from '../src/collectors/cloudflared.ts';
import { mapInspect } from '../src/collectors/docker.ts';
import { classify } from '../src/probe.ts';

test('launchctl print: running job', () => {
  const text = [
    'gui/502/com.rafe.rl-telemetry = {',
    '\tactive count = 1',
    '\tstate = running',
    '\tenvironment = {',
    '\t\tSECRET_TOKEN => abc',
    '\t}',
    '\truns = 1',
    '\tpid = 2928',
    '\tlast exit code = (never exited)',
    '}',
  ].join('\n');
  assert.deepEqual(parseLaunchctlPrint(text), {
    state: 'running',
    runs: 1,
    pid: 2928,
    lastExitCode: null,
    lastExitText: 'never exited',
  });
});

test('launchctl print: crash looping job keeps the exit text', () => {
  const p = parseLaunchctlPrint('\tstate = spawn scheduled\n\truns = 90947\n\tlast exit code = 78: EX_CONFIG\n');
  assert.equal(p.state, 'spawn scheduled');
  assert.equal(p.lastExitCode, 78);
  assert.equal(p.lastExitText, 'EX_CONFIG');
  assert.equal(p.pid, undefined);
});

test('print-disabled overrides', () => {
  const map = parsePrintDisabled('disabled services = {\n\t\t"com.a" => disabled\n\t\t"com.b" => enabled\n\t}');
  assert.equal(map.get('com.a'), true);
  assert.equal(map.get('com.b'), false);
});

test('schedules and script arguments', () => {
  assert.deepEqual(scheduleOf({ StartInterval: 300 }), { type: 'interval', seconds: 300 });
  assert.deepEqual(scheduleOf({ StartCalendarInterval: { Hour: 4, Minute: 30 } }), {
    type: 'calendar',
    entries: [{ Hour: 4, Minute: 30 }],
  });
  assert.equal(scheduleOf({}), undefined);
  assert.equal(scriptArg('/bin/bash', ['/bin/bash', '/Users/x/fame.sh']), '/Users/x/fame.sh');
  assert.equal(scriptArg('/bin/zsh', ['/bin/zsh', '-lc', 'exec python3 server.py']), undefined);
  assert.equal(scriptArg('/opt/homebrew/bin/cloudflared', ['/opt/homebrew/bin/cloudflared', 'tunnel']), undefined);
});

test('netstat: listeners, process names with spaces, exposure', () => {
  const text = [
    'tcp4       0      0  127.0.0.1.8030         *.*                    LISTEN                 0            0  131072  131072 com.docker.backe:17238  00100 00000006 000000000077b960 00000000 00000800      1      0 000000',
    'tcp4       0      0  127.0.0.1.9400         *.*                    LISTEN                 0            0  131072  131072 Google Chrome:2256  00100 00000006 000000000077b960 00000000 00000800      1      0 000000',
    'tcp46      0      0  *.27036                *.*                    LISTEN                 0            0  131072  131072 steam_osx:2947  00100 00000006 000000000077b960 00000000 00000800      1      0 000000',
    'tcp4       0      0  100.100.1.2.8643     *.*                    LISTEN                 0            0  131072  131072 tailscaled:758  00180 00000006 000000000077b960 00000000 00000800      1      0 000000',
    'tcp6       0      0  fd7a:115c:a1e0::.8643  *.*                    LISTEN                 0            0  131072  131072 tailscaled:758  00180 00000006 000000000077b960 00000000 00000800      1      0 000000',
    'tcp4       0      0  192.168.1.4.5000       *.*                    LISTEN                 0            0  131072  131072 thing:12  00180 00000006 000000000077b960 00000000 00000800      1      0 000000',
    'tcp4       0      0  127.0.0.1.50000        127.0.0.1.50001        ESTABLISHED            0            0  131072  131072 x:1  00180 00000006 000000000077b960 00000000 00000800      1      0 000000',
  ].join('\n');
  const rows = parseNetstat(text, ['100.100.1.2']);
  assert.equal(rows.length, 6);
  const chrome = rows.find((r) => r.port === 9400)!;
  assert.equal(chrome.process, 'Google Chrome');
  assert.equal(chrome.pid, 2256);
  assert.equal(rows.find((r) => r.port === 27036)!.exposure, 'all');
  assert.deepEqual(rows.filter((r) => r.port === 8643).map((r) => r.exposure), ['tailnet', 'tailnet']);
  assert.equal(rows.find((r) => r.port === 5000)!.exposure, 'lan');
  assert.equal(classifyAddress('::1', []), 'loopback');
});

test('ps output and elapsed times', () => {
  const procs = parsePs('  754     1 root     10-13:42:01 /usr/sbin/sshd -D -f /etc/ssh/sshd_config_local\n 2928 1 rafe 05:02 python3 web/server.py\n');
  assert.equal(procs.length, 2);
  assert.equal(procs[0].command, '/usr/sbin/sshd -D -f /etc/ssh/sshd_config_local');
  assert.equal(etimeSeconds('10-13:42:01'), 10 * 86400 + 13 * 3600 + 42 * 60 + 1);
  assert.equal(etimeSeconds('05:02'), 302);
});

test('tailscale serve and status', () => {
  const serve = parseServe({
    TCP: { '8643': { HTTPS: true } },
    Web: { 'mini.tail.ts.net:8643': { Handlers: { '/': { Proxy: 'http://127.0.0.1:8643' } } } },
    AllowFunnel: { 'mini.tail.ts.net:8643': true },
  });
  assert.deepEqual(serve, [
    { httpsPort: 8643, host: 'mini.tail.ts.net', path: '/', proxy: 'http://127.0.0.1:8643', text: undefined, funnel: true, targetPort: 8643 },
  ]);
  const status = parseStatus({
    BackendState: 'Running',
    Self: { HostName: 'mini', DNSName: 'mini.tail.ts.net.', TailscaleIPs: ['100.1.2.3'], Online: true },
    Peer: { a: { HostName: 'phone', OS: 'iOS', Online: false, LastSeen: '0001-01-01T00:00:00Z' } },
  });
  assert.equal(status.self?.dnsName, 'mini.tail.ts.net');
  assert.equal(status.peers[0].lastSeen, undefined);
});

test('cloudflared ingress and arguments', () => {
  assert.deepEqual(
    parseIngress({ config: { ingress: [{ hostname: 'a.example.com', service: 'http://localhost:1' }, { service: 'http_status:404' }] } }),
    [
      { hostname: 'a.example.com', service: 'http://localhost:1' },
      { hostname: '', service: 'http_status:404' },
    ],
  );
  assert.deepEqual(parseConnectorArgs('/opt/homebrew/bin/cloudflared tunnel --config /x/lobs-lab.yml run lobs-lab'), {
    configPath: '/x/lobs-lab.yml',
    tunnelName: 'lobs-lab',
  });
  assert.deepEqual(parseConnectorArgs('cloudflared tunnel --no-autoupdate run'), {});
});

test('docker inspect mapping drops env and dedupes v4/v6 bindings', () => {
  const [c] = mapInspect([
    {
      Id: 'abcdef0123456789',
      Name: '/screeps-server-portal-1',
      Config: {
        Image: 'node:22-alpine',
        Labels: { 'com.docker.compose.project': 'screeps-server', 'com.docker.compose.service': 'portal' },
        Cmd: ['node', 'server.js', '--token', 'supersecretvalue'],
      },
      State: { Status: 'running', ExitCode: 0, StartedAt: '2026-12-07T00:00:00Z', FinishedAt: '0001-01-01T00:00:00Z' },
      HostConfig: { RestartPolicy: { Name: 'unless-stopped' } },
      NetworkSettings: {
        Ports: {
          '8080/tcp': [
            { HostIp: '0.0.0.0', HostPort: '55047' },
            { HostIp: '::', HostPort: '55047' },
          ],
          '9090/tcp': null,
        },
      },
    },
  ]);
  assert.equal(c.name, 'screeps-server-portal-1');
  assert.equal(c.ports.length, 1);
  assert.equal(c.finishedAt, undefined);
  assert.deepEqual(c.command, ['node', 'server.js', '--token', '‹hidden›']);
  assert.equal('Env' in c, false);
});

test('public check classification', () => {
  assert.equal(classify(302, 'https://team.cloudflareaccess.com/cdn-cgi/access/login/x').behindAccess, true);
  assert.equal(classify(530, null).ok, false);
  assert.equal(classify(502, null).summary, 'Origin unreachable (502)');
  assert.equal(classify(200, null).ok, true);
  assert.equal(classify(null, null).ok, false);
});
