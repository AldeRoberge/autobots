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

// ───────── clipboard ─────────
// getText is a function so the copied text is read at click time (e.g. the live log, which keeps changing).
function copyBtn(getText) {
  const b = h('button', { class: 'btn sm copy', type: 'button', title: 'Copy to clipboard' }, 'Copy');
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(getText());
      b.textContent = 'Copied!';
    } catch {
      b.textContent = 'Copy failed';
    }
    setTimeout(() => (b.textContent = 'Copy'), 1500);
  });
  return b;
}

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
    { class: `row${onClick ? ' click' : ''}`, 'data-task': t.id, onclick: onClick ? () => openTask(t.id) : null },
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

// Jump to the Tasks tab with a filter applied. Every count in the UI should lead somewhere through this.
function showTasks(filter) {
  view.filter = filter;
  view.q = '';
  if (location.hash === '#tasks') render(true);
  else location.hash = '#tasks';
}

function kpi(label, value, cls = '', onclick = null) {
  const el = h('div', { class: onclick ? 'kpi click' : 'kpi', ...(onclick ? { role: 'button', tabindex: '0', title: `Show ${label}` } : {}) }, h('b', { class: cls }, String(value)), h('span', null, label));
  if (onclick) {
    el.onclick = onclick;
    el.onkeydown = (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onclick());
  }
  return el;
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
      kpi('delivered in 24h', S.stats.delivered24h, 's-delivered', () => showTasks('done')),
      kpi('running now', run.length, run.length ? 's-running' : '', () => showTasks('running')),
      kpi('queued', queued.length, '', () => showTasks('queued')),
      kpi('need you', blocked.length, blocked.length ? 's-blocked' : '', () => showTasks('blocked')),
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
        shots.map((t) => h('div', { class: 'card', 'data-task': t.id, onclick: () => openTask(t.id) }, h('img', { src: `/evidence/${t.evidence.at(-1)}`, alt: `Screenshot for ${t.title}`, loading: 'lazy' }), h('div', { class: 'cb' }, h('div', { class: 'title' }, t.title), h('div', { class: 'meta' }, h('span', { class: 'label' }, t.repo), ' ', when(t.updated), ' · ', t.note || '')))),
      ),
    );
  if (rest.length) frag.append(h('div', { class: 'box', style: shots.length ? 'margin-top:12px' : '' }, rest.map((t) => taskRow(t))));
  return frag;
}

function tasksView() {
  const f = view.filter || 'open';
  const q = (view.q || '').toLowerCase();
  const sets = { open: (t) => isOpen(t), running: (t) => t.status === 'running', queued: (t) => t.status === 'queued' || t.status === 'inbox', blocked: (t) => t.status === 'blocked', done: (t) => t.status === 'delivered' || t.status === 'cancelled', all: () => true };
  const list = S.tasks.filter(sets[f]).filter((t) => !q || `${t.title} ${t.repo} ${t.id} ${t.source}`.toLowerCase().includes(q)).sort((a, b) => (isOpen(b) - isOpen(a)) || a.priority - b.priority || byNew(a, b));
  const seg = (k, label) => h('button', { class: `btn sm${f === k ? ' primary' : ''}`, onclick: () => ((view.filter = k), render(true)) }, label, ' ', h('span', { class: 'cnt' }, S.tasks.filter(sets[k]).length));
  return h(
    'div',
    null,
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;align-items:center' }, seg('open', 'Open'), seg('running', 'Running'), seg('queued', 'Queued'), seg('blocked', 'Blocked'), seg('done', 'Done'), seg('all', 'All'), h('input', { id: 'tq', placeholder: 'Filter tasks… (press / to focus)',value: view.q || '', style: 'flex:1;min-width:140px;width:auto', oninput: (e) => ((view.q = e.target.value), render(true), $('#tq')?.focus(), $('#tq')?.setSelectionRange(99, 99)) }), h('button', { class: 'btn primary', onclick: () => newTask() }, 'New task')),
    h('div', { class: 'box' }, list.length ? list.map((t) => taskRow(t)) : h('div', { class: 'empty' }, S.tasks.length ? 'No tasks match this filter.' : 'No tasks yet. Click "New task" above to queue one.')),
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

const PROVIDER_ICONS = { bionic: '🖥️', groq: '⚡', cerebras: '🧠', nvidia: '🟩', gemini: '✨', mistral: '🌬️', zai: '🔷',openrouter: '🔀', cloudflare: '☁️', deepseek: '🐋', github: '🐙' };

/** Tiny inline-SVG line chart. `vals` may hold nulls (gaps). Built with DOM calls only. */
function sparkline(vals, title, opts = {}) {
  const W = 80, H = 22, P = 2;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
  svg.setAttribute('width', W);
  svg.setAttribute('height', H);
  svg.setAttribute('class', 'spark');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', title);
  const t = document.createElementNS(NS, 'title');
  t.textContent = title;
  svg.append(t);
  const nums = vals.filter((v) => v != null);
  if (nums.length) {
    const lo = opts.min ?? Math.min(...nums), hi = opts.max ?? Math.max(...nums);
    const x = (i) => P + (i * (W - 2 * P)) / Math.max(1, vals.length - 1);
    const y = (v) => H - P - (hi === lo ? 0.5 : (v - lo) / (hi - lo)) * (H - 2 * P) * (hi === lo ? 1 : 1);
    let d = '', pen = false;
    vals.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; });
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    p.setAttribute('fill', 'none');
    p.setAttribute('stroke', 'currentColor');
    p.setAttribute('stroke-width', '1.5');
    p.setAttribute('stroke-linejoin', 'round');
    svg.append(p);
    const last = vals.map((v, i) => [v, i]).filter(([v]) => v != null).pop();
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', x(last[1]).toFixed(1));
    c.setAttribute('cy', y(last[0]).toFixed(1));
    c.setAttribute('r', '1.8');
    c.setAttribute('fill', 'currentColor');
    svg.append(c);
  }
  return svg;
}

