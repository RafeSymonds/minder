// Minder's page. Plain modules, no build step. Every string from the machine is
// inserted as text, never as HTML.

const VIEWS = [
  { id: 'directory', title: 'Directory', icon: 'directory' },
  { id: 'addresses', title: 'Addresses', icon: 'addresses' },
  { id: 'ports', title: 'Ports', icon: 'ports' },
  { id: 'sessions', title: 'Sessions', icon: 'sessions' },
  { id: 'activity', title: 'Activity', icon: 'activity' },
  { id: 'settings', title: 'Settings', icon: 'settings' },
];

const GROUP_ORDER = ['Agents', 'System daemons', 'Containers', 'One-off containers', 'Tunnels', 'Tailscale serve', 'Claude sessions', 'Homebrew'];

const KIND_LABEL = {
  agent: 'Launch agent',
  daemon: 'System daemon',
  compose: 'Compose project',
  container: 'Container',
  tunnel: 'Cloudflare tunnel',
  serve: 'Tailscale serve',
  session: 'Session',
  brew: 'Homebrew service',
};

const ACTION_LABEL = { start: 'Start', stop: 'Stop', restart: 'Restart', enable: 'Enable', disable: 'Disable', remove: 'Remove' };
const ACTION_DONE = { start: 'Started', stop: 'Stopped', restart: 'Restarted', enable: 'Enabled', disable: 'Disabled', remove: 'Removed', add: 'Added', grant: 'Changed who can open', revoke: 'Changed who can open' };
const ACTION_ICON = { start: 'start', stop: 'stop', restart: 'restart', enable: 'power', disable: 'power', remove: 'remove' };
const DESTRUCTIVE = new Set(['stop', 'disable', 'remove']);
const EXPOSURE_LABEL = { loopback: 'This Mac', tailnet: 'Tailnet', all: 'Every network', lan: 'Local network' };

const state = {
  inv: null,
  signature: '',
  error: null,
  fetchedAt: 0,
  fetching: false,
  view: 'directory',
  selected: null,
  filter: '',
  tab: 'all',
  portsTab: 'all',
  panelTab: 'overview',
  logs: null,
  logLines: 200,
  activity: null,
  settings: null,
  settingsError: '',
  settingsSaving: false,
  confirm: null,
  busy: new Set(),
  serveError: '',
  // A form with unsaved edits is not redrawn by background refreshes.
  formDirty: false,
  advancedOpen: false,
  setupOpen: false,
};

const $ = (id) => document.getElementById(id);

// DOM helpers

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'on') for (const [ev, fn] of Object.entries(value)) el.addEventListener(ev, fn);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key in el && typeof value !== 'string') el[key] = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function icon(name) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', `#i-${name}`);
  svg.append(use);
  return svg;
}

function lampClass(stateName, severity) {
  if (severity >= 3) return stateName === 'crashloop' ? 'fault pulse' : 'fault';
  if (severity === 2) return 'warn';
  if (stateName === 'starting') return 'warn pulse';
  if (stateName === 'running') return 'on';
  return '';
}

// Remembers each lamp so a strip whose lamp changes colour can flash once.
const lampMemory = new Map();

function lamp(stateName, severity, label, key) {
  const cls = lampClass(stateName, severity);
  let changed = false;
  if (key) {
    const before = lampMemory.get(key);
    changed = before !== undefined && before !== cls;
    lampMemory.set(key, cls);
  }
  return h('span', { class: `lamp ${cls}${changed ? ' changed' : ''}`, role: 'img', 'aria-label': label ?? describeState(stateName, severity) });
}

function describeState(stateName, severity) {
  if (severity >= 3) return 'Broken';
  if (severity === 2) return 'Needs attention';
  return { running: 'Running', idle: 'Idle', scheduled: 'Scheduled', starting: 'Starting', stopped: 'Stopped', disabled: 'Disabled', retired: 'Retired' }[stateName] ?? 'Unknown';
}

function ago(iso) {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 86400) return `${Math.round(s / 3600)} h`;
  return `${Math.round(s / 86400)} d`;
}

function clock(iso) {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return sameDay ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

function portsText(units) {
  const ports = [...new Set(units.map((u) => u.port))].sort((a, b) => a - b);
  if (!ports.length) return null;
  const shown = ports.slice(0, 3).join(', ');
  return ports.length > 3 ? `${shown} +${ports.length - 3}` : shown;
}

// Data

async function api(path, body) {
  const opts = body
    ? { method: 'POST', headers: { 'content-type': 'application/json', 'x-minder-request': '1' }, body: JSON.stringify(body) }
    : { headers: { accept: 'application/json' } };
  const res = await fetch(path, opts);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok && !(data && 'ok' in data)) {
    throw new Error(data?.error || `Minder answered ${res.status}.`);
  }
  return data;
}

function signatureOf(inv) {
  return JSON.stringify(inv, (key, value) => (key === 'generatedAt' || key === 'checkedAt' ? undefined : value));
}

async function refresh(force = false) {
  if (state.fetching) return;
  state.fetching = true;
  $('refresh').classList.toggle('spinning', force);
  try {
    const inv = await api(`/api/inventory${force ? '?fresh=1' : ''}`);
    state.error = null;
    state.fetchedAt = Date.now();
    const sig = signatureOf(inv);
    state.inv = inv;
    if (sig !== state.signature) {
      state.signature = sig;
      if (state.formDirty && !force) {
        renderChrome();
      } else {
        render();
      }
    } else {
      renderChrome();
    }
  } catch (error) {
    state.error = error.message;
    render();
  } finally {
    state.fetching = false;
    $('refresh').classList.remove('spinning');
    tickFreshness();
  }
}

function findService(id) {
  return state.inv?.services.find((s) => s.id === id);
}

function findRoute(id) {
  return state.inv?.routes.find((r) => r.id === id);
}

// Routing

function parseHash() {
  const [, view = 'directory', ...rest] = location.hash.split('/');
  state.view = VIEWS.some((v) => v.id === view) ? view : 'directory';
  const id = rest.length ? decodeURIComponent(rest.join('/')) : null;
  if (id !== state.selected) {
    state.selected = id;
    state.panelTab = 'overview';
    state.logs = null;
    state.confirm = null;
  }
}

function go(view, id = null) {
  const hash = `#/${view}${id ? `/${encodeURIComponent(id)}` : ''}`;
  if (location.hash !== hash) location.hash = hash;
  else onRoute();
}

function select(id) {
  if (!id) return;
  const target = id.startsWith('route:') ? 'addresses' : state.view === 'addresses' || state.view === 'sessions' || state.view === 'ports' ? state.view : 'directory';
  go(target, id);
}

function closePanel() {
  go(state.view);
}

function onRoute() {
  parseHash();
  state.formDirty = false;
  closeMenu();
  if (state.view === 'activity') loadActivity();
  if (state.view === 'settings') loadSettings();
  render();
  if (state.selected && state.panelTab === 'logs') loadLogs();
}

// Actions

function confirmKey(id, action) {
  return `${id}|${action}`;
}

function actionButton(service, action, { compact = false, primary = false } = {}) {
  const key = confirmKey(service.id, action);
  const confirming = state.confirm?.key === key && state.confirm.until > Date.now();
  const busy = state.busy.has(key);
  const label = confirming ? `Confirm ${ACTION_LABEL[action].toLowerCase()}` : ACTION_LABEL[action];
  if (compact && !confirming) {
    return h(
      'button',
      {
        type: 'button',
        class: 'icon-button row-action',
        'aria-label': `${label} ${service.name}`,
        title: label,
        'aria-busy': busy ? 'true' : null,
        disabled: busy,
        dataset: { focusKey: `act:${key}` },
        on: { click: (event) => { event.stopPropagation(); runAction(service, action); } },
      },
      icon(ACTION_ICON[action]),
    );
  }
  return h(
    'button',
    {
      type: 'button',
      class: `btn${primary && !confirming ? ' primary' : ''}${confirming ? ' confirm' : ''}${!confirming && DESTRUCTIVE.has(action) && !compact ? ' danger' : ''}`,
      'aria-busy': busy ? 'true' : null,
      disabled: busy,
      dataset: { focusKey: `act:${key}` },
      on: {
        click: (event) => {
          event.stopPropagation();
          runAction(service, action);
        },
      },
    },
    icon(ACTION_ICON[action]),
    label,
  );
}

