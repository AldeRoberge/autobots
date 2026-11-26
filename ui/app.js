// Autobots UI: no framework, no build. All dynamic text goes through textContent (no innerHTML on data).
const NS = 'http://www.w3.org/2000/svg';
const $ = (s, r = document) => r.querySelector(s);

// ───────── tiny DOM kit ─────────
function add(e, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    e.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
  return e;
}
function h(tag, a, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(a || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  return add(e, kids);
}
const ICONS = {
  queued: '<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r="1.6" fill="currentColor"/>',
  running: '<circle cx="8" cy="8" r="6" opacity=".25"/><path d="M8 2a6 6 0 0 1 6 6"/>',
  delivered: '<circle cx="4" cy="3.5" r="1.6"/><circle cx="4" cy="12.5" r="1.6"/><circle cx="12" cy="8" r="1.6"/><path d="M4 5.1v5.8M4 6.5c0 1.8 2 1.5 6.4 1.5"/>',
  blocked: '<circle cx="8" cy="8" r="6"/><path d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6"/>',
  cancelled: '<circle cx="8" cy="8" r="6"/><path d="M4.2 11.8l7.6-7.6"/>',
  inbox: '<circle cx="8" cy="8" r="6" stroke-dasharray="2.2 2.4"/>',
  skipped: '<path d="M3.5 8h9"/>',
  planning: '<circle cx="8" cy="8" r="6" opacity=".25"/><path d="M8 2a6 6 0 0 1 6 6"/>',
  error: '<path d="M8 2.5l6 10.5H2z"/><path d="M8 7v2.7M8 11.6v.1"/>',
  check: '<path d="M3 8.5l3.2 3L13 4.5"/>',
  chev: '<path d="M6 3.5L10.5 8 6 12.5"/>',
  active: '<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.5 1.5"/>',
  done: '<circle cx="8" cy="8" r="6"/><path d="M5.2 8.3l2 2 3.7-4"/>',
  attention: '<path d="M8 2.5l6 10.5H2z"/><path d="M8 7v2.7M8 11.6v.1"/>',
  failed: '<circle cx="8" cy="8" r="6"/><path d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6"/>',
};
function ico(n, cls = '', size = 16) {
  const e = document.createElementNS(NS, 'svg');
  e.setAttribute('viewBox', '0 0 16 16');
  e.setAttribute('width', size);
  e.setAttribute('height', size);
  e.setAttribute('class', `ico ${cls}`);
  e.innerHTML = ICONS[n] || ''; // static, trusted strings only
  return e;
}

// ───────── formatting ─────────
const pad = (n) => String(n).padStart(2, '0');
function ago(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  if (s < 5) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
function elapsed(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 3600 ? `${Math.floor(s / 60)}m ${pad(s % 60)}s` : `${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m`;
}
const when = (t, mode = 'ago') => h('span', { 'data-t': t, 'data-m': mode, title: new Date(t).toLocaleString() }, mode === 'ago' ? ago(t) : elapsed(t));
function tick() {
  for (const e of document.querySelectorAll('[data-t]')) e.textContent = e.dataset.m === 'ago' ? ago(+e.dataset.t) : elapsed(+e.dataset.t);
}
setInterval(tick, 1000);

// ───────── api ─────────
async function api(path, body) {
  const r = await fetch(path, { method: body !== undefined ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-autobots': '1' }, body: body !== undefined ? JSON.stringify(body) : undefined });
  if (r.status === 401) {
    showLogin();
    throw new Error('sign in required');
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
  return j;
}
function toast(msg, err = false) {
  const t = h('div', { class: `toast${err ? ' err' : ''}` }, msg);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), err ? 7000 : 3500);
}
const act = (p, body, okMsg) => api(p, body ?? {}).then(() => okMsg && toast(okMsg)).catch((e) => toast(e.message, true));

// ───────── state ─────────
let S = null;
let live = false;
const openKeys = new Set();
const STATUS = { inbox: 'Inbox', queued: 'Queued', running: 'Running', delivered: 'Delivered', blocked: 'Blocked', cancelled: 'Cancelled', planning: 'Planning', active: 'In progress', done: 'Done', attention: 'Needs you', failed: 'Failed', skipped: 'Skipped', error: 'Error' };
const badge = (s) => h('span', { class: `st s-${s}` }, ico(s, s === 'running' || s === 'planning' ? 'spin' : '', 12), STATUS[s] || s);
const task = (id) => S.tasks.find((t) => t.id === id);
const isOpen = (t) => ['inbox', 'queued', 'running'].includes(t.status);
const byNew = (a, b) => b.updated - a.updated;

function sigOf(s, view) {
  const { now, ...r } = s;
  r.computer = { ...r.computer, tickAt: 0 };
  r.computers = r.computers.map((c) => ({ ...c, seenAt: 0, data: c.data && { ...c.data, tickAt: 0 } }));
  return view + JSON.stringify(r);
}

// ───────── components ─────────
function taskRow(t, onClick = true) {
  const a = t.attempts.at(-1);
  const meta = [h('span', { class: 'mono' }, t.id), h('span', null, 'opened ', when(t.created))];
  if (t.status === 'running' && a) meta.push(h('span', null, `attempt ${a.n} · `, when(a.startedAt, 'elapsed')));
  else if (t.attempts.length) meta.push(h('span', null, `${t.attempts.length} attempt${t.attempts.length > 1 ? 's' : ''}`));
  const line = t.status === 'running' ? t.phase : t.note || t.phase || a?.reason;
  return h(
    'div',
    { class: `row${onClick ? ' click' : ''}`, onclick: onClick ? () => openTask(t.id) : null },
    h('span', { class: `s-${t.status}`, style: 'margin-top:2px' }, ico(t.status, t.status === 'running' ? 'spin' : '')),
    h(
      'div',
      { class: 'grow' },
      h('div', { class: 'title' }, t.title, ' ', h('span', { class: 'label' }, t.repo), ' ', t.priority === 1 ? h('span', { class: 'label p1' }, 'p1') : null, ' ', t.source !== 'manual' ? h('span', { class: 'label' }, t.source) : null),
      h('div', { class: 'meta' }, ...meta),
      line ? h('div', { class: `meta ${t.status === 'blocked' ? 's-blocked' : ''}` }, line) : null,
      t.status === 'running' ? h('div', { class: 'shimmer' }) : null,
    ),
    badge(t.status),
  );
}

function goalCard(g) {
  const key = `goal:${g.id}`;
  const items = g.items.map((it) => {
    const t = it.taskId ? task(it.taskId) : null;
    const st = it.state === 'task' ? t?.status || 'queued' : it.state;
    const text = t ? t.note || t.phase || t.attempts.at(-1)?.reason || it.reason : it.reason;
    return h(
      'li',
      { class: t ? 'click' : '', onclick: t ? () => openTask(t.id) : null },
      h('span', { class: `s-${st}`, style: 'margin-top:2px' }, ico(st, st === 'running' || st === 'planning' ? 'spin' : '')),
      h('div', { class: 'grow' }, h('b', null, it.repo), t ? [' ', h('span', null, t.title)] : null, text ? h('div', { class: 'meta' }, text) : null),
      t ? badge(t.status) : it.state === 'skipped' ? h('span', { class: 'label' }, 'not needed') : null,
    );
  });
  const pct = g.planned ? Math.round((g.done / g.planned) * 100) : g.status === 'planning' ? 0 : 100;
  const d = h(
    'details',
    { class: 'box', 'data-k': key, open: openKeys.has(key) || (!openKeys.has('~' + key) && g.status !== 'done') },
    h(
      'summary',
      { class: 'box-h' },
      ico('chev', 'chev'),
      h('span', { class: 'grow', style: 'font-weight:600;overflow-wrap:anywhere' }, g.text),
      g.planned ? h('span', { class: 'muted sm' }, `${g.done}/${g.planned}`) : null,
      badge(g.status),
    ),
    h('div', { class: 'row', style: 'align-items:center;padding:8px 16px' }, h('div', { class: 'bar' }, h('i', { style: `width:${pct}%` })), h('span', { class: 'muted sm' }, 'requested ', when(g.created))),
    g.error ? h('div', { class: 'row s-failed' }, g.error) : null,
    h('ul', { class: 'tree' }, items),
  );
  d.addEventListener('toggle', () => (d.open ? (openKeys.add(key), openKeys.delete('~' + key)) : (openKeys.delete(key), openKeys.add('~' + key))));
  return d;
}

function kpi(label, value, cls = '') {
  return h('div', { class: 'kpi' }, h('b', { class: cls }, String(value)), h('span', null, label));
}

// ───────── views ─────────
function homeView() {
  const run = S.tasks.filter((t) => t.status === 'running');
  const blocked = S.tasks.filter((t) => t.status === 'blocked');
  const queued = S.tasks.filter((t) => t.status === 'queued' || t.status === 'inbox');
  const max = Math.max(1, ...S.stats.days);
  const delivered = S.tasks.filter((t) => t.status === 'delivered').sort(byNew).slice(0, 12);
  const shots = delivered.filter((t) => t.evidence?.length);
  const rest = delivered.filter((t) => !t.evidence?.length);
  const frag = h('div', null);
  frag.append(
    h(
      'div',
      { class: 'kpis' },
      kpi('delivered in 24h', S.stats.delivered24h, 's-delivered'),
      kpi('running now', run.length, run.length ? 's-running' : ''),
      kpi('queued', queued.length),
      kpi('need you', blocked.length, blocked.length ? 's-blocked' : ''),
      h('div', { class: 'kpi' }, h('div', { class: 'bars', title: 'Delivered per day, last 14 days' }, S.stats.days.map((n) => h('i', { class: n ? '' : 'z', style: `height:${Math.max(6, (n / max) * 100)}%` }))), h('span', null, `${S.stats.delivered7d} delivered in 7 days`)),
    ),
  );
  if (blocked.length) frag.append(h('h2', { class: 's-blocked' }, ico('blocked'), 'Needs your attention'), h('div', { class: 'box' }, blocked.sort(byNew).map((t) => taskRow(t))));
  frag.append(h('h2', null, ico('running', run.length ? 'spin s-running' : ''), 'Running now'));
  frag.append(run.length ? h('div', { class: 'box' }, run.map((t) => taskRow(t))) : h('div', { class: 'box' }, h('div', { class: 'empty' }, S.computer.paused ? 'Paused. Press Resume to continue.' : queued.length ? 'Starting the next task…' : 'Idle. Describe something above, or the scouts will find work.')));
  frag.append(h('h2', null, 'Goals', h('span', { class: 'cnt' }, S.goals.length)));
  frag.append(S.goals.length ? h('div', { class: 'stack' }, S.goals.map(goalCard)) : h('div', { class: 'box' }, h('div', { class: 'empty' }, 'Nothing yet. Type a request in the box above and the bots will plan it across every repo.')));
  frag.append(h('h2', null, ico('delivered', 's-delivered'), 'Delivered', h('span', { class: 'muted sm' }, 'what changed while you were away')));
  if (!delivered.length) frag.append(h('div', { class: 'box' }, h('div', { class: 'empty' }, 'No delivered changes yet.')));
  if (shots.length)
    frag.append(
      h(
        'div',
        { class: 'shots' },
        shots.map((t) => h('div', { class: 'card', onclick: () => openTask(t.id) }, h('img', { src: `/evidence/${t.evidence.at(-1)}`, alt: `Screenshot for ${t.title}`, loading: 'lazy' }), h('div', { class: 'cb' }, h('div', { class: 'title' }, t.title), h('div', { class: 'meta' }, h('span', { class: 'label' }, t.repo), ' ', when(t.updated), ' · ', t.note || '')))),
      ),
    );
  if (rest.length) frag.append(h('div', { class: 'box', style: shots.length ? 'margin-top:12px' : '' }, rest.map((t) => taskRow(t))));
  return frag;
}

function tasksView() {
  const f = view.filter || 'open';
  const q = (view.q || '').toLowerCase();
  const sets = { open: (t) => isOpen(t), blocked: (t) => t.status === 'blocked', done: (t) => t.status === 'delivered' || t.status === 'cancelled', all: () => true };
  const list = S.tasks.filter(sets[f]).filter((t) => !q || `${t.title} ${t.repo} ${t.id} ${t.source}`.toLowerCase().includes(q)).sort((a, b) => (isOpen(b) - isOpen(a)) || a.priority - b.priority || byNew(a, b));
  const seg = (k, label) => h('button', { class: `btn sm${f === k ? ' primary' : ''}`, onclick: () => ((view.filter = k), render(true)) }, label, ' ', h('span', { class: 'cnt' }, S.tasks.filter(sets[k]).length));
  return h(
    'div',
    null,
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;align-items:center' }, seg('open', 'Open'), seg('blocked', 'Blocked'), seg('done', 'Done'), seg('all', 'All'), h('input', { id: 'tq', placeholder: 'Filter tasks…', value: view.q || '', style: 'flex:1;min-width:140px;width:auto', oninput: (e) => ((view.q = e.target.value), render(true), $('#tq')?.focus(), $('#tq')?.setSelectionRange(99, 99)) }), h('button', { class: 'btn primary', onclick: () => newTask() }, 'New task')),
    h('div', { class: 'box' }, list.length ? list.map((t) => taskRow(t)) : h('div', { class: 'empty' }, 'No tasks here.')),
  );
}

function ideasView() {
  const list = S.ideas;
  return h(
    'div',
    null,
    h('div', { style: 'display:flex;align-items:center;gap:12px;margin-bottom:12px' }, h('p', { class: 'muted grow', style: 'margin:0' }, 'Scout agents read each repo, propose changes, review each other\'s proposals, and only the best, lowest-risk one becomes a task.'), h('button', { class: 'btn', onclick: () => act('/api/scout', { on: !S.computer.scouting }, S.computer.scouting ? 'Scouts paused' : 'Scouts resumed') }, S.computer.scouting ? 'Pause scouts' : 'Resume scouts')),
    list.length
      ? h('div', { class: 'stack' }, list.map((i) => {
          const key = `idea:${i.id}`;
          const d = h('details', { class: 'box', 'data-k': key, open: openKeys.has(key) },
            h('summary', { class: 'box-h' }, ico('chev', 'chev'), h('span', { class: 'grow' }, i.title, ' ', h('span', { class: 'label' }, i.repo)), i.score != null ? h('span', { class: 'score' }, `score ${i.score}`) : null, h('span', { class: `st s-${i.status === 'picked' ? 'delivered' : i.status === 'rejected' ? 'cancelled' : 'active'}` }, i.status)),
            h('div', { class: 'row', style: 'display:block' }, h('div', { class: 'prompt' }, i.prompt), h('div', { class: 'meta' }, 'proposed by ', i.proposedBy, ' · ', when(i.created), i.taskId && task(i.taskId) ? [' · ', h('a', { href: '#', onclick: (e) => (e.preventDefault(), openTask(i.taskId)) }, 'view task')] : null),
              i.opinions.map((o) => h('div', { class: 'op' }, h('b', null, o.agent), o.provider ? h('span', { class: 'label', style: 'margin-left:6px' }, o.provider) : null, o.value != null ? h('span', { class: 'score', style: 'margin-left:8px' }, `value ${o.value} · risk ${o.risk} · effort ${o.effort}`) : null, h('div', null, o.text)))),
          );
          d.addEventListener('toggle', () => (d.open ? openKeys.add(key) : openKeys.delete(key)));
          return d;
        }))
      : h('div', { class: 'box' }, h('div', { class: 'empty' }, S.computer.scouting ? 'Scouts have not proposed anything yet. The first pass starts shortly after the runner boots.' : 'Scouts are paused.')),
  );
}

function providersView() {
  const frag = h('div', null);
  for (const e of S.pluginErrors) frag.append(h('div', { class: 'bn', style: 'border-radius:6px;margin-bottom:8px' }, `Plugin ${e.file} failed to load: ${e.message}`));
  frag.append(h('h2', null, 'Engines', h('span', { class: 'muted sm' }, 'who can do the work')));
  frag.append(h('div', { class: 'box' }, S.engines.map((e) => h('div', { class: 'row' }, h('span', { class: `dot ${e.ready ? 'ok' : 'error'}` }), h('div', { class: 'grow' }, h('b', null, e.name), e.reason ? h('div', { class: 'meta' }, e.reason, e.holdUntil ? [' · back ', when(e.holdUntil)] : null) : h('div', { class: 'meta' }, 'ready')), e.fails ? h('span', { class: 'label' }, `${e.fails} recent failures`) : null))));
  frag.append(h('h2', null, 'Model providers', h('span', { class: 'muted sm' }, 'measured, not assumed')));
  frag.append(
    h('div', { class: 'grid' }, S.providers.map((p) => {
      const hl = p.health;
      const state = hl.status === 'ok' ? 'Working' : hl.status === 'error' ? 'Failing' : hl.status === 'no-key' ? 'No key' : hl.status === 'disabled' ? 'Disabled' : 'Not checked yet';
      return h('div', { class: 'box', style: 'padding:12px 16px' },
        h('div', { style: 'display:flex;gap:8px;align-items:center' }, h('span', { class: `dot ${hl.status}`, style: 'margin:0' }), h('b', { class: 'grow' }, p.name), p.source === 'plugin' ? h('span', { class: 'label' }, 'plugin') : null),
        h('div', { class: 'meta' }, state, hl.latencyMs ? ` · ${hl.latencyMs} ms` : '', hl.checkedAt ? [' · checked ', when(hl.checkedAt)] : ''),
        h('div', { class: 'meta mono' }, p.model),
        hl.lastError ? h('div', { class: 'meta s-failed' }, `${hl.lastError.kind}: ${hl.lastError.message}`, hl.holdUntil && hl.holdUntil > Date.now() ? [' · paused, back ', when(hl.holdUntil)] : '') : null,
        p.missing.length ? h('div', { class: 'meta' }, `needs ${p.missing.join(', ')} in data/keys.json or env`, p.signup ? [' · ', h('a', { href: p.signup, target: '_blank', rel: 'noreferrer' }, 'get a key')] : null) : null,
        p.limits ? h('div', { class: 'meta' }, p.limits) : null,
        hl.calls ? h('div', { class: 'meta' }, `${hl.calls} calls, ${hl.failures} failed`) : null,
        h('div', { style: 'margin-top:8px' }, h('button', { class: 'btn sm', disabled: hl.status === 'no-key' || hl.status === 'disabled', onclick: async (e) => { e.target.disabled = true; await act(`/api/providers/${p.id}/probe`, {}, `Checked ${p.name}`); } }, 'Test now')),
      );
    })),
  );
  return frag;
}

function computersView() {
  return h('div', { class: 'grid' }, S.computers.map((c) => {
    const d = c.data;
    return h('div', { class: 'box', style: 'padding:12px 16px' },
      h('div', { style: 'display:flex;gap:8px;align-items:center' }, h('span', { class: `dot ${c.online ? 'ok' : 'error'}`, style: 'margin:0' }), h('b', { class: 'grow' }, c.name, c.self ? ' (this computer)' : ''), c.url ? h('a', { href: c.url, target: '_blank', rel: 'noreferrer', class: 'sm' }, 'open') : null),
      c.online && d
        ? [h('div', { class: 'meta' }, d.paused ? 'paused' : 'running', ' · loop ', when(d.tickAt), ' · up ', when(d.startedAt, 'elapsed')),
           h('div', { class: 'meta' }, `${d.repos} repos · ${d.queued} queued · ${d.blocked} blocked · ${d.delivered24h} delivered in 24h`),
           d.running.length ? h('div', { class: 'stack', style: 'margin-top:8px' }, d.running.map((r) => h('div', null, ico('running', 'spin s-running', 12), ' ', h('b', null, r.repo), ' ', r.title, r.phase ? h('div', { class: 'meta' }, r.phase) : null))) : h('div', { class: 'meta' }, 'idle')]
        : h('div', { class: 'meta s-failed' }, c.error || 'offline', c.seenAt ? [' · last seen ', when(c.seenAt)] : ''),
    );
  }).concat(S.computers.length === 1 ? [h('div', { class: 'box empty' }, 'Add other computers under "peers" in data/config.json to see them here, with the same shared token.')] : []));
}

function activityView() {
  const ev = [...S.activity].reverse();
  const cls = { ok: 's-ok', warn: 's-active', err: 's-failed', info: 'muted' };
  return h('div', { class: 'box' }, ev.length ? ev.map((a) => h('div', { class: 'row click', onclick: a.task && task(a.task) ? () => openTask(a.task) : null }, h('span', { class: cls[a.level] || '', style: 'margin-top:2px' }, ico(a.level === 'ok' ? 'check' : a.level === 'err' ? 'error' : a.level === 'warn' ? 'attention' : 'skipped', '', 14)), h('div', { class: 'grow' }, a.msg), h('span', { class: 'muted sm' }, when(a.t)))) : h('div', { class: 'empty' }, 'No activity yet.'));
}

// ───────── drawer ─────────
let drawerId = null;
let logTimer = null;
let logEl = null;
function closeDrawer() {
  drawerId = null;
  clearInterval(logTimer);
  $('#drawer').classList.remove('on');
  $('#scrim').classList.remove('on');
  $('#drawer').setAttribute('aria-hidden', 'true');
}
function openTask(id) {
  drawerId = id;
  logEl = h('pre', { class: 'log mono' }, 'loading…');
  $('#drawer').classList.add('on');
  $('#scrim').classList.add('on');
  $('#drawer').setAttribute('aria-hidden', 'false');
  renderDrawer();
  const poll = async () => {
    if (!drawerId) return;
    try {
      const r = await api(`/api/tasks/${drawerId}/log`);
      const stick = logEl.scrollTop + logEl.clientHeight >= logEl.scrollHeight - 30;
      logEl.textContent = r.text || '(no output yet)';
      if (stick) logEl.scrollTop = logEl.scrollHeight;
    } catch {}
  };
  clearInterval(logTimer);
  void poll();
  logTimer = setInterval(poll, 1500);
}
function renderDrawer() {
  const t = drawerId && task(drawerId);
  const el = $('#drawer');
  if (!t) return drawerId && closeDrawer();
  const acts = [];
  if (t.status === 'inbox') acts.push(h('button', { class: 'btn primary', onclick: () => act(`/api/tasks/${t.id}/approve`, {}, 'Approved') }, 'Approve'));
  if (t.status === 'blocked' || t.status === 'cancelled') acts.push(h('button', { class: 'btn primary', onclick: () => act(`/api/tasks/${t.id}/retry`, {}, 'Queued again') }, 'Retry'));
  if (['inbox', 'queued', 'running', 'blocked'].includes(t.status)) acts.push(h('button', { class: 'btn danger', onclick: () => act(`/api/tasks/${t.id}/cancel`, {}, 'Cancelled') }, 'Cancel'));
  const tl = t.attempts.map((a) => h('div', null,
    ico(a.outcome === 'delivered' ? 'delivered' : a.outcome ? 'blocked' : 'running', `${a.outcome === 'delivered' ? 's-delivered' : a.outcome ? 's-blocked' : 's-running spin'}`, 14),
    h('b', null, `Attempt ${a.n}`), ' · ', a.engine, ' · ', a.outcome || 'running', a.endedAt ? [' · ', when(a.endedAt)] : null,
    a.reason ? h('div', { class: 'meta' }, a.reason) : null,
    a.verified != null ? h('div', { class: 'meta' }, a.verified ? 'Checks passed' : 'Checks failed') : a.outcome === 'delivered' ? h('div', { class: 'meta' }, 'Not verified: this repo has no checks') : null,
    a.files ? h('div', { class: 'meta' }, `${a.files} file${a.files > 1 ? 's' : ''} changed`, a.commit ? ` · ${a.commit.slice(0, 7)}` : '', a.delivered ? ` · ${a.delivered}` : '') : null,
    a.prUrl ? h('div', { class: 'meta' }, h('a', { href: a.prUrl, target: '_blank', rel: 'noreferrer' }, a.prUrl)) : null,
    a.detail ? h('pre', { class: 'log mono', style: 'max-height:160px;margin-top:6px' }, a.detail) : null,
  ));
  el.replaceChildren(
    h('div', { class: 'dh' }, h('div', { style: 'display:flex;gap:8px;align-items:center' }, badge(t.status), h('span', { class: 'label' }, t.repo), h('span', { class: 'label' }, t.source), h('span', { class: 'mono muted' }, t.id), h('span', { class: 'grow' }), h('button', { class: 'btn sm icon', onclick: closeDrawer, 'aria-label': 'Close' }, '✕')), h('div', { class: 'title', style: 'font-size:16px;margin-top:8px' }, t.title), h('div', { style: 'display:flex;gap:8px;margin-top:10px' }, acts), t.phase && t.status === 'running' ? h('div', { class: 'shimmer' }) : null, t.phase ? h('div', { class: 'meta' }, t.phase) : null),
    h('div', { class: 'db' },
      t.note ? h('div', { class: t.status === 'blocked' ? 's-blocked' : 'muted' }, t.note) : null,
      t.evidence?.length ? [h('h3', null, 'Screenshot'), t.evidence.map((f) => h('a', { href: `/evidence/${f}`, target: '_blank' }, h('img', { class: 'shot', src: `/evidence/${f}`, alt: 'Result screenshot' })))] : null,
      h('h3', null, 'Request'), h('div', { class: 'prompt' }, t.prompt),
      t.attempts.length ? [h('h3', null, 'Attempts'), h('div', { class: 'tl' }, tl)] : null,
      h('h3', null, 'Live output'), logEl),
  );
}

// ───────── dialog: new task ─────────
function newTask(repo) {
  const d = $('#newtask');
  const sel = h('select', { id: 'nt-repo', required: true }, S.repos.map((r) => h('option', { value: r.name, selected: r.name === repo }, r.name)));
  const ta = h('textarea', { id: 'nt-prompt', rows: 5, required: true, placeholder: 'What should change? Be specific: files, behaviour, how to confirm.' });
  const pr = h('select', null, h('option', { value: 2 }, 'Normal'), h('option', { value: 1 }, 'High'), h('option', { value: 3 }, 'Low'));
  const go = async (e) => {
    e.preventDefault();
    try {
      await api('/api/tasks', { repo: sel.value, prompt: ta.value, priority: Number(pr.value) });
      d.close();
      toast('Task queued');
    } catch (x) {
      toast(x.message, true);
    }
  };
  d.replaceChildren(h('form', { onsubmit: go }, h('b', { style: 'font-size:16px' }, 'New task'), h('label', null, 'Repository', sel), h('label', null, 'What should be done', ta), h('label', null, 'Priority', pr), h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' }, h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Queue task'))));
  ta.addEventListener('keydown', (e) => e.key === 'Enter' && (e.ctrlKey || e.metaKey) && go(e));
  d.showModal();
  ta.focus();
}

// ───────── shell ─────────
const view = { name: 'home' };
const TABS = [['home', 'Overview'], ['tasks', 'Tasks'], ['ideas', 'Ideas'], ['providers', 'Providers'], ['computers', 'Computers'], ['activity', 'Activity']];
const VIEWS = { home: homeView, tasks: tasksView, ideas: ideasView, providers: providersView, computers: computersView, activity: activityView };
let lastSig = '';
let cmdBuilt = false;

function buildCmd() {
  if (cmdBuilt) return;
  cmdBuilt = true;
  const ta = h('textarea', { id: 'goal', rows: 2, placeholder: 'Tell the bots what to do across all your projects… e.g. "Ensure all projects have a version defined like V1.0.0"', 'aria-label': 'Describe a goal' });
  const btn = h('button', { class: 'btn primary', type: 'submit' }, 'Plan it');
  const fit = () => ((ta.style.height = 'auto'), (ta.style.height = Math.min(180, ta.scrollHeight) + 'px'));
  ta.addEventListener('input', fit);
  const submit = async (e) => {
    e?.preventDefault();
    const text = ta.value.trim();
    if (!text) return;
    btn.disabled = true;
    try {
      await api('/api/goals', { text });
      ta.value = '';
      fit();
      toast('Planning across your repos…');
    } catch (x) {
      toast(x.message, true);
    } finally {
      btn.disabled = false;
    }
  };
  ta.addEventListener('keydown', (e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), submit()));
  const chips = ['Ensure all projects have a version defined like V1.0.0', 'Add a README to every repo that lacks one', 'Add a LICENSE file where missing', 'Fix any failing CI'].map((c) => h('button', { type: 'button', class: 'chip', onclick: () => ((ta.value = c), fit(), ta.focus()) }, c));
  $('#cmd').replaceChildren(h('form', { onsubmit: submit }, h('div', { class: 'grow' }, ta), btn), h('div', { class: 'chips' }, chips));
}