/** Sparkline row + summary line for a provider's request log (last 24h, hourly buckets). */
function providerStatsView(st) {
  if (!st || !st.total) return null;
  const b = st.buckets;
  const rate = b.map((x) => (x.n ? (100 * x.ok) / x.n : null));
  const tok = b.map((x) => x.tokensIn + x.tokensOut);
  const pct = st.successRate == null ? '-' : `${Math.round(st.successRate * 100)}%`;
  const fmt = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
  const cell = (label, svg) => h('div', { class: 'spark-cell' }, svg, h('div', { class: 'meta sm' }, label));
  return h('div', { class: 'provider-stats' },
    h('div', { class: 'spark-row' },
      cell('requests', sparkline(b.map((x) => x.n), `Requests per hour, last 24h: ${st.total} logged`, { min: 0 })),
      cell('success', sparkline(rate, `Success rate per hour: ${pct} overall (${st.errors} errors, ${st.timeouts} timeouts)`, { min: 0, max: 100 })),
      cell('latency', sparkline(b.map((x) => x.avgLatencyMs), `Average latency of successful requests per hour: ${st.avgLatencyMs ?? '-'} ms overall`, { min: 0 })),
      cell('tokens', sparkline(tok, `Tokens (in + out) per hour: ${st.tokensIn} in, ${st.tokensOut} out in total`, { min: 0 })),
    ),
    h('div', { class: 'meta' }, `${st.total} req · ${pct} ok · ${st.avgLatencyMs ?? '-'} ms avg`, st.tokensIn || st.tokensOut ? ` · ${fmt(st.tokensIn)} in / ${fmt(st.tokensOut)} out tokens` : ''),
  );
}