async function runAction(service, action) {
  const key = confirmKey(service.id, action);
  if (DESTRUCTIVE.has(action) && !(state.confirm?.key === key && state.confirm.until > Date.now())) {
    state.confirm = { key, until: Date.now() + 4000 };
    render();
    setTimeout(() => {
      if (state.confirm?.key === key && state.confirm.until <= Date.now()) {
        state.confirm = null;
        render();
      }
    }, 4100);
    return;
  }
  state.confirm = null;
  state.busy.add(key);
  render();
  try {
    const res = await api('/api/action', { id: service.id, action });
    if (res.restarting) {
      toast(true, `Restarting Minder. The page reconnects in a few seconds.`);
    } else if (res.ok) {
      toast(true, `${ACTION_DONE[action]} ${service.name}.`, res.entry.steps.map((s) => s.command).join('\n'));
    } else {
      toast(false, `${ACTION_LABEL[action]} failed for ${service.name}.`, res.error);
    }
  } catch (error) {
    toast(false, `${ACTION_LABEL[action]} failed for ${service.name}.`, error.message);
  } finally {
    state.busy.delete(key);
    await refresh(true);
    if (state.view === 'activity') loadActivity();
  }
}

function toast(ok, message, detail) {
  const el = h(
    'div',
    { class: `toast${ok ? '' : ' bad'}` },
    h('div', { class: 'row' }, h('span', { class: `lamp ${ok ? 'on' : 'fault'}`, 'aria-hidden': 'true' }), h('span', { text: message })),
    detail ? h('code', { text: detail }) : null,
  );
  $('toasts').append(el);
  setTimeout(() => el.remove(), ok ? 5000 : 12000);
}

// Strips

function strip(service, { showControls = true } = {}) {
  const selected = state.selected === service.id;
  const quiet = service.state === 'disabled' || service.state === 'retired';
  const since = service.state === 'running' && service.startedAt ? ago(service.startedAt) : '';
  const units = portsText(service.units);
  const open = () => select(service.id);
  const quick = service.actions.find((a) => a === 'restart') ?? service.actions.find((a) => a === 'start');
  const anyOpen = service.units.some((u) => u.exposure === 'all' || u.exposure === 'lan');
  return h(
    'div',
    {
      class: `strip sev-${service.severity}${quiet ? ' quiet' : ''}`,
      'aria-current': selected ? 'true' : null,
      on: { click: open },
    },
    lamp(service.state, service.severity, undefined, showControls ? service.id : undefined),
    h(
      'button',
      { type: 'button', class: 'who reset', dataset: { focusKey: `open:${service.id}` }, on: { click: (e) => { e.stopPropagation(); open(); } } },
      h('span', { class: 'name', text: service.name }),
      service.subtitle ? h('span', { class: 'sub', text: service.subtitle }) : null,
    ),
    h('span', { class: 'status' }, service.status, since ? h('span', { class: 'since', text: ` · ${since}` }) : null),
    h(
      'span',
      { class: `unit${units ? '' : ' none'}`, title: units ? `Listening on ${service.units.map((u) => `${u.address}:${u.port}`).join(', ')}` : null },
      units ? (anyOpen ? h('span', { class: 'exposure-all', text: units }) : units) : '—',
    ),
    showControls
      ? h(
          'span',
          { class: 'controls' },
          quick ? actionButton(service, quick, { compact: true }) : h('span', { class: 'slot' }),
          service.logs
            ? h(
                'button',
                {
                  type: 'button',
                  class: 'icon-button row-action',
                  'aria-label': `Logs for ${service.name}`,
                  title: 'Logs',
                  dataset: { focusKey: `logs:${service.id}` },
                  on: { click: (e) => { e.stopPropagation(); state.panelTab = 'logs'; select(service.id); loadLogs(); } },
                },
                icon('logs'),
              )
            : h('span', { class: 'slot' }),
        )
      : null,
  );
}

function board(items, { head = false } = {}) {
  const header = head
    ? h('div', { class: 'board-head', 'aria-hidden': 'true' }, h('span'), h('span', { text: 'Name' }), h('span', { text: 'State' }), h('span', { class: 'right', text: 'Port' }), h('span'))
    : null;
  return h('div', { class: 'board', role: 'list' }, header, items.map((el) => (el.setAttribute('role', 'listitem'), el)));
}

function matches(service) {
  const q = state.filter.trim().toLowerCase();
  if (!q) return true;
  const hay = [service.name, service.subtitle, service.status, service.group, service.kind, ...service.units.map((u) => String(u.port))]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return q.split(/\s+/).every((word) => hay.includes(word));
}

function inTab(service) {
  switch (state.tab) {
    case 'attention':
      return service.severity >= 2;
    case 'running':
      return service.state === 'running';
    case 'stopped':
      return ['stopped', 'disabled', 'retired', 'failed', 'crashloop'].includes(service.state);
    default:
      return true;
  }
}

// Views

function renderDirectory(inv) {
  const services = inv.services.filter(matches);
  const counts = {
    all: services.length,
    attention: inv.issues.filter((i) => i.severity >= 2).length,
    running: services.filter((s) => s.state === 'running').length,
    stopped: services.filter((s) => ['stopped', 'disabled', 'retired', 'failed', 'crashloop'].includes(s.state)).length,
  };
  const tabs = h(
    'div',
    { class: 'tabs', role: 'tablist', 'aria-label': 'Show' },
    [
      ['all', 'All'],
      ['attention', 'Needs attention'],
      ['running', 'Running'],
      ['stopped', 'Stopped'],
    ].map(([id, label]) =>
      h(
        'button',
        {
          type: 'button',
          class: 'tab',
          role: 'tab',
          'aria-selected': state.tab === id ? 'true' : 'false',
          dataset: { focusKey: `tab:${id}` },
          on: { click: () => { state.tab = id; render(); } },
        },
        label,
        h('span', { class: 'n', text: String(counts[id]) }),
      ),
    ),
  );

  const parts = [tabs];
  if (state.tab === 'attention') {
    parts.push(attentionGroup(inv));
    return parts;
  }
  if (state.tab === 'all' && !state.filter) parts.push(attentionGroup(inv));

  const visible = services.filter(inTab);
  if (!visible.length) {
    parts.push(h('p', { class: 'empty', text: state.filter ? `Nothing matches "${state.filter}".` : 'Nothing in this list right now.' }));
    return parts;
  }

  const byGroup = new Map();
  for (const s of visible) {
    if (!byGroup.has(s.group)) byGroup.set(s.group, []);
    byGroup.get(s.group).push(s);
  }
  const groups = [...byGroup.keys()].sort((a, b) => (GROUP_ORDER.indexOf(a) + 99) % 99 - (GROUP_ORDER.indexOf(b) + 99) % 99);
  for (const group of groups) {
    const items = byGroup.get(group);
    const section = h('section', { class: 'group', 'aria-labelledby': `g-${slug(group)}` });
    const visibleCount = group === 'Containers' ? items.filter((s) => s.kind === 'container').length : items.length;
    section.append(
      h('div', { class: 'group-head' }, h('h2', { id: `g-${slug(group)}`, text: group }), h('span', { class: 'tally', text: String(visibleCount) })),
    );
    if (group === 'Containers') section.append(...containerGroups(items, inv));
    else section.append(board(items.map((s) => strip(s)), { head: true }));
    parts.push(section);
  }
  return parts;
}