function render(force) {
  if (!S) return;
  const sig = sigOf(S, view.name + (view.filter || '') + (view.q || ''));
  const changed = force || sig !== lastSig;
  lastSig = sig;
  $('#cmd').hidden = view.name !== 'home';
  // header
  const open = S.tasks.filter(isOpen).length;
  const blocked = S.tasks.filter((t) => t.status === 'blocked').length;
  const okP = S.providers.filter((p) => p.health.status === 'ok').length;
  const counts = { tasks: open, ideas: S.ideas.length, providers: `${okP}/${S.providers.filter((p) => p.health.status !== 'no-key' && p.health.status !== 'disabled').length}`, computers: S.computers.filter((c) => c.online).length, home: blocked || '' };
  $('#nav').replaceChildren(...TABS.map(([k, label]) => h('a', { href: `#${k}`, 'aria-current': view.name === k ? 'page' : null }, label, counts[k] || counts[k] === 0 ? h('span', { class: `cnt${k === 'home' && blocked ? ' attn' : ''}` }, counts[k]) : null)));
  const pause = $('#pause');
  pause.textContent = S.computer.paused ? 'Resume' : 'Pause';
  pause.className = `btn sm${S.computer.paused ? ' primary' : ''}`;
  const stalled = Date.now() - S.computer.tickAt > 30000 && S.computer.tickAt > 0;
  const pill = $('#live');
  pill.className = `pill ${!live ? 'bad' : stalled ? 'warn' : 'ok'}`;
  pill.textContent = !live ? 'reconnecting…' : stalled ? 'runner loop stalled' : S.computer.paused ? 'paused' : S.computer.running.length ? `${S.computer.running.length} running` : 'idle';
  const b = [];
  if (!live) b.push(h('div', { class: 'bn' }, 'Lost connection to the runner. Retrying…'));
  else if (stalled) b.push(h('div', { class: 'bn' }, 'The runner loop has not ticked for over 30 s. It may be stuck: check the terminal running autobots.'));
  if (live && !S.providers.some((p) => p.health.status !== 'no-key' && p.health.status !== 'disabled') && !S.engines.some((e) => e.ready)) b.push(h('div', { class: 'bn warn' }, 'No engine or AI provider is ready, so nothing can run. See the Providers tab.'));
  else if (S.computer.paused) b.push(h('div', { class: 'bn warn' }, 'All work is paused.'));
  $('#banner').replaceChildren(...b);
  if (!changed) return;
  const root = $('#view');
  const y = scrollY;
  root.replaceChildren(VIEWS[view.name]());
  scrollTo(0, y);
  if (drawerId) renderDrawer();
}