/** 'last worked 3m ago' / 'failing since 1h' / 'never used' */
function providerBadge(hl) {
  if (hl.status === 'no-key' || hl.status === 'disabled') return null;
  const failing = hl.failingSince && (!hl.lastOkAt || hl.failingSince > hl.lastOkAt);
  if (failing) return h('div', { class: 'meta s-failed', 'data-health': 'failing' }, 'failing since ', when(hl.failingSince, 'elapsed'), hl.lastOkAt ? [' · last worked ', when(hl.lastOkAt)] : '');
  if (hl.lastOkAt) return h('div', { class: 'meta', 'data-health': 'ok' }, 'last worked ', when(hl.lastOkAt));
  return h('div', { class: 'meta', 'data-health': 'never' }, 'never used');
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
      return h('div', { class: 'box', 'data-provider': p.id, 'data-pname': p.name, 'data-signup': p.signup || null, style: 'padding:12px 16px' },
        h('div', { style: 'display:flex;gap:8px;align-items:center' }, h('span', { class: `dot ${hl.status}`, style: 'margin:0' }), h('span', { 'aria-hidden': 'true' }, PROVIDER_ICONS[p.id] || '🔌'), h('b', { class: 'grow' }, p.name), p.source === 'plugin' ? h('span', { class: 'label' }, 'plugin') : null),
        h('div', { class: 'meta' }, state, hl.latencyMs ? ` · ${hl.latencyMs} ms` : '', hl.checkedAt ? [' · checked ', when(hl.checkedAt)] : ''),
        h('div', { class: 'meta mono' }, p.model),
        providerBadge(hl),
        hl.lastError ? h('div', { class: 'meta s-failed' }, `${hl.lastError.kind}: ${hl.lastError.message}`, hl.holdUntil && hl.holdUntil > Date.now() ? [' · paused, back ', when(hl.holdUntil)] : '') : null,
        p.missing.length ? h('div', { class: 'meta' }, `needs ${p.missing.join(', ')} in data/keys.json or env`) : null,
        p.missing.length && p.signup ? h('div', { style: 'margin-top:6px' }, h('a', { class: 'btn sm', href: p.signup, target: '_blank', rel: 'noopener noreferrer' }, '🔑 Open API key page')) : null,
        p.limits ? h('div', { class: 'meta' }, p.limits) : null,
        hl.calls ? h('div', { class: 'meta' }, `${hl.calls} calls, ${hl.failures} failed`) : null,
        providerStatsView(p.stats),
        h('div', { style: 'margin-top:8px' }, h('button', { class: 'btn sm', disabled: hl.status === 'no-key' || hl.status === 'disabled', onclick: async (e) => { e.target.disabled = true; await act(`/api/providers/${p.id}/probe`, {}, `Checked ${p.name}`); } }, 'Test now')),
      );
    })),
  );
  return frag;
}

function computersView() {
  const addr = h('input', { type: 'text', placeholder: 'Address, e.g. 192.168.1.20', 'aria-label': 'Address of the other computer', style: 'flex:1;min-width:0' });
  const tok = h('input', { type: 'password', placeholder: 'Token (only if different)', 'aria-label': 'Token', style: 'display:none;width:100%;margin-top:8px' });
  const go = h('button', { class: 'btn primary', type: 'submit' }, 'Add');
  const form = h('form', { class: 'box', style: 'padding:12px 16px', onsubmit: async (e) => {
    e.preventDefault();
    if (!addr.value.trim()) return addr.focus();
    go.disabled = true;
    go.textContent = 'Connecting…';
    try {
      const r = await api('/api/peers', { url: addr.value, token: tok.value });
      toast(`Added ${r.name}`);
      addr.value = tok.value = '';
    } catch (err) {
      toast(err.message, true);
    }
    go.disabled = false;
    go.textContent = 'Add';
  } },
    h('b', null, 'Add a computer'),
    h('div', { class: 'meta', style: 'margin:4px 0 8px' }, 'Run autobots on the other computer, then type its address. Its name and status fill in by themselves.'),
    h('div', { style: 'display:flex;gap:8px' }, addr, go),
    tok,
    h('a', { href: '#', class: 'sm', style: 'display:inline-block;margin-top:6px', onclick: (e) => { e.preventDefault(); tok.style.display = 'block'; e.target.remove(); } }, 'It uses a different token'),
  );
  return h('div', { class: 'grid' }, S.computers.map((c) => {
    const d = c.data;
    return h('div', { class: 'box', style: 'padding:12px 16px' },
      h('div', { style: 'display:flex;gap:8px;align-items:center' }, h('span', { class: `dot ${c.online ? 'ok' : 'error'}`, style: 'margin:0' }), h('b', { class: 'grow' }, c.name, c.self ? ' (this computer)' : ''), c.url ? h('a', { href: c.url, target: '_blank', rel: 'noreferrer', class: 'sm' }, 'open') : null, c.self ? null : h('button', { class: 'btn sm', title: 'Stop showing this computer', onclick: () => confirm(`Remove ${c.name}?`) && act('/api/peers/remove', { name: c.name }, `Removed ${c.name}`) }, 'Remove')),
      c.online && d
        ? [h('div', { class: 'meta' }, d.paused ? 'paused' : 'running', ' · loop ', when(d.tickAt), ' · up ', when(d.startedAt, 'elapsed')),
           h('div', { class: 'meta' }, ...(c.self
             ? [`${d.repos} repos · `,h('a', { href: '#tasks', onclick: () => ((view.filter = 'queued'), (view.q = '')) }, `${d.queued} queued`), ' · ', h('a', { href: '#tasks', onclick: () => ((view.filter = 'blocked'), (view.q = '')) }, `${d.blocked} blocked`), ' · ', h('a', { href: '#tasks', onclick: () => ((view.filter = 'done'), (view.q = '')) }, `${d.delivered24h} delivered in 24h`)]
             : [`${d.repos} repos · ${d.queued} queued · ${d.blocked} blocked · ${d.delivered24h} delivered in 24h`])),
           d.running.length ? h('div', { class: 'stack', style: 'margin-top:8px' }, d.running.map((r) => h('div', null, ico('running', 'spin s-running', 12), ' ', h('b', null, r.repo), ' ', r.title, r.phase ? h('div', { class: 'meta' }, r.phase) : null))) : h('div', { class: 'meta' }, 'idle')]
        : h('div', { class: 'meta s-failed' }, c.error || 'offline', c.seenAt ? [' · last seen ', when(c.seenAt)] : ''),
    );
  }).concat([form]));
}