function slug(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

function containerGroups(items, inv) {
  const out = [];
  const projects = items.filter((s) => s.kind === 'compose');
  const projectIds = new Set(inv.services.filter((s) => s.kind === 'compose').map((s) => s.id));
  const loose = items.filter((s) => s.kind === 'container' && !(s.parent && projectIds.has(s.parent)));
  const seen = new Set();
  const order = [...projects, ...inv.services.filter((s) => s.kind === 'compose' && !projects.includes(s) && items.some((c) => c.parent === s.id))];
  for (const project of order) {
    if (seen.has(project.id)) continue;
    seen.add(project.id);
    const members = items.filter((s) => s.parent === project.id);
    if (!members.length && !projects.includes(project)) continue;
    out.push(
      h(
        'div',
        { class: 'subgroup' },
        h(
          'div',
          { class: 'subgroup-head' },
          lamp(project.state, project.severity),
          h('button', { type: 'button', class: 'link-button project', text: project.name, dataset: { focusKey: `open:${project.id}` }, on: { click: () => select(project.id) } }),
          h('span', { text: project.status }),
        ),
        members.length ? board(members.map((s) => strip(s)), { head: true }) : null,
      ),
    );
  }
  if (loose.length) {
    out.push(h('div', { class: 'subgroup' }, h('div', { class: 'subgroup-head' }, h('span', { class: 'project', text: 'Not in a compose project' })), board(loose.map((s) => strip(s)), { head: true })));
  }
  return out;
}

function attentionGroup(inv) {
  const issues = inv.issues.filter((i) => i.severity >= 2);
  const section = h('section', { class: 'group attention', 'aria-labelledby': 'g-attention' });
  section.append(
    h('div', { class: 'group-head' }, h('h2', { id: 'g-attention', text: 'Needs attention' }), h('span', { class: 'tally', text: String(issues.length) })),
  );
  if (!issues.length) {
    const n = inv.services.length;
    section.append(
      h('div', { class: 'all-clear' }, h('span', { class: 'lamp on', 'aria-hidden': 'true' }), h('span', {}, h('strong', { text: 'Nothing needs attention.' }), ` Minder checked ${n} services, ${inv.routes.length} addresses and ${inv.ports.length} open ports.`)),
    );
    return section;
  }
  // An issue opens its service, or the Ports view for a listener no service owns.
  const openIssue = (issue) => {
    if (issue.ref && (findService(issue.ref) || findRoute(issue.ref))) select(issue.ref);
    else if (issue.id.startsWith('issue:port:')) {
      state.portsTab = 'open';
      go('ports');
    }
  };
  const canOpen = (issue) => Boolean((issue.ref && (findService(issue.ref) || findRoute(issue.ref))) || issue.id.startsWith('issue:port:'));
  section.append(
    board(
      issues.map((issue) =>
        h(
          'div',
          { class: `strip sev-${issue.severity}`, on: { click: () => openIssue(issue) } },
          lamp(issue.severity >= 3 ? 'failed' : 'degraded', issue.severity, undefined, issue.id),
          h(
            'button',
            { type: 'button', class: 'who reset', disabled: !canOpen(issue), dataset: { focusKey: `issue:${issue.id}` }, on: { click: (e) => { e.stopPropagation(); openIssue(issue); } } },
            h('span', { class: 'name', text: issue.title }),
          ),
          h('span', { class: 'status', text: issue.detail }),
          canOpen(issue) ? h('span', { class: 'controls' }, h('button', { type: 'button', class: 'btn', text: 'Open', on: { click: (e) => { e.stopPropagation(); openIssue(issue); } } })) : null,
        ),
      ),
    ),
  );
  return section;
}

function hopElement(hop) {
  const lampEl =
    hop.ok === true
      ? null
      : h('span', { class: `lamp ${hop.ok === false ? 'fault' : ''}`, role: 'img', 'aria-label': hop.ok === false ? 'Broken' : 'Not checked' });
  const inner = [h('span', { class: 'hop-label', text: hop.label }), lampEl, h('span', { class: 'hop-value', text: hop.value, title: hop.value })];
  if (hop.ref && findService(hop.ref)) {
    return h('button', { type: 'button', class: `hop${hop.ok === false ? ' bad' : ''}`, dataset: { focusKey: `hop:${hop.ref}:${hop.label}` }, on: { click: () => go('directory', hop.ref) } }, inner);
  }
  return h('span', { class: `hop${hop.ok === false ? ' bad' : ''}` }, inner);
}

function routeRow(route, openId = route.id) {
  return h(
    'div',
    { class: `route sev-${route.severity}`, role: 'listitem', 'aria-current': state.selected === openId ? 'true' : null },
    lamp(route.severity >= 2 ? 'failed' : route.wildcard ? 'idle' : 'running', route.severity, undefined, openId),
    h(
      'button',
      { type: 'button', class: 'host reset', dataset: { focusKey: `open:${openId}` }, on: { click: () => go('addresses', openId) } },
      h('span', { class: 'name', text: route.hostname }),
      h('span', { class: 'sub', text: route.status }),
    ),
    h(
      'div',
      { class: 'hops' },
      route.hops.map((hop, i) => h('span', { class: 'hop-step' }, i ? h('span', { class: 'hop-arrow', 'aria-hidden': 'true' }, icon('arrow')) : null, hopElement(hop))),
    ),
  );
}

function routeHead(labels) {
  return h(
    'div',
    { class: 'route-head', 'aria-hidden': 'true' },
    h('span'),
    h('span', { text: 'Address' }),
    h('span', { class: 'hops' }, labels.map((l) => h('span', { text: l }))),
  );
}

function renderAddresses(inv) {
  const parts = [];
  const routes = inv.routes.filter((r) => !state.filter || r.hostname.includes(state.filter.toLowerCase()));
  parts.push(
    h(
      'section',
      { class: 'group' },
      h('div', { class: 'group-head' }, h('h2', { text: 'Public hostnames' }), h('span', { class: 'tally', text: String(routes.length) }), h('span', { class: 'aside', text: 'Followed from the internet to the process that answers' })),
      routes.length
        ? h('div', { class: 'board', role: 'list' }, routeHead(['Public', 'Tunnel', 'Origin', 'Answered by']), routes.map((r) => routeRow(r)))
        : h('p', { class: 'empty', text: 'No tunnel on this Mac routes a public hostname.' }),
    ),
  );

  const serves = inv.services.filter((s) => s.kind === 'serve');
  const tailnetRows = serves.map((s) => {
    const owner = s.related?.[0] ? findService(s.related[0]) : null;
    const target = s.facts.find((f) => f.label === 'Proxies to')?.value ?? '';
    return routeRow({
      id: s.id,
      hostname: `Port ${s.id.slice('serve:'.length)}`,
      wildcard: false,
      severity: s.severity,
      status: s.subtitle,
      hops: [
        { label: 'Tailnet', value: s.subtitle, ok: true },
        { label: 'Origin', value: target, ok: s.severity < 2 },
        ...(owner ? [{ label: 'Answered by', value: owner.name, ok: owner.severity < 2, ref: owner.id }] : []),
      ],
    }, s.id);
  });
  parts.push(
    h(
      'section',
      { class: 'group' },
      h('div', { class: 'group-head' }, h('h2', { text: 'Tailnet addresses' }), h('span', { class: 'tally', text: String(serves.length) }), h('span', { class: 'aside', text: inv.machine.tailnetName ?? 'Tailscale is not connected' })),
      serves.length
        ? h('div', { class: 'board', role: 'list' }, routeHead(['Tailnet', 'Origin', 'Answered by']), tailnetRows)
        : h('p', { class: 'empty', text: 'Nothing is served on the tailnet.' }),
      serveForm(inv),
    ),
  );
  return parts;
}

function serveForm(inv) {
  const https = h('input', { class: 'input short', id: 'serve-https', type: 'number', min: '1', max: '65535', required: true, 'aria-describedby': 'serve-hint' });
  const local = h('input', { class: 'input short', id: 'serve-local', type: 'number', min: '1', max: '65535', required: true });
  const submit = async (event) => {
    event.preventDefault();
    state.serveError = '';
    try {
      const res = await api('/api/serve', { httpsPort: Number(https.value), targetPort: Number(local.value) });
      if (res.ok) {
        state.formDirty = false;
        toast(true, `Serving 127.0.0.1:${local.value} on the tailnet.`, res.entry.steps.map((s) => s.command).join('\n'));
      }
      else state.serveError = res.error;
    } catch (error) {
      state.serveError = error.message;
    }
    await refresh(true);
  };
  return h(
    'form',
    { class: 'card', on: { submit } },
    h('h3', { text: 'Serve a local port on the tailnet' }),
    h('p', { id: 'serve-hint', text: `Tailscale answers on https://${inv.machine.tailnetName ?? 'this-mac.ts.net'}:<tailnet port> and forwards to 127.0.0.1:<local port>. Only devices on your tailnet can reach it.` }),
    h(
      'div',
      { class: 'form-row' },
      h('div', { class: 'field' }, h('label', { for: 'serve-https', text: 'Tailnet port' }), https),
      h('div', { class: 'field' }, h('label', { for: 'serve-local', text: 'Local port' }), local),
      h('button', { type: 'submit', class: 'btn primary', text: 'Serve' }),
    ),
    state.serveError ? h('p', { class: 'form-error', role: 'alert', text: state.serveError }) : null,
  );
}

function renderPorts(inv) {
  const isOpen = (p) => p.exposure === 'all' || p.exposure === 'lan';
  const rows = inv.ports.filter((p) => (state.portsTab === 'open' ? isOpen(p) : true)).filter((p) => !state.filter || `${p.port} ${p.ownerName} ${p.process} ${p.address}`.toLowerCase().includes(state.filter.toLowerCase()));
  const openCount = inv.ports.filter(isOpen).length;
  const tabs = h(
    'div',
    { class: 'tabs', role: 'tablist' },
    [
      ['all', 'Every listener', inv.ports.length],
      ['open', 'Open to the network', openCount],
    ].map(([id, label, n]) =>
      h('button', { type: 'button', class: 'tab', role: 'tab', 'aria-selected': state.portsTab === id ? 'true' : 'false', on: { click: () => { state.portsTab = id; render(); } } }, label, h('span', { class: 'n', text: String(n) })),
    ),
  );
  const firewall = h(
    'p',
    { class: 'note' },
    inv.machine.firewall === false ? 'The macOS firewall is off, so anyone on this Wi-Fi network can reach a port that listens on every network. ' : '',
    'Minder only warns about open ports that do not belong to a macOS service such as Screen Sharing or Kerberos.',
  );
  const table = h(
    'div',
    { class: 'table-wrap' },
    h(
      'table',
      {},
      h('thead', {}, h('tr', {}, ['Port', 'Address', 'Reachable from', 'Process', 'Service'].map((t) => h('th', { scope: 'col', text: t })))),
      h(
        'tbody',
        {},
        rows.map((p) =>
          h(
            'tr',
            {},
            h('td', { class: 'num', text: String(p.port) }),
            h('td', { text: p.address === '*' ? 'all interfaces' : p.address }),
            h('td', {}, h('span', { class: `pill${isOpen(p) && !p.expected ? ' warn' : ''}`, text: EXPOSURE_LABEL[p.exposure] }), isOpen(p) && p.expected ? h('span', { class: 'note', text: ' macOS service' }) : null),
            h('td', { text: `${p.process} (${p.pid})` }),
            h('td', {}, p.owner && findService(p.owner) ? h('button', { type: 'button', class: 'link-button', text: p.ownerName, on: { click: () => go('ports', p.owner) } }) : h('span', { class: 'note', text: p.ownerName })),
          ),
        ),
      ),
    ),
  );
  return [tabs, firewall, rows.length ? table : h('p', { class: 'empty', text: 'No listeners match.' })];
}

function renderSessions(inv) {
  const sessions = inv.services.filter((s) => s.kind === 'session' && matches(s));
  const rc = sessions.filter((s) => s.id.startsWith('session:rc:'));
  const tmux = sessions.filter((s) => s.id.startsWith('session:tmux:'));
  return [
    h(
      'section',
      { class: 'group' },
      h('div', { class: 'group-head' }, h('h2', { text: 'Claude remote control' }), h('span', { class: 'tally', text: String(rc.length) })),
      rc.length ? board(rc.map((s) => strip(s, { showControls: false }))) : h('p', { class: 'empty', text: 'No claude remote-control spawners are running.' }),
    ),
    h(
      'section',
      { class: 'group' },
      h('div', { class: 'group-head' }, h('h2', { text: 'tmux' }), h('span', { class: 'tally', text: String(tmux.length) })),
      tmux.length ? board(tmux.map((s) => strip(s, { showControls: false }))) : h('p', { class: 'empty', text: 'No tmux sessions.' }),
    ),
  ];
}

async function loadActivity() {
  try {
    const res = await api('/api/activity');
    state.activity = res.entries;
  } catch (error) {
    state.activity = { error: error.message };
  }
  if (state.view === 'activity') render();
}

function renderActivity() {
  if (!state.activity) return [skeleton(4)];
  if (state.activity.error) return [h('div', { class: 'banner', role: 'alert', text: state.activity.error })];
  if (!state.activity.length) return [h('p', { class: 'empty', text: 'Nothing yet. Each start, stop or restart you run here shows up in this list with the commands Minder ran.' })];
  return [
    h(
      'div',
      { class: 'card', role: 'list' },
      state.activity.map((entry) => {
        const svc = findService(entry.service);
        const who = entry.via === 'cloudflare' ? `through Cloudflare${entry.user ? ` as ${entry.user}` : ''}` : entry.via === 'tailnet' ? `from the tailnet${entry.user ? ` as ${entry.user}` : ''}` : 'on this Mac';
        return h(
          'div',
          { class: 'entry', role: 'listitem' },
          h(
            'div',
            { class: 'entry-head' },
            h('span', { class: `lamp ${entry.ok ? 'on' : 'fault'}`, role: 'img', 'aria-label': entry.ok ? 'Succeeded' : 'Failed' }),
            h('span', { class: 'what' }, `${entry.ok ? ACTION_DONE[entry.action] ?? entry.action : `${ACTION_LABEL[entry.action] ?? entry.action} failed for`} `, svc ? h('button', { type: 'button', class: 'link-button', text: svc.name, on: { click: () => go('directory', svc.id) } }) : entry.service.split(':').slice(1).join(':')),
            h('span', { class: 'note', text: who }),
            h('span', { class: 'when', text: clock(entry.at) }),
          ),
          h(
            'details',
            {},
            h('summary', {}, icon('chevron'), entry.steps.length === 1 ? 'Command' : `${entry.steps.length} commands`),
            entry.steps.map((step) =>
              h('div', { class: 'step' }, codeBlock(step.command), step.code ? h('p', { class: 'form-error', text: `Exited with code ${step.code}` }) : null, step.output ? h('pre', { class: 'log', text: step.output }) : null),
            ),
          ),
        );
      }),
    ),
  ];
}

function apiCard(inv) {
  const a = inv.access;
  const ok = a.configured && !a.error;
  const steps = h(
    'ol',
    { class: 'steps' },
    h('li', {}, 'In the Cloudflare dashboard, open My Profile, API Tokens, and create a custom token.'),
    h('li', {}, 'Give it account permissions "Access: Apps and Policies" Read and "Access: Audit Logs" Read, for your account only.'),
    h('li', {}, 'In a terminal on this Mac, run this, paste the token, press Return, then Control-D. The file is readable only by you:', codeBlock(`(umask 077; cat > ${a.tokenFile})`)),
  );
  return h(
    'div',
    { class: 'card' },
    h('h3', { text: 'Who has access' }),
    h('p', { text: 'With a read-only Cloudflare API token, Minder shows the Access policy and recent sign-ins for each public hostname on the Addresses page. The token stays on this Mac.' }),
    accessRow(
      ok,
      ok ? `Reading ${a.apps} Access application${a.apps === 1 ? '' : 's'}` : a.configured ? 'Token found, but it does not work' : 'No token yet',
      ok ? (a.signInsError ? a.signInsError : `Sign-ins included. Checked ${a.checkedAt ? clock(a.checkedAt) : 'just now'}.`) : a.error ?? `Minder looks for it in ${a.tokenFile}.`,
    ),
    a.tokenFileLoose ? h('p', { class: 'form-error', text: `Other users on this Mac can read ${a.tokenFile}. Run chmod 600 on it.` }) : null,
    ok ? null : steps,
  );
}

async function loadSettings() {
  try {
    state.settings = await api('/api/settings');
  } catch (error) {
    state.settingsError = error.message;
  }
  if (state.view === 'settings') render();
}

function accessRow(on, title, detail, control) {
  return h('div', { class: 'access-row' }, h('span', { class: `lamp ${on ? 'on' : ''}`, role: 'img', 'aria-label': on ? 'On' : 'Off' }), h('div', { class: 'what' }, h('strong', { text: title }), h('span', { text: detail })), control ?? h('span'));
}

function renderSettings(inv) {
  const s = state.settings;
  if (!s) return [skeleton(3)];
  const port = s.listen.port;
  const serve = inv.services.find((x) => x.id === `serve:${port}`);
  const cf = s.access.cloudflare;
  const routeToMinder = inv.routes.find((r) => r.origin.includes(`:${port}`));
  const viewer = inv.viewer ?? { via: 'local' };
  const viewerText = viewer.via === 'cloudflare' ? `You are signed in through Cloudflare Access${viewer.user ? ` as ${viewer.user}` : ''}.` : viewer.via === 'tailnet' ? `You are on the tailnet${viewer.user ? ` as ${viewer.user}` : ''}.` : 'You are on this Mac.';

  const reach = h(
    'div',
    { class: 'card' },
    h('h3', { text: 'How to reach Minder' }),
    h('p', { text: `${viewerText} Minder itself only listens on 127.0.0.1, so the Wi-Fi network cannot reach it directly.` }),
    h(
      'div',
      { class: 'sudo' },
      accessRow(true, 'This Mac', `http://127.0.0.1:${port}`),
      accessRow(
        Boolean(serve),
        'Tailnet',
        serve ? `https://${inv.machine.tailnetName}:${port}` : 'Off. Turn it on to open Minder from your other devices.',
        serve
          ? actionButton(serve, 'remove')
          : h(
              'button',
              {
                type: 'button',
                class: 'btn',
                text: 'Serve on tailnet',
                disabled: !inv.machine.tailnetName,
                on: {
                  click: async () => {
                    try {
                      const res = await api('/api/serve', { httpsPort: port, targetPort: port });
                      res.ok ? toast(true, 'Minder is now on the tailnet.', res.entry.steps[0].command) : toast(false, 'Could not serve Minder on the tailnet.', res.error);
                    } catch (error) {
                      toast(false, 'Could not serve Minder on the tailnet.', error.message);
                    }
                    refresh(true);
                  },
                },
              },
            ),
      ),
      accessRow(
        cf.enabled && s.cloudflareHosts.length > 0,
        'Cloudflare',
        cf.enabled && s.cloudflareHosts.length
          ? `https://${s.cloudflareHosts[0]}, after a Cloudflare sign-in${routeToMinder ? '' : '. No tunnel sends it here yet.'}`
          : 'Off. Set it up below to open Minder from anywhere after a Cloudflare sign-in.',
      ),
    ),
  );

  const d = s.detected;
  const host = s.cloudflareHosts[0] ?? '';
  const hostsInput = h('input', { class: 'input', id: 'cf-hosts', value: s.cloudflareHosts.join(', '), placeholder: 'minder.example.com', autocomplete: 'off', spellcheck: 'false' });
  const teamInput = h('input', { class: 'input', id: 'cf-team', value: cf.teamDomain || d?.teamDomain || '', placeholder: 'your-team.cloudflareaccess.com', autocomplete: 'off', spellcheck: 'false' });
  const audInput = h('input', { class: 'input mono', id: 'cf-aud', value: cf.aud || d?.aud || '', autocomplete: 'off', spellcheck: 'false' });
  const emailsInput = h('textarea', { class: 'input', id: 'cf-emails', placeholder: 'you@example.com', spellcheck: 'false' });
  emailsInput.value = cf.allowedEmails.join('\n');
  const enabled = h('input', { type: 'checkbox', id: 'cf-enabled', checked: cf.enabled });

  const saveAccess = async (event) => {
    event.preventDefault();
    state.settingsSaving = true;
    state.settingsError = '';
    try {
      state.settings = await api('/api/settings', {
        cloudflareHosts: hostsInput.value.split(/[\s,]+/).filter(Boolean),
        access: {
          cloudflare: {
            enabled: enabled.checked,
            teamDomain: teamInput.value,
            aud: audInput.value,
            allowedEmails: emailsInput.value.split(/[\s,]+/).filter(Boolean),
          },
        },
      });
      state.formDirty = false;
      toast(true, enabled.checked ? 'Saved. Minder accepts signed-in requests through Cloudflare.' : 'Saved. Minder refuses requests through Cloudflare.');
    } catch (error) {
      state.settingsError = error.message;
    } finally {
      state.settingsSaving = false;
      render();
    }
  };

  // Three things make the public address work. Minder checks each one itself.
  const appLink =
    s.cloudflareAccountId && d?.appId
      ? `https://dash.cloudflare.com/${s.cloudflareAccountId}/one/access-controls/apps/self-hosted/${d.appId}/edit`
      : 'https://one.dash.cloudflare.com/';
  const settingsMatch = Boolean(d && d.teamDomain && cf.teamDomain === d.teamDomain && (!d.aud || cf.aud === d.aud));
  const step = (state, title, detail, extra) =>
    h(
      'div',
      { class: 'access-row' },
      h('span', { class: `lamp ${state === true ? 'on' : state === false ? 'warn' : ''}`, role: 'img', 'aria-label': state === true ? 'Done' : state === false ? 'Needs work' : 'Unknown' }),
      h('div', { class: 'what' }, h('strong', { text: title }), h('span', { text: detail })),
      extra ?? h('span'),
    );
  const checklist = !host
    ? h('p', { class: 'note', text: 'Enter the public hostname below, then save. Minder checks the rest.' })
    : h(
        'div',
        { class: 'sudo checklist' },
        step(
          d ? d.routed : null,
          '1. The tunnel sends it to this Mac',
          d?.routed ? `${host} reaches Minder through the ${d.tunnel} tunnel.` : `No tunnel sends ${host} to http://127.0.0.1:${port} yet. Add that ingress rule to a tunnel on this Mac.`,
        ),
        step(
          d ? Boolean(d.behindAccess) : null,
          '2. Cloudflare asks for a sign-in',
          d?.behindAccess
            ? d.app
              ? `The Access application "${d.app}" lets in ${d.who}.`
              : 'Visitors see the Cloudflare sign-in page first.'
            : `${host} does not ask for a sign-in yet. Create an Access application for it in Cloudflare.`,
        ),
        step(
          cf.enabled ? settingsMatch || (d && !d.teamDomain ? null : false) : false,
          '3. Minder checks every sign-in',
          !cf.enabled
            ? 'Off. Turn on the switch below to let signed-in requests through.'
            : settingsMatch
              ? `Minder accepts only sign-ins for this application, from ${cf.teamDomain}.`
              : d?.teamDomain
                ? 'The saved team or application does not match what Cloudflare reports. Save to use the detected values.'
                : 'Minder can check this once the hostname shows the Cloudflare sign-in page.',
        ),
      );

  const allGood = cf.enabled && settingsMatch && d?.routed && d?.behindAccess;
  const passing = [d?.routed, d?.behindAccess, cf.enabled && settingsMatch].filter(Boolean).length;
  const headline = !cf.enabled
    ? 'Off. Minder refuses every request that comes through Cloudflare.'
    : allGood
      ? `On at https://${host}. Visitors sign in with Cloudflare first.`
      : 'On, but a setup check below needs attention.';
  const hostRoute = inv.routes.find((r) => r.hostname === host);
  const who = hostRoute?.access?.app
    ? peopleList(hostRoute.access, host)
    : d?.tokenReady
      ? h('p', { class: 'note', text: `No Access application covers ${host}, so Cloudflare does not ask anyone to sign in.` })
      : h('p', { class: 'note' }, 'Add the Cloudflare token in "Who has access" below to see the list here.');

  const access = h(
    'form',
    { class: 'card', on: { submit: saveAccess } },
    h('h3', { text: 'Open Minder from anywhere' }),
    h('p', { class: 'headline' }, h('span', { class: `lamp ${allGood ? 'on' : cf.enabled ? 'warn' : ''}`, 'aria-hidden': 'true' }), headline),
    h(
      'div',
      { class: 'section-head' },
      h('h4', { text: hostRoute?.access?.app ? `Who can get in` : 'Who can get in' }),
      host ? h('a', { class: 'btn', href: appLink, target: '_blank', rel: 'noreferrer' }, d?.app ? 'Change who' : 'Open Cloudflare', icon('external')) : null,
    ),
    who,
    h(
      'details',
      { class: 'advanced', open: !allGood || state.setupOpen, on: { toggle: (e) => { state.setupOpen = e.target.open; } } },
      h('summary', {}, icon('chevron'), `Setup checks: ${passing} of 3 pass`),
      checklist,
    ),
    h('label', { class: 'switch' }, enabled, 'Let signed-in people open Minder through Cloudflare'),
    h('div', { class: 'field' }, h('label', { for: 'cf-hosts', text: 'Public address' }), hostsInput),
    h(
      'details',
      { class: 'advanced', open: state.advancedOpen, on: { toggle: (e) => { state.advancedOpen = e.target.open; } } },
      h('summary', {}, icon('chevron'), 'Advanced'),
      h('p', { class: 'note', text: d?.tokenReady ? 'Minder fills these in from Cloudflare. Change them only if the detection is wrong.' : 'Minder fills these in from the sign-in page it is redirected to. With the Cloudflare token it also fills in the application tag.' }),
      h('div', { class: 'field' }, h('label', { for: 'cf-team', text: 'Cloudflare team' }), teamInput, h('span', { class: 'hint', text: 'The host of your sign-in page, such as your-team.cloudflareaccess.com.' })),
      h('div', { class: 'field' }, h('label', { for: 'cf-aud', text: 'Application tag (AUD)' }), audInput, h('span', { class: 'hint', text: 'Identifies the Access application, so a sign-in for another app is refused.' })),
      h('div', { class: 'field' }, h('label', { for: 'cf-emails', text: 'Only these emails' }), emailsInput, h('span', { class: 'hint', text: 'Optional. Minder refuses anyone else even when Cloudflare lets them in. Leave empty to trust the Cloudflare policy.' })),
    ),
    h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: 'btn primary', 'aria-busy': state.settingsSaving ? 'true' : null, text: 'Save' }), state.settingsError ? h('span', { class: 'form-error', role: 'alert', text: state.settingsError }) : null),
  );

  const refreshSelect = h(
    'select',
    { class: 'input short', id: 'refresh-seconds' },
    [5, 10, 30, 60].map((n) => h('option', { value: String(n), selected: s.refreshSeconds === n, text: `${n} s` })),
  );
  const extraHosts = h('textarea', { class: 'input', id: 'extra-hosts', placeholder: 'status.example.com', spellcheck: 'false' });
  extraHosts.value = s.hostnames.join('\n');
  const checks = h(
    'form',
    {
      class: 'card',
      on: {
        submit: async (event) => {
          event.preventDefault();
          try {
            state.settings = await api('/api/settings', { refreshSeconds: Number(refreshSelect.value), hostnames: extraHosts.value.split(/[\s,]+/).filter(Boolean) });
            state.formDirty = false;
            toast(true, 'Saved.');
            refresh(true);
          } catch (error) {
            toast(false, 'Could not save.', error.message);
          }
        },
      },
    },
    h('h3', { text: 'Checks' }),
    h('div', { class: 'field' }, h('label', { for: 'refresh-seconds', text: 'Refresh every' }), refreshSelect),
    h('div', { class: 'field' }, h('label', { for: 'extra-hosts', text: 'Other hostnames to check' }), extraHosts, h('span', { class: 'hint', text: 'One per line. Hostnames from tunnels on this Mac are checked already.' })),
    h('div', { class: 'form-actions' }, h('button', { type: 'submit', class: 'btn primary', text: 'Save' })),
  );

  const peers = inv.tailnet.peers;
  const devices = h(
    'div',
    { class: 'card' },
    h('h3', { text: 'Tailnet devices' }),
    h('p', { text: inv.tailnet.available ? 'Every device here can open Minder once it is served on the tailnet.' : inv.tailnet.error ?? 'Tailscale is not available.' }),
    peers.length
      ? h(
          'div',
          { class: 'peers' },
          peers.map((p) => h('div', { class: 'peer' }, h('span', { class: `lamp ${p.online ? 'on' : ''}`, role: 'img', 'aria-label': p.online ? 'Online' : 'Offline' }), h('span', {}, p.name, h('small', { text: p.online ? p.os : `${p.os}, last seen ${p.lastSeen ? `${ago(p.lastSeen)} ago` : 'a while ago'}` })))),
        )
      : null,
  );
  return [reach, access, apiCard(inv), checks, devices];
}