function route() {
  const n = location.hash.slice(1);
  view.name = VIEWS[n] ? n : 'home';
  document.title = `${TABS.find((t) => t[0] === view.name)[1]} · Autobots`;
  render(true);
}

function showLogin() {
  $('#app').replaceChildren(
    h('div', { class: 'box', style: 'max-width:420px;margin:60px auto;padding:20px' }, h('h2', null, 'Enter the access token'), h('p', { class: 'muted' }, 'Asked once. This browser stays signed in.'),
      h('form', { onsubmit: async (e) => { e.preventDefault(); try { await api('/api/login', { token: e.target.t.value }); location.reload(); } catch (x) { toast(x.message, true); } } },
        h('input', { name: 't', type: 'password', autocomplete: 'current-password', required: true, autofocus: true, 'aria-label': 'Token' }), h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn primary' }, 'Continue')))),
  );
}

function boot() {
  $('#app').replaceChildren(h('section', { id: 'cmd', class: 'cmd' }), h('div', { id: 'view', style: 'margin-top:4px' }));
  buildCmd();
  $('#pause').onclick = () => act('/api/runner', { paused: !S.computer.paused });
  $('#scrim').onclick = closeDrawer;
  $('#theme').onclick = () => {
    const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('theme', next); } catch {}
  };
  try { const t = localStorage.getItem('theme'); if (t) document.documentElement.dataset.theme = t; } catch {}
  addEventListener('hashchange', route);
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return $('#newtask').open ? $('#newtask').close() : closeDrawer();
    if (e.target.matches('input,textarea,select') || e.metaKey || e.ctrlKey) return;
    if (e.key === 'c' && S) (e.preventDefault(), newTask());
    if (e.key === 'g') { location.hash = '#home'; setTimeout(() => $('#goal')?.focus(), 0); e.preventDefault(); }
  });
  const apply = (s) => { S = s; render(); };
  api('/api/state').then((s) => { S = s; route(); }).catch(() => {});
  const es = new EventSource('/api/events');
  es.addEventListener('state', (e) => { live = true; apply(JSON.parse(e.data)); });
  es.onerror = () => { live = false; render(true); };
}
boot();