function activityStats() {
  const HR = 3600e3;
  const end = Math.ceil(Date.now() / HR) * HR;
  const hours = Array.from({ length: 24 }, (_, i) => ({ t: end - (24 - i) * HR, ok: 0, warn: 0, err: 0, info: 0 }));
  const tot = { ok: 0, warn: 0, err: 0, info: 0 };
  let last = 0;
  for (const a of S.activity) {
    const lv = tot[a.level] != null ? a.level : 'info';
    last = Math.max(last, a.t);
    const i = Math.floor((a.t - hours[0].t) / HR);
    if (i >= 0 && i < 24) { hours[i][lv]++; tot[lv]++; }
  }
  return { hours, tot, last, n: tot.ok + tot.warn + tot.err + tot.info };
}

function activityView() {
  const f = view.level || 'all';
  const st = activityStats();
  const all = [...S.activity].reverse();
  const ev = f === 'all' ? all : all.filter((a) => (a.level || 'info') === f);
  const done = st.tot.ok + st.tot.err;
  const rate = done ? Math.round((st.tot.ok / done) * 100) : null;
  const max = Math.max(1, ...st.hours.map((x) => x.ok + x.warn + x.err + x.info));
  const fmt = (t) => new Date(t).toLocaleTimeString([], { hour: 'numeric' });
  const chart = h(
    'div',
    { class: 'kpi wide' },
    h('div', { class: 'hbars', role: 'img', 'aria-label': 'Events per hour, last 24 hours' }, st.hours.map((x) => {
      const n = x.ok + x.warn + x.err + x.info;
      return h('div', { class: 'hb', title: `${fmt(x.t)}: ${n} event${n === 1 ? '' : 's'} (${x.ok} ok, ${x.warn} warn, ${x.err} error)`, style: `height:${n ? Math.max(8, (n / max) * 100) : 2}%` },
        ['err', 'warn', 'ok', 'info'].map((k) => (x[k] ? h('i', { class: `l-${k}`, style: `flex:${x[k]}` }) : null)));
    })),
    h('div', { class: 'haxis' }, h('span', null, '24h ago'), h('span', null, `${st.n} events · last 24h`), h('span', null, 'now')),
  );
  const seg = (k, label, n) => h('button', { class: `btn sm${f === k ? ' primary' : ''}`, onclick: () => ((view.level = k), render(true)) }, label, ' ', h('span', { class: 'cnt' }, n));
  const cls = { ok: 's-ok', warn: 's-active', err: 's-failed', info: 'muted' };
  return h('div', null,
    h('div', { class: 'kpis' },
      kpi('events in 24h', st.n),
      kpi('success rate', rate == null ? '–' : `${rate}%`, rate == null ? '' : rate >= 80 ? 's-delivered' : rate >= 50 ? 's-active' : 's-failed'),
      kpi('errors', st.tot.err, st.tot.err ? 's-failed' : ''),
      kpi('attempts in 24h', S.stats.attempts24h),
      chart),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;align-items:center' },
      seg('all', 'All', S.activity.length), seg('err', 'Errors', all.filter((a) => a.level === 'err').length), seg('warn', 'Warnings', all.filter((a) => a.level === 'warn').length), seg('ok', 'Success', all.filter((a) => a.level === 'ok').length), seg('info', 'Info', all.filter((a) => (a.level || 'info') === 'info').length),
      h('span', { class: 'grow' }), st.last ? h('span', { class: 'muted sm' }, 'last event ', when(st.last)) : null),
    activityList(ev, cls));
}