function skeleton(n) {
  return h(
    'div',
    { class: 'board skeleton', 'aria-hidden': 'true' },
    Array.from({ length: n }, (_, i) =>
      h('div', { class: 'strip' }, h('span', { class: 'lamp' }), h('span', { class: `bar w${i % 3}` }), h('span', { class: 'bar' }), h('span', { class: 'bar short' })),
    ),
  );
}

// Detail panel

function renderPanel() {
  const panel = $('panel');
  const id = state.selected;
  const service = id ? findService(id) : null;
  const route = id && !service ? findRoute(id) : null;
  if (!service && !route) {
    panel.hidden = true;
    panel.replaceChildren();
    return;
  }
  panel.hidden = false;
  if (route) {
    panel.replaceChildren(routePanel(route));
    return;
  }
  const head = h(
    'div',
    { class: `panel-head sev-${service.severity}` },
    h(
      'div',
      { class: 'row' },
      h('button', { type: 'button', class: 'icon-button back', 'aria-label': 'Back', on: { click: closePanel } }, icon('back')),
      lamp(service.state, service.severity),
      h(
        'div',
        { class: 'title' },
        h('h2', { id: 'panel-title', text: service.name }),
        h('span', { class: 'kind', text: [KIND_LABEL[service.kind], service.subtitle].filter(Boolean).join(' · ') }),
        h('p', { class: 'panel-status' }, service.status, service.state === 'running' && service.startedAt ? `, for ${ago(service.startedAt)}` : ''),
        service.actions.length
          ? h('div', { class: 'panel-actions' }, service.actions.map((a, i) => actionButton(service, a, { primary: i === 0 && !DESTRUCTIVE.has(a) })))
          : null,
      ),
      h('button', { type: 'button', class: 'icon-button close', 'aria-label': 'Close details', dataset: { focusKey: 'panel-close' }, on: { click: closePanel } }, icon('close')),
    ),
  );

  const tabs = [['overview', 'Overview']];
  if (service.logs) tabs.push(['logs', 'Logs']);
  if (service.commands?.length || service.sudo.length) tabs.push(['commands', 'Commands']);
  if (!tabs.some(([t]) => t === state.panelTab)) state.panelTab = 'overview';
  const tabBar = h(
    'div',
    { class: 'tabs', role: 'tablist', 'aria-label': 'Details' },
    tabs.map(([t, label]) =>
      h('button', {
        type: 'button',
        class: 'tab',
        role: 'tab',
        text: label,
        'aria-selected': state.panelTab === t ? 'true' : 'false',
        dataset: { focusKey: `ptab:${t}` },
        on: {
          click: () => {
            state.panelTab = t;
            if (t === 'logs') loadLogs();
            render();
          },
        },
      }),
    ),
  );

  let body;
  if (state.panelTab === 'logs') body = logsBody(service);
  else if (state.panelTab === 'commands') body = commandsBody(service);
  else body = overviewBody(service);

  const logScroll = panel.querySelector('.log')?.scrollTop;
  const toEnd = Boolean(state.logs?.scrollToEnd);
  if (state.logs) state.logs.scrollToEnd = false;
  panel.replaceChildren(head, tabBar, h('div', { class: 'panel-body' }, body));
  panel.setAttribute('aria-labelledby', 'panel-title');
  requestAnimationFrame(() => {
    panel.style.setProperty('--panel-head-height', `${head.offsetHeight}px`);
    for (const log of panel.querySelectorAll('.log')) {
      log.scrollTop = toEnd || logScroll === undefined ? log.scrollHeight : logScroll;
    }
  });
}