function activityList(ev, cls) {
  return h('div', { class: 'box' }, ev.length ? ev.map((a) => h('div', { class: 'row click', onclick: a.task && task(a.task) ? () => openTask(a.task) : null }, h('span', { class: cls[a.level] || '', style: 'margin-top:2px' }, ico(a.level === 'ok' ? 'check' : a.level === 'err' ? 'error' : a.level === 'warn' ? 'attention' : 'skipped', '', 14)), h('div', { class: 'grow' }, a.msg), h('span', { class: 'muted sm' }, when(a.t)))) : h('div', { class: 'empty' }, 'No activity yet.'));
}

// ───────── console (live output) ─────────
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const STAMP = /^\x01(\d+)\x02/;
function classify(s) {
  if (/^\s*→/.test(s)) return 'tool';
  if (/\b(error|failed|fatal|exception|traceback|panic|denied|cannot|ENOENT|EACCES)\b/i.test(s)) return 'err';
  if (/\b(warn(ing)?|deprecated|timed? ?out|retry|skipped)\b/i.test(s)) return 'warn';
  if (/\b(passed|success|ok|done|delivered|merged|created)\b/i.test(s)) return 'ok';
  if (/^\s*\[.*\]\s*$/.test(s)) return 'sys';
  return 'info';
}
function parseLog(text) {
  const lines = [];
  let prev = 0;
  for (const raw of text.split('\n')) {
    const m = STAMP.exec(raw);
    const body = (m ? raw.slice(m[0].length) : raw.replace(/^\d*\x02/, '')).replace(/\x01\d+\x02/g, '').replace(ANSI, '').replace(/\r/g, '');
    if (!body.trim() && !m) { if (lines.length) lines.at(-1).gap = true; continue; }
    const t = m ? +m[1] : 0;
    lines.push({ n: lines.length + 1, t, dt: t && prev ? t - prev : 0, body, lv: classify(body) });
    if (t) prev = t;
  }
  return lines;
}
const clock = (t) => new Date(t).toLocaleTimeString([], { hour12: false }) + '.' + String(t % 1000).padStart(3, '0');
const short = (ms) => (ms < 1000 ? `+${ms}ms` : ms < 60000 ? `+${(ms / 1000).toFixed(1)}s` : `+${Math.round(ms / 60000)}m`);