function overviewBody(service) {
  const parts = [h('dl', { class: 'facts' }, service.facts.flatMap((f) => [h('dt', { text: f.label }), f.mono && /[/\s]/.test(f.value) ? h('dd', {}, codeBlock(f.value)) : h('dd', { class: f.mono ? 'mono' : null, text: f.value })]))];
  if (service.units.length) {
    parts.push(
      h(
        'div',
        { class: 'panel-section' },
        h('h3', { class: 'label-caps', text: 'Listening on' }),
        h('dl', { class: 'facts' }, dedupeUnits(service.units).flatMap((u) => [h('dt', { class: 'num', text: String(u.port) }), h('dd', {}, h('span', { class: `pill${unitWarns(u) ? ' warn' : ''}`, text: EXPOSURE_LABEL[u.exposure] }), ` ${u.address === '*' ? 'all interfaces' : u.address}`)])),
      ),
    );
  }
  const related = [...(service.parent ? [service.parent] : []), ...(service.related ?? []), ...(service.members ?? [])].map(findService).filter(Boolean);
  if (related.length) {
    parts.push(
      h(
        'div',
        { class: 'panel-section' },
        h('h3', { class: 'label-caps', text: service.members?.length ? 'Containers' : 'Related' }),
        board(related.map((r) => strip(r, { showControls: false }))),
      ),
    );
  }
  return parts;
}

// A port only gets warning color when Minder flags it (open, and not a macOS service).
function unitWarns(u) {
  if (u.exposure !== 'all' && u.exposure !== 'lan') return false;
  const row = state.inv?.ports.find((p) => p.port === u.port && p.address === u.address);
  return row ? !row.expected : true;
}

function dedupeUnits(units) {
  const seen = new Set();
  return units.filter((u) => {
    const key = `${u.port}|${u.exposure}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Paths and commands wrap only after a slash or at a space, never inside a name.
function codeBlock(text) {
  const code = h('code');
  for (const part of text.split(/(?<=\/)|(?=\s)|(?<=\s)/)) {
    if (/^\s+$/.test(part)) code.append(document.createTextNode(part));
    else code.append(h('span', { class: 'seg', text: part }), document.createElement('wbr'));
  }
  return h('div', { class: 'codeblock' }, code, copyButton(text));
}

function copyButton(text) {
  return h(
    'button',
    {
      type: 'button',
      class: 'icon-button',
      'aria-label': 'Copy command',
      title: 'Copy',
      on: {
        click: async () => {
          try {
            await navigator.clipboard.writeText(text);
            toast(true, 'Copied.');
          } catch {
            toast(false, 'Could not copy. Select the text instead.');
          }
        },
      },
    },
    icon('copy'),
  );
}

function commandsBody(service) {
  const parts = [];
  if (service.commands?.length) {
    parts.push(h('p', { class: 'note', text: 'What each button runs, as you could run it yourself.' }));
    parts.push(h('div', { class: 'sudo' }, service.commands.map((c) => h('div', {}, h('span', { class: 'label-caps', text: ACTION_LABEL[c.action] }), codeBlock(c.command)))));
  }
  if (service.sudo.length) {
    parts.push(h('p', { class: 'note', text: 'Changing a system daemon needs root, so Minder only shows the commands. Run them in a terminal on the Mac.' }));
    parts.push(h('div', { class: 'sudo' }, service.sudo.map((c) => h('div', {}, h('span', { class: 'label-caps', text: c.label }), codeBlock(c.command)))));
  }
  return parts;
}

async function loadLogs() {
  const id = state.selected;
  if (!id) return;
  state.logs = { id, loading: true, data: state.logs?.id === id ? state.logs.data : null };
  renderPanel();
  try {
    const res = await api(`/api/logs?id=${encodeURIComponent(id)}&lines=${state.logLines}`);
    if (state.selected === id) state.logs = { id, loading: false, data: res.logs, scrollToEnd: true };
  } catch (error) {
    if (state.selected === id) state.logs = { id, loading: false, error: error.message };
  }
  if (state.selected === id && state.panelTab === 'logs') renderPanel();
}

function logsBody(service) {
  const logs = state.logs?.id === service.id ? state.logs : null;
  const lines = h(
    'select',
    { class: 'input short', 'aria-label': 'Lines to show', on: { change: (e) => { state.logLines = Number(e.target.value); loadLogs(); } } },
    [100, 200, 500, 1000].map((n) => h('option', { value: String(n), selected: state.logLines === n, text: `Last ${n}` })),
  );
  const bar = (source) =>
    h(
      'div',
      { class: 'logs-bar' },
      h('span', { class: 'source', text: source, title: source }),
      lines,
      h('button', { type: 'button', class: 'btn', 'aria-busy': logs?.loading ? 'true' : null, dataset: { focusKey: 'logs-refresh' }, on: { click: loadLogs } }, icon('refresh'), 'Reload'),
    );
  if (!logs || (logs.loading && !logs.data)) return [bar(''), h('pre', { class: 'log', text: 'Reading the log…' })];
  if (logs.error) return [bar(''), h('div', { class: 'banner', role: 'alert', text: logs.error })];
  return logs.data.map((source, i) => [
    i === 0 ? bar(source.source) : h('div', { class: 'logs-bar' }, h('span', { class: 'source', text: source.source })),
    source.note && !source.lines.length ? h('p', { class: 'note', text: source.note }) : h('pre', { class: 'log', tabindex: '0', text: source.lines.join('\n') || 'The log is empty.' }),
  ]);
}

function routePanel(route) {
  return h(
    'div',
    {},
    h(
      'div',
      { class: `panel-head sev-${route.severity}` },
      h(
        'div',
        { class: 'row' },
        h('button', { type: 'button', class: 'icon-button back', 'aria-label': 'Back', on: { click: closePanel } }, icon('back')),
        lamp(route.severity >= 2 ? 'failed' : 'running', route.severity),
        h(
          'div',
          { class: 'title' },
          h('h2', { id: 'panel-title', text: route.hostname }),
          h('span', { class: 'kind', text: route.tunnel ? `Through tunnel ${route.tunnel}` : 'Public hostname' }),
          h('p', { class: 'panel-status', text: route.status }),
        ),
        h('button', { type: 'button', class: 'icon-button close', 'aria-label': 'Close details', on: { click: closePanel } }, icon('close')),
      ),
    ),
    h(
      'div',
      { class: 'panel-body' },
      h('dl', { class: 'facts' }, route.hops.flatMap((hop) => [h('dt', { text: hop.label }), h('dd', {}, h('span', { class: `lamp ${hop.ok === true ? 'on' : hop.ok === false ? 'fault' : ''}`, 'aria-hidden': 'true' }), ' ', hop.value)]), h('dt', { text: 'Ingress' }), h('dd', { class: 'mono', text: route.origin })),
      route.wildcard ? null : h('p', { class: 'note' }, h('a', { href: `https://${route.hostname}`, target: '_blank', rel: 'noreferrer' }, `Open https://${route.hostname}`)),
      accessSection(route),
    ),
  );
}