function makeConsole() {
  const st = { text: '', q: '', lv: new Set(), ts: 'rel', wrap: true, follow: true, err: '' };
  try { Object.assign(st, JSON.parse(localStorage.getItem('ab-console') || '{}'), { lv: new Set(), q: '', follow: true }); } catch { /* defaults */ }
  const save = () => { try { localStorage.setItem('ab-console', JSON.stringify({ ts: st.ts, wrap: st.wrap })); } catch { /* ignore */ } };
  const out = h('div', { class: 'con-out mono', tabindex: '0', role: 'log', 'aria-live': 'off' });
  const count = h('span', { class: 'muted sm' });
  const counts = { err: 0, warn: 0, ok: 0, tool: 0, info: 0, sys: 0 };
  let lines = [];
  let lastKey = '';

  const matches = (l) => (!st.lv.size || st.lv.has(l.lv)) && (!st.q || l.body.toLowerCase().includes(st.q.toLowerCase()));
  const hi = (body) => {
    if (!st.q) return body;
    const i = body.toLowerCase().indexOf(st.q.toLowerCase());
    if (i < 0) return body;
    const frag = document.createDocumentFragment();
    let pos = 0;
    const lo = body.toLowerCase(), q = st.q.toLowerCase();
    for (let j = lo.indexOf(q); j >= 0; j = lo.indexOf(q, pos)) {
      frag.append(body.slice(pos, j), h('mark', null, body.slice(j, j + q.length)));
      pos = j + q.length;
    }
    frag.append(body.slice(pos));
    return frag;
  };
  const stamp = (l) => (!l.t ? h('span', { class: 'c-ts' }) : st.ts === 'off' ? null : st.ts === 'abs' ? h('span', { class: 'c-ts', title: new Date(l.t).toLocaleString() }, clock(l.t)) : h('span', { class: 'c-ts', title: `${clock(l.t)} (${new Date(l.t).toLocaleDateString()})` }, l.dt ? short(l.dt) : clock(l.t)));

  function draw(force) {
    const shown = lines.filter(matches);
    const key = `${st.text.length}|${st.q}|${[...st.lv]}|${st.ts}|${st.wrap}|${st.err}`;
    if (!force && key === lastKey) return;
    lastKey = key;
    const stick = st.follow && true;
    out.classList.toggle('nowrap', !st.wrap);
    count.textContent = st.q || st.lv.size ? `${shown.length} of ${lines.length} lines` : `${lines.length} line${lines.length === 1 ? '' : 's'}`;
    const kids = shown.map((l) => h('div', { class: `cl l-${l.lv}${l.gap ? ' gap' : ''}` }, h('span', { class: 'c-n' }, String(l.n)), stamp(l), h('span', { class: 'c-b' }, hi(l.body) )));
    if (st.err) kids.push(h('div', { class: 'cl l-err' }, st.err));
    if (!kids.length) kids.push(h('div', { class: 'con-empty' }, lines.length ? 'No lines match.' : 'No output yet.'));
    out.replaceChildren(...kids);
    if (stick) out.scrollTop = out.scrollHeight;
  }
  const chip = (k, label) => {
    const b = h('button', { class: `btn sm chip c-${k}`, type: 'button', 'aria-pressed': 'false', onclick: () => { st.lv.has(k) ? st.lv.delete(k) : st.lv.add(k); b.setAttribute('aria-pressed', String(st.lv.has(k))); b.classList.toggle('on', st.lv.has(k)); draw(true); } }, label, ' ', h('span', { class: 'cnt' }, '0'));
    b.upd = () => (b.lastChild.textContent = String(counts[k]));
    return b;
  };
  const chips = [chip('err', 'Errors'), chip('warn', 'Warnings'), chip('ok', 'Success'), chip('tool', 'Tools'), chip('info', 'Other')];
  const search = h('input', { type: 'search', placeholder: 'Search output…', class: 'con-q', 'aria-label': 'Search output', oninput: (e) => { st.q = e.target.value.trim(); draw(true); } });
  const tsBtn = h('button', { class: 'btn sm', type: 'button', title: 'Cycle timestamp style', onclick: () => { st.ts = { rel: 'abs', abs: 'off', off: 'rel' }[st.ts] || 'rel'; save(); tsBtn.textContent = tsLabel(); draw(true); } });
  const tsLabel = () => ({ rel: 'Time: relative', abs: 'Time: clock', off: 'Time: off' }[st.ts] || 'Time: relative');
  tsBtn.textContent = tsLabel();
  const wrapBtn = h('button', { class: 'btn sm', type: 'button', onclick: () => { st.wrap = !st.wrap; save(); wrapBtn.textContent = st.wrap ? 'Wrap' : 'No wrap'; draw(true); } }, st.wrap ? 'Wrap' : 'No wrap');
  const follow = h('button', { class: `btn sm${st.follow ? ' primary' : ''}`, type: 'button', title: 'Keep scrolled to the newest line', onclick: () => { st.follow = !st.follow; follow.classList.toggle('primary', st.follow); if (st.follow) out.scrollTop = out.scrollHeight; } }, 'Follow');
  out.addEventListener('scroll', () => {
    const atEnd = out.scrollTop + out.clientHeight >= out.scrollHeight - 24;
    if (atEnd !== st.follow) { st.follow = atEnd; follow.classList.toggle('primary', atEnd); }
  });
  const dl = h('button', { class: 'btn sm', type: 'button', onclick: () => { const a = h('a', { href: URL.createObjectURL(new Blob([plain()], { type: 'text/plain' })), download: `${drawerId || 'output'}.log` }); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000); } }, 'Save');
  const plain = () => lines.filter(matches).map((l) => `${l.t ? clock(l.t) + ' ' : ''}${l.body}`).join('\n');

  const root = h('div', { class: 'console' },
    h('div', { class: 'con-bar' }, search, ...chips),
    h('div', { class: 'con-bar' }, tsBtn, wrapBtn, follow, dl, h('span', { class: 'grow' }), count),
    out);
  root.setText = (text) => {
    st.err = '';
    if (text === st.text && lines.length) return;
    st.text = text;
    lines = parseLog(text);
    for (const k of Object.keys(counts)) counts[k] = 0;
    for (const l of lines) counts[l.lv]++;
    chips.forEach((c) => c.upd());
    draw(true);
  };
  root.setError = (m) => { st.err = m; draw(true); };
  root.plain = plain;
  draw(true);
  return root;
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
  logEl = makeConsole();
  $('#drawer').classList.add('on');
  $('#scrim').classList.add('on');
  $('#drawer').setAttribute('aria-hidden', 'false');
  renderDrawer();
  const poll = async () => {
    if (!drawerId) return;
    try {
      const r = await api(`/api/tasks/${drawerId}/log`);
      logEl.setText(r.text || '');
    } catch (e) {
      logEl.setError(`Could not load output (${e.message}). Retrying…`);
    }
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
    a.prUrl ? h('div', { class: 'meta' }, h('a', { href: a.prUrl, target: '_blank', rel: 'noreferrer' }, a.prUrl), copyBtn(() => a.prUrl)) : null,
    a.detail ? h('div', null, copyBtn(() => a.detail), h('pre', { class: 'log mono', style: 'max-height:160px;margin-top:6px' }, a.detail)) : null,
  ));
  el.replaceChildren(
    h('div', { class: 'dh' }, h('div', { style: 'display:flex;gap:8px;align-items:center' }, badge(t.status), h('span', { class: 'label' }, t.repo), h('span', { class: 'label' }, t.source), h('span', { class: 'mono muted' }, t.id), copyBtn(() => t.id), h('span', { class: 'grow' }), h('button', { class: 'btn sm icon', onclick: closeDrawer, 'aria-label': 'Close' }, '✕')), h('div', { class: 'title', style: 'font-size:16px;margin-top:8px' }, t.title), h('div', { style: 'display:flex;gap:8px;margin-top:10px' }, acts), t.phase && t.status === 'running' ? h('div', { class: 'shimmer' }) : null, t.phase ? h('div', { class: 'meta' }, t.phase) : null),
    h('div', { class: 'db' },
      t.note ? h('div', { class: t.status === 'blocked' ? 's-blocked' : 'muted' }, t.note) : null,
      t.evidence?.length ? [h('h3', null, 'Screenshot'), t.evidence.map((f) => h('a', { href: `/evidence/${f}`, target: '_blank' }, h('img', { class: 'shot', src: `/evidence/${f}`, alt: 'Result screenshot' })))] : null,
      h('h3', null, 'Request'), h('div', { class: 'prompt' }, t.prompt),
      t.attempts.length ? [h('h3', null, 'Attempts'), h('div', { class: 'tl' }, tl)] : null,
      h('h3', null, 'Live output', copyBtn(() => logEl?.plain() || '')), logEl),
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
  const running = live && !stalled && !S.computer.paused && S.computer.running.length > 0;
  pill.onclick = running ? () => showTasks('running') : () => (location.hash = '#activity');
  pill.onkeydown = (e) => e.key === 'Enter' && pill.onclick();
  pill.setAttribute('role', 'button');
  pill.tabIndex = 0;
  pill.title = running ? 'Show the running tasks' : 'Show recent activity';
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
    if (e.key === 'Escape') {
      if ($('#newtask').open) $('#newtask').close();
      closeDrawer();
      return;
    }
    if (e.target.matches('input,textarea,select') || e.metaKey || e.ctrlKey) return;
    if (e.key === '/') {
      const q = $('#tq');
      if (q && !$('#newtask').open) (e.preventDefault(), q.focus(), q.select());
      return;
    }
    if (e.key === 'c' && S) (e.preventDefault(), newTask());
    if (e.key === 'g') { location.hash = '#home'; setTimeout(() => $('#goal')?.focus(), 0); e.preventDefault(); }
  });
  const apply = (s) => { S = s; render(); };
  $('#view').replaceChildren(h('div', { class: 'box' }, h('div', { class: 'empty loading' }, 'Loading…')));
  api('/api/state').then((s) => { S = s; route(); }).catch((e) => {
    // 401 swaps in the login form (no #view), so only show the error when the page is still there.
    if ($('#view') && !S) $('#view').replaceChildren(h('div', { class: 'box' }, h('div', { class: 'empty err' }, `Could not load the runner state (${e.message}). Retrying as the connection comes back…`)));
  });
  const es = new EventSource('/api/events');
  es.addEventListener('state', (e) => { live = true; apply(JSON.parse(e.data)); });
  es.onerror = () => { live = false; render(true); };
}
// ───────── global context menu (self-contained) ─────────
(() => {
  let menu = null;
  const copy = (text, msg = 'Copied') => navigator.clipboard.writeText(text).then(() => toast(msg), () => toast('Copy failed', true));
  function closeMenu() {
    if (!menu) return;
    menu.remove();
    menu = null;
  }
  function itemsFor(target) {
    const items = [];
    const sel = String(getSelection() || '').trim();
    if (sel) items.push({ label: 'Copy', run: () => copy(sel) });
    const a = target.closest('a[href]');
    if (a && !sel) {
      items.push({ label: 'Open link in new tab', run: () => window.open(a.href, '_blank', 'noopener,noreferrer') });
      items.push({ label: 'Copy link address', run: () => copy(a.href) });
    }
    const tEl = target.closest('[data-task]');
    const t = tEl && S && task(tEl.dataset.task);
    if (t) {
      items.push({ label: 'Open task', run: () => openTask(t.id) });
      items.push({ label: 'Copy task id', run: () => copy(t.id) });
      if (t.status === 'inbox') items.push({ label: 'Approve', run: () => act(`/api/tasks/${t.id}/approve`, {}, 'Approved') });
      if (t.status === 'blocked' || t.status === 'cancelled') items.push({ label: 'Retry', run: () => act(`/api/tasks/${t.id}/retry`, {}, 'Queued again') });
      if (['inbox', 'queued', 'running', 'blocked'].includes(t.status)) items.push({ label: 'Cancel task', run: () => act(`/api/tasks/${t.id}/cancel`, {}, 'Cancelled') });
    }
    const pEl = target.closest('[data-provider]');
    if (pEl) {
      const p = S && S.providers.find((x) => x.id === pEl.dataset.provider);
      items.push({ label: 'Copy provider name', run: () => copy(pEl.dataset.pname || pEl.dataset.provider) });
      if (pEl.dataset.signup) items.push({ label: 'Open API key page', run: () => window.open(pEl.dataset.signup, '_blank', 'noopener,noreferrer') });
      if (p && p.health.status !== 'no-key' && p.health.status !== 'disabled') items.push({ label: 'Test now', run: () => act(`/api/providers/${p.id}/probe`, {}, `Checked ${p.name}`) });
    }
    if (!items.length || !sel) {
      if (items.length) items.push({ sep: true });
      if (S) items.push({ label: 'New task', run: () => newTask() });
      if (S) items.push({ label: S.computer.paused ? 'Resume work' : 'Pause work', run: () => $('#pause')?.click() });
      items.push({ label: 'Toggle theme', run: () => $('#theme')?.click() });
      items.push({ label: 'Reload', run: () => location.reload() });
    }
    return items;
  }
  function openMenu(x, y, items) {
    closeMenu();
    menu = h('div', { class: 'ctxmenu', role: 'menu', 'aria-label': 'Context menu' });
    for (const it of items) {
      if (it.sep) { menu.append(h('div', { class: 'ctx-sep', role: 'separator' })); continue; }
      const b = h('button', { class: 'ctx-item', role: 'menuitem', type: 'button', tabindex: '-1' }, it.label);
      b.addEventListener('click', () => { closeMenu(); it.run(); });
      menu.append(b);
    }
    menu.style.visibility = 'hidden';
    document.body.append(menu);
    const r = menu.getBoundingClientRect();
    menu.style.left = Math.max(4, Math.min(x, innerWidth - r.width - 4)) + 'px';
    menu.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
    menu.style.visibility = '';
    menu.querySelector('.ctx-item')?.focus();
  }
  document.addEventListener('contextmenu', (e) => {
    const t = e.target instanceof Element ? e.target : e.target?.parentElement;
    if (!t || t.closest('input,textarea,select,[contenteditable]')) return closeMenu();
    if (t.closest('a[href]') && String(getSelection() || '').trim()) return closeMenu();
    if (t.closest('.ctxmenu')) return e.preventDefault();
    e.preventDefault();
    openMenu(e.clientX, e.clientY, itemsFor(t));
  });
  document.addEventListener('keydown', (e) => {
    if (!menu) return;
    const els = [...menu.querySelectorAll('.ctx-item')];
    const i = els.indexOf(document.activeElement);
    const go = (n) => (e.preventDefault(), e.stopPropagation(), els[(n + els.length) % els.length]?.focus());
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
    else if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'Tab') closeMenu();
    else if (e.key === 'Enter' || e.key === ' ') { if (i >= 0) { e.preventDefault(); e.stopPropagation(); els[i].click(); } }
  }, true);
  document.addEventListener('mousedown', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); }, true);
  addEventListener('scroll', closeMenu, true);
  addEventListener('resize', closeMenu);
  addEventListener('blur', closeMenu);
})();

boot();