const DECISION_LABEL = { allow: 'Allow', deny: 'Block', bypass: 'Bypass', non_identity: 'Service auth' };

async function changeAccess(host, email, action) {
  try {
    const res = await api('/api/access/email', { host, email, action });
    if (res.ok) {
      const also = res.sharedWith?.length ? ` This also applies to ${res.sharedWith.join(', ')}.` : '';
      toast(true, action === 'add' ? `${email} can now sign in to ${host}.${also}` : `${email} can no longer sign in to ${host}.${also}`);
      state.formDirty = false;
    } else {
      toast(false, 'Could not change who can sign in.', res.error);
    }
  } catch (error) {
    toast(false, 'Could not change who can sign in.', error.message);
  }
  await refresh(true);
  if (state.view === 'settings') loadSettings();
}

// Who the Access policies let in, one row per person or rule, with their last sign-in.
// With a host, people can be added and removed.
function peopleList(access, host) {
  const allow = access.policies.filter((p) => p.decision === 'allow' || p.decision === 'non_identity');
  const bypass = access.policies.some((p) => p.decision === 'bypass' && p.include.includes('everyone'));
  const rules = bypass ? ['everyone'] : [...new Set(allow.flatMap((p) => p.include))];
  const requires = [...new Set(allow.flatMap((p) => p.require))];
  const excludes = [...new Set(allow.flatMap((p) => p.exclude))];
  if (!rules.length) return h('p', { class: 'form-error', text: 'Nobody. The Access application has no allow policy.' });
  const kindOf = (rule) =>
    rule === 'everyone'
      ? bypass ? 'Anyone, no sign-in needed' : 'Anyone who can sign in'
      : rule.startsWith('anyone @') ? 'Everyone with this email domain'
      : rule.startsWith('group ') ? 'Cloudflare Access group'
      : rule.includes('@') ? 'Email'
      : 'Rule';
  const label = (rule) => (rule === 'everyone' ? 'Everyone' : rule.startsWith('anyone @') ? rule.slice('anyone '.length) : rule.startsWith('group ') ? rule.slice(6) : rule);
  const isEmail = (rule) => rule.includes('@') && !rule.startsWith('anyone @');
  const editable = Boolean(host) && !bypass;
  const rows = rules.map((rule) => {
    const last = access.signIns.find((e) => e.allowed && e.email.toLowerCase() === rule.toLowerCase());
    const blocked = access.signIns.find((e) => !e.allowed && e.email.toLowerCase() === rule.toLowerCase());
    const key = `access|${host}|${rule}`;
    const confirming = state.confirm?.key === key && state.confirm.until > Date.now();
    const remove =
      editable && isEmail(rule)
        ? h(
            'button',
            {
              type: 'button',
              class: confirming ? 'btn confirm' : 'icon-button',
              'aria-label': `Remove ${rule}`,
              title: 'Remove',
              on: {
                click: (e) => {
                  e.stopPropagation();
                  if (!confirming) {
                    state.confirm = { key, until: Date.now() + 4000 };
                    render();
                    setTimeout(() => { if (state.confirm?.key === key) { state.confirm = null; render(); } }, 4100);
                    return;
                  }
                  state.confirm = null;
                  changeAccess(host, rule, 'remove');
                },
              },
            },
            confirming ? 'Confirm remove' : icon('close'),
          )
        : null;
    return h(
      'li',
      { class: 'person' },
      h('span', { class: 'avatar', 'aria-hidden': 'true', text: label(rule).replace(/^@/, '').charAt(0).toUpperCase() }),
      h('span', { class: 'who' }, h('strong', { text: label(rule) }), h('small', { text: kindOf(rule) })),
      h('span', { class: 'when', text: last ? `Signed in ${clock(last.at)}` : blocked ? `Blocked ${clock(blocked.at)}` : isEmail(rule) ? 'No recent sign-in' : '' }),
      remove,
    );
  });
  if (editable) {
    const input = h('input', { class: 'input', type: 'email', placeholder: 'name@example.com', 'aria-label': 'Email to let in', autocomplete: 'off', spellcheck: 'false' });
    const add = () => {
      const email = input.value.trim();
      if (email) changeAccess(host, email, 'add');
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        add();
      }
    });
    rows.push(h('li', { class: 'person add-person' }, input, h('button', { type: 'button', class: 'btn', on: { click: add } }, 'Add')));
  }
  const edited = access.policies.filter((p) => p.decision === 'allow').find((p) => p.include.some(isEmail)) ?? access.policies.find((p) => p.decision === 'allow');
  return [
    h('ul', { class: 'people' }, rows),
    editable && edited?.sharedWith?.length
      ? h('p', { class: 'note', text: `This list is the Cloudflare policy "${edited.name}", which also controls ${edited.sharedWith.join(', ')}. Changes apply there too.` })
      : null,
    requires.length ? h('p', { class: 'note', text: `Everyone above must also match: ${requires.join(', ')}.` }) : null,
    excludes.length ? h('p', { class: 'note', text: `Never let in: ${excludes.join(', ')}.` }) : null,
  ];
}

// Who Cloudflare Access lets through this hostname, and who signed in lately.
function accessSection(route) {
  const status = state.inv?.access;
  if (!status?.configured) {
    return h(
      'div',
      { class: 'panel-section' },
      h('h3', { class: 'label-caps', text: 'Who can open it' }),
      h('p', { class: 'note' }, 'Minder needs a read-only Cloudflare API token to show this. ', h('a', { href: '#/settings', text: 'Set it up in Settings' }), '.'),
    );
  }
  if (status.error) {
    return h('div', { class: 'panel-section' }, h('h3', { class: 'label-caps', text: 'Who can open it' }), h('p', { class: 'form-error', text: status.error }));
  }
  const a = route.access;
  if (!a) return null;
  const policies = a.policies.length
    ? h(
        'div',
        { class: 'policies' },
        a.policies.map((p) =>
          h(
            'div',
            { class: 'policy' },
            h('div', { class: 'policy-head' }, h('span', { class: `pill${p.decision === 'deny' ? ' warn' : ''}`, text: DECISION_LABEL[p.decision] ?? p.decision }), h('strong', { text: p.name })),
            h('p', {}, h('span', { class: 'note', text: 'Lets in ' }), p.include.join(', ') || 'nobody'),
            p.require.length ? h('p', {}, h('span', { class: 'note', text: 'Also requires ' }), p.require.join(', ')) : null,
            p.exclude.length ? h('p', {}, h('span', { class: 'note', text: 'Except ' }), p.exclude.join(', ')) : null,
          ),
        ),
      )
    : null;
  const signIns = a.signIns.length
    ? h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          {},
          h('thead', {}, h('tr', {}, ['When', 'Who', 'Result'].map((t) => h('th', { scope: 'col', text: t })))),
          h(
            'tbody',
            {},
            a.signIns.map((e) =>
              h('tr', {}, h('td', { text: clock(e.at) }), h('td', { text: e.email || 'unknown' }), h('td', {}, h('span', { class: `pill${e.allowed ? '' : ' warn'}`, text: e.allowed ? 'Allowed' : 'Blocked' }), e.country ? h('span', { class: 'note', text: ` ${e.country}` }) : null)),
            ),
          ),
        ),
      )
    : h('p', { class: 'note', text: status.signInsError ?? 'No sign-ins in the recent log.' });
  return [
    h(
      'div',
      { class: 'panel-section' },
      h('h3', { class: 'label-caps', text: 'Who can open it' }),
      a.app ? peopleList(a, route.wildcard ? undefined : route.hostname) : h('p', {}, h('strong', { text: a.who })),
      a.app && policies
        ? h(
            'details',
            { class: 'advanced' },
            h('summary', {}, icon('chevron'), `Policy details: application "${a.app}"${a.sessionDuration ? `, sign-ins last ${a.sessionDuration}` : ''}`),
            policies,
          )
        : null,
    ),
    h('div', { class: 'panel-section' }, h('h3', { class: 'label-caps', text: 'Recent sign-ins' }), signIns),
  ];
}

// Page chrome

function renderNav() {
  const inv = state.inv;
  const attention = inv ? inv.issues.filter((i) => i.severity >= 2) : [];
  const broken = attention.some((i) => i.severity >= 3);
  $('nav').replaceChildren(
    ...VIEWS.map((v) => {
      let count = null;
      if (inv && v.id === 'directory' && attention.length) count = h('span', { class: `count alert${broken ? '' : ' warn'}`, text: String(attention.length), 'aria-label': `${attention.length} need attention` });
      else if (inv && v.id === 'addresses') count = h('span', { class: 'count', text: String(inv.routes.length) });
      else if (inv && v.id === 'ports') count = h('span', { class: 'count', text: String(inv.ports.length) });
      return h('li', {}, h('a', { href: `#/${v.id}`, 'aria-current': state.view === v.id ? 'page' : null }, icon(v.icon), v.title, count));
    }),
  );
}

function renderChrome() {
  renderNav();
  const inv = state.inv;
  if (inv) {
    $('machine-name').textContent = inv.machine.hostname;
    const docker = inv.machine.dockerAvailable ? 'Docker running' : 'Docker not running';
    const fw = inv.machine.firewall === false ? 'Firewall off' : inv.machine.firewall ? 'Firewall on' : '';
    $('rail-foot').replaceChildren(
      h('span', {}, h('strong', { text: inv.machine.tailnetName ?? 'Not on a tailnet' })),
      h('span', { text: [docker, fw].filter(Boolean).join(' · ') }),
    );
  }
  const view = VIEWS.find((v) => v.id === state.view);
  $('view-title').textContent = view.title;
  document.title = inv && inv.issues.some((i) => i.severity >= 2) ? `(${inv.issues.filter((i) => i.severity >= 2).length}) Minder` : 'Minder';
  $('search-wrap').hidden = state.view === 'activity' || state.view === 'settings';
}

function render() {
  const focusKey = document.activeElement?.dataset?.focusKey;
  renderChrome();
  const view = $('view');
  const inv = state.inv;
  let content;
  if (!inv) {
    content = state.error ? [errorBanner()] : [skeleton(6)];
  } else {
    const banner = state.error ? errorBanner() : null;
    const body = {
      directory: renderDirectory,
      addresses: renderAddresses,
      ports: renderPorts,
      sessions: renderSessions,
      activity: renderActivity,
      settings: renderSettings,
    }[state.view](inv);
    content = [banner, body];
  }
  view.replaceChildren(...[content].flat(Infinity).filter(Boolean));
  view.setAttribute('aria-busy', inv ? 'false' : 'true');
  renderPanel();
  if (focusKey) {
    const el = document.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`);
    if (el) el.focus({ preventScroll: true });
  }
}

function errorBanner() {
  return h(
    'div',
    { class: 'banner', role: 'alert' },
    h('span', { class: 'lamp fault', 'aria-hidden': 'true' }),
    h('span', { text: state.inv ? `Showing the last good reading. ${state.error}` : `Minder could not load. ${state.error}` }),
    h('button', { type: 'button', class: 'btn', text: 'Try again', on: { click: () => refresh(true) } }),
  );
}

function tickFreshness() {
  const el = $('updated');
  if (!state.fetchedAt) {
    el.textContent = state.error ? 'Not connected' : 'Loading';
    return;
  }
  const seconds = Math.round((Date.now() - state.fetchedAt) / 1000);
  el.textContent = seconds < 3 ? 'Updated just now' : `Updated ${ago(new Date(state.fetchedAt).toISOString())} ago`;
  const limit = (state.inv?.refreshSeconds ?? 10) * 3;
  const stale = seconds > limit || Boolean(state.error);
  el.classList.toggle('stale', stale);
  $('refresh').classList.toggle('stale', stale);
}

function openMenu() {
  $('rail').classList.add('open');
  $('menu-button').setAttribute('aria-expanded', 'true');
}

function closeMenu() {
  $('rail').classList.remove('open');
  $('menu-button').setAttribute('aria-expanded', 'false');
}

// Start

function init() {
  document.addEventListener('input', (e) => {
    if (e.target instanceof Element && e.target.closest('#view form')) state.formDirty = true;
  });
  document.addEventListener('change', (e) => {
    if (e.target instanceof Element && e.target.closest('#view form')) state.formDirty = true;
  });
  $('search').addEventListener('input', (e) => {
    state.filter = e.target.value;
    render();
  });
  $('refresh').addEventListener('click', () => refresh(true));
  $('menu-button').addEventListener('click', () => ($('rail').classList.contains('open') ? closeMenu() : openMenu()));
  document.addEventListener('click', (e) => {
    if ($('rail').classList.contains('open') && !$('rail').contains(e.target) && !$('menu-button').contains(e.target)) closeMenu();
  });
  document.addEventListener('keydown', (e) => {
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement;
    if (e.key === '/' && !typing && !$('search-wrap').hidden) {
      e.preventDefault();
      $('search').focus();
    } else if (e.key === 'Escape') {
      if ($('rail').classList.contains('open')) closeMenu();
      else if (typing && e.target.id === 'search' && state.filter) {
        e.target.value = '';
        state.filter = '';
        render();
      } else if (state.selected) closePanel();
    }
  });
  window.addEventListener('hashchange', onRoute);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refresh();
  });
  onRoute();
  refresh();
  setInterval(tickFreshness, 1000);
  setInterval(() => {
    if (document.hidden) return;
    const every = (state.inv?.refreshSeconds ?? 10) * 1000;
    if (Date.now() - state.fetchedAt >= every) refresh();
  }, 1000);
}

init();
