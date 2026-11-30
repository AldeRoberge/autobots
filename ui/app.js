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
  add(e, kids);
  if ((tag === 'button' || tag === 'a') && e.classList.contains('btn') && !e.classList.contains('icon') && !e.querySelector('svg')) {
    const n = btnIcon(e.textContent);
    if (n) e.prepend(ico(n, '', e.classList.contains('sm') ? 13 : 15), ' ');
  }
  return e;
}
// Every labelled button gets the icon for its label, so no call site has to ask for one. Labels that start with a symbol
// or an emoji, and ones that end in "…" (a job in progress shows its own spinner), are left alone.
const BTN_ICONS = [
  [/^fetch\b/i, 'fetch'], [/^pull\b/i, 'pull'], [/^push\b/i, 'push'], [/^commit\b/i, 'commit'],
  [/^(refresh|reload)\b/i, 'refresh'], [/^(new|add)\b/i, 'plus'], [/^copied/i, 'check'], [/^copy/i, 'copy'],
  [/^(remove|delete|clear)\b/i, 'trash'], [/^(resume|continue|test now)\b/i, 'play'], [/^(pause|keep open)\b/i, 'pause'],
  [/^stop\b/i, 'stop'], [/^cancel\b/i, 'cancelled'], [/^save\b/i, 'save'], [/^(send|plan it)\b/i, 'send'],
  [/^merge\b/i, 'merge'], [/^deploy/i, 'deploy'], [/^(retry|reset)/i, 'undo'], [/^(approve|queue)\b/i, 'check'],
  [/^(show more|history)\b/i, 'history'], [/^open\b/i, 'external'], [/^sign in/i, 'login'], [/^(edit caps|set a cap)\b/i, 'edit'],
  [/^(wrap|no wrap)\b/i, 'wrap'], [/^why\b/i, 'info'],
];
/** Change a button's label and keep its icon in step with it. */
function relabel(b, text) {
  const n = btnIcon(text);
  b.replaceChildren(...(n ? [ico(n, '', b.classList.contains('sm') ? 13 : 15), ' '] : []), text);
}
function btnIcon(label) {
  const t = String(label || '').trim();
  if (!t || t.endsWith('…') || !/^\p{L}/u.test(t)) return '';
  for (const [re, n] of BTN_ICONS) if (re.test(t)) return n;
  return '';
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
  pr: '<circle cx="4" cy="3.5" r="1.6"/><circle cx="4" cy="12.5" r="1.6"/><circle cx="12" cy="12.5" r="1.6"/><path d="M4 5.1v5.8M12 10.9V6.5c0-1.2-.8-2-2-2H7.5M9 3l-1.6 1.5L9 6"/>',
  veto: '<circle cx="8" cy="8" r="6"/><path d="M3.8 12.2l8.4-8.4"/>',
  undo: '<path d="M5.5 3.5L2.5 6.5l3 3"/><path d="M2.5 6.5h7a3.5 3.5 0 0 1 0 7H7"/>',
  chevron: '<path d="M6 3.5L10.5 8 6 12.5"/>',
  more: '<circle cx="3.5" cy="8" r="1" fill="currentColor"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="12.5" cy="8" r="1" fill="currentColor"/>',
  fetch: '<path d="M8 2.5v7M4.8 6.8L8 10l3.2-3.2"/><path d="M3 12.5h10"/>',
  pull: '<path d="M8 2.5v8.5M4.8 8L8 11.2 11.2 8"/><path d="M3 13.5h10"/>',
  push: '<path d="M8 11V2.5M4.8 5.7L8 2.5l3.2 3.2"/><path d="M3 13.5h10"/>',
  commit: '<circle cx="8" cy="8" r="2.6"/><path d="M1.5 8h3.9M10.6 8h3.9"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.6-3.7"/><path d="M13 2.5v3h-3"/>',
  plus: '<path d="M8 3v10M3 8h10"/>',
  copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5v-2c0-.8-.7-1.5-1.5-1.5H4c-.8 0-1.5.7-1.5 1.5v5c0 .8.7 1.5 1.5 1.5h1.5"/>',
  trash: '<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>',
  play: '<path d="M5 3l8 5-8 5z"/>',
  pause: '<path d="M5.5 3.5v9M10.5 3.5v9"/>',
  stop: '<rect x="4" y="4" width="8" height="8" rx="1.2"/>',
  save: '<path d="M3 3.5c0-.3.2-.5.5-.5H10l3 3v6.5c0 .3-.2.5-.5.5h-9a.5.5 0 0 1-.5-.5z"/><path d="M5.5 3v3h4M5.5 13v-3.5h5V13"/>',
  send: '<path d="M2.5 8L13.5 2.5 9 13.5 7.5 9z"/><path d="M7.5 9l6-6.5"/>',
  merge: '<circle cx="4" cy="3.5" r="1.6"/><circle cx="4" cy="12.5" r="1.6"/><circle cx="12" cy="8" r="1.6"/><path d="M4 5.1v5.8M4 6c0 1.4 1.5 2 6.4 2"/>',
  deploy: '<path d="M8 14V6.5M5 9.5l3-3 3 3"/><path d="M5.5 2.5c1.5-.7 3.5-.7 5 0"/>',
  history: '<path d="M2.5 8a5.5 5.5 0 1 0 1.7-4"/><path d="M2.5 2.5v3h3M8 5v3.2l2 1.2"/>',
  external: '<path d="M9 2.5h4.5V7M13.5 2.5L7.5 8.5"/><path d="M11.5 9.5v3c0 .5-.4 1-1 1h-7c-.6 0-1-.5-1-1v-7c0-.6.4-1 1-1h3"/>',
  login: '<path d="M6.5 2.5h5c.6 0 1 .4 1 1v9c0 .6-.4 1-1 1h-5"/><path d="M2.5 8h7M7 5.2L9.8 8 7 10.8"/>',
  edit: '<path d="M10.5 3l2.5 2.5L6 12.5l-3.2.7.7-3.2z"/>',
  wrap: '<path d="M2.5 4h11M2.5 8h8a2 2 0 0 1 0 4H8.5M10 10.5L8.5 12 10 13.5M2.5 12h3"/>',
  repo: '<path d="M2 4.5c0-.8.7-1.5 1.5-1.5h3l1.5 1.5h4.5c.8 0 1.5.7 1.5 1.5v6c0 .8-.7 1.5-1.5 1.5h-9c-.8 0-1.5-.7-1.5-1.5z"/>',
};
Object.assign(ICONS, {
  bolt: '<path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z"/>',
  info: '<circle cx="8" cy="8" r="6"/><path d="M8 7.3v3.7M8 4.9v.1"/>',
  close: '<path d="M4 4l8 8M12 4l-8 8"/>',
  sparkle: '<path d="M8 2l1.6 4.4L14 8l-4.4 1.6L8 14l-1.6-4.4L2 8l4.4-1.6z"/>',
  key: '<circle cx="5" cy="11" r="3"/><path d="M7.2 8.8 13.5 2.5M11 5l2 2M12.5 3.5l1.5 1.5"/>',
  pin: '<path d="M8 14.5s4.5-4.2 4.5-8a4.5 4.5 0 0 0-9 0c0 3.8 4.5 8 4.5 8z"/><circle cx="8" cy="6.5" r="1.5"/>',
  tool: '<path d="M9.5 2.5a3.5 3.5 0 0 0-3.4 4.6L2.7 10.5a1.4 1.4 0 0 0 2 2l3.4-3.4a3.5 3.5 0 0 0 4.6-3.4l-2 2-2-.5-.5-2z"/>',
  arrowUp: '<path d="M8 13V3M4.5 6.5 8 3l3.5 3.5"/>',
  arrowDown: '<path d="M8 3v10M4.5 9.5 8 13l3.5-3.5"/>',
  theme: '<circle cx="8" cy="8" r="6"/><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor"/>',
});
// One icon scale for the whole app: small (14), normal (16), large (20). Call sites may pass any size; it snaps to the nearest.
function ico(n, cls = '', size = 16) {
  const px = size <= 14 ? 14 : size <= 16 ? 16 : 20;
  const e = document.createElementNS(NS, 'svg');
  e.setAttribute('viewBox', '0 0 16 16');
  e.setAttribute('width', px);
  e.setAttribute('height', px);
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
/** Time left until a future moment: "in 42m". */
function until(t) {
  const s = Math.round((t - Date.now()) / 1000);
  if (s < 5) return 'any moment';
  if (s < 60) return `in ${s}s`;
  if (s < 3600) return `in ${Math.ceil(s / 60)}m`;
  if (s < 86400) return `in ${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m`;
  return `in ${Math.floor(s / 86400)}d`;
}
function elapsed(t) {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 3600 ? `${Math.floor(s / 60)}m ${pad(s % 60)}s` : `${Math.floor(s / 3600)}h ${pad(Math.floor((s % 3600) / 60))}m`;
}
const fmtWhen = (t, mode) => (mode === 'ago' ? ago(t) : mode === 'in' ? until(t) : elapsed(t));
const when = (t, mode = 'ago') => h('span', { 'data-t': t, 'data-m': mode, title: new Date(t).toLocaleString() }, fmtWhen(t, mode));
function tick() {
  for (const e of document.querySelectorAll('[data-t]')) e.textContent = fmtWhen(+e.dataset.t, e.dataset.m);
}
setInterval(tick, 1000);

// ───────── spinners, progress and timing ─────────
/** A small spinning ring. Shown wherever work is in flight, so nothing looks frozen. */
function spinner(size = 14, label = 'Working') {
  return h('span', { class: 'spinner', role: 'status', 'aria-label': label, style: `width:${size}px;height:${size}px` });
}
/** 75s → "1m 15s", 3900000 → "1h 05m". */
function fmtDur(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${pad(s % 60)}s` : `${Math.floor(m / 60)}h ${pad(m % 60)}m`;
}
/** Average duration of a stage on this computer, or null when none has finished yet. */
const stageAvg = (key) => S?.timing?.[key]?.avgMs ?? null;

/**
 * Where an attempt stands. Time already spent is measured; time still to come is the average of
 * earlier finished stages with the same key. `known` stays false until there is history to use.
 */
function analyse(a) {
  const now = Date.now();
  const rows = (a.steps || []).map((s) => ({ s, est: stageAvg(s.key), dur: s.startedAt ? (s.endedAt ?? now) - s.startedAt : 0 }));
  let spent = 0, left = 0, known = true, over = false, got = 0, live = 0, n = 0;
  for (const { s, est, dur } of rows) {
    if (s.state === 'skipped') continue;
    n++;
    if (s.state === 'done') { spent += dur; got++; }
    else if (s.state === 'running') {
      spent += dur;
      live++;
      if (est == null) known = false;
      else if (dur > est) over = true;
      else left += est - dur;
    } else if (s.state === 'pending') {
      if (est == null) known = false;
      else left += est;
    }
  }
  const total = spent + left;
  const share = known && total > 0 ? spent / total : n ? (got + live / 2) / n : 0;
  return { rows, spent, left: known ? left : null, known, over, elapsed: now - a.startedAt, pct: Math.min(a.endedAt ? 1 : 0.97, share) };
}
/** A run's typical length, from delivered attempts on this computer. */
function typicalRun() {
  let n = 0, sum = 0;
  for (const t of S?.tasks ?? []) for (const a of t.attempts) if (a.outcome === 'delivered' && a.endedAt) { sum += a.endedAt - a.startedAt; n++; }
  return n ? { ms: sum / n, n } : null;
}
/** Position in the queue, in the same order the runner picks work: priority, then age. */
function queuePosition(t) {
  const q = S.tasks.filter((x) => x.status === 'queued').sort((a, b) => a.priority - b.priority || a.created - b.created);
  const i = q.findIndex((x) => x.id === t.id);
  return i < 0 ? null : { at: i + 1, of: q.length };
}
/** A bar whose estimate ran out sweeps quickly left to right instead of sitting near the end, so you can see it is still working.
 *  The sweep's start is tied to the clock, so a bar that is rebuilt every second keeps one steady rhythm. */
const OVER_MS = 900;
const overDelay = () => `animation-delay:-${Date.now() % OVER_MS}ms`;
const ETA_HELP = 'Estimates are the average of earlier finished stages on this computer. The first runs of a stage have no estimate.';
/** The bar and its line of numbers for one running attempt. Re-rendered every second by tickLive(). */
function progressLine(t, a) {
  const p = analyse(a);
  const eta = !p.known ? 'estimating…' : p.over ? 'longer than usual' : p.left > 0 ? `about ${fmtDur(p.left)} left` : 'finishing';
  return h('div', { class: 'pline', 'data-live': `bar|${t.id}|${a.n}`, title: `${Math.round(p.pct * 100)}% done. ${ETA_HELP} Click for every stage.`, onclick: (e) => { e.stopPropagation(); if (drawerId === t.id) $('#ptree')?.scrollIntoView({ behavior: 'smooth', block: 'start' }); else openTask(t.id); } },
    h('div', { class: `bar${p.over ? ' over' : ''}` }, h('i', { style: p.over ? overDelay() : `width:${Math.round(p.pct * 100)}%` })),
    h('span', { class: 'muted sm nowrap' }, `${Math.round(p.pct * 100)}% · `, h('span', { 'data-t': a.startedAt, 'data-m': 'elapsed' }, fmtDur(p.elapsed)), ' elapsed · ', eta));
}
/** Keeps the live bars and trees moving without a server push. */
function tickLive() {
  for (const el of document.querySelectorAll('[data-live]')) {
    const [kind, id, n] = el.dataset.live.split('|');
    const t = task(id);
    if (!t) continue;
    if (kind === 'bar') {
      const a = t.attempts.find((x) => x.n === +n);
      if (a && !a.endedAt) el.replaceWith(progressLine(t, a));
    } else if (kind === 'tree') el.replaceWith(taskTree(t));
  }
}
setInterval(tickLive, 1000);

/** Disable a button and show a spinner on it until the action finishes. */
async function busy(btn, fn) {
  if (!btn || btn.dataset.busy) return;
  btn.dataset.busy = '1';
  btn.disabled = true;
  const sp = spinner(12, 'Working');
  btn.prepend(sp, ' ');
  try {
    return await fn();
  } finally {
    delete btn.dataset.busy;
    sp.remove();
    btn.disabled = false;
  }
}

// ───────── api ─────────
// Requests in flight drive the thin bar under the header. It appears only if a request takes over 150 ms.
let inflight = 0;
let busyTimer = 0;
function busyBar() {
  clearTimeout(busyTimer);
  busyTimer = setTimeout(() => $('#busy')?.classList.toggle('on', inflight > 0), 150);
}
// Set when the page is the read-only copy on alderoberge.com/autobots (the Worker marks its API answers).
let hosted = false;
async function api(path, body, progress) {
  inflight++;
  busyBar();
  try {
    // Relative, so the same files work at / on this computer and under /autobots/ on the hosted copy.
    const r = await fetch(path.replace(/^\//, ''), { method: body !== undefined ? 'POST' : 'GET', headers: { 'content-type': 'application/json', 'x-autobots': '1' }, body: body !== undefined ? JSON.stringify(body) : undefined });
    progress?.('headers');
    if (r.headers.get('x-autobots-hosted')) hosted = true;
    if (r.status === 401 && hosted) {
      location.reload(); // the hosted session ended: the reload shows the Google sign-in page
      throw new Error('sign in required');
    }
    if (r.status === 401) {
      showLogin();
      throw new Error('sign in required');
    }
    let j;
    if (progress && r.body) {
      // Read the body in pieces so the first-load screen can show how much has arrived.
      const reader = r.body.getReader();
      const parts = [];
      let loaded = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        parts.push(value);
        loaded += value.length;
        progress('bytes', loaded);
      }
      try { j = JSON.parse(await new Blob(parts).text()); } catch { j = {}; }
    } else j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
    return j;
  } finally {
    inflight--;
    busyBar();
  }
}
/**
 * Our own confirm and prompt, in place of the browser's. Resolves to true / false, or, with `field`, to the typed text / null.
 *   title, message  what is about to happen, in plain words
 *   items           names it applies to, shown as a scrollable list under "applies to N projects"
 *   note            one more line of small print (what it will not do)
 *   field           { label, value, placeholder, multiline, required } asks for text
 *   tone            'danger' makes the confirm button red
 * Esc, the backdrop and Cancel all say no.
 */
function askDialog({ title, message, body, items, itemsLabel, note, field, tone = '', icon = 'attention', confirmLabel = 'OK', cancelLabel = 'Cancel', altLabel }) {
  return new Promise((resolve) => {
    const no = field ? null : false;
    const d = h('dialog', { class: `dlg ${tone}`, 'aria-labelledby': 'dlg-t' });
    let input = null;
    let err = null;
    let suggestBar = null;
    let startDraft = null;
    let done = false;
    const finish = (v) => { if (done) return; done = true; d.close(); d.remove(); resolve(v); };
    if (field) {
      input = h(field.multiline ? 'textarea' : 'input', { id: 'dlg-f', rows: field.multiline ? field.rows || 3 : null, placeholder: field.placeholder || '', value: field.multiline ? null : field.value || '' });
      if (field.multiline) input.value = field.value || '';
      err = h('div', { class: 'dlg-err', role: 'alert' });
      input.addEventListener('input', () => (err.textContent = ''));
      if (field.suggest) {
        // An AI draft for the field: filled in once it arrives (only if you have not started typing), and again on request.
        const status = h('span', { class: 'muted sm' });
        const again = h('button', { type: 'button', class: 'btn sm', onclick: () => draft(true) }, 'Write again');
        const draft = async (force) => {
          again.disabled = true;
          status.textContent = 'Writing a message with AI…';
          input.placeholder = 'Writing a message with AI…';
          try {
            const v = await field.suggest();
            if (done) return;
            if (force || !input.value.trim()) input.value = v;
            status.textContent = 'Written by AI from your changes. Edit it freely.';
          } catch (e) {
            if (done) return;
            status.textContent = `${e.message} Type your own below.`;
          } finally {
            if (!done) { again.disabled = false; input.placeholder = field.placeholder || ''; }
          }
        };
        suggestBar = h('div', { class: 'dlg-sug' }, status, h('span', { class: 'grow' }), again);
        startDraft = () => draft(false);
      }
      if (!field.multiline) input.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), d.querySelector('form').requestSubmit()));
    }
    d.append(h('form', {
      method: 'dialog',
      onsubmit: (e) => {
        e.preventDefault();
        if (!input) return finish(true);
        const v = input.value.trim();
        if (!v && field.required !== false) { err.textContent = `${field.label} cannot be empty.`; return input.focus(); }
        finish(v);
      },
    },
    h('div', { class: 'dlg-head' }, h('span', { class: 'dlg-ico' }, ico(icon, '', 18)), h('h3', { id: 'dlg-t' }, title)),
    message ? h('p', { class: 'dlg-msg' }, message) : null,
    body || null,
    items?.length ? h('div', { class: 'dlg-items' }, h('div', { class: 'dlg-items-h' }, itemsLabel || `Applies to ${items.length} ${items.length === 1 ? 'item' : 'items'}`), h('ul', null, items.map((n) => h('li', null, n)))) : null,
    field ? h('label', { for: 'dlg-f' }, field.label, input, err) : null,
    suggestBar,
    note ? h('p', { class: 'dlg-note' }, note) : null,
    h('div', { class: 'dlg-acts' },
      h('button', { type: 'button', class: 'btn', onclick: () => finish(no) }, cancelLabel),
      altLabel ? h('button', { type: 'button', class: 'btn', onclick: () => finish('alt') }, altLabel) : null,
      h('button', { type: 'submit', class: `btn ${tone === 'danger' ? 'danger-solid' : 'primary'}` }, confirmLabel))));
    d.addEventListener('cancel', (e) => (e.preventDefault(), finish(no)));
    d.addEventListener('mousedown', (e) => e.target === d && finish(no));
    document.body.append(d);
    d.showModal();
    (input || d.querySelector('button[type=submit]')).focus();
    input?.select?.();
    startDraft?.();
  });
}
/** A short notice. `action` adds one button to it (such as Undo), and keeps it up longer so there is time to press it. */
function toast(msg, err = false, action) {
  const t = h('div', { class: `toast${err ? ' err' : ''}${action ? ' has-act' : ''}`, role: 'status' }, h('span', { class: 'toast-msg' }, msg),
    action ? h('button', { type: 'button', class: 'btn sm toast-act', onclick: () => (t.remove(), action.run()) }, action.icon ? ico(action.icon, '', 12) : null, action.label) : null);
  $('#toasts').append(t);
  setTimeout(() => t.remove(), action ? 9000 : err ? 7000 : 3500);
}
const act = (p, body, okMsg) => api(p, body ?? {}).then(() => okMsg && toast(okMsg)).catch((e) => toast(e.message, true));

// ───────── buttons that run a slow job ─────────
// While the job runs the button shows a spinner, the elapsed time and a progress bar along its bottom edge.
// Jobs are keyed, so a button re-rendered mid-job still shows its spinner and cannot start the job twice.
const jobs = new Map(); // key -> { t0, expectMs }
const fmtMs = (ms) => (ms < 60000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60000)}m ${pad(Math.floor((ms % 60000) / 1000))}s`);
function paintJobs() {
  for (const b of document.querySelectorAll('button[data-job]')) {
    const j = jobs.get(b.dataset.job);
    if (!j) continue;
    const ms = Date.now() - j.t0;
    const t = b.querySelector('.job-t');
    const bar = b.querySelector('.job-bar');
    if (t) t.textContent = fmtMs(ms);
    // expectMs is an estimate, so the bar stops at 97% until the job really ends.
    if (bar) {
      const over = ms > j.expectMs; // past its estimate: sweep instead of waiting at 97%
      if (over && !bar.classList.contains('over')) bar.style.animationDelay = `-${Date.now() % OVER_MS}ms`;
      bar.classList.toggle('over', over);
      bar.style.width = over ? '' : `${Math.min(97, (ms / j.expectMs) * 100)}%`;
    }
  }
}
setInterval(paintJobs, 200);
/** A button for a slow job. `run` is async and reports its own outcome; a thrown error becomes an error toast. */
function jobButton({ key, label, cls = 'btn sm', disabled = false, expectMs = 8000, run }) {
  const b = h('button', { class: cls, type: 'button', 'data-job': key });
  const paint = () => {
    const j = jobs.get(key);
    b.classList.toggle('busy', !!j);
    if (j) {
      b.disabled = true;
      b.replaceChildren(ico('running', 'spin', 13), h('span', null, label), h('span', { class: 'job-t mono sm' }, fmtMs(Date.now() - j.t0)), h('i', { class: 'job-bar', style: 'width:0' }));
      b.title = `Working… ${fmtMs(Date.now() - j.t0)} elapsed`;
    } else {
      b.disabled = disabled;
      relabel(b, label);
      b.title = '';
    }
  };
  b.paintNow = paint; // lets paintAllFor repaint this button when its job starts or ends
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (jobs.has(key)) return;
    jobs.set(key, { t0: Date.now(), expectMs });
    paintAllFor(key);
    try {
      await run();
    } catch (x) {
      toast(x.message, true);
    } finally {
      jobs.delete(key);
      paintAllFor(key);
    }
  });
  paint();
  return b;
}
function paintAllFor(key) {
  for (const x of document.querySelectorAll('button[data-job]')) if (x.dataset.job === key) x.paintNow?.();
}

// "Test now" on a provider. The server's probe times out after 20s, and it answers 200 even when the provider
// is down, so the real result is read back from the provider's health and reported here.
const PROBE_TIMEOUT_MS = 20000;
const probeExpectMs = (hl) => (hl?.latencyMs ? Math.min(PROBE_TIMEOUT_MS, Math.max(2000, Math.round(hl.latencyMs * 1.5))) : 8000);
// The last test of each provider this page session, so "Make them better" can keep saying what it found.
// A test does not touch the call history those rows are judged on, so without this a test looks like it did nothing.
const probeSeen = new Map(); // provider id -> { ok, at, text }
async function testProvider(p) {
  const t0 = Date.now();
  const { health: hl } = await api(`/api/providers/${p.id}/probe`, {});
  const took = fmtMs(Date.now() - t0);
  const ok = hl?.status === 'ok';
  probeSeen.set(p.id, { ok, at: Date.now(), text: ok ? `works, ${hl.latencyMs} ms` : `failed, ${hl?.lastError?.message || hl?.status || 'no answer'}` });
  if (ok) toast(`${p.name} works: ${hl.latencyMs} ms (checked in ${took})`);
  else toast(`${p.name} is failing: ${hl?.lastError?.message || hl?.status || 'no answer'} (checked in ${took})`, true);
  render(true);
}

// ───────── clipboard ─────────
// getText is a function so the copied text is read at click time (e.g. the live log, which keeps changing).
function copyBtn(getText) {
  const b = h('button', { class: 'btn sm copy', type: 'button', title: 'Copy to clipboard' }, 'Copy');
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(getText());
      relabel(b, 'Copied!');
    } catch {
      relabel(b, 'Copy failed');
    }
    setTimeout(() => relabel(b, 'Copy'), 1500);
  });
  return b;
}

// ───────── state ─────────
let S = null;
const HOSTED_POLL_MS = 30_000;
/** The runner publishes at most every 2 minutes, so a copy older than this means it stopped. */
const HOSTED_STALE_MS = 10 * 60_000;
let live = false;
const pageStart = Date.now();
let lostAt = null; // when the event stream last dropped (null while connected)
let lastOkAt = 0; // last time a state update arrived
const openKeys = new Set();
/** "Needs you to <action>" for a blocked task or report, with the reason under it; older runners send only a note. */
const askLine = (x) => (x.ask ? `Needs you to ${x.ask.to}` : 'Needs you');
const askWhy = (x) => x.ask?.why || x.note;
const STATUS = { inbox: 'Inbox', queued: 'Queued', running: 'Running', delivered: 'Delivered', blocked: 'Blocked', cancelled: 'Cancelled', planning: 'Planning', active: 'In progress', done: 'Done', attention: 'Needs you', failed: 'Failed', skipped: 'Skipped', error: 'Error' };
const badge = (s) => h('span', { class: `st s-${s}` }, ico(s, s === 'running' || s === 'planning' ? 'spin' : '', 12), STATUS[s] || s);
const task = (id) => S.tasks.find((t) => t.id === id);
// A delivered task says how it landed: merged into the default branch, a pull request, or a branch.
function taskBadge(t) {
  // t.merged is recorded when a change reaches the default branch (by autobots or by the Merge button).
  if (t.merged) return h('span', { class: 'st s-delivered merged', title: `Merged into ${t.merged.branch || 'main'}${t.merged.commit ? ' as ' + t.merged.commit.slice(0, 7) : ''}${t.merged.by === 'you' ? ' by you' : ''}` }, ico('done', '', 12), 'Merged');
  if (t.status !== 'delivered') return badge(t.status);
  const a = [...t.attempts].reverse().find((x) => x.outcome === 'delivered');
  const base = S?.repos?.find((r) => r.name === t.repo)?.defaultBranch || 'main';
  const how = a?.delivered === 'merge' ? ['Merged', `Merged into ${base}${a.commit ? ' as ' + a.commit.slice(0, 7) : ''}`] : a?.delivered === 'pr' ? ['PR open', 'Delivered as a pull request, not merged yet'] : a?.delivered === 'branch' ? ['On branch', `Left on branch ${a.branch || ''}, not merged`] : null;
  if (!how) return badge(t.status);
  return h('span', { class: `st s-delivered${a.delivered === 'merge' ? ' merged' : ''}`, title: how[1] }, ico(a.delivered === 'merge' ? 'done' : 'delivered', '', 12), how[0]);
}
const isOpen = (t) => ['inbox', 'queued', 'running'].includes(t.status);
const byNew = (a, b) => b.updated - a.updated;

// Which project a task, idea or goal item is about. Always shown first so a card is never ambiguous.
// Clicking it lists every task for that project.
function repoTag(name) {
  const r = S?.repos?.find((x) => x.name === name);
  const tip = ['Project: ' + name, r?.remote ? 'origin: ' + r.remote : r ? 'no origin (local only)' : 'not found on disk', 'Click to see all tasks for this project'].join('\n');
  return h('button', { type: 'button', class: 'repo', title: tip, 'aria-label': 'Project ' + name + ', show its tasks', onclick: (e) => { e.stopPropagation(); e.preventDefault(); showRepo(name); } },
    ico('repo', '', 12), h('span', null, name), r?.remote && r.remote.split('/').pop().toLowerCase() !== name.split('/').pop().toLowerCase() ? h('span', { class: 'repo-r' }, r.remote) : null);
}
// A project name anywhere opens that project's page: its agents, what needs you, what is next and what landed.
function showRepo(name) {
  if (drawerId) closeDrawer();
  view.project = name;
  location.hash = `#project/${encodeURIComponent(name)}`;
}
// Project picker shared by Tasks and Ideas: narrows the list to one repo.
function repoPicker(items) {
  // Your project order (A to Z until you set one), then any project no longer on disk, A to Z.
  const names = [...new Set([...(S.repos || []).map((r) => r.name), ...items.map((x) => x.repo).sort((a, b) => a.localeCompare(b))])];
  const n = (name) => items.filter((x) => x.repo === name).length;
  return h('select', { class: 'repo-pick', 'aria-label': 'Project', title: 'Show only one project', onchange: (e) => ((view.repo = e.target.value || ''), render(true)) },
    h('option', { value: '', selected: !view.repo }, `All projects (${items.length})`),
    names.map((r) => h('option', { value: r, selected: view.repo === r }, `${r} (${n(r)})`)));
}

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
  // The hosted copy merges every computer that publishes, so say where each task lives and on which branch.
  if (t.computer) meta.push(h('span', null, 'on ', h('b', null, t.computer)));
  if (t.computer && t.status === 'running') meta.push(h('span', { class: 'mono' }, `autobots/${t.id}`));
  if (t.status === 'running' && a) meta.push(h('span', null, `attempt ${a.n} · `, when(a.startedAt, 'elapsed')));
  else if (t.attempts.length) meta.push(h('span', null, `${t.attempts.length} attempt${t.attempts.length > 1 ? 's' : ''}`));
  const gone = S?.repos && ['inbox', 'queued', 'blocked'].includes(t.status) && !S.repos.some((r) => r.name === t.repo);
  const line = gone ? 'Project not found on disk or ignored. This task will be cancelled.' : t.status === 'running' ? t.phase : t.status === 'blocked' && t.ask ? `${askLine(t)}. ${t.ask.why}` : t.note || t.phase || a?.reason;
  return h(
    'div',
    { class: `row${onClick ? ' click' : ''}`, 'data-task': t.id, onclick: onClick ? () => openTask(t.id) : null },
    h('span', { class: `row-ico s-${t.status}`, 'aria-hidden': 'true' }, ico(t.status, t.status === 'running' ? 'spin' : '')),
    h(
      'div',
      { class: 'grow' },
      h('div', { class: 'title' }, repoTag(t.repo), ' ', t.title, ' ', t.priority === 1 ? h('span', { class: 'label p1' }, 'p1') : null, ' ', t.source !== 'manual' ? h('span', { class: 'label' }, t.source) : null),
      h('div', { class: 'meta' }, ...meta),
      line ? h('div', { class: `meta row-note ${t.status === 'blocked' ? 's-blocked' : ''}`, title: String(line) }, line) : null,
      t.status === 'running' ? h('div', { class: 'shimmer' }) : null,
    ),
    h('div', { class: 'row-acts' }, rowActions(t), taskBadge(t)),
  );
}

// Inline per-row actions, mirroring the drawer and context menu. Clicks never open the drawer.
function rowActions(t) {
  const btn = (label, cls, path, ok) => h('button', { class: `btn sm ${cls}`, type: 'button', onclick: async (e) => { e.stopPropagation(); e.currentTarget.disabled = true; await act(`/api/tasks/${t.id}/${path}`, {}, ok); } }, label);
  const out = [];
  if (S?.hosted) return [copyBtn(() => t.id)]; // the read-only copy refuses every change
  if (t.status === 'inbox') out.push(btn('Approve', 'primary', 'approve', 'Approved'));
  if (t.status === 'blocked' || t.status === 'cancelled') out.push(btn('Retry', 'primary', 'retry', 'Queued again'));
  if (['inbox', 'queued', 'running', 'blocked'].includes(t.status)) out.push(btn('Cancel', 'danger', 'cancel', 'Cancelled'));
  out.push(copyBtn(() => t.id));
  return out;
}

function goalCard(g) {
  const key = `goal:${g.id}`;
  const items = g.items.map((it) => {
    const t = it.taskId ? task(it.taskId) : null;
    const st = it.state === 'task' ? t?.status || 'queued' : it.state;
    const text = t ? (t.status === 'blocked' && t.ask ? askLine(t) : null) || t.note || t.phase || t.attempts.at(-1)?.reason || it.reason : it.reason;
    return h(
      'li',
      { class: t ? 'click' : '', onclick: t ? () => openTask(t.id) : null },
      h('span', { class: `s-${st}`, style: 'margin-top:2px' }, ico(st, st === 'running' || st === 'planning' ? 'spin' : '')),
      h('div', { class: 'grow' }, repoTag(it.repo), t ? [' ', h('span', null, t.title)] : null, text ? h('div', { class: 'meta' }, text) : null),
      t ? taskBadge(t) : it.state === 'skipped' ? h('span', { class: 'label' }, 'not needed') : null,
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
  view.repo = '';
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
  // Your orchestrators (one per computer) report up to you first: who is working, and what needs you.
  frag.append(h('h2', { class: 'orch-title' }, tabIcon('team'), 'Reports from your computers', h('a', { href: '#team', class: 'sm', style: 'margin-left:auto;font-weight:400' }, 'All agents', ico('chevron', '', 14))), h('div', { class: 'orchs' }, (S.computers || []).map((c) => orchestratorCard(c, { compact: true }))));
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
  if (blocked.length) frag.append(h('h2', { class: 's-blocked' }, ico('blocked'), 'Needs your attention', blocked.length > 1 ? h('button', { class: 'btn sm primary', style: 'margin-left:auto', type: 'button', onclick: async (e) => { e.currentTarget.disabled = true; for (const t of blocked) await act(`/api/tasks/${t.id}/retry`, {}); toast(`Queued ${blocked.length} tasks again`); } }, 'Retry all') : null), h('div', { class: 'box' }, blocked.sort(byNew).map((t) => taskRow(t))));
  frag.append(h('h2', null, ico('running', run.length ? 'spin s-running' : ''), 'Running now'));
  frag.append(run.length ? h('div', { class: 'box' }, run.map((t) => taskRow(t))) : h('div', { class: 'box' }, h('div', { class: 'empty' }, S.computer.paused ? 'Paused. Press Resume to continue.' : S.computer.waiting ? [S.computer.waiting.text, S.computer.waiting.until ? [' The first one is back ', when(S.computer.waiting.until, 'in'), '.'] : null] : queued.length ? 'Starting the next task…' : 'Idle. Describe something above, or the scouts will find work.')));
  frag.append(h('h2', null, 'Goals', h('span', { class: 'cnt' }, S.goals.length)));
  frag.append(S.goals.length ? h('div', { class: 'stack' }, S.goals.map(goalCard)) : h('div', { class: 'box' }, h('div', { class: 'empty' }, 'Nothing yet. Type a request in the box above and the bots will plan it across every repo.')));
  frag.append(h('h2', null, ico('delivered', 's-delivered'), 'Delivered', h('span', { class: 'muted sm' }, 'what changed while you were away')));
  if (!delivered.length) frag.append(h('div', { class: 'box' }, h('div', { class: 'empty' }, 'Nothing delivered yet. Finished changes appear here, with screenshots when there are any.')));
  if (shots.length)
    frag.append(
      h(
        'div',
        { class: 'shots' },
        shots.map((t) => h('div', { class: 'card', 'data-task': t.id, onclick: () => openTask(t.id) }, h('img', { src: `evidence/${t.evidence.at(-1)}`, alt: `Screenshot for ${t.title}`, loading: 'lazy' }), h('div', { class: 'cb' }, h('div', { class: 'title' }, repoTag(t.repo), ' ', t.title), h('div', { class: 'meta' }, when(t.updated), ' · ', t.note || '')))),
      ),
    );
  if (rest.length) frag.append(h('div', { class: 'box', style: shots.length ? 'margin-top:12px' : '' }, rest.map((t) => taskRow(t))));
  return frag;
}

// Empty-state text per filter: say what the list is for and what to do next.
const EMPTY_HINT = {
  open: 'Nothing open right now. Describe a change above or click "New task".',
  running: 'Nothing is running right now. Queued tasks start on their own.',
  queued: 'The queue is empty. New tasks wait here until a bot picks them up.',
  blocked: 'Nothing needs you. Blocked tasks appear here with the reason.',
  done: 'No finished tasks yet. Delivered and cancelled tasks show up here.',
};
function tasksView() {
  const f = view.filter || 'open';
  const q = (view.q || '').toLowerCase();
  const sets = { open: (t) => isOpen(t), running: (t) => t.status === 'running', queued: (t) => t.status === 'queued' || t.status === 'inbox', blocked: (t) => t.status === 'blocked', done: (t) => t.status === 'delivered' || t.status === 'cancelled', all: () => true };
  const list = S.tasks.filter(sets[f]).filter((t) => !view.repo || t.repo === view.repo).filter((t) => !q || `${t.title} ${t.repo} ${t.id} ${t.source}`.toLowerCase().includes(q)).sort(sortFn('tasks'));
  const inRepo = (t) => !view.repo || t.repo === view.repo;
  const seg = (k, label) => h('button', { class: `btn sm${f === k ? ' primary' : ''}`, onclick: () => ((view.filter = k), render(true)) }, label, ' ', h('span', { class: 'cnt' }, S.tasks.filter(inRepo).filter(sets[k]).length));
  return h(
    'div',
    null,
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;align-items:center' }, seg('open', 'Open'), seg('running', 'Running'), seg('queued', 'Queued'), seg('blocked', 'Blocked'), seg('done', 'Done'), seg('all', 'All'), repoPicker(S.tasks.filter(sets[f])), sortPicker('tasks'), h('input', { id: 'tq', placeholder: 'Filter… (press /)', title: 'Filter by title, project, id or source',value: view.q || '', style: 'flex:1;min-width:140px;width:auto', oninput: (e) => ((view.q = e.target.value), render(true), $('#tq')?.focus(), $('#tq')?.setSelectionRange(99, 99)) }), S.tasks.some((t) => t.status === 'inbox') ? h('button', { class: 'btn', title: 'Queue every task waiting for approval', onclick: () => act('/api/inbox/approve', {}, 'Approved all') }, 'Approve all') : null, h('button', { class: 'btn primary', onclick: () => newTask(view.repo || undefined) }, 'New task')),
    h('div', { class: 'box' }, list.length ? list.map((t) => taskRow(t)) : h('div', { class: 'empty' }, S.tasks.length ? (view.repo ? `No ${f === 'all' ? '' : f + ' '}tasks for ${view.repo}.` : (view.q ? `No tasks match "${view.q}".` : EMPTY_HINT[f] || 'No tasks match this filter.')) : 'No tasks yet. Click "New task" above to queue one.')),
  );
}

// ───────── projects: your priority order ─────────
// The runner saves the order (state.json), so it is the same in every browser and survives restarts.
// Higher projects run first among tasks of the same priority, and are scouted first.
let dragging = false; // while a row is being dragged, state pushes must not rebuild the list under the pointer
const GRIP = '<circle cx="6" cy="4" r="1" fill="currentColor"/><circle cx="10" cy="4" r="1" fill="currentColor"/><circle cx="6" cy="8" r="1" fill="currentColor"/><circle cx="10" cy="8" r="1" fill="currentColor"/><circle cx="6" cy="12" r="1" fill="currentColor"/><circle cx="10" cy="12" r="1" fill="currentColor"/>';
const ARROW = { up: '<path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/>', down: '<path d="M8 3v10M3.5 8.5 8 13l4.5-4.5"/>', top: '<path d="M3 2.5h10M8 14V5.5M4 9.5l4-4 4 4"/>' };
const svg = (paths, size = 14) => {
  const e = document.createElementNS(NS, 'svg');
  e.setAttribute('viewBox', '0 0 16 16');
  e.setAttribute('width', size);
  e.setAttribute('height', size);
  e.setAttribute('class', 'ico');
  e.setAttribute('aria-hidden', 'true');
  e.innerHTML = paths; // static, trusted strings only
  return e;
};

/** Save a new order: show it at once, then tell the runner. `focus` names the project whose grip gets focus back. */
async function saveOrder(names, focus, msg = 'Project order saved') {
  const by = new Map(S.repos.map((r) => [r.name, r]));
  const prev = { repos: S.repos, manualOrder: S.manualOrder };
  if (names) {
    S.repos = names.map((n) => by.get(n)).filter(Boolean).map((r) => ({ ...r, ranked: true }));
    S.manualOrder = true;
  } else {
    S.repos = [...S.repos].sort((a, b) => a.name.localeCompare(b.name)).map((r) => ({ ...r, ranked: false }));
    S.manualOrder = false;
  }
  render(true);
  refocus(focus);
  try {
    await api('/api/repos/order', { order: names });
    toast(msg);
  } catch (e) {
    Object.assign(S, prev);
    render(true);
    toast(`Could not save the order: ${e.message}`, true);
  }
}
const refocus = (name) => name && $(`tr.p-row[data-name="${CSS.escape(name)}"] .grip`)?.focus({ preventScroll: true });

function moveTo(name, to) {
  const names = S.repos.map((r) => r.name);
  const from = names.indexOf(name);
  to = Math.max(0, Math.min(names.length - 1, to));
  if (from < 0 || from === to) return;
  names.splice(to, 0, ...names.splice(from, 1));
  saveOrder(names, name, `Moved ${name} to #${to + 1}`);
}

/** Pointer-driven drag (mouse, pen and touch alike). Neighbours slide out of the way as the row passes them. */
function startDrag(e, row, list) {
  if (e.button !== 0) return;
  e.preventDefault();
  const grip = e.currentTarget;
  grip.setPointerCapture(e.pointerId);
  grip.focus({ preventScroll: true });
  dragging = true;
  // `list` is the table body. Its detail, note and progress rows are hidden while sorting (see .sorting in the CSS), so only project rows count here.
  list.classList.add('sorting');
  const rows = () => [...list.children].filter((x) => x.classList.contains('p-row'));
  const prevRow = (x) => { let p = x.previousElementSibling; while (p && !p.classList.contains('p-row')) p = p.previousElementSibling; return p; };
  const nextRow = (x) => { let n = x.nextElementSibling; while (n && !n.classList.contains('p-row')) n = n.nextElementSibling; return n; };
  const base = rows()[0].offsetTop; // the top slot; offsetTop ignores transforms and every row shares its origin
  const y = (x) => x.offsetTop - base; // position inside the body
  const before = rows().map((x) => x.dataset.name).join('\n');
  const grab = e.clientY - row.getBoundingClientRect().top;
  row.classList.add('dragging');
  const renumber = () => rows().forEach((x, i) => (x.querySelector('.rank').textContent = i + 1));
  // FLIP: move the row in the DOM, then animate the rows that changed place from where they were.
  const shift = (fn) => {
    const sibs = rows().filter((x) => x !== row);
    const was = sibs.map(y);
    fn();
    sibs.forEach((x, i) => {
      const d = was[i] - y(x);
      if (!d) return;
      x.style.transition = 'none';
      x.style.transform = `translateY(${d}px)`;
      void x.offsetHeight;
      x.style.transition = '';
      x.style.transform = '';
    });
    renumber();
  };
  const move = (ev) => {
    if (ev.clientY < 70) scrollBy(0, -14);
    else if (ev.clientY > innerHeight - 50) scrollBy(0, 14);
    const raw = ev.clientY - list.getBoundingClientRect().top - grab;
    const top = Math.max(0, Math.min(list.getBoundingClientRect().height - row.offsetHeight, raw)); // the row stays inside the list
    const mid = raw + row.offsetHeight / 2; // but the pointer decides, so it can pass the first and last rows
    for (let p = prevRow(row); p && mid < y(p) + p.offsetHeight / 2; p = prevRow(row)) shift(() => list.insertBefore(row, p));
    for (let n = nextRow(row); n && mid > y(n) + n.offsetHeight / 2; n = nextRow(row)) shift(() => n.after(row));
    row.style.transform = `translateY(${top - y(row)}px)`;
  };
  const end = () => {
    grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', end);
    grip.removeEventListener('pointercancel', end);
    row.classList.remove('dragging');
    row.classList.add('settling');
    row.style.transform = '';
    list.classList.remove('sorting');
    const names = rows().map((x) => x.dataset.name);
    setTimeout(() => {
      dragging = false;
      if (names.join('\n') !== before) saveOrder(names, row.dataset.name, `Moved ${row.dataset.name} to #${names.indexOf(row.dataset.name) + 1}`);
      else (render(true), refocus(row.dataset.name));
    }, 160);
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}

// What autobots may do on its own in each project. Every switch is on until you turn it off (Merge follows the config file's `deliver`);
// the runner keeps them in state.json, next to the order. Keys match ProjectSwitch in src/types.ts.
const SWITCHES = [
  ['ideas', 'Ideas', 'Generate ideas: scouts propose changes for this project and queue the best one'],
  ['goals', 'Goals', 'Goals you type in the chat box are planned for this project'],
  ['files', 'Task files', 'Unchecked items in this project’s task files become tasks'],
  ['ci', 'CI fixes', 'A failing CI workflow, or checks that already fail on the default branch, become a fix task'],
  ['run', 'Run tasks', 'Queued tasks start. Off pauses the project: tasks wait, running ones finish'],
  ['merge', 'Merge', 'Merge to main: a finished task is merged into the default branch as the last step, only once its checks pass. Off, or whenever checks are missing or failing, the merge conflicts or there is no default branch to merge into, the change waits on its own branch'],
];
const SWITCH_SAID = { ideas: 'Idea generation', goals: 'Goal planning', files: 'Task files', ci: 'CI fixes', run: 'Running tasks', merge: 'Merge to main' };
const switchOn = (r, k) => r.switches?.[k] !== false;

/** Flip one switch: show it at once, then tell the runner; put it back if the runner says no. */
async function setSwitch(name, key, on) {
  const r = S.repos.find((x) => x.name === name);
  if (!r) return;
  const prev = r.switches;
  r.switches = { ...(prev || {}), [key]: on };
  render(true);
  $(`tr.p-row[data-name="${CSS.escape(name)}"] [data-switch="${key}"]`)?.focus({ preventScroll: true });
  try {
    await api('/api/repos/switch', { repo: name, key, on });
    toast(`${SWITCH_SAID[key]} ${on ? 'on' : 'off'} for ${name}`);
  } catch (e) {
    r.switches = prev;
    render(true);
    toast(`Could not change ${name}: ${e.message}`, true);
  }
}

/** One table cell per switch: a toggle. On wide screens the column header names it; on narrow ones its own label does. */
function switchCells(r, ro) {
  return SWITCHES.map(([k, label, tip]) => {
    const lock = r.locked?.[k];
    const on = !lock && switchOn(r, k);
    const why = lock ? `${label}: ${tip}.\n${lock}.` : `${label}: ${tip}.\n${on ? 'On' : 'Off'}${ro ? '' : `. Click to turn ${on ? 'off' : 'on'}`}.`;
    return h('td', { class: 'p-sw', 'data-col': k },
      h('button', { type: 'button', role: 'switch', class: `sw${on ? ' on' : ''}${lock ? ' locked' : ''}`, 'data-switch': k, 'aria-checked': String(on), 'aria-label': `${label} for ${r.name}`, title: why, disabled: ro || !!lock || null,
        onclick: () => setSwitch(r.name, k, !on) },
        h('span', { class: 'sw-knob' })));
  });
}

// What each project looks like from outside: its status, last deployment, CI with the latest error, and
// open pull requests. The runner reads them from GitHub with gh every 5 minutes and maps them to cells
// (src/projects.ts), so the page only draws: a badge, one detail line, a link and a tooltip per cell.
const FACTS = [
  ['status', 'Status', 'One word for the whole project: failing CI, a failed deploy or an offline site make it red. Hover a badge for every reason'],
  ['deploy', 'Last deployment', 'The newest deploy: a deploy, release, publish or Pages workflow run on the default branch, a GitHub deployment, or a deploy autobots ran'],
  ['ci', 'CI', 'The latest run of each workflow on the default branch, deploys aside. When one fails, its error line is shown; click to open the run'],
  ['prs', 'PRs', 'Open pull requests on GitHub'],
];
const TONE_ICON = { ok: 'check', bad: 'blocked', info: 'running', warn: 'attention' };

/** One fact: a badge (a link when there is somewhere to go), then a detail line with how long ago. */
function factCell(r, key, label, c) {
  if (!c) return h('div', { class: 'fact', 'data-col': key }, h('span', { class: 'cell-lab' }, label), h('span', { class: 'tb t-muted' }, 'unknown'));
  const live = c.tone === 'info' && (c.label === 'running' || c.label === 'deploying');
  const mark = key === 'prs' && c.count ? ico('pr', '', 12) : c.tone === 'muted' ? h('i', { class: 'tb-dot', 'aria-hidden': 'true' }) : ico(TONE_ICON[c.tone] || 'queued', live ? 'spin' : '', 12);
  const badgeKids = [mark, c.label];
  const tip = c.tip;
  const badge = c.url
    ? h('a', { class: `tb t-${c.tone}`, href: c.url, target: '_blank', rel: 'noopener', title: tip, 'aria-label': `${label} for ${r.name}: ${c.label}. ${c.tip}` }, badgeKids)
    : h('span', { class: `tb t-${c.tone}`, title: tip, tabindex: '0', 'aria-label': `${label} for ${r.name}: ${c.label}. ${c.tip}` }, badgeKids);
  const det = c.detail || c.at ? h('div', { class: `f-det${key === 'ci' && c.tone === 'bad' ? ' err' : ''}`, title: c.detail || null }, c.detail ? h('span', { class: 'f-txt' }, c.detail) : null, c.detail && c.at ? h('span', { class: 'f-sep', 'aria-hidden': 'true' }, '·') : null, c.at ? when(c.at) : null) : null;
  return h('div', { class: 'fact', 'data-col': key }, h('span', { class: 'cell-lab', 'aria-hidden': 'true' }, label), h('div', { class: 'f-top' }, badge), det);
}
/** "Checked 3m ago" and a button to check every project again now. */
function factsBar(ro) {
  const f = S.facts || {};
  const repos = S.repos || [];
  const bad = repos.filter((r) => r.view?.status?.tone === 'bad').length;
  const prs = repos.reduce((n, r) => n + (r.view?.prs?.count || 0), 0);
  const summary = h('span', { class: 'facts-sum' },
    bad ? h('span', { class: 'tb t-bad' }, ico('blocked', '', 12), `${bad} failing`) : repos.some((r) => r.view?.status?.tone === 'ok') ? h('span', { class: 'tb t-ok' }, ico('check', '', 12), 'nothing failing') : null,
    prs ? h('span', { class: 'muted' }, `${prs} open PR${prs === 1 ? '' : 's'}`) : null);
  const checked = f.busy ? h('span', { class: 'muted facts-at' }, spinner(12, 'Checking projects'), ' checking GitHub…') : f.at ? h('span', { class: 'muted facts-at' }, 'checked ', when(f.at)) : h('span', { class: 'muted facts-at' }, 'not checked yet');
  const btn = ro ? null : h('button', { type: 'button', class: 'btn sm', disabled: f.busy || null, title: 'Read CI, deployments and pull requests from GitHub again now (it also happens every 5 minutes)',
    onclick: (e) => busy(e.currentTarget, async () => {
      try {
        await api('/api/repos/facts', {});
        S.facts = { ...(S.facts || {}), busy: true };
        render(true);
      } catch (err) {
        toast(`Could not check the projects: ${err.message}`, true);
      }
    }) }, 'Check now');
  return h('div', { class: 'facts-bar' }, summary, h('span', { class: 'grow' }), checked, btn);
}

// ───────── projects: live status table ─────────
// One row per project: branch, what is waiting to push or pull, local changes, pull requests, CI. Tick rows
// (shift-click for a range) to fetch, pull or push them together. Pull is fast-forward only and push never
// forces, so a bulk action cannot damage a clone; a row that cannot do it says why.
const PS = { data: null, at: 0, loading: false, err: '', sel: new Set(), last: null, sort: ['rank', 1], q: '', busy: '', notes: new Map(), timer: 0, open: new Set(), det: new Map(), job: null, jobTimer: 0, sig: '', skew: 0 };
async function loadStatus(force) {
  if (hosted || S?.hosted || PS.loading || (!force && PS.data && Date.now() - PS.at < 20000)) return;
  PS.loading = true;
  paintStatus();
  try {
    const j = await api('/api/repos/status');
    const flags = (d) => d.map((x) => (x.github?.archived ? x.name + '!' : '') + (x.github?.movedTo ? x.name + '>' + x.github.movedTo : '')).join();
    const before = PS.data ? flags(PS.data) : null;
    PS.data = j.repos;
    PS.at = j.at;
    PS.err = '';
    // The priority list and the phone cards are built from the runner's state, so redraw them once archived projects are known.
    if (before !== flags(PS.data) && view.name === 'projects') queueMicrotask(() => render(true));
  } catch (e) {
    PS.err = e.message;
  } finally {
    PS.loading = false;
    paintStatus();
  }
}
/** Projects archived on GitHub, known once the status has been read. They are shown greyed out. */
const isArchived = (name) => !!PS.data?.find((x) => x.name === name)?.github?.archived;
/** Where GitHub now keeps a project that was moved to an organization or renamed (its origin still has the old address), or ''. */
const movedTo = (name) => PS.data?.find((x) => x.name === name)?.github?.movedTo || '';
const movedLabel = (name) => h('span', { class: 'label moved', title: `GitHub now calls this repository ${movedTo(name)}. Its origin still points at the old address.` }, '→ ', movedTo(name));
/** Ask first, then point this project's origin at its new GitHub address. The runner checks the new address works and puts the old one back if not. */
async function followMove(name) {
  const to = movedTo(name);
  const row = PS.data?.find((x) => x.name === name);
  const from = S.repos?.find((r) => r.name === name)?.remote || '';
  // What this clone has that the new address may not: unpushed commits on the current branch, and uncommitted files.
  let d = null;
  try { d = await api('/api/repos/detail?name=' + encodeURIComponent(name)); } catch { /* the summary below just leaves out the commit list */ }
  const ahead = row?.ahead || 0, behind = row?.behind || 0, changed = row?.changed || 0, archived = !!row?.github?.archived;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const subjects = (d?.outgoing || []).map((c) => c.subject);
  const notes = [];
  if (changed) notes.push(`${plural(changed, 'file')} with uncommitted changes stay in your working folder, and are not pushed.`);
  if (behind) notes.push(`The remote has ${plural(behind, 'newer commit')} you do not have yet. Pull after updating.`);
  if (ahead && archived) notes.push('The new repository is archived (read-only), so these commits cannot be pushed there.');
  if (!ahead && !changed && !behind) notes.push('This branch has nothing the new repository lacks.');
  notes.push('Your files, branches and history stay as they are. If the new address cannot be reached, origin is left as it was.');
  const canPush = ahead > 0 && !archived;
  const choice = await askDialog({ title: `Use the new repository for ${name}?`, icon: 'refresh',
    confirmLabel: canPush ? `Update and push ${plural(ahead, 'commit')}` : 'Update origin', altLabel: canPush ? 'Update only' : null,
    message: `GitHub moved ${from} to ${to}. This changes the "origin" address of the clone on this computer to the new one.${row?.branch ? ` You are on ${row.branch}.` : ''}`,
    ...(ahead ? { items: subjects.length ? subjects.slice(0, 6).concat(subjects.length > 6 ? [`and ${subjects.length - 6} more`] : []) : [plural(ahead, 'commit')], itemsLabel: `${plural(ahead, 'commit')} on ${row?.branch || 'this branch'} not on the remote yet` } : {}),
    note: notes.join('\n') });
  if (!choice) return;
  try {
    const r = await api('/api/repos/origin', { repo: name, push: choice === true && canPush });
    if (r.push) toast(r.push.ok ? `${name} now uses ${to}. ${r.push.detail}` : `${name} now uses ${to}, but the push failed: ${r.push.detail}`, !r.push.ok);
    else toast(`${name} now uses ${to}`);
    PS.at = 0;
    loadStatus(true);
  } catch (e) {
    toast(e.message, true);
  }
}
const archivedLabel = () => h('span', { class: 'label archived', title: 'This repository is archived on GitHub: read-only there, so nothing can be pushed to it' }, 'Archived');
/** One row per project, in the runner's priority order, with live git and GitHub status joined on when it has been read. */
const statusRows = () => {
  const st = new Map((PS.data || []).map((x) => [x.name, x]));
  return (S.repos || []).map((r, i) => ({ ...(st.get(r.name) || {}), loaded: st.has(r.name), name: r.name, rank: i + 1, open: r.open || 0, repo: r }));
};
const SCOL = {
  rank: (x) => x.rank,
  name: (x) => x.name.toLowerCase(),
  branch: (x) => x.branch || '',
  sync: (x) => (x.ahead || 0) + (x.behind || 0) * 1000,
  changed: (x) => x.changed || 0,
  prs: (x) => x.github?.prs ?? -1,
  ci: (x) => ({ failure: 0, running: 1, none: 2, success: 3 }[x.github?.ci] ?? 4),
  last: (x) => x.lastCommitAt || 0,
  open: (x) => x.open,
  status: (x) => ({ bad: 0, warn: 1, info: 2, ok: 3, muted: 4 }[x.repo.view?.status?.tone] ?? 5),
  deploy: (x) => -(x.repo.view?.deploy?.at || 0),
};
/** Columns you can hide, remembered in this browser. 'sw:' keys are the switches. Everything not listed here (#, project) always shows. */
const COL_DEFAULT_OFF = ['last', 'order'];
const colsHidden = (() => { try { const s = localStorage.getItem('projcols'); return new Set(s ? JSON.parse(s) : COL_DEFAULT_OFF); } catch { return new Set(COL_DEFAULT_OFF); } })();
const colOn = (k) => !colsHidden.has(k);
const saveCols = () => { try { localStorage.setItem('projcols', JSON.stringify([...colsHidden])); } catch { /* private mode: the choice lasts until reload */ } };
let colMenuOpen = false;
/** Read from GitHub by the runner every 5 minutes (src/projects.ts), so they also show in the read-only copy, which has no local clones. */
const PS_FACTS = [
  ['status', 'Status', 'One word for the whole project: failing CI, a failed deploy or an offline site make it red. Hover a badge for every reason'],
  ['deploy', 'Last deployment', 'The newest deploy: a deploy, release, publish or Pages workflow run on the default branch, a GitHub deployment, or a deploy autobots ran'],
];
const PS_STATUS = [['branch', 'Branch'], ['sync', 'Sync'], ['changed', 'Changes'], ['prs', 'PRs'], ['ci', 'CI'], ['last', 'Last commit']];
const pill = (cls, text, title) => h('span', { class: `pill ${cls}`, title }, text);
/** The project's name cell: expander (status needs a local checkout), labels, and where it pushes. */
function nameCell(x, ro) {
  const r = x.repo;
  const paused = !switchOn(r, 'run');
  return h('td', { class: 'p-name' },
    h('div', { class: 'proj-title' },
      ro ? null : h('button', { type: 'button', class: 'p-exp', 'aria-expanded': String(PS.open.has(x.name)), 'aria-label': `Details for ${x.name}`, title: 'Changed files and commits', onclick: (e) => { e.stopPropagation(); toggleDetail(x.name); } }, PS.open.has(x.name) ? '▾' : '▸'),
      repoTag(x.name), r.view?.version ? h('span', { class: 'label ver', title: 'Version: the latest release, else the latest tag, else package.json on the default branch' }, r.view.version) : null, x.github?.archived ? archivedLabel() : null,
      x.github?.movedTo ? [movedLabel(x.name), ' ', PS.busy ? null : h('button', { type: 'button', class: 'btn sm', title: 'Point origin at the new address', onclick: (e) => { e.stopPropagation(); followMove(x.name); } }, 'Update origin')] : null,
      S.manualOrder && !r.ranked ? h('span', { class: 'label', title: 'Found after you set the order. It sits below your placed projects until you move it.' }, 'new') : null,
      paused ? h('span', { class: 'label paused', title: 'Run tasks is off: queued tasks for this project wait until you turn it back on' }, 'Paused') : null),
    h('div', { class: 'meta' }, r.remote && r.view?.htmlUrl ? h('a', { href: r.view.htmlUrl, target: '_blank', rel: 'noopener noreferrer', title: `Open ${r.remote} on GitHub` }, r.remote) : r.remote || (r.hasOrigin ? 'origin' : 'local only'), r.view?.pushedAt ? h('span', { class: 'pushed', title: 'Last push to GitHub' }, ' · pushed ', when(r.view.pushedAt)) : null, ' · ', !r.hasOrigin ? 'keeps a local branch (no origin)' : { merge: 'merges to ' + (r.defaultBranch || 'main') + ' when checks pass', pr: 'opens pull requests', branch: 'keeps a local branch' }[r.deliver] || r.deliver));
}
const openCell = (x) => h('td', null, x.open ? h('a', { href: '#tasks', onclick: (e) => (e.preventDefault(), showRepo(x.name)) }, x.open) : h('span', { class: 'muted' }, '0'));
/** The git and GitHub cells (branch to last commit); a row whose status is not read yet shows dashes. */
function statusCells(x) {
  if (!x.loaded) return PS_STATUS.map(() => h('td', { class: 'muted' }, PS.data || PS.err ? '–' : '…'));
  const g = x.github;
  const sync = !x.upstream ? pill('muted', 'no upstream', 'This branch is not tracking a remote branch') : !x.ahead && !x.behind ? pill('ok', 'in sync', `Up to date with ${x.upstream} (as of the last fetch)`) : h('span', { class: 'pills' }, x.ahead ? pill('info', `↑${x.ahead}`, `${x.ahead} commit(s) to push to ${x.upstream}`) : null, x.behind ? pill('warn', `↓${x.behind}`, `${x.behind} commit(s) to pull from ${x.upstream}`) : null);
  const ci = !g ? pill('muted', '–', 'GitHub status unavailable (not a GitHub project, gh missing, or no answer)') : g.ci === 'success' ? pill('ok', 'passing', 'Latest default-branch runs passed') : g.ci === 'failure' ? h('a', { class: 'pill bad', href: g.ciUrl || '#', target: '_blank', rel: 'noopener noreferrer', title: 'A workflow on the default branch is failing. Open the run.' }, 'failing') : g.ci === 'running' ? pill('info', `running ${g.running}`, `${g.running} workflow run(s) in progress`) : pill('muted', 'none', 'No workflow runs found');
  const vci = x.repo.view?.ci, ciErr = vci?.tone === 'bad' ? vci.detail : '';
  const prUrl = x.repo.view?.prs?.url;
  return [
    h('td', null, h('span', { class: 'mono' }, x.branch || '–')),
    h('td', null, sync),
    h('td', null, x.changed ? pill('warn', `${x.changed} file${x.changed === 1 ? '' : 's'}`, 'Uncommitted changes in the working tree') : pill('muted', 'clean', 'No uncommitted changes')),
    h('td', null, g ? (g.prs ? (prUrl ? h('a', { href: prUrl, target: '_blank', rel: 'noopener noreferrer' }, pill('info', String(g.prs), `${g.prs} open pull request(s)`)) : pill('info', String(g.prs), `${g.prs} open pull request(s)`)) : h('span', { class: 'muted' }, '0')) : h('span', { class: 'muted' }, '–')),
    h('td', null, ci, ciErr ? h('div', { class: 'f-det err', title: ciErr }, h('span', { class: 'f-txt' }, ciErr)) : null),
    h('td', { title: x.lastCommit || '' }, x.lastCommitAt ? when(x.lastCommitAt) : h('span', { class: 'muted' }, '–')),
  ];
}
async function toggleDetail(name) {
  if (PS.open.has(name)) { PS.open.delete(name); return paintStatus(); }
  PS.open.add(name);
  paintStatus();
  try { PS.det.set(name, await api('/api/repos/detail?name=' + encodeURIComponent(name))); } catch (e) { PS.det.set(name, { error: e.message }); }
  paintStatus();
}
function detailBody(name) {
  const d = PS.det.get(name);
  if (!d) return h('span', { class: 'muted' }, 'Reading…');
  if (d.error) return h('span', { class: 'bad' }, d.error);
  const list = (title, items, f) => items.length ? h('div', { class: 'det-col' }, h('b', null, title), h('ul', null, items.map((i) => h('li', null, f(i))))) : null;
  const c = (i) => [h('span', { class: 'mono muted' }, i.sha + ' '), i.subject];
  return h('div', { class: 'det' },
    list('Changed files', d.files, (f) => [h('span', { class: 'mono muted' }, f.code + ' '), f.path]) && h('div', { class: 'det-col' }, h('b', null, 'Changed files'), h('ul', null, d.files.map((f) => h('li', null, h('span', { class: 'mono muted' }, f.code + ' '), f.path)), d.filesMore ? h('li', { class: 'muted' }, `…and ${d.filesMore} more`) : null)),
    list('Will be pushed', d.outgoing, c),
    list('Will be pulled', d.incoming, c),
    list('Recent commits', d.recent, (i) => [h('span', { class: 'mono muted' }, i.sha + ' '), i.subject, ' ', h('span', { class: 'muted' }, ago(i.at))]),
    !d.files.length && !d.outgoing.length && !d.incoming.length && !d.recent.length ? h('span', { class: 'muted' }, 'Nothing to show.') : null);
}
function statusRowsView() {
  const q = PS.q.trim().toLowerCase();
  const [key, dir] = PS.sort;
  return statusRows()
    .filter((x) => !q || `${x.name} ${x.branch || ''}`.toLowerCase().includes(q) || (q === 'dirty' && x.changed) || (q === 'failing' && x.github?.ci === 'failure') || (q === 'behind' && x.behind) || (q === 'ahead' && x.ahead))
    .sort((a, b) => { const A = SCOL[key](a), B = SCOL[key](b); return (A < B ? -1 : A > B ? 1 : 0) * dir || a.rank - b.rank; });
}
/**
 * The Commit dialog for several projects: a table with one row per project. Each row drafts its own message with AI
 * from that project's own changes and shows its own spinner, progress bar and time estimate while it works.
 * Every message stays editable, and "Write again" (per row, or for all) replaces what is in the box.
 * Resolves to { projectName: message } for the projects that have changes, or null when cancelled.
 */
function commitDialog(names, many) {
  return new Promise((resolve) => {
    const PAR = 4; // drafts running at once; each one already asks two providers
    const FIRST_GUESS = 9000; // until one draft has finished, assume this long per project
    const d = h('dialog', { class: 'dlg dlg-xwide', 'aria-labelledby': 'dlg-t' });
    let done = false;
    let active = 0;
    let batchT0 = Date.now();
    const queue = [];
    const took = []; // how long each finished draft took, for the estimates
    const typical = () => (took.length ? took.reduce((a, b) => a + b, 0) / took.length : FIRST_GUESS);
    const finish = (v) => { if (done) return; done = true; clearInterval(tick); d.close(); d.remove(); resolve(v); };
    const err = h('div', { class: 'dlg-err', role: 'alert' });
    const rows = new Map(); // name -> { tr, ta, prog, state, t0, t1, note, force, gen }

    for (const n of names) {
      const ta = h('textarea', { rows: 2, placeholder: 'What changed, in a sentence', 'aria-label': `Commit message for ${n}` });
      ta.addEventListener('input', () => (err.textContent = ''));
      const prog = h('td', { class: 'cm-prog' });
      const r = { name: n, ta, prog, state: 'queued', t0: 0, t1: 0, note: '', force: false, gen: 0 };
      r.tr = h('tr', null, h('td', { class: 'cm-name mono' }, n), prog, h('td', { class: 'cm-msg' }, ta));
      rows.set(n, r);
    }

    const again = (r, label) => h('button', { type: 'button', class: 'btn sm', title: 'Write this message again; it replaces what is in the box', onclick: () => write([r.name], true) }, label);
    /** One row's status cell: waiting, working (spinner, bar, time), written, nothing to commit or failed. */
    const paintRow = (r) => {
      const now = Date.now();
      const avg = typical();
      let body;
      if (r.state === 'queued') {
        body = h('span', { class: 'pg-line muted' }, h('span', { class: 'pg-wait' }, ico('active', '', 14)), h('span', { class: 'pg-step' }, 'Waiting for a free slot'), h('span', { class: 'pg-time' }, `usually ~${fmtDur(avg)}`));
      } else if (r.state === 'running') {
        const spent = now - r.t0;
        const pct = Math.min(95, Math.round((spent / avg) * 100));
        const left = took.length ? (spent >= avg ? 'taking a bit longer than usual' : `about ${fmtDur(avg - spent)} left`) : 'estimating…';
        const over = took.length > 0 && spent >= avg;
        body = h('span', { class: 'pg-line' }, spinner(12, 'Writing'), h('span', { class: 'pg-step' }, 'Reading changes, writing'),
          h('span', { class: `bar pg-bar${over ? ' over' : ''}`, title: over ? 'Taking longer than usual, still working' : `${pct}% of the usual time` }, h('i', { style: over ? overDelay() : `width:${pct}%` })),
          h('span', { class: 'pg-time' }, `${fmtDur(spent)} · ${left}`));
      } else if (r.state === 'done') {
        body = h('span', { class: 'pg-line ok' }, h('span', { class: 'pg-wait' }, ico('check', '', 14)), h('span', { class: 'pg-step' }, 'Written by AI'), h('span', { class: 'pg-time' }, `took ${fmtDur(r.t1 - r.t0)}`), again(r, 'Write again'));
      } else if (r.state === 'clean') {
        body = h('span', { class: 'pg-line muted' }, h('span', { class: 'pg-wait' }, ico('check', '', 14)), h('span', { class: 'pg-step' }, 'Nothing to commit'));
      } else {
        body = h('span', { class: 'pg-line bad' }, h('span', { class: 'pg-wait' }, ico('close', '', 14)), h('span', { class: 'pg-step' }, `AI could not write one: ${r.note} Type your own.`), again(r, 'Try again'));
      }
      r.prog.replaceChildren(body);
      r.ta.placeholder = r.state === 'clean' ? 'Nothing to commit' : r.state === 'queued' || r.state === 'running' ? 'Writing a message with AI…' : 'What changed, in a sentence';
    };

    // The strip above the table: counts, time elapsed, time left, one overall bar.
    const ico$ = h('span', { class: 'pg-wait' });
    const title$ = h('b');
    const text$ = h('span', { class: 'muted sm' });
    const fill$ = h('i', { style: 'width:0' });
    const againAll = h('button', { type: 'button', class: 'btn sm', title: 'Write every message again; it replaces what is in the boxes', onclick: () => { batchT0 = Date.now(); write(names, true); } }, 'Write all again');
    const banner = h('div', { class: 'pjob', role: 'status' }, h('div', { class: 'pjob-h' }, ico$, title$, text$, h('span', { class: 'grow' }), againAll), h('div', { class: 'bar' }, fill$));
    const commitBtn = h('button', { type: 'submit', class: 'btn primary' }, 'Commit');
    const paintBanner = () => {
      const rs = [...rows.values()];
      const n = rs.length;
      const now = Date.now();
      const avg = typical();
      const run = rs.filter((r) => r.state === 'running');
      const wait = rs.filter((r) => r.state === 'queued');
      const bad = rs.filter((r) => r.state === 'failed').length;
      const fin = n - run.length - wait.length;
      const busyNow = run.length + wait.length > 0;
      const share = (fin + run.reduce((a, r) => a + Math.min(0.95, (now - r.t0) / avg), 0)) / n;
      let etaMs = null;
      if (busyNow && took.length) {
        const rem = run.map((r) => Math.max(0, avg - (now - r.t0)));
        etaMs = Math.round(Math.max(0, ...rem, (rem.reduce((a, b) => a + b, 0) + wait.length * avg) / Math.min(PAR, run.length + wait.length)));
      }
      ico$.replaceChildren(busyNow ? spinner(14, 'Writing') : ico(bad ? 'attention' : 'check', '', 14));
      title$.textContent = busyNow ? `Writing messages for ${n} project${n === 1 ? '' : 's'}` : bad ? 'Messages written, some need you' : 'All messages written';
      text$.textContent = `${fin} of ${n} done${bad ? `, ${bad} failed` : ''}${busyNow ? ` · ${run.length} writing · ${fmtDur(now - batchT0)} elapsed · ${leftText(etaMs)}` : ` · took ${fmtDur(now - batchT0)}`}`;
      fill$.style.width = `${Math.round(share * 100)}%`;
      againAll.disabled = busyNow;
    };
    // Only the moving parts repaint, so typing and clicking are never interrupted.
    const tick = setInterval(() => {
      for (const r of rows.values()) if (r.state === 'queued' || r.state === 'running') paintRow(r);
      paintBanner();
    }, 250);

    /** Draft one project's message. A newer request for the same project (gen) makes this answer obsolete. */
    const run = async (r) => {
      const gen = r.gen;
      r.state = 'running';
      r.t0 = Date.now();
      paintRow(r);
      try {
        const res = await api('/api/repos/commit-messages', { repos: [r.name] });
        if (done || gen !== r.gen) return;
        r.t1 = Date.now();
        if (res.clean.includes(r.name)) {
          r.state = 'clean';
          r.ta.value = '';
          r.ta.disabled = true;
        } else if (res.messages[r.name]) {
          r.state = 'done';
          took.push(r.t1 - r.t0);
          if (r.force || !r.ta.value.trim()) r.ta.value = res.messages[r.name]; // never over something you typed, unless you asked
        } else {
          r.state = 'failed';
          r.note = res.failed[r.name] || 'No message came back.';
        }
      } catch (e) {
        if (done || gen !== r.gen) return;
        r.t1 = Date.now();
        r.state = 'failed';
        r.note = e.message.replace(/^could not write the messages: /, '');
      }
      paintRow(r);
    };
    const pump = () => {
      while (!done && active < PAR && queue.length) {
        const r = rows.get(queue.shift());
        active++;
        run(r).finally(() => { active--; pump(); });
      }
      paintBanner();
    };
    const write = (list, force) => {
      for (const n of list) {
        const r = rows.get(n);
        r.state = 'queued';
        r.force = force;
        r.gen++;
        r.ta.disabled = false;
        paintRow(r);
        if (!queue.includes(n)) queue.push(n);
      }
      pump();
    };

    d.append(h('form', {
      method: 'dialog',
      onsubmit: (e) => {
        e.preventDefault();
        const out = {};
        for (const [n, r] of rows) {
          if (r.state === 'clean') continue;
          const v = r.ta.value.trim();
          if (!v) {
            err.textContent = r.state === 'queued' || r.state === 'running' ? `${n} is still being written. Wait for it, or type your own message.` : `${n} needs a commit message.`;
            r.ta.scrollIntoView({ block: 'center' });
            return r.ta.focus();
          }
          out[n] = v;
        }
        if (!Object.keys(out).length) { err.textContent = 'Nothing has changed in the selected projects.'; return; }
        finish(out);
      },
    },
    h('div', { class: 'dlg-head' }, h('span', { class: 'dlg-ico' }, ico('commit', '', 18)), h('h3', { id: 'dlg-t' }, `Commit changes in ${many}`)),
    h('p', { class: 'dlg-msg' }, 'Everything that changed in each project, new files included, is staged and committed with that project’s own message. AI drafts each one from its changes. Edit any message, or write it again to replace it.'),
    banner,
    h('div', { class: 'cm-wrap' }, h('table', { class: 'cm-table' },
      h('thead', null, h('tr', null, h('th', null, 'Project'), h('th', null, 'Status'), h('th', null, 'Commit message'))),
      h('tbody', null, [...rows.values()].map((r) => r.tr)))),
    err,
    h('p', { class: 'dlg-note' }, 'Check the rows first for files you do not want in the commit. Nothing is pushed.'),
    h('div', { class: 'dlg-acts' },
      h('button', { type: 'button', class: 'btn', onclick: () => finish(null) }, 'Cancel'),
      commitBtn)));
    d.addEventListener('cancel', (e) => (e.preventDefault(), finish(null)));
    d.addEventListener('mousedown', (e) => e.target === d && finish(null));
    document.body.append(d);
    d.showModal();
    write(names, false);
    rows.values().next().value?.ta.focus();
  });
}
/** The ticked projects an operation would actually change: the same ones the button's count shows. */
const NEEDS = { pull: 'behind', push: 'ahead', commit: 'changed' };
async function bulkOp(op) {
  let names = [...PS.sel];
  if (!names.length || PS.busy) return;
  const key = NEEDS[op];
  if (key) {
    const rows = new Map(statusRows().map((x) => [x.name, x]));
    names = names.filter((n) => rows.get(n)?.[key]);
    if (!names.length) return toast(op === 'pull' ? 'Nothing to pull in the selection as of the last fetch. Fetch first to check the remotes.' : op === 'push' ? 'No unpushed commits in the selection.' : 'No uncommitted changes in the selection.');
  }
  const verb = { fetch: 'Fetch', pull: 'Pull (fast-forward only)', push: 'Push', commit: 'Commit all changes in' }[op];
  let message;
  let messages;
  const many = `${names.length} project${names.length === 1 ? '' : 's'}`;
  if (op === 'commit') {
    messages = await commitDialog(names, many);
    if (!messages) return;
  } else if (op !== 'fetch') {
    const text = {
      pull: { title: `Pull ${many}?`, message: 'Each project is brought up to date with its remote, fast-forward only.', note: 'A project that would need a merge is left as it is and reported in its row.', confirmLabel: 'Pull' },
      push: { title: `Push ${many}?`, message: 'Each project’s unpushed commits are sent to its remote.', note: 'Never forces. A project the remote has moved ahead of is refused and reported in its row.', confirmLabel: 'Push' },
    }[op];
    if (!(await askDialog({ ...text, icon: op, items: names, itemsLabel: `${op === 'pull' ? 'Pulling' : 'Pushing'} ${many}` }))) return;
  }
  PS.busy = op;
  paintStatus();
  try {
    // The runner does the work in the background; pollJob shows each project's step, progress and time left.
    const j = await api('/api/repos/git', { op, repos: names, message, messages });
    names.forEach((n) => PS.notes.delete(n));
    PS.job = j.job;
    PS.sig = '';
    pollJob();
  } catch (e) {
    toast(e.message, true);
    PS.busy = '';
    paintStatus();
  }
}

// ───────── bulk job progress ─────────
const OP_ING = { fetch: 'Fetching', pull: 'Pulling', push: 'Pushing', commit: 'Committing' };
const jobDone = (r) => r.state === 'done' || r.state === 'failed';
/** Poll the runner's bulk job: repaint the rows when one changes state, otherwise only the numbers. */
async function pollJob() {
  clearTimeout(PS.jobTimer);
  let j;
  try { j = await api('/api/repos/git/job'); } catch { PS.jobTimer = setTimeout(pollJob, 2000); return; }
  PS.skew = (j.now ?? Date.now()) - Date.now();
  const job = j.job;
  if (!job || (job.endedAt && !PS.busy)) return; // nothing running that this page started or picked up
  PS.job = job;
  if (job.endedAt) return finishJob(job);
  PS.busy = job.op;
  const sig = job.rows.map((r) => r.state).join();
  if (sig !== PS.sig) { PS.sig = sig; paintStatus(); } else paintJob();
  PS.jobTimer = setTimeout(pollJob, 600);
}
function finishJob(job) {
  let bad = 0;
  for (const r of job.rows) { PS.notes.set(r.name, { ok: !!r.ok, text: `${r.step}${r.startedAt && r.endedAt ? ` (${fmtDur(r.endedAt - r.startedAt)})` : ''}`, op: job.op }); if (!r.ok) bad++; }
  toast(`${OP_LABEL[job.op]}: ${job.rows.length - bad} done${bad ? `, ${bad} could not (see the rows)` : ''}, took ${fmtDur(job.endedAt - job.startedAt)}`, !!bad);
  PS.job = null;
  PS.busy = '';
  PS.sig = '';
  loadStatus(true);
}
const OP_LABEL = { fetch: 'Fetch', pull: 'Pull', push: 'Push', commit: 'Commit' };
const leftText = (ms) => (ms == null ? 'estimating…' : ms < 1000 ? 'almost done' : `about ${fmtDur(ms)} left`);
/** One project's line while a job runs: what it is doing, how far along, time spent and time left. */
function progBody(r) {
  const now = Date.now() + PS.skew;
  if (r.state === 'queued') return h('span', { class: 'pg-line muted' }, h('span', { class: 'pg-wait' }, ico('active', '', 14)), h('span', { class: 'pg-step' }, 'Waiting for a free slot'), r.etaMs != null ? h('span', { class: 'pg-time' }, `usually takes ${fmtDur(r.etaMs)}`) : null);
  if (jobDone(r)) return h('span', { class: `pg-line ${r.ok ? 'ok' : 'bad'}` }, h('span', { class: 'pg-wait' }, ico(r.ok ? 'check' : 'close', '', 14)), h('span', { class: 'pg-step' }, r.step), r.startedAt && r.endedAt ? h('span', { class: 'pg-time muted' }, `took ${fmtDur(r.endedAt - r.startedAt)}`) : null);
  const pct = r.pct == null ? null : Math.round(r.pct * 100);
  const over = pct == null && r.etaMs === 0; // only a guess from earlier runs, and it has run out
  return h('span', { class: 'pg-line' }, spinner(12, 'Working'), h('span', { class: 'pg-step' }, r.step),
    h('span', { class: `bar pg-bar${pct == null ? (over ? ' over' : ' ind') : ''}`, title: over ? 'Taking longer than usual, still working' : pct == null ? 'git gives no numbers for this step' : `${pct}% of this step` }, h('i', { style: over ? overDelay() : pct == null ? '' : `width:${pct}%` })),
    h('span', { class: 'pg-time' }, `${fmtDur(now - (r.startedAt ?? now))} elapsed · ${leftText(r.etaMs)}`));
}
/** The strip above the table: how many projects are done, how long it has run and how long is left. */
function jobBanner(job) {
  const now = Date.now() + PS.skew, n = job.rows.length;
  const fin = job.rows.filter(jobDone).length, bad = job.rows.filter((r) => r.state === 'failed').length, run = job.rows.filter((r) => r.state === 'running');
  const share = (fin + run.reduce((a, r) => a + (r.pct || 0), 0)) / n;
  return h('div', { class: 'pjob', role: 'status', 'aria-live': 'polite' },
    h('div', { class: 'pjob-h' }, spinner(14, OP_ING[job.op]), h('b', null, `${OP_ING[job.op]} ${n} project${n === 1 ? '' : 's'}`),
      h('span', { class: 'muted sm' }, `${fin} of ${n} done${bad ? `, ${bad} failed` : ''} · ${run.length} running · ${fmtDur(now - job.startedAt)} elapsed · ${leftText(job.etaMs)}`)),
    h('div', { class: 'bar' }, h('i', { style: `width:${Math.round(share * 100)}%` })));
}
/** Repaint only the moving parts (banner, progress lines, button label) so clicks are not lost to a full redraw. */
function paintJob() {
  const job = PS.job;
  if (!job || !statusBox?.isConnected) return;
  statusBox.querySelector('.pjob')?.replaceWith(jobBanner(job));
  const by = new Map(job.rows.map((r) => [r.name, r]));
  for (const tr of statusBox.querySelectorAll('tr.p-prog')) { const r = by.get(tr.dataset.name); if (r) tr.lastElementChild.replaceChildren(progBody(r)); }
  const b = statusBox.querySelector(`[data-opbtn="${job.op}"]`);
  if (b) b.textContent = jobBtnLabel(job);
}
const jobBtnLabel = (job) => `${OP_ING[job.op]} ${job.rows.filter(jobDone).length}/${job.rows.length}…`;
let statusBox = null;
/** Redraw the table, unless it is off screen or a row is being dragged (the drag redraws when it ends). */
function paintStatus() {
  if (!statusBox || !statusBox.isConnected || dragging) return;
  buildStatus();
}
const orderBtn = (kind, label, onclick, disabled) => h('button', { type: 'button', class: 'btn sm icon', title: label, 'aria-label': label, disabled, onclick }, svg(ARROW[kind]));
const COL_GROUPS = [
  ['Health from GitHub', PS_FACTS.map(([k, l]) => [k, l])],
  ['Git and GitHub status', PS_STATUS.map(([k, l]) => [k, l])],
  ['Tasks', [['open', 'Open tasks']]],
  ['What autobots does on its own', SWITCHES.map(([k, l]) => ['sw:' + k, l])],
  ['Order', [['order', 'Up / down buttons']]],
];
const COL_CHOICES = COL_GROUPS.flatMap(([, list]) => list);
/** The Columns button and its list of tick boxes. The choice is kept in this browser. */
function columnMenu() {
  const box = h('div', { class: 'colmenu', role: 'group', 'aria-label': 'Columns to show' },
    COL_GROUPS.map(([title, list]) => h('div', { class: 'colgrp' }, h('div', { class: 'colh' }, title),
      list.map(([k, label]) => h('label', null, h('input', { type: 'checkbox', checked: colOn(k), onchange: (e) => { e.target.checked ? colsHidden.delete(k) : colsHidden.add(k); saveCols(); paintStatus(); } }), h('span', null, label))))),
    h('div', { class: 'colfoot' }, h('button', { type: 'button', class: 'linkbtn', onclick: () => { COL_CHOICES.forEach(([k]) => colsHidden.delete(k)); saveCols(); paintStatus(); } }, 'Show all'), h('button', { type: 'button', class: 'linkbtn', onclick: () => { COL_DEFAULT_OFF.forEach((k) => colsHidden.add(k)); COL_CHOICES.forEach(([k]) => { if (!COL_DEFAULT_OFF.includes(k)) colsHidden.delete(k); }); saveCols(); paintStatus(); } }, 'Reset')));
  return h('span', { class: 'colwrap' },
    h('button', { type: 'button', class: 'btn sm', 'aria-expanded': String(colMenuOpen), title: 'Choose which columns to show', onclick: (e) => { e.stopPropagation(); colMenuOpen = !colMenuOpen; paintStatus(); } }, 'Columns'),
    colMenuOpen ? box : null);
}
document.addEventListener('click', (e) => { if (colMenuOpen && e.target.isConnected && !e.target.closest('.colwrap')) { colMenuOpen = false; paintStatus(); } });
document.addEventListener('keydown', (e) => { if (colMenuOpen && e.key === 'Escape') { colMenuOpen = false; paintStatus(); } });
/** Fill the table box. Also called while the box is still detached, so the table exists as soon as the page does. */
function buildStatus() {
  const ro = !!S.hosted; // the read-only copy shows priority and switches, but has no local checkouts to read or change
  const everyone = S.repos || [];
  if (!everyone.length) {
    statusBox.replaceChildren(h('div', { class: 'box' }, h('div', { class: 'empty' },
      h('div', { class: 'empty-t' }, 'No projects yet'),
      h('p', { class: 'muted sm', style: 'margin:4px 0 0' }, 'autobots adds every git repo it finds in the folders it scans. Check those folders in ', h('a', { href: '#settings' }, 'Settings'), ', then come back here.'))));
    return;
  }
  const rows = statusRowsView();
  const shown = new Set(rows.map((x) => x.name));
  const selShown = rows.filter((x) => PS.sel.has(x.name)).length;
  const all = h('input', { type: 'checkbox', 'aria-label': 'Select all shown', checked: rows.length > 0 && selShown === rows.length, onchange: (e) => { rows.forEach((x) => (e.target.checked ? PS.sel.add(x.name) : PS.sel.delete(x.name))); paintStatus(); } });
  all.indeterminate = selShown > 0 && selShown < rows.length;
  // Priority order can only be edited while the rows are shown in that order: sorted by # ascending and not filtered.
  const canOrder = !ro && PS.sort[0] === 'rank' && PS.sort[1] > 0 && !PS.q.trim();
  const last = everyone.length - 1;
  const sortTh = (k, label, cls = '', tip = '') => h('th', { class: cls, title: tip || null, 'aria-sort': PS.sort[0] === k ? (PS.sort[1] > 0 ? 'ascending' : 'descending') : 'none' },
    h('button', { type: 'button', class: 'th-btn', onclick: () => { PS.sort = PS.sort[0] === k ? [k, -PS.sort[1]] : [k, 1]; paintStatus(); } }, label, PS.sort[0] === k ? ico(PS.sort[1] > 0 ? 'arrowUp' : 'arrowDown', '', 14) : ''));
  const th = [
    ro ? null : h('th', { class: 'p-chk' }, all),
    ro ? null : h('th', { class: 'p-grip' }),
    sortTh('rank', '#', 'p-rank', 'Priority: projects higher up run first when tasks have the same priority, and are scouted first'),
    sortTh('name', 'Project'),
    PS_FACTS.filter(([k]) => colOn(k)).map(([k, label, tip]) => sortTh(k, label, '', tip)),
    ro ? null : PS_STATUS.filter(([k]) => colOn(k)).map(([k, label]) => sortTh(k, label)),
    colOn('open') ? sortTh('open', 'Open tasks') : null,
    SWITCHES.filter(([k]) => colOn('sw:' + k)).map(([k, label, tip]) => h('th', { class: 'p-sw th-sw', title: `${tip}.`, 'data-col': k }, label)),
    ro || !colOn('order') ? null : h('th', { class: 'p-acts' }, 'Order'),
  ];
  const lead = ro ? 1 : 3; // columns before the project name: tick box, grip, rank
  const span = lead + 1 + PS_FACTS.filter(([k]) => colOn(k)).length + (ro ? 0 : PS_STATUS.filter(([k]) => colOn(k)).length) + (colOn('open') ? 1 : 0) + SWITCHES.filter(([k]) => colOn('sw:' + k)).length + (ro || !colOn('order') ? 0 : 1); // every shown column
  const n = PS.sel.size;
  // What each button would do to the ticked projects right now: how many it touches, and a tooltip that says what happens.
  const picked = statusRows().filter((x) => PS.sel.has(x.name));
  const plural = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
  const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
  const effect = {
    fetch: () => { const k = picked.length; return [k, `Fetch ${plural(k, 'project')}: asks each remote for news. No file in your working folders changes; ahead/behind numbers refresh.`]; },
    pull: () => {
      const list = picked.filter((x) => x.behind), c = sum(list, (x) => x.behind), blocked = list.filter((x) => x.changed).length;
      return [list.length, list.length
        ? `Pull ${plural(list.length, 'project')}: merges ${plural(c, 'commit')} from the remote, fast-forward only.${blocked ? ` ${plural(blocked, 'project')} ha${blocked === 1 ? 's' : 've'} uncommitted changes and may be refused.` : ''} A project that would need a real merge is left as it is.`
        : 'Nothing to pull in the selection as of the last fetch. Fetch first to check the remotes.'];
    },
    commit: () => {
      const list = picked.filter((x) => x.changed), c = sum(list, (x) => x.changed);
      return [list.length, list.length
        ? `Commit ${plural(list.length, 'project')}: stages and commits ${plural(c, 'changed file')} each with its own message (AI drafts them, you edit). Nothing is pushed.`
        : 'No uncommitted changes in the selection.'];
    },
    push: () => {
      const list = picked.filter((x) => x.ahead), c = sum(list, (x) => x.ahead);
      return [list.length, list.length
        ? `Push ${plural(list.length, 'project')}: sends ${plural(c, 'commit')} to the remote. Never forces; a project the remote moved ahead of is refused.`
        : 'No unpushed commits in the selection.'];
    },
  };
  const opBtn = (op, label, tip) => {
    const [count, info] = n ? effect[op]() : [0, tip];
    const text = n ? `${label} (${count})` : label;
    return h('button', { type: 'button', class: `btn sm${n && !count && op !== 'fetch' ? ' idle' : ''}`, disabled: !n || !!PS.busy, title: n ? info : `${tip} Tick projects first.`, 'aria-label': n ? `${text}. ${info}` : undefined, 'data-opbtn': op, onclick: () => bulkOp(op) }, PS.busy === op ? (PS.job ? jobBtnLabel(PS.job) : 'Working…') : text);
  };
  const jobRows = new Map((PS.job?.rows || []).map((r) => [r.name, r]));
  let tbody = null; // the drag handlers below need it, and it is created once the rows exist
  const under = (cls, content, name) => h('tr', { class: cls, 'data-name': name }, h('td', { colspan: lead }), h('td', { colspan: span - lead }, content)); // a line under a project's row
  const body = rows.map((x) => {
    const note = PS.notes.get(x.name);
    const jr = jobRows.get(x.name);
    const i = x.rank - 1;
    const grip = ro ? null : h('button', { type: 'button', class: 'grip', disabled: !canOrder || null,
      title: canOrder ? 'Drag to reorder (or focus and use ↑ ↓, Home, End)' : 'To reorder, sort by # (ascending) and clear the filter',
      'aria-label': `Reorder ${x.name}, priority ${x.rank} of ${everyone.length}`,
      onkeydown: (e) => {
        const to = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: last }[e.key];
        if (to === undefined || e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        moveTo(x.name, to);
      } }, svg(GRIP, 16));
    const tr = h('tr', { class: 'p-row' + (PS.sel.has(x.name) ? ' sel' : '') + (x.github?.archived ? ' archived' : '') + (x.repo.view?.status?.tone === 'bad' ? ' failing' : '') + (switchOn(x.repo, 'run') ? '' : ' paused'), 'data-name': x.name,
      onclick: (e) => {
        if (e.target.closest('a,button,input')) return;
        PS.sel.has(x.name) ? PS.sel.delete(x.name) : PS.sel.add(x.name);
        PS.last = x.name;
        paintStatus();
      } },
      ro ? null : h('td', { class: 'p-chk' }, h('input', { type: 'checkbox', 'aria-label': `Select ${x.name}`, checked: PS.sel.has(x.name), onclick: (e) => {
        e.stopPropagation();
        if (e.shiftKey && PS.last && shown.has(PS.last)) {
          const names = rows.map((r) => r.name); const a = names.indexOf(PS.last), b = names.indexOf(x.name);
          names.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((m) => PS.sel.add(m));
        } else e.target.checked ? PS.sel.add(x.name) : PS.sel.delete(x.name);
        PS.last = x.name;
        paintStatus();
      } })),
      ro ? null : h('td', { class: 'p-grip' }, grip),
      h('td', { class: 'p-rank rank', 'aria-hidden': 'true' }, x.rank),
      nameCell(x, ro),
      PS_FACTS.filter(([k]) => colOn(k)).map(([k, label]) => h('td', { class: 'p-fact', 'data-col': k }, factCell(x.repo, k, label, x.repo.view?.[k]))),
      ro ? null : statusCells(x).filter((_, j) => colOn(PS_STATUS[j][0])),
      colOn('open') ? openCell(x) : null,
      switchCells(x.repo, ro).filter((_, j) => colOn('sw:' + SWITCHES[j][0])),
      ro || !colOn('order') ? null : h('td', { class: 'p-acts' }, h('div', { class: 'proj-acts' },
        orderBtn('top', `Move ${x.name} to the top`, () => moveTo(x.name, 0), !canOrder || i === 0),
        orderBtn('up', `Move ${x.name} up`, () => moveTo(x.name, i - 1), !canOrder || i === 0),
        orderBtn('down', `Move ${x.name} down`, () => moveTo(x.name, i + 1), !canOrder || i === last))));
    if (grip && canOrder) grip.addEventListener('pointerdown', (e) => startDrag(e, tr, tbody));
    const det = PS.open.has(x.name) && !ro ? under('p-det', detailBody(x.name)) : null;
    if (jr) {
      if (jr.state === 'running') tr.classList.add('working');
      return [tr, det, under('p-prog', progBody(jr), x.name)];
    }
    if (!note && !x.error) return det ? [tr, det] : tr;
    return [tr, det, under('p-note', x.error ? h('span', { class: 'bad' }, x.error) : h('span', { class: note.ok ? 'ok' : 'bad' }, `${{ fetch: 'Fetch', pull: 'Pull', push: 'Push', commit: 'Commit' }[note.op]}: ${note.text}`))];
  });
  tbody = h('tbody', null, body);
  statusBox.replaceChildren(...[
    factsBar(ro),
    ro ? null : h('div', { class: 'ptools' },
      h('input', { type: 'search', class: 'ptq', placeholder: 'Filter: name, branch, or dirty / behind / ahead / failing', 'aria-label': 'Filter projects', value: PS.q, oninput: (e) => { PS.q = e.target.value; const pos = e.target.selectionStart; paintStatus(); const el = $('.ptq'); el?.focus(); el?.setSelectionRange(pos, pos); } }),
      h('span', { class: 'grow muted sm' }, n ? `${n} selected` : `${rows.length} of ${everyone.length} projects`),
      opBtn('fetch', 'Fetch', 'Ask the remotes for news. Changes no file in your working folders.'),
      opBtn('pull', 'Pull', 'Fast-forward each selected project to its remote. Refuses if it would need a merge.'),
      opBtn('commit', 'Commit', 'Stage and commit every change in each selected project, each with its own message that AI drafts and you can edit.'),
      opBtn('push', 'Push', 'Push each selected project’s unpushed commits. Never forces.'),
      columnMenu(),
      h('button', { type: 'button', class: 'btn sm', disabled: PS.loading, title: 'Read git and GitHub again', onclick: () => loadStatus(true) }, PS.loading ? 'Refreshing…' : 'Refresh')),
    PS.job && !PS.job.endedAt ? jobBanner(PS.job) : null,
    PS.err ? h('p', { class: 'bad sm' }, `Could not read project status: ${PS.err}`) : null,
    h('div', { class: 'box ptable-wrap' }, h('table', { class: `ptable${ro ? ' ro' : ''}` }, h('thead', null, h('tr', null, th)), tbody), rows.length ? null : h('div', { class: 'empty' }, 'No project matches.')),
    !ro && !canOrder ? h('p', { class: 'muted sm', style: 'margin:6px 0 0' }, 'Reordering is off while the table is sorted by another column or filtered. ', h('button', { type: 'button', class: 'linkbtn', onclick: () => { PS.sort = ['rank', 1]; PS.q = ''; paintStatus(); } }, 'Show in priority order')) : null,
    PS.at ? h('p', { class: 'muted sm', style: 'margin:6px 0 0' }, 'Read ', when(PS.at), '. Ahead and behind compare with the last fetch; GitHub data is cached for 90 seconds.') : null,
  ].filter(Boolean));
}
/** The one projects table: priority order, live git status, and what autobots may do on its own, per project. */
function statusSection() {
  const ro = !!S.hosted;
  statusBox = h('div', { class: 'pstatus' });
  clearInterval(PS.timer);
  buildStatus(); // built now, while detached, so focus can return to a grip or switch right after a redraw
  if (!ro) {
    PS.timer = setInterval(() => (view.name === 'projects' && !document.hidden ? loadStatus() : 0), 30000);
    queueMicrotask(() => { loadStatus(); pollJob(); }); // pollJob picks up a bulk job already running
  }
  return h('div', { class: 'pstatus-sec' },
    h('div', { class: 'proj-head' },
      h('div', { class: 'grow' },
        h('h2', null, 'Projects', h('span', { class: 'label', title: S.manualOrder ? 'You set this order by hand' : 'No custom order yet: projects are listed A to Z' }, S.manualOrder ? 'Custom order' : 'A to Z')),
        h('p', { class: 'muted sm', style: 'margin:0' }, ro
          ? 'Projects higher up run first when tasks have the same priority, and get scouted first. The switch columns show what autobots does in each project on its own. Change them from the dashboard on that computer.'
          : 'Where each project stands right now, in priority order. Drag a project by its handle, or use the arrows: when tasks share a priority, projects higher up run first and get scouted first. The switch columns choose what autobots does in each project on its own; hover a column name for details. Tick rows (shift-click for a range) to fetch, pull or push several at once. The order and the switches are saved on the runner and survive reloads and restarts.')),
      S.manualOrder && !ro ? h('button', { type: 'button', class: 'btn sm', title: 'Forget your order and list projects A to Z', onclick: async () => (await askDialog({ title: 'Reset the project order?', icon: 'undo', message: 'Projects go back to A to Z. The order you set by hand is forgotten.', note: 'Tasks still run by priority; only the tie-break between projects changes.', confirmLabel: 'Reset to A to Z' })) && saveOrder(null, null, 'Back to A to Z') }, 'Reset to A to Z') : null),
    statusBox);
}

function projectsView() {
  return h('div', null,
    h('div', { class: 'phone-only' }, h('h2', null, 'Projects', h('span', { class: 'cnt' }, (S.repos || []).length)), projectCards()),
    statusSection());
}

// What each scout is doing right now (or why none is running), replacing the static explainer.
const SCOUT_STAGE = { reading: 'Reading', proposing: 'Proposing changes for', reviewing: 'Reviewing proposals for', picking: 'Picking the best idea for' };
function scoutsNow() {
  const sc = S.scouts;
  if (!sc) return h('div', { class: 'grow' });
  const live = !!sc.repo;
  return h('div', { class: 'box grow scouts' },
    h('div', { class: 'box-h' }, live ? spinner(12, 'Scouting') : h('span', { class: 'dot', style: 'margin:0' }), live ? [SCOUT_STAGE[sc.stage] || sc.stage, ' ', repoTag(sc.repo), h('span', { class: 'muted sm', style: 'font-weight:400' }, 'for ', when(sc.since, 'elapsed'))] : h('span', { style: 'font-weight:400' }, sc.waiting || 'Idle'), sc.repo ? null : sc.since ? h('span', { class: 'muted sm', style: 'margin-left:auto;font-weight:400' }, 'last pass ', when(sc.since)) : null),
    sc.agents.map((a) => h('div', { class: 'row', style: 'align-items:center;padding:6px 16px' },
      a.state === 'working' ? spinner(12, a.name + ' is working') : h('span', { class: `dot ${a.state === 'failed' ? 'error' : a.state === 'done' ? 'ok' : ''}`, style: 'margin:0' }),
      h('b', { style: 'min-width:130px' }, a.name),
      h('span', { class: `grow${a.state === 'failed' ? ' s-failed' : a.state === 'working' ? '' : ' muted'}` }, a.doing),
      a.provider ? h('span', { class: 'label' }, a.provider) : null,
      h('span', { class: 'muted sm' }, when(a.since, a.state === 'working' ? 'elapsed' : 'ago')))));
}
// Sort control shared by Tasks and Ideas. Newest first by default.
const SORTS = {
  tasks: [['new', 'Newest first', (a, b) => b.created - a.created], ['updated', 'Recently updated', (a, b) => b.updated - a.updated], ['old', 'Oldest first', (a, b) => a.created - b.created], ['priority', 'Priority', (a, b) => a.priority - b.priority || b.created - a.created]],
  ideas: [['new', 'Newest first', (a, b) => b.created - a.created], ['old', 'Oldest first', (a, b) => a.created - b.created], ['score', 'Highest score', (a, b) => (b.score ?? -99) - (a.score ?? -99) || b.created - a.created]],
};
const sortKey = (k) => { try { return localStorage.getItem('sort:' + k) || 'new'; } catch { return 'new'; } };
const sortFn = (k) => (SORTS[k].find((x) => x[0] === sortKey(k)) || SORTS[k][0])[2];
const sortPicker = (k) => h('select', { class: 'repo-pick', 'aria-label': 'Sort', title: 'Sort order', onchange: (e) => { try { localStorage.setItem('sort:' + k, e.target.value); } catch {} render(true); } },
  SORTS[k].map(([v, label]) => h('option', { value: v, selected: sortKey(k) === v }, label)));
const IDEA_STATUS = { debating: ['active', 'Under review'], picked: ['delivered', 'Picked'], rejected: ['cancelled', 'Dropped'] };
const quoteTitle = (t) => `“${t.length > 60 ? t.slice(0, 59) + '…' : t}”`;
/** Veto an idea: it never becomes a task and scouts never propose it again. The notice offers Undo. */
function vetoIdea(i) {
  api(`/api/ideas/${encodeURIComponent(i.id)}/veto`, {})
    .then((r) => {
      i.vetoed = r.vetoed || { at: Date.now() }; // move it at once; the state stream confirms it
      render(true);
      toast(`Vetoed ${quoteTitle(i.title)}. ${r.task === 'cancelled' ? 'Its task was cancelled.' : r.task === 'kept' ? 'Its change was already delivered, so that stays.' : 'Scouts won’t propose it again.'}`, false, { label: 'Undo', icon: 'undo', run: () => restoreIdea(i, true) });
    })
    .catch((e) => toast(e.message, true));
}
/** Undo a veto, from the notice's Undo or the Vetoed section's Restore. */
function restoreIdea(i, undo = false) {
  api(`/api/ideas/${encodeURIComponent(i.id)}/restore`, {})
    .then((r) => {
      delete i.vetoed;
      render(true);
      toast(`${undo ? 'Veto undone' : `Restored ${quoteTitle(i.title)}`}.${r.task === 'restored' ? ' Its task is back.' : ''}`);
    })
    .catch((e) => toast(e.message, true));
}
/** Ideas you vetoed, collapsed under the list, each with Restore. */
function vetoedIdeas(list) {
  if (!list.length) return null;
  const key = 'ideas:vetoed';
  const d = h('details', { class: 'box vetoed-ideas', 'data-k': key, open: openKeys.has(key) },
    h('summary', { class: 'box-h' }, ico('chev', 'chev'), h('span', { class: 'grow' }, 'Vetoed', h('span', { class: 'cnt' }, list.length)), h('span', { class: 'muted sm vetoed-hint' }, 'Never queued, never proposed again')),
    list.map((i) => h('div', { class: 'row vetoed-row' },
      h('div', { class: 'grow vetoed-main' },
        h('div', { class: 'vetoed-title' }, repoTag(i.repo), h('span', { title: i.prompt }, i.title)),
        h('div', { class: 'meta' }, 'proposed by ', h('b', null, i.proposedBy), ' · vetoed ', when(i.vetoed.at))),
      h('button', { type: 'button', class: 'btn sm', title: 'Restore: scouts may pick it again, and a task the veto cancelled goes back to where it was', 'aria-label': `Restore idea: ${i.title}`, onclick: () => restoreIdea(i) }, ico('undo', '', 12), 'Restore'))));
  d.addEventListener('toggle', () => (d.open ? openKeys.add(key) : openKeys.delete(key)));
  return d;
}
/** Which projects have idea generation off, said once above the list, with a way to change it. */
function ideasOffNote() {
  const off = (S.repos || []).filter((r) => !switchOn(r, 'ideas') || r.locked?.ideas).map((r) => r.name).filter((n) => !view.repo || n === view.repo);
  if (!off.length) return null;
  const names = off.length > 4 ? `${off.slice(0, 4).join(', ')} and ${off.length - 4} more` : off.join(', ');
  return h('p', { class: 'muted sm ideas-off' }, `Idea generation is off for ${names}. `, h('a', { href: '#projects' }, 'Change it in Projects'), '.');
}
function ideasView() {
  const all = S.ideas.filter((i) => !i.vetoed);
  const mine = (i) => !view.repo || i.repo === view.repo;
  const list = all.filter(mine).sort(sortFn('ideas'));
  const vetoed = S.ideas.filter((i) => i.vetoed && mine(i)).sort((a, b) => b.vetoed.at - a.vetoed.at);
  return h(
    'div',
    { class: 'ideas-view' },
    h('h2', null, 'Ideas', h('span', { class: 'cnt' }, all.length)),
    h('div', { class: 'ideas-toolbar-top' }, scoutsNow(), h('button', { class: 'btn', onclick: () => act('/api/scout', { on: !S.computer.scouting }, S.computer.scouting ? 'Scouts paused' : 'Scouts resumed') }, S.computer.scouting ? 'Pause scouts' : 'Resume scouts')),
    S.ideas.length ? h('div', { class: 'ideas-toolbar' }, repoPicker(S.ideas), sortPicker('ideas')) : null,
    ideasOffNote(),
    list.length
      ? h('div', { class: 'stack' }, list.map((i) => {
          const key = `idea:${i.id}`;
          const d = h('details', { class: 'box', 'data-k': key, open: openKeys.has(key) },
            h('summary', { class: 'box-h' }, ico('chev', 'chev'), h('span', { class: 'grow' }, repoTag(i.repo), ' ', i.title), i.score != null ? h('span', { class: 'score', title: 'Score = average value − 0.7 × average risk − 0.3 × average effort' }, `score ${i.score}`) : null, h('span', { class: `st s-${(IDEA_STATUS[i.status] || [])[0] || 'active'}` }, (IDEA_STATUS[i.status] || [])[1] || i.status),
              h('button', { type: 'button', class: 'btn sm idea-veto', title: 'Veto: never turn this idea into a task, and stop scouts proposing it again', 'aria-label': `Veto idea: ${i.title}`, onclick: (e) => (e.preventDefault(), e.stopPropagation(), vetoIdea(i)) }, ico('veto', '', 12), 'Veto')),
            h('div', { class: 'row idea-body' }, h('div', { class: 'idea-prompt' }, i.prompt), h('div', { class: 'meta idea-meta' }, 'proposed by ', h('b', null, i.proposedBy), ' for ', h('b', null, i.repo), ' · ', when(i.created), i.taskId && task(i.taskId) ? [' · ', h('a', { href: '#', onclick: (e) => (e.preventDefault(), openTask(i.taskId)) }, 'view task')] : null),
              i.opinions.map((o) => h('div', { class: 'op idea-op' }, h('b', null, o.agent), o.provider ? h('span', { class: 'label', style: 'margin-left:6px' }, o.provider) : null, o.value != null ? h('span', { class: 'score', style: 'margin-left:8px' }, `value ${o.value} · risk ${o.risk} · effort ${o.effort}`) : null, h('div', null, o.text)))),
          );
          d.addEventListener('toggle', () => (d.open ? openKeys.add(key) : openKeys.delete(key)));
          return d;
        }))
      : h('div', { class: 'box' }, h('div', { class: 'empty ideas-empty' }, S.ideas.length && view.repo
          ? [h('b', null, 'No ideas yet'), h('div', { class: 'muted sm' }, vetoed.length ? `Nothing open for ${view.repo}. The ideas you vetoed are below.` : `No ideas for ${view.repo} yet.`)]
          : S.ideas.length
            ? [h('b', null, 'Nothing open'), h('div', { class: 'muted sm' }, 'You vetoed every idea so far. New ones show up after the next scout pass.')]
          : S.computer.scouting
            ? [h('b', null, 'Waiting for the first pass'), h('div', { class: 'muted sm' }, 'Scouts have not proposed anything yet. The first pass starts shortly after the runner boots.')]
            : [h('b', null, 'Scouts are paused'), h('div', { class: 'muted sm' }, 'Resume scouts to get new ideas.')])),
    vetoedIdeas(vetoed),
  );
}

/**
 * How each engine is shown. The id stays what config and retries use; this is only the label.
 * `api`, `lmlink` and `bionic` are all autobots' own agent loop (file tools, code search, tests); they differ in which models they call.
 */
const ENGINES = {
  claude: { icon: '✳️', name: 'Claude Code', what: 'Anthropic’s CLI on this computer' },
  codex: { icon: '📘', name: 'Codex', what: 'OpenAI’s CLI on this computer' },
  antigravity: { icon: '🪐', name: 'Antigravity', what: 'Google’s CLI on this computer' },
  lmlink: { icon: '🔗', name: 'LM Link', what: 'built-in agent on the 4090’s model, through Bionic and LM Link' },
  bionic: { icon: '🖥️', name: 'Bionic', what: 'built-in agent on this computer’s own model' },
  api: { icon: '🌐', name: 'Autobots agent', what: 'built-in agent on the model providers below' },
  outside: { icon: '🤝', name: 'Fixed outside autobots', what: 'a fix from a copied prompt, found by its Autobots-Task line' },
};
const engineInfo = (id) => ENGINES[id] || { icon: '🛠️', name: id ? id[0].toUpperCase() + id.slice(1) : '?', what: 'custom command' };
const engineName = (id) => engineInfo(id).name;
const cap = (t) => (t ? t[0].toUpperCase() + t.slice(1) : t);

const PROVIDER_ICONS = { lmlink: '🔗', bionic: '🖥️', groq: '⚡', cerebras: '🧠', nvidia: '🟩', gemini: '✨', mistral: '🌬️', zai: '🔷',openrouter: '🔀', cloudflare: '☁️', deepseek: '🐋', github: '🐙' };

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

// Compact human units: 8400 -> "8.4k", 2213 ms -> "2.2 s", 312 ms -> "312 ms".
const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}k` : String(n));
const niceMs = (ms) => (ms == null ? '–' : ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s` : `${Math.round(ms / 60000)} min`);
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** One clickable metric tile: a big readable value, a plain label, a trend line, and an explanation that opens on click. */
function statTile(pid, key, o) {
  const k = `pstat:${pid}:${key}`;
  const open = openKeys.has(k);
  const panel = h('div', { class: 'pstat-x', hidden: !open || null },
    h('div', null, o.explain),
    o.rows?.length ? h('ul', null, o.rows.map((r) => h('li', null, r))) : null);
  const btn = h('button', { class: 'pstat-b', type: 'button', 'aria-expanded': String(open), title: 'Click to see what this means' },
    h('span', { class: 'pstat-l' }, o.label, ' ', h('span', { class: 'pstat-q', 'aria-hidden': 'true' }, '?')),
    h('span', { class: `pstat-v ${o.cls || ''}` }, o.value),
    o.bar ? h('span', { class: 'pstat-bar', 'aria-hidden': 'true' }, o.bar.map(([w, c]) => h('i', { class: c, style: `width:${w}%` }))) : null,
    h('span', { class: 'meta sm' }, o.sub),
    o.spark ? h('span', { class: 'pstat-spark' }, o.spark) : null);
  btn.addEventListener('click', () => {
    const on = !openKeys.has(k);
    if (on) openKeys.add(k); else openKeys.delete(k);
    btn.setAttribute('aria-expanded', String(on));
    panel.hidden = !on;
  });
  return h('div', { class: 'pstat' }, btn, panel);
}

/** Inline text that opens a short explanation when clicked. */
function explainable(k, text, explain) {
  const open = openKeys.has(k);
  const panel = h('span', { class: 'explain', hidden: !open || null }, explain);
  const b = h('button', { class: 'linkish', type: 'button', 'aria-expanded': String(open) }, text, ' ', h('span', { class: 'pstat-q', 'aria-hidden': 'true' }, '?'));
  b.addEventListener('click', () => {
    const on = !openKeys.has(k);
    if (on) openKeys.add(k); else openKeys.delete(k);
    b.setAttribute('aria-expanded', String(on));
    panel.hidden = !on;
  });
  return [b, panel];
}

/** Tiles for a provider's request log. Totals cover every logged request (up to STATS_CAP); the trend lines cover the last 24 hours. */
function providerStatsView(st, pid = '') {
  if (!st || !st.total) return null;
  const b = st.buckets;
  const last24 = b.reduce((a, x) => a + x.n, 0);
  const ok = st.ok, bad = st.errors + st.timeouts;
  const rate = st.successRate == null ? null : Math.round(st.successRate * 100);
  const rateCls = rate == null ? '' : rate >= 80 ? 's-delivered' : rate >= 50 ? 's-active' : 's-failed';
  const tok = st.tokensIn + st.tokensOut;
  const inPct = tok ? Math.round((100 * st.tokensIn) / tok) : 0;
  const perReq = Math.round(tok / st.total);
  // Some or all token counts were estimated (the provider did not report them): mark every figure built on them.
  const est = st.tokensEst > 0;
  const tl = est ? '~' : '';

  const tiles = [
    statTile(pid, 'requests', {
      label: 'Requests',
      value: compact(st.total),
      sub: `${last24.toLocaleString()} in the last 24 h`,
      spark: sparkline(b.map((x) => x.n), `Requests per hour, last 24 hours: ${last24} total`, { min: 0 }),
      explain: `Every call we sent to this provider and logged. Totals cover the latest ${st.total.toLocaleString()} call${st.total === 1 ? '' : 's'} (we keep up to 500). The line shows each hour of the last 24 hours.`,
      rows: [`${ok.toLocaleString()} worked`, `${st.errors.toLocaleString()} failed with an error`, `${st.timeouts.toLocaleString()} timed out`],
    }),
    statTile(pid, 'success', {
      label: 'Worked',
      value: rate == null ? '–' : `${rate}%`,
      cls: rateCls,
      bar: rate == null ? null : [[rate, 'ok']],
      sub: `${ok.toLocaleString()} of ${st.total.toLocaleString()} calls`,
      spark: sparkline(b.map((x) => (x.n ? (100 * x.ok) / x.n : null)), `Share of calls that worked, per hour`, { min: 0, max: 100 }),
      explain: 'The share of calls that got a usable answer. Errors and timeouts count against it. Green is 80% or better, amber 50–79%, red below 50%.',
      rows: [`${ok.toLocaleString()} worked`, `${st.errors.toLocaleString()} errored (bad key, rate limit, or a server fault)`, `${st.timeouts.toLocaleString()} timed out (no reply in time)`, bad ? `${bad.toLocaleString()} did not work in total` : 'Nothing has failed yet'],
    }),
    statTile(pid, 'speed', {
      label: 'Typical reply',
      value: niceMs(st.avgLatencyMs),
      sub: ok ? `average of ${plural(ok, 'working call')}` : 'no working calls yet',
      spark: sparkline(b.map((x) => x.avgLatencyMs), `Average reply time per hour (working calls only)`, { min: 0 }),
      explain: 'How long a full reply took, on average, from sending the request to the last word. Only calls that worked are counted, so failures do not make it look faster or slower.',
      rows: st.avgLatencyMs != null ? [`Average: ${st.avgLatencyMs.toLocaleString()} ms`, 'Lower is faster. A few seconds is normal for a long answer.'] : null,
    }),
    statTile(pid, 'tokens', {
      label: est ? 'Tokens (est.)' : 'Tokens',
      value: tl + compact(tok),
      sub: `${tl}${compact(st.tokensIn)} in · ${tl}${compact(st.tokensOut)} out`,
      bar: tok ? [[inPct, 'in'], [100 - inPct, 'out']] : null,
      spark: sparkline(b.map((x) => x.tokensIn + x.tokensOut), `Tokens (in + out) per hour`, { min: 0 }),
      explain: 'Tokens are the small pieces of text a model reads and writes; they are what providers bill and limit. "In" is what we sent (your request plus code context). "Out" is what the model wrote back. Fewer tokens is cheaper and faster.' + (est ? ' Numbers marked ~ are estimates: this provider does not report token counts, so they are worked out from the text at about 4 characters per token.' : ''),
      rows: tok ? [`In: ${tl}${st.tokensIn.toLocaleString()} tokens (${inPct}%)`, `Out: ${tl}${st.tokensOut.toLocaleString()} tokens (${100 - inPct}%)`, `About ${tl}${perReq.toLocaleString()} tokens per call`, ...(est ? [st.tokensEst >= tok ? 'All estimated (~4 characters per token)' : `~${compact(st.tokensEst)} of these estimated, the rest reported by the provider`] : [])] : ['No token counts yet. New calls are estimated when the provider does not report them.'],
    }),
  ];
  return h('div', { class: 'provider-stats' },
    h('div', { class: 'pstats-h meta' }, h('span', null, 'Last 24 hours'), h('span', null, 'Tap any tile to see what it means')),
    h('div', { class: 'pstats' }, tiles));
}

/** 'last worked 3m ago' / 'failing since 1h' / 'never used' */
// Model dropdown. Options load from the provider's own server the first time it is opened; picking one saves it at once.
// "Default" clears the choice, "Other…" asks for any id. A state push re-renders the card, which just resets the dropdown.
function modelPicker(p) {
  const DEFAULT = '__default__';
  const OTHER = '__other__';
  const sel = h('select', { class: 'mono model-select', 'aria-label': p.name + ' model', disabled: p.health.status === 'disabled', title: 'Choose which model ' + p.name + ' uses' });
  const opt = (value, label, selected) => h('option', { value, selected: selected || null }, label);
  const fill = (models) => {
    const cur = p.model;
    const ids = [...new Set([cur, ...models])];
    sel.replaceChildren(
      opt(DEFAULT, p.autoModel ? 'Default (whatever the server has loaded)' : 'Default'),
      ...ids.map((m) => opt(m, m, m === cur)),
      opt(OTHER, 'Other…'),
    );
    sel.value = cur;
  };
  fill([]);
  const note = h('div', { class: 'muted sm' }, p.modelOverridden ? 'your choice' : p.autoModel ? 'auto: whatever the server has loaded' : 'default');
  let loaded = false;
  const load = async () => {
    if (loaded) return;
    loaded = true;
    note.textContent = 'loading models…';
    try {
      const j = await api('/api/providers/' + p.id + '/models');
      fill(j.models);
      note.textContent = j.models.length + ' models available';
    } catch (e) {
      loaded = false;
      note.textContent = 'could not list models (' + e.message + '); use Other…';
    }
  };
  const save = async (value) => {
    try {
      await api('/api/providers/' + p.id + '/model', { model: value });
      toast(value ? p.name + ' will use ' + value : p.name + ' is back on its default model');
    } catch (e) {
      toast(e.message, true);
      sel.value = p.model;
    }
  };
  sel.addEventListener('mousedown', load);
  sel.addEventListener('focus', load);
  sel.addEventListener('change', () => {
    if (sel.value === DEFAULT) return save('');
    if (sel.value === OTHER) {
      return askDialog({ title: `Model for ${p.name}`, icon: 'edit', message: 'Type the exact model id the provider expects, as it appears in its model list.', field: { label: 'Model id', value: p.model, placeholder: 'e.g. gpt-oss-120b' }, confirmLabel: 'Use this model' })
        .then((v) => (v ? save(v) : (sel.value = p.model)));
    }
    return save(sel.value);
  });
  return h('div', { class: 'meta model-line' }, sel, note);
}

function providerBadge(hl) {
  if (hl.status === 'no-key' || hl.status === 'disabled') return null;
  const failing = hl.failingSince && (!hl.lastOkAt || hl.failingSince > hl.lastOkAt);
  if (failing) return h('div', { class: 'meta s-failed', 'data-health': 'failing' }, 'failing since ', when(hl.failingSince, 'elapsed'), hl.lastOkAt ? [' · last worked ', when(hl.lastOkAt)] : '');
  if (hl.lastOkAt) return h('div', { class: 'meta', 'data-health': 'ok' }, 'last worked ', when(hl.lastOkAt));
  return h('div', { class: 'meta', 'data-health': 'never' }, 'never used');
}

/** Providers the failover list would try right now, in order (mirrors Registry.usable). */
function usableProviders() {
  const t = Date.now();
  return S.providers.filter((p) => !['no-key', 'disabled'].includes(p.health.status) && !(p.health.holdUntil > t));
}

/** What a ready engine will actually use, so "ready" says something. */
function engineReadyDetail(e) {
  if (e.name === 'api') {
    const ps = usableProviders();
    if (!ps.length) return null;
    const short = (p) => p.name.replace(/\s*\(.*\)$/, '');
    const first = ps.slice(0, 3).map((p) => h('span', { class: 'eng-p' }, h('span', { 'aria-hidden': 'true' }, PROVIDER_ICONS[p.id] || '🔌'), ' ', short(p)));
    const chain = first.flatMap((x, i) => (i ? [h('span', { class: 'eng-arrow', 'aria-label': 'then' }, '→'), x] : [x]));
    return h('span', { class: 'eng-chain', title: 'Tries these in order and moves to the next when one is limited or failing' }, 'tries ', ...chain, ps.length > 3 ? h('span', { class: 'muted' }, `+${ps.length - 3} more`) : null);
  }
  if (e.name === 'lmlink') {
    const b = S.providers.find((p) => p.id === 'lmlink');
    return b ? h('span', null, 'runs ', h('span', { class: 'mono' }, b.model), ' on the linked 4090, no limits') : null;
  }
  if (e.name === 'bionic') {
    const b = S.providers.find((p) => p.id === 'bionic');
    return b ? h('span', null, 'runs ', h('span', { class: 'mono' }, b.model || b.models?.[0] || 'the local model'), ', no limits') : null;
  }
  return null;
}

function engineHead(e) {
  const info = engineInfo(e.name);
  // Server reasons name the engine by id ("claude is at its limit"): use its label, but leave `command` names alone.
  const id = new RegExp(`(?<![\\w\`])${e.name.replace(/[.*+?^$|()[\]{}\\]/g, '\\$&')}(?![\\w\`])`, 'g');
  const reason = e.reason && cap(e.reason.replace(id, info.name));
  const detail = e.ready ? engineReadyDetail(e) : null;
  // Ready but named by no engine order: it works, yet no task will ever be given to it. Older runners send no inOrder.
  const off = e.ready && e.inOrder === false;
  return h('div', { class: 'row eng grow', style: 'border:0;padding:0;background:none;font-weight:400' },
    h('span', { class: `dot ${off ? '' : e.ready ? 'ok' : 'error'}`, title: off ? 'Ready, but not used' : e.ready ? 'Ready' : 'Not available' }),
    h('span', { class: 'eng-ico', 'aria-hidden': 'true' }, info.icon),
    h('div', { class: 'grow' },
      h('div', { class: 'eng-h' }, h('b', null, info.name), h('span', { class: 'muted sm' }, info.what), h('span', { class: 'label mono eng-id', title: 'Engine id, as used in config and when retrying on another engine' }, e.name)),
      reason
        ? h('div', { class: 'meta' }, h('span', null, reason, e.holdUntil ? [' · back ', when(e.holdUntil, 'in')] : null))
        : off
        ? h('div', { class: 'meta' }, h('span', { style: 'font-weight:600' }, 'Ready, but not used'), ' · add ', h('span', { class: 'mono' }, `"${e.name}"`), ' to engines.order in config.json to give it tasks')
        : h('div', { class: 'meta' }, h('span', { class: e.ready ? 's-ok' : 's-failed', style: 'font-weight:600' }, e.ready ? 'Ready' : 'Not available', detail ? [' · ', detail] : null)),
    ),
    e.fails ? h('span', { class: 'label' }, `${e.fails} recent failure${e.fails === 1 ? '' : 's'}`) : null,
    installBtn(e),
  );
}

/** Asks the computer to install an engine's CLI for the current user (no admin rights). Progress arrives through the state push. */
async function installEngine(name) {
  openKeys.add(`eng:${name}`); // open the row so the progress is visible
  try {
    await api('/api/engines/install', { engine: name });
  } catch (e) {
    toast(e.message, true);
  }
}

/** "Install now" for an engine whose CLI is missing. Sits in the row's header, so it must not toggle the row. */
function installBtn(e) {
  const job = S.installs?.[e.name];
  const running = job?.state === 'running';
  if (S.hosted || !(e.installable || running)) return null;
  const b = h('button', { class: 'btn sm primary', type: 'button', disabled: running || null, title: 'Installs it into your own user folders and adds it to PATH. No admin rights needed.' },
    running ? [ico('running', 'spin', 14), 'Installing…'] : job?.state === 'failed' ? 'Try again' : 'Install now');
  b.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    installEngine(e.name);
  });
  return b;
}

/** What the install is doing or did, inside the engine row. */
function installPanel(e) {
  const job = S.installs?.[e.name];
  if (!job) return e.installable && !S.hosted ? h('div', { class: 'meta' }, 'Not installed. “Install now” puts it in your own user folders, so it needs no admin rights.') : null;
  const cls = job.state === 'failed' ? 's-failed' : job.state === 'done' ? 's-ok' : 's-active';
  return h('div', { class: 'perr', 'data-install': job.state },
    h('div', { class: 'meta', style: 'display:block' },
      h('b', { class: cls }, job.state === 'running' ? `Installing ${job.label}` : job.state === 'done' ? `${job.label} installed` : `${job.label} did not install`),
      job.state === 'running' ? [' · ', when(job.startedAt, 'elapsed')] : null),
    h('div', { class: 'meta', style: 'display:block' }, job.message),
    job.log ? h('details', { class: 'raw' }, h('summary', { class: 'muted sm' }, 'Show output'), h('pre', { class: 'log mono' }, job.log), copyBtn(() => job.log)) : null);
}

const ENGINE_ABOUT = {
  claude: 'Claude Code CLI (the `claude` command) runs in the task worktree.',
  codex: 'OpenAI Codex CLI (the `codex` command) runs in the task worktree.',
  antigravity: 'Google Antigravity CLI (the `agy` command) runs in the task worktree, headless, with every permission approved inside its terminal sandbox. Run `agy` once in a terminal to sign in.',
  bionic: 'Built-in coding agent driven by the local model server on this computer.',
  api: 'Built-in coding agent driven by the hosted model providers below, with failover.',
};
// One engine as a collapsible row: status in the header, recent attempts and stats inside.
function engineRow(e) {
  const key = `eng:${e.name}`;
  const runs = S.tasks.flatMap((t) => t.attempts.filter((a) => a.engine === e.name).map((a) => ({ t, a }))).sort((x, y) => y.a.startedAt - x.a.startedAt);
  const week = runs.filter((x) => x.a.startedAt > Date.now() - 7 * 86400000);
  const ok = week.filter((x) => x.a.outcome === 'delivered').length;
  const bad = week.filter((x) => x.a.outcome && !['delivered', 'no-change', 'cancelled', 'interrupted'].includes(x.a.outcome)).length;
  const live = runs.filter((x) => !x.a.outcome).length;
  const repos = (S.repos || []).filter((r) => r.engines?.includes?.(e.name)).map((r) => r.name);
  const d = h('details', { class: 'box prow', 'data-k': key, 'data-engine': e.name, open: openKeys.has(key) },
    h('summary', { class: 'box-h prow-h', style: 'flex-wrap:nowrap' }, ico('chev', 'chev'), engineHead(e),
      live ? h('span', { class: 'label' }, `${live} running`) : null,
      week.length ? h('span', { class: 'muted sm', style: 'font-weight:400;white-space:nowrap' }, `${ok}/${week.length} delivered this week`) : null),
    h('div', { class: 'prow-b' },
      h('div', { class: 'meta' }, ENGINE_ABOUT[e.name] || 'Plugin engine.'),
      installPanel(e),
      e.holdUntil ? h('div', { class: 'meta' }, 'Back ', when(e.holdUntil)) : null,
      e.quota?.state === 'low' ? h('div', { class: 'meta s-active' }, 'Close to its limit: ', e.quota.reason, '. Other engines go first while one has room.') : null,
      h('div', { class: 'meta' }, `${runs.length} attempt${runs.length === 1 ? '' : 's'} on record · ${week.length} this week (${ok} delivered, ${bad} failed)`, runs[0] ? [' · last used ', when(runs[0].a.startedAt)] : ''),
      repos.length ? h('div', { class: 'meta' }, 'Preferred by: ', repos.join(', ')) : null,
      runs.length ? h('div', { style: 'margin-top:6px' }, runs.slice(0, 6).map(({ t, a }) => h('div', { class: 'row click', style: 'padding:4px 0;border:0', onclick: () => openTask(t.id) },
        h('span', { class: a.outcome === 'delivered' ? 's-delivered' : a.outcome ? 's-blocked' : 's-running' }, ico(a.outcome === 'delivered' ? 'delivered' : a.outcome ? 'blocked' : 'running', a.outcome ? '' : 'spin', 14)),
        h('div', { class: 'grow' }, repoTag(t.repo), ' ', t.title, h('div', { class: 'meta' }, `attempt ${a.n} · ${a.outcome || 'running'}`, a.reason ? ' · ' + a.reason : '')),
        h('span', { class: 'muted sm' }, when(a.startedAt))))) : h('div', { class: 'meta' }, 'Not used yet.'),
    ));
  d.addEventListener('toggle', () => (d.open ? openKeys.add(key) : openKeys.delete(key)));
  return d;
}

// Provider errors arrive as "HTTP 402 CODE: message". Turn them into a headline, the message, a link, and the raw body on click.
const ERR_HEAD = { quota: 'Out of credit or quota', auth: 'Key rejected', rate_limit: 'Rate limited', network: "Can't reach the server", timeout: 'No answer in time', server: 'Server error', bad_request: 'Request rejected', unknown: 'Failed' };
function prettyError(err, holdUntil) {
  let msg = err.message || '';
  let code = '';
  const m = /^HTTP (\d+)(?: ([A-Za-z0-9_.-]+))?: ([\s\S]*)$/.exec(msg);
  if (m) {
    code = m[2] || '';
    msg = m[3];
    // Older messages carried the raw (often cut-off) JSON body: pull the message out of it.
    if (/^\s*[[{]/.test(msg)) {
      code ||= /"code"\s*:\s*"([^"]+)"/.exec(msg)?.[1] || '';
      msg = /"message"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(msg)?.[1] || msg;
    }
  }
  // The untruncated body, when the server kept it, has the full message.
  try { const j = JSON.parse(err.raw || ''); const e = (Array.isArray(j) ? j[0] : j)?.error ?? j; if (typeof e?.message === 'string') { msg = e.message; code ||= e.code == null ? '' : String(e.code); } } catch {}
  const link = err.link || /https?:\/\/[^\s"'<>)]+/.exec(err.raw || err.message || '')?.[0];
  const nice = code ? String(code).toLowerCase().replace(/_/g, ' ') : '';
  const raw = err.raw || err.message;
  return h('div', { class: 'perr' },
    h('div', null, h('b', { class: 's-failed' }, ERR_HEAD[err.kind] || err.kind), nice ? h('span', { class: 'muted' }, ` (${nice})`) : null, holdUntil && holdUntil > Date.now() ? h('span', { class: 'muted sm', title: new Date(holdUntil).toLocaleString() }, ` · paused until ${new Date(holdUntil).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`) : null),
    msg ? h('div', { class: 'meta', style: 'display:block' }, msg) : null,
    link ? h('a', { class: 'btn sm', href: link, target: '_blank', rel: 'noopener noreferrer', style: 'margin-top:6px' }, /bill|plan|pay|credit/i.test(link) ? 'Open billing page' : 'Open link') : null,
    raw && raw !== msg ? h('details', { class: 'raw' }, h('summary', { class: 'muted sm' }, 'Show raw error'), h('pre', { class: 'log mono' }, raw), copyBtn(() => raw)) : null);
}

// Spending: how much of the provider's quota is left. Measured from its rate-limit headers when it sends them;
// otherwise the server's estimate (calls counted here against published limits), always labelled "~… (est.)".
function spendBar(p) {
  const q = p.health.quota;
  const w = q?.windows?.length ? [...q.windows].sort((a, b) => a.remaining / a.limit - b.remaining / b.limit)[0] : null;
  const est = !q?.exhausted && !w && p.health.status !== 'no-key' ? p.spendEstimate : null;
  const pct = q?.exhausted ? 0 : w ? Math.max(0, Math.min(100, Math.round((100 * w.remaining) / w.limit))) : est ? est.pct : null;
  const tip = q?.windows?.map((x) => `${x.remaining.toLocaleString()} of ${x.limit.toLocaleString()} ${x.label} left${x.resetAt ? ', resets ' + new Date(x.resetAt).toLocaleTimeString() : ''}`).join('\n') || est?.tip || '';
  const text = q?.exhausted ? 'none left (out of credit)' : w ? `${pct}% left · ${w.remaining.toLocaleString()} of ${w.limit.toLocaleString()} ${w.label}` : p.health.status === 'no-key' ? 'no key' : est ? est.text : 'not used yet';
  return h('div', { class: 'spend', title: tip || 'Read from the rate-limit headers of the last answer. Most free tiers report per-minute limits only.' },
    h('span', { class: 'muted sm', style: 'min-width:62px' }, 'Spending'),
    h('div', { class: `bar${pct == null ? ' unk' : ''}${est ? ' est' : ''}` }, h('i', { class: pct != null && pct < 15 ? 'low' : pct != null && pct < 40 ? 'mid' : '', style: `width:${pct ?? 0}%` })),
    h('span', { class: 'muted sm spend-t' }, text));
}

// ───────── AI accounts and spend caps ─────────
const ACCOUNT_ICONS = { claude: '✳️', codex: '🌀', openai: '🌀', cursor: '🖱️', antigravity: '🪐' };
const SOURCE_NOTE = {
  cli: 'Read from the token the CLI saved on this computer (never refreshed by autobots).',
  api: 'Added from this page (Add account). Its sign-in is kept in data/tokens.json and can be removed here.',
  scraped: 'Read from cursor.com with the cookie in CURSOR_COOKIE.',
  manual: 'Entered by hand in data/manual.json.',
};
// One usage window ("5-hour", "7-day"…) as a bar of what is used: green, amber from 75%, red from 90%.
function windowBar(w) {
  const used = w.usedPercent;
  const fresh = w.resetsAt && w.resetsAt <= Date.now();
  const cls = used == null ? '' : used >= 90 ? 'low' : used >= 75 ? 'mid' : '';
  return h('div', { class: 'spend', style: 'padding-left:0' },
    h('span', { class: 'muted sm', style: 'min-width:86px' }, w.label),
    h('div', { class: `bar${used == null ? ' unk' : ''}` }, h('i', { class: cls, style: `width:${used ?? 0}%` })),
    h('span', { class: 'muted sm spend-t' }, used == null ? 'not reported' : `${Math.round(used)}% used`, w.resetsAt ? [' · ', fresh ? 'reset since' : ['resets ', when(w.resetsAt, 'in')]] : null));
}
function accountCard(a) {
  const st = a.status === 'ok' ? (a.stale ? 'unchecked' : 'ok') : a.status === 'auth-required' ? 'no-key' : 'error';
  return h('div', { class: 'box', style: 'padding:10px 12px' },
    h('div', { class: 'row', style: 'border:0;padding:0 0 6px;gap:8px' },
      h('span', { class: `dot ${st}`, style: 'margin:0' }),
      h('span', { 'aria-hidden': 'true' }, ACCOUNT_ICONS[a.provider] || '🔑'),
      h('b', { class: 'grow' }, a.label),
      a.plan ? h('span', { class: 'label' }, a.plan) : null,
      h('span', { class: 'label', title: SOURCE_NOTE[a.source] || '' }, a.source),
      !S.hosted && a.source === 'api' && /^(claude|codex|cursor):\d+$/.test(a.id)
        ? h('button', { class: 'btn sm icon', type: 'button', title: `Remove ${a.label} from this list`, 'aria-label': `Remove ${a.label}`, onclick: () => removeAccount(a) }, ico('close')) : null),
    a.error ? h('div', { class: 'meta s-failed' }, a.error) : null,
    a.stale ? h('div', { class: 'meta' }, 'Out of date: a window has reset since this was entered.') : null,
    a.windows.length ? a.windows.map(windowBar) : h('div', { class: 'meta' }, 'No usage numbers yet.'),
    h('div', { class: 'meta' }, a.fetchedAt ? ['Updated ', when(a.fetchedAt)] : 'Not read yet', a.spendUsd != null ? ` · $${a.spendUsd.toFixed(2)} spent this month` : ''));
}
function accountsSection() {
  const accts = S.accounts || [];
  const wrap = h('div', null,
    h('h2', null, 'AI accounts', h('span', { class: 'muted sm' }, 'subscription usage; an engine pauses when its account is at 100%'),
      S.hosted ? null : h('span', { style: 'margin-left:auto;display:flex;gap:6px' },
        h('button', { class: 'btn sm', type: 'button', onclick: () => addAccount() }, 'Add account'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => api('/api/accounts/refresh', {}).then(() => toast('Usage refreshed')).catch((e) => toast(e.message, true)) }, 'Refresh'))));
  wrap.append(accts.length
    ? h('div', { class: 'grid2' }, accts.map(accountCard))
    : h('div', { class: 'box meta', style: 'padding:12px;display:block' },
      'No accounts found. Autobots reads the token the claude and codex CLIs save after you sign in to them. Use ', h('b', null, 'Add account'), ' to watch more: Claude, ChatGPT or Cursor logins. Antigravity and other accounts without a usage API go in ', h('code', null, 'data/manual.json'), '.'));
  wrap.append(spendSection());
  return wrap;
}
async function removeAccount(a) {
  if (!(await askDialog({ title: `Stop tracking ${a.label}?`, icon: 'trash', tone: 'danger', confirmLabel: 'Remove', message: 'Its saved sign-in is deleted from data/tokens.json. You can add it again later.', note: 'This does not sign you out anywhere else.' }))) return;
  try {
    await api('/api/accounts/remove', { id: a.id });
    toast(`${a.label} removed`);
  } catch (e) {
    toast(e.message, true);
  }
}
// One dialog for every provider: Claude and ChatGPT sign in through the browser, Cursor takes the cookie of a signed-in session.
const ADD_KINDS = {
  claude: { name: 'Claude', note: 'Your Claude subscription (Pro, Max, Team). Sign in as the account you want to add.' },
  codex: { name: 'ChatGPT (Codex)', note: 'Your ChatGPT subscription (Plus, Pro, Team), the one Codex uses.' },
  cursor: { name: 'Cursor', note: 'Cursor has no sign-in button for this: paste the Cookie header of a signed-in cursor.com request.' },
};
function addAccount(kind = 'claude') {
  let d = $('#acctdlg');
  if (!d) document.body.append((d = h('dialog', { id: 'acctdlg', 'aria-label': 'Add an AI account' })));
  const draw = (k, waiting) => {
    const info = ADD_KINDS[k];
    const err = h('div', { class: 'meta s-failed', role: 'alert' });
    const busy = (b, on, text) => { b.disabled = on; relabel(b, text); };
    const kinds = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' }, Object.entries(ADD_KINDS).map(([id, x]) =>
      h('button', { type: 'button', class: `btn sm${id === k ? ' primary' : ''}`, 'aria-pressed': String(id === k), onclick: () => draw(id) }, x.name)));
    const close = h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, waiting ? 'Close' : 'Cancel');
    let body;
    if (waiting) {
      const url = waiting;
      body = [
        h('div', { class: 'meta' }, 'The sign-in page was opened in your browser. Finish signing in there and this account appears here within a few seconds. You can close this box.'),
        h('div', { class: 'meta' }, 'Wrong account, or it signed straight into the one you already have? Copy the link and open it in a private window, or a browser profile where the account you want is signed in.'),
        h('div', { style: 'display:flex;gap:8px' }, h('input', { readonly: true, value: url, style: 'flex:1;min-width:0', 'aria-label': 'Sign-in link', onfocus: (e) => e.target.select() }), copyBtn(() => url)),
        h('div', { style: 'display:flex;justify-content:flex-end' }, close),
      ];
    } else if (k === 'cursor') {
      const cookie = h('textarea', { 'data-nodraft': '', rows: '4', placeholder: 'WorkosCursorSessionToken=…; …', style: 'font-family:monospace;font-size:12px' });
      const go = h('button', { class: 'btn primary', type: 'submit' }, 'Add Cursor account');
      body = [
        h('div', { class: 'meta' }, 'In a browser signed in to the Cursor account: open cursor.com/dashboard, press F12, Network, reload, click a request to cursor.com, and copy the "Cookie" request header. Autobots checks it before saving, and stores it only in data/tokens.json on this computer.'),
        h('label', null, 'Cookie header', cookie), err,
        h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' }, close, go),
      ];
      d.onsubmit = async (e) => {
        e.preventDefault();
        err.textContent = '';
        busy(go, true, 'Checking…');
        try {
          const r = await api('/api/accounts/cursor', { cookie: cookie.value });
          toast(`Added ${r.label}`);
          d.close();
        } catch (x) {
          err.textContent = x.message;
          busy(go, false, 'Add Cursor account');
        }
      };
    } else {
      const go = h('button', { class: 'btn primary', type: 'submit' }, 'Sign in…');
      body = [
        h('div', { class: 'meta' }, `A browser page opens on this computer. Sign in there; ${info.name} then shares only its usage numbers, and autobots keeps a refresh token in data/tokens.json. Add one account at a time.`),
        err,
        h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' }, close, go),
      ];
      d.onsubmit = async (e) => {
        e.preventDefault();
        err.textContent = '';
        busy(go, true, 'Opening…');
        try {
          const r = await api('/api/accounts/signin', { provider: k });
          draw(k, r.url);
        } catch (x) {
          err.textContent = x.message;
          busy(go, false, 'Sign in…');
        }
      };
    }
    d.replaceChildren(h('form', { method: 'dialog' },
      h('b', { style: 'font-size:16px' }, 'Add an AI account'),
      waiting ? null : [kinds, h('div', { class: 'meta' }, info.note)],
      body));
  };
  draw(kind);
  if (!d.open) d.showModal();
}
function spendSection() {
  const sp = S.spend;
  if (!sp) return null;
  const month = new Date(sp.periodStart).toLocaleDateString([], { month: 'long', timeZone: 'UTC' });
  const box = h('div', { class: 'box', style: 'padding:10px 12px;margin-top:8px' },
    h('div', { class: 'row', style: 'border:0;padding:0 0 6px' }, h('b', { class: 'grow' }, `Monthly spend caps · ${month}`),
      S.hosted ? null : h('button', { class: 'btn sm', onclick: editCaps }, sp.budgets.length ? 'Edit caps' : 'Set a cap')),
    sp.budgets.length
      ? sp.budgets.map((b) => h('div', { class: 'spend', style: 'padding-left:0', title: b.note || '' },
        h('span', { class: 'muted sm', style: 'min-width:86px' }, b.key === 'total' ? 'All' : cap(b.key)),
        h('div', { class: `bar${b.percent == null ? ' unk' : ''}` }, h('i', { class: b.state === 'over' ? 'low' : b.state === 'warn' ? 'mid' : '', style: `width:${Math.min(100, b.percent ?? 0)}%` })),
        h('span', { class: `sm spend-t ${b.state === 'over' ? 's-failed' : 'muted'}` },
          b.spentUsd == null ? `cap $${b.limitUsd} · spend unknown` : `$${b.spentUsd.toFixed(2)} of $${b.limitUsd}`, b.state === 'over' ? ' · reached: engines paused until next month' : b.state === 'warn' ? ' · close to the cap' : '', b.note ? ` · ${b.note}` : '')))
      : h('div', { class: 'meta' }, 'No cap set. A cap pauses the Claude, Codex or Antigravity engine once that month\'s spend reaches it. Spend comes from spendUsd in data/manual.json.'));
  return box;
}
function editCaps() {
  let d = $('#capsdlg');
  if (!d) document.body.append((d = h('dialog', { id: 'capsdlg', 'aria-label': 'Monthly spend caps' })));
  const cur = S.spend.limits;
  const keys = [...new Set(['total', 'claude', 'codex', 'antigravity', ...Object.keys(cur.monthlyUsd)])];
  const inputs = keys.map((k) => [k, h('input', { type: 'number', min: '0', step: '1', value: cur.monthlyUsd[k] ?? '', placeholder: 'no cap', style: 'width:110px' })]);
  const warn = h('input', { type: 'number', min: '1', max: '100', value: cur.warnPercent, style: 'width:110px' });
  const save = async (e) => {
    e.preventDefault();
    const monthlyUsd = {};
    for (const [k, i] of inputs) if (i.value !== '') monthlyUsd[k] = Number(i.value);
    try {
      await api('/api/limits', { monthlyUsd, warnPercent: Number(warn.value) });
      d.close();
      toast('Spend caps saved');
    } catch (x) {
      toast(x.message, true);
    }
  };
  d.replaceChildren(h('form', { onsubmit: save },
    h('b', { style: 'font-size:16px' }, 'Monthly spend caps (USD)'),
    h('div', { class: 'meta' }, 'Leave a box empty for no cap. When a cap is reached, the engines that use it pause until the month ends.'),
    inputs.map(([k, i]) => h('label', null, k === 'total' ? 'All providers together' : cap(k), i)),
    h('label', null, 'Warn at (% of a cap)', warn),
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' }, h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Save'))));
  d.showModal();
}

function providersView() {
  const frag = h('div', null);
  for (const e of S.pluginErrors) frag.append(h('div', { class: 'bn', style: 'border-radius:6px;margin-bottom:8px' }, `Plugin ${e.file} failed to load: ${e.message}`));
  frag.append(providersOverview());
  frag.append(improvementSection());
  frag.append(accountsSection());
  frag.append(h('h2', null, 'Engines', h('span', { class: 'muted sm' }, 'who can do the work')));
  frag.append(h('div', { class: 'stack' }, S.engines.map(engineRow)));
  const PSTATE = { ok: 'Working', error: 'Failing', 'no-key': 'No key', disabled: 'Disabled' };
  const stateOf = (hl) => PSTATE[hl.status] || 'Not checked yet';
  frag.append(h('h2', null, 'Model providers', h('span', { class: 'muted sm' }, 'measured, not assumed')));
  frag.append(
    h('div', { class: 'stack' }, S.providers.map((p) => {
      const hl = p.health;
      const key = `prov:${p.id}`;
      // Clicks on controls inside the summary must not toggle the row.
      const noToggle = (el) => h('span', { onclick: (e) => { e.stopPropagation(); if (e.target !== e.currentTarget) e.preventDefault(); } }, el);
      const failing = hl.lastError && hl.status === 'error';
      const d = h('details', { class: 'box prow', 'data-k': key, 'data-provider': p.id, 'data-pname': p.name, 'data-signup': p.signup || null, open: openKeys.has(key) },
        h('summary', { class: 'box-h prow-h' },
          ico('chev', 'chev'),
          h('span', { class: `dot ${hl.status}`, style: 'margin:0' }),
          h('span', { 'aria-hidden': 'true' }, PROVIDER_ICONS[p.id] || '🔌'),
          h('b', { class: 'prow-name' }, p.name),
          p.source === 'plugin' ? h('span', { class: 'label' }, 'plugin') : null,
          h('span', { class: `prow-state${failing ? ' s-failed' : ''}`, title: failing ? hl.lastError.message : null }, failing ? ERR_HEAD[hl.lastError.kind] || stateOf(hl) : stateOf(hl)),
          h('span', { class: 'muted sm prow-model mono', title: 'Model in use' }, p.model || p.models?.[0] || ''),
          h('span', { class: 'grow' }),
          hl.latencyMs ? h('span', { class: 'muted sm mono' }, `${hl.latencyMs} ms`) : null,
          hl.checkedAt ? h('span', { class: 'muted sm' }, 'checked ', when(hl.checkedAt)) : null,
          noToggle(jobButton({ key: `probe:${p.id}`, label: 'Test now', cls: 'btn sm test-now', disabled: hl.status === 'no-key' || hl.status === 'disabled', expectMs: probeExpectMs(hl), run: () => testProvider(p) })),
          spendBar(p),
        ),
        h('div', { class: 'prow-b' },
          modelPicker(p),
          providerBadge(hl),
          hl.lastError ? prettyError(hl.lastError, hl.holdUntil) : null,
          p.missing.length ? h('div', { class: 'meta' }, `needs ${p.missing.join(', ')} in data/keys.json or env`) : null,
          p.missing.length && p.signup ? h('div', { style: 'margin-top:6px' }, h('a', { class: 'btn sm', href: p.signup, target: '_blank', rel: 'noopener noreferrer' }, ico('key'), ' Open API key page')) : null,
          p.limits ? h('div', { class: 'meta' }, p.limits) : null,
          hl.calls ? h('div', { class: 'meta' }, explainable(`pcalls:${p.id}`, `${hl.calls.toLocaleString()} calls since start`, `Calls this provider has handled since autobots started (not saved across restarts). ${hl.failures.toLocaleString()} of them failed, which is ${Math.round((100 * hl.failures) / hl.calls)}%.`)) : null,
          providerStatsView(p.stats, p.id),
        ),
      );
      d.addEventListener('toggle', () => (d.open ? openKeys.add(key) : openKeys.delete(key)));
      return d;
    })),
  );
  return frag;
}

// ───────── providers overview and "make them better" ─────────
// Built from S.providerHistory (a per-day roll-up kept for months, so it outlives the 500-call log), the live provider health, engines and accounts.
const POV = { metric: 'calls' };
const POV_METRICS = {
  calls: ['Calls', (r) => r.calls, (v) => v.toLocaleString()],
  tokens: ['Tokens', (r) => r.tokens, (v) => compact(v)],
  failed: ['Failures', (r) => r.errors + r.timeouts, (v) => v.toLocaleString()],
};
const pctOf = (v) => (v == null ? '–' : `${Math.round(v * 100)}%`);

/** The six busiest providers get a colour each (fixed order, same in every chart); the rest fold into one grey "others" series. */
function povModel() {
  const hist = S.providerHistory;
  if (!hist || !hist.providers.length) return null;
  const nameOf = (id) => S.providers.find((p) => p.id === id)?.name || id;
  const ranked = [...hist.providers].sort((a, b) => b.calls - a.calls || a.id.localeCompare(b.id));
  const series = ranked.slice(0, 6).map((r, i) => ({ ...r, name: nameOf(r.id), color: `var(--s${i + 1})` }));
  const rest = ranked.slice(6);
  if (rest.length) {
    const sum = (f) => rest.reduce((s, r) => s + f(r), 0);
    series.push({
      id: '_other', name: `${rest.length} other${rest.length === 1 ? '' : 's'}`, color: 'var(--s-other)',
      calls: sum((r) => r.calls), ok: sum((r) => r.ok), errors: sum((r) => r.errors), timeouts: sum((r) => r.timeouts), tokens: sum((r) => r.tokens),
      rate: null, score: 0, avgMs: null,
      perDay: { n: hist.days.map((_, i) => sum((r) => r.perDay.n[i])), ok: hist.days.map((_, i) => sum((r) => r.perDay.ok[i])), tokens: hist.days.map((_, i) => sum((r) => r.perDay.tokens[i])), rate7: hist.days.map(() => null) },
    });
  }
  const colorOf = new Map(series.map((s) => [s.id, s.color]));
  const calls = ranked.reduce((s, r) => s + r.calls, 0);
  const ok = ranked.reduce((s, r) => s + r.ok, 0);
  const okLat = ranked.reduce((s, r) => s + (r.avgMs == null ? 0 : r.avgMs * r.ok), 0);
  const okLatN = ranked.reduce((s, r) => s + (r.avgMs == null ? 0 : r.ok), 0);
  return {
    days: hist.days, starts: hist.starts || hist.days.map((d) => Date.parse(d + 'T00:00:00Z')), stepMs: hist.stepMs || 86400000, series, ranked, nameOf,
    colorOf: (id) => colorOf.get(id) || 'var(--s-other)',
    total: { calls, ok, rate: calls ? ok / calls : null, avgMs: okLatN ? Math.round(okLat / okLatN) : null, tokens: ranked.reduce((s, r) => s + r.tokens, 0) },
  };
}

/** How long a chart column is: "day", "hour", "5 minutes"... The charts zoom in while there is little history. */
const stepName = (ms) => {
  const [n, unit] = ms >= 86400000 ? [ms / 86400000, 'day'] : ms >= 3600000 ? [ms / 3600000, 'hour'] : ms >= 60000 ? [ms / 60000, 'minute'] : [ms / 1000, 'second'];
  return n === 1 ? unit : `${n} ${unit}s`;
};
/** Label for column i: a UTC date for day columns, otherwise local time, with the date once the span passes midnight. */
const povLabel = (m, i, full) => {
  if (m.stepMs >= 86400000) return dayLabel(m.days[i]);
  const d = new Date(m.starts[i]);
  const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...(m.stepMs < 60000 ? { second: '2-digit' } : {}), hour12: false });
  const multiDay = new Date(m.starts[0]).toDateString() !== new Date(m.starts[m.starts.length - 1]).toDateString();
  return multiDay || full ? `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}` : time;
};
/** "7 days", "35 seconds", "3.5 hours": the span the reliability line trails over (7 columns). */
const povTrail = (m) => stepName(m.stepMs * 7);

const POV_W = 520, POV_H = 210, POV_L = 40, POV_R = 12, POV_T = 10, POV_B = 22;
function povAxes(m, ticks, fmt) {
  const days = m.days;
  const iw = POV_W - POV_L - POV_R, ih = POV_H - POV_T - POV_B;
  return [
    ticks.map(([v, f]) => [sv('line', { x1: POV_L, x2: POV_L + iw, y1: POV_T + ih * (1 - f), y2: POV_T + ih * (1 - f), class: 'ch-grid' }), sv('text', { x: POV_L - 6, y: POV_T + ih * (1 - f) + 4, 'text-anchor': 'end', class: 'ch-ax' }, fmt(v))]),
    [0, Math.floor((days.length - 1) / 2), days.length - 1].map((i) => sv('text', { x: POV_L + (iw * (i + 0.5)) / days.length, y: POV_H - 6, 'text-anchor': i === 0 ? 'start' : i === days.length - 1 ? 'end' : 'middle', class: 'ch-ax' }, povLabel(m, i))),
  ];
}
const povLegend = (series) => h('div', { class: 'ch-legend' }, series.map((s) => h('span', { class: 'pov-lg', 'data-s': s.id, tabindex: '0', role: 'button', 'aria-pressed': 'false' }, h('i', { style: `background:${s.color}` }), s.name)));

/**
 * Linked hover. Anything that carries data-s="<provider id>" (legend chip, line, bar segment, ring arc, key row, table row)
 * lights that provider up everywhere on the Overview and dims the rest. A click pins it, so touch screens and keyboards work too.
 * Charts that cannot carry data-s per mark (the line chart picks the nearest line) set `_pick(event)` on a `.pov-z` zone instead.
 */
const POV_FOCUS = { pin: null };
const povNow = () => document.querySelector('.pov-root')?.dataset.focus || '';
function povFocus(id, root = document.querySelector('.pov-root')) {
  if (!root) return;
  const f = id || POV_FOCUS.pin || '';
  root.classList.toggle('pov-focus', !!f);
  root.dataset.focus = f;
  for (const el of root.querySelectorAll('[data-s]')) {
    el.classList.toggle('on', el.dataset.s === f);
    if (el.hasAttribute('tabindex')) el.setAttribute('aria-pressed', String(!!POV_FOCUS.pin && el.dataset.s === POV_FOCUS.pin));
  }
  for (const d of root.querySelectorAll('.pov-donut')) d._center?.(f);
}
/** One floating tip for every chart: a heading and rows of swatch, name, value, detail. The row of the focused provider is bold. */
function povTipBox(head, rows) {
  const f = povNow();
  return h('div', null,
    head ? h('div', { class: 'pt-h' }, head) : null,
    rows.map((r) => h('div', { class: `pt-r${r.id && r.id === f ? ' on' : ''}` }, h('i', { style: `background:${r.color}` }), h('span', { class: 'nm' }, r.name), h('b', null, r.value), r.d ? h('span', { class: 'd' }, r.d) : null)));
}
const povShare = (v, total) => { const p = (100 * v) / total; return p > 0 && p < 1 ? '<1%' : `${Math.round(p)}%`; };
const POV_PTR = { x: null, y: null, move: null };
/** The dashboard redraws as new calls arrive, which swaps the chart under a resting pointer without any pointer event. Look again at what is under it. */
function povResync() {
  const { x, y, move } = POV_PTR;
  if (x == null || !move) return;
  const el = document.elementFromPoint(x, y);
  povFocus(el?.closest?.('.pov-root [data-s]')?.dataset.s);
  move({ target: el || document.body, clientX: x, clientY: y });
}
let povWired = false;
function povWire() {
  if (povWired) return;
  povWired = true;
  const dataS = (e) => e.target.closest?.('.pov-root [data-s]');
  const zone = (e) => e.target.closest?.('.pov-root .pov-z');
  const tip = h('div', { class: 'pov-tip', role: 'tooltip', hidden: true });
  document.body.append(tip);
  let lastZone = null, lastKey = '';
  const hideTip = () => { tip.hidden = true; lastZone = null; };
  const move = (e) => {
    POV_PTR.x = e.clientX; POV_PTR.y = e.clientY;
    const z = zone(e);
    if (z?._pick) { // the nearest mark decides what lights up
      const id = z._pick(e);
      if (id !== z._last) { z._last = id; povFocus(id); }
    }
    const body = z?._tip?.();
    if (!body) return hideTip();
    const key = `${povNow()}|${body.textContent}`;
    if (z !== lastZone || key !== lastKey) { tip.replaceChildren(body); lastZone = z; lastKey = key; }
    tip.hidden = false;
    const r = tip.getBoundingClientRect(), pad = 14;
    let x = e.clientX + pad, y = e.clientY + pad;
    if (x + r.width > innerWidth - 8) x = e.clientX - r.width - pad;
    if (y + r.height > innerHeight - 8) y = e.clientY - r.height - pad;
    tip.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
  };
  POV_PTR.move = move;
  document.addEventListener('pointermove', move);
  document.addEventListener('pointerdown', move);
  document.addEventListener('pointerover', (e) => { const el = dataS(e); if (el) povFocus(el.dataset.s); });
  document.addEventListener('pointerout', (e) => {
    const el = dataS(e);
    if (el && !el.contains(e.relatedTarget)) povFocus(null);
    const z = zone(e);
    if (z && !z.contains(e.relatedTarget)) { z._last = undefined; if (z._pick) povFocus(null); if (!e.relatedTarget?.closest?.('.pov-z')) hideTip(); }
  });
  document.addEventListener('click', (e) => {
    const el = dataS(e);
    if (!el || e.target.closest('a,button')) return;
    POV_FOCUS.pin = POV_FOCUS.pin === el.dataset.s ? null : el.dataset.s;
    povFocus(el.dataset.s);
  });
  document.addEventListener('focusin', (e) => { const el = dataS(e); if (el?.hasAttribute('tabindex')) povFocus(el.dataset.s); });
  document.addEventListener('focusout', (e) => { if (dataS(e)?.hasAttribute('tabindex')) povFocus(null); });
  document.addEventListener('keydown', (e) => {
    const el = dataS(e);
    if (el?.hasAttribute('tabindex') && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); el.click(); }
  });
  window.addEventListener('scroll', hideTip, true);
  document.documentElement.addEventListener('pointerleave', () => { POV_PTR.x = null; hideTip(); });
}

/** Success rate over time: one line per provider, each point covers that day and the 6 before it. */
function povLine(m) {
  const iw = POV_W - POV_L - POV_R, ih = POV_H - POV_T - POV_B;
  const x = (i) => POV_L + (iw * (i + 0.5)) / m.days.length;
  const y = (v) => POV_T + ih * (1 - v);
  const lines = m.series.filter((s) => s.id !== '_other' && s.perDay.rate7.some((v) => v != null));
  const path = (s) => {
    let d = '', pen = false;
    s.perDay.rate7.forEach((v, i) => {
      if (v == null) return (pen = false);
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  // A day with calls between two quiet days draws no line, so mark single points.
  const lone = (s) => s.perDay.rate7.map((v, i) => (v != null && s.perDay.rate7[i - 1] == null && s.perDay.rate7[i + 1] == null ? sv('circle', { cx: x(i), cy: y(v), r: 3.5, fill: s.color, class: 'pov-dot', 'data-s': s.id }) : null));
  const cw = iw / m.days.length;
  // One column per step: hovering it shows a guide line, a dot on every line, and a tip. The line nearest the pointer lights up everywhere.
  const col = (i) => {
    const here = lines.filter((s) => s.perDay.rate7[i] != null);
    const g = sv('g', { class: 'pov-col pov-z' },
      sv('rect', { x: x(i) - cw / 2, y: POV_T, width: cw, height: ih, class: 'ch-hit' }),
      sv('line', { x1: x(i), x2: x(i), y1: POV_T, y2: POV_T + ih, class: 'pov-x pov-guide' }),
      here.map((s) => sv('circle', { cx: x(i), cy: y(s.perDay.rate7[i]), r: 4, fill: s.color, class: 'pov-dot pov-x', 'data-s': s.id })));
    g._tip = () => povTipBox(povLabel(m, i, true), [...here].sort((a, b) => b.perDay.rate7[i] - a.perDay.rate7[i]).map((s) => ({ id: s.id, color: s.color, name: s.name, value: pctOf(s.perDay.rate7[i]), d: `${s.perDay.n[i]} call${s.perDay.n[i] === 1 ? '' : 's'}` })));
    g._pick = (e) => {
      const r = g.ownerSVGElement.getBoundingClientRect();
      const vy = ((e.clientY - r.top) / r.height) * POV_H;
      let best = null, near = 48;
      for (const s of here) { const d = Math.abs(y(s.perDay.rate7[i]) - vy); if (d < near) { near = d; best = s.id; } }
      return best;
    };
    return g;
  };
  return sv('svg', { viewBox: `0 0 ${POV_W} ${POV_H}`, class: 'chart', role: 'img', 'aria-label': `Share of calls that worked per provider, trailing ${povTrail(m)}` },
    povAxes(m, [[0, 0], [0.5, 0.5], [1, 1]], (v) => `${v * 100}%`),
    lines.map((s) => sv('path', { d: path(s), class: 'pov-line', stroke: s.color, 'data-s': s.id })),
    lines.map(lone),
    lines.map((s) => { const i = s.perDay.rate7.findLastIndex((v) => v != null); return sv('circle', { cx: x(i), cy: y(s.perDay.rate7[i]), r: 4, fill: s.color, class: 'pov-dot', 'data-s': s.id }); }),
    m.days.map((_, i) => col(i)));
}

/** Calls per day, stacked by provider. */
function povBars(m) {
  const iw = POV_W - POV_L - POV_R, ih = POV_H - POV_T - POV_B;
  const sums = m.days.map((_, i) => m.series.reduce((s, r) => s + r.perDay.n[i], 0));
  const max = Math.max(1, ...sums);
  const step = 10 ** Math.floor(Math.log10(max));
  const top = Math.ceil(max / step) * step;
  const bw = Math.max(2, iw / m.days.length - 4);
  const x = (i) => POV_L + (iw * (i + 0.5)) / m.days.length - bw / 2;
  const base = POV_T + ih;
  return sv('svg', { viewBox: `0 0 ${POV_W} ${POV_H}`, class: 'chart', role: 'img', 'aria-label': `Calls per ${stepName(m.stepMs)} by provider` },
    povAxes(m, [[0, 0], [top / 2, 0.5], [top, 1]], (v) => compact(v)),
    m.days.map((d, i) => {
      let y0 = base;
      const last = m.series.findLastIndex((s) => s.perDay.n[i] > 0);
      const segs = m.series.map((s, k) => {
        const n = s.perDay.n[i];
        if (!n) return null;
        const hh = (ih * n) / top;
        y0 -= hh;
        if (k !== last) return sv('rect', { x: x(i), y: y0, width: bw, height: hh, fill: s.color, class: 'pov-bar', 'data-s': s.id });
        const r = Math.min(3, bw / 2, hh);
        return sv('path', { class: 'pov-bar', fill: s.color, 'data-s': s.id, d: `M${x(i)},${y0 + hh}V${y0 + r}Q${x(i)},${y0} ${x(i) + r},${y0}H${x(i) + bw - r}Q${x(i) + bw},${y0} ${x(i) + bw},${y0 + r}V${y0 + hh}Z` });
      });
      // The hover column sits under the bars, so a bar segment lights its provider and the empty space above still shows the tip.
      const g = sv('g', { class: 'pov-col pov-z' }, sv('rect', { x: x(i) - 2, y: POV_T, width: bw + 4, height: ih, class: 'ch-hit' }), segs);
      g._tip = () => povTipBox(`${povLabel(m, i, true)} · ${sums[i].toLocaleString()} call${sums[i] === 1 ? '' : 's'}`, [...m.series].reverse().filter((s) => s.perDay.n[i]).map((s) => ({ id: s.id, color: s.color, name: s.name, value: s.perDay.n[i].toLocaleString(), d: povShare(s.perDay.n[i], sums[i]) })));
      return g;
    }));
}

/** Share of calls, tokens or failures by provider, as a ring (stroke-dash arcs, so one provider at 100% still draws). */
function povDonut(m) {
  const [label, get, fmt] = POV_METRICS[POV.metric];
  const rows = m.series.map((s) => ({ s, v: get(s) })).filter((r) => r.v > 0);
  const total = rows.reduce((t, r) => t + r.v, 0);
  const R = 52, SW = 22, C = 2 * Math.PI * R;
  let off = 0;
  const rings = rows.map(({ s, v }) => {
    const len = (C * v) / total;
    const gap = rows.length > 1 ? Math.min(2, len / 2) : 0;
    const c = sv('circle', { cx: 75, cy: 75, r: R, stroke: s.color, 'stroke-width': SW, fill: 'none', 'stroke-dasharray': `${Math.max(0, len - gap)} ${C}`, 'stroke-dashoffset': -off, class: 'pov-arc pov-z', 'data-s': s.id });
    c._tip = () => povTipBox(null, [{ id: s.id, color: s.color, name: s.name, value: povShare(v, total), d: `${fmt(v)} ${label.toLowerCase()}` }]);
    off += len;
    return c;
  });
  // The middle shows the total, or the share of whichever provider is lit up.
  const big = sv('text', { x: 75, y: 76, 'text-anchor': 'middle', class: 'pov-big' }, total ? fmt(total) : '–');
  const cap = sv('text', { x: 75, y: 92, 'text-anchor': 'middle', class: 'pov-cap' }, label.toLowerCase());
  const el = h('div', { class: 'pov-donut' },
    sv('svg', { viewBox: '0 0 150 150', role: 'img', 'aria-label': `Share of ${label.toLowerCase()} by provider` },
      sv('g', { class: 'pov-ring' }, rings), big, cap),
    h('div', { class: 'pov-key' }, rows.length ? rows.map(({ s, v }) => h('div', { class: 'pov-kr', 'data-s': s.id, tabindex: '0', role: 'button', 'aria-pressed': 'false', title: `${s.name}: ${fmt(v)} ${label.toLowerCase()}` }, h('span', { class: 'sw', style: `background:${s.color}` }), h('span', { class: 'nm' }, s.name), h('span', { class: 'v' }, povShare(v, total)))) : h('div', { class: 'muted' }, POV.metric === 'failed' ? 'Nothing has failed in this window.' : 'Nothing recorded.')));
  el._center = (id) => {
    const r = rows.find((x) => x.s.id === id);
    big.textContent = r ? povShare(r.v, total) : total ? fmt(total) : '–';
    cap.textContent = r ? `${fmt(r.v)} ${label.toLowerCase()}` : label.toLowerCase();
  };
  return el;
}

/** A leaderboard as a table. `cols` names the four columns: [who, value, detail] after the rank. */
function povBoard(title, sub, rows, empty, cols) {
  return h('div', { class: 'pov-card' },
    h('h3', null, title, h('span', { class: 'muted' }, sub)),
    rows.length
      ? h('table', { class: 'tbl board' },
        h('thead', null, h('tr', null, h('th', { class: 'rk' }, '#'), h('th', null, cols[0]), h('th', { class: 'val' }, cols[1]), h('th', { class: 'val' }, cols[2]))),
        h('tbody', null, rows.map((r, i) => h('tr', { title: r.tip || null, 'data-s': r.id || null },
          h('td', { class: 'rk' }, String(i + 1)),
          h('td', { class: 'nm' }, h('span', { class: 'sw', style: `background:${r.color || 'var(--s-other)'}` }), r.name),
          h('td', { class: 'val' }, r.value),
          h('td', { class: 'val muted' }, r.detail)))))
      : h('div', { class: 'meta' }, empty));
}

function providersOverview() {
  const m = povModel();
  const head = h('h2', null, 'Overview', h('span', { class: 'muted sm' }, 'last 30 days, every call the built-in agent sent to a provider'));
  if (!m) return h('div', null, head, h('div', { class: 'pov-card meta', style: 'display:block' }, 'No calls recorded yet. These charts fill in as the built-in agent uses the providers below.'));
  const t = m.total;
  const rateCls = t.rate == null ? '' : t.rate >= 0.8 ? 's-delivered' : t.rate >= 0.5 ? 's-active' : 's-failed';
  const real = m.ranked; // leaderboards rank real providers, not the grey "others" bucket
  const top = (list, n = 6) => list.slice(0, n);
  const timed = real.filter((r) => r.avgMs != null && r.ok >= 3).sort((a, b) => a.avgMs - b.avgMs);
  const engines = (S.charts?.engines || []).slice(0, 6);
  const toggle = h('div', { class: 'ch-tabs', role: 'tablist', 'aria-label': 'Share of' }, Object.entries(POV_METRICS).map(([k, [lab]]) => h('button', { type: 'button', class: 'chip', role: 'tab', 'aria-selected': String(POV.metric === k), onclick: () => { POV.metric = k; render(true); } }, lab)));
  povWire();
  if (POV_FOCUS.pin && !m.series.some((s) => s.id === POV_FOCUS.pin)) POV_FOCUS.pin = null;
  const root = h('div', { class: 'pov-root' }, head,
    h('div', { class: 'pov-kpis' },
      kpi('calls', t.calls.toLocaleString()),
      kpi('worked', pctOf(t.rate), rateCls),
      kpi('typical reply', t.avgMs == null ? '–' : niceMs(t.avgMs)),
      kpi('tokens', compact(t.tokens)),
      kpi('providers used', String(real.length))),
    h('div', { class: 'pov-grid' },
      h('div', { class: 'pov-card' }, h('h3', null, 'Reliability over time', h('span', { class: 'muted' }, `calls that worked, trailing ${povTrail(m)}`)), povLegend(m.series.filter((s) => s.id !== '_other')), povLine(m)),
      h('div', { class: 'pov-card' }, h('h3', null, `Calls per ${stepName(m.stepMs)}`, h('span', { class: 'muted' }, 'stacked by provider')), povLegend(m.series), povBars(m)),
      h('div', { class: 'pov-card' }, h('h3', null, 'Who does the work', h('span', { class: 'muted' }, 'share of the last 30 days')), toggle, povDonut(m))),
    h('div', { class: 'pov-boards' },
      povBoard('Most reliable', 'ranked by the low end of a 95% interval',
        top(real).map((r) => ({ id: r.id, name: m.nameOf(r.id), color: m.colorOf(r.id), value: pctOf(r.rate), detail: `${r.ok.toLocaleString()} of ${r.calls.toLocaleString()}`, tip: `Score ${pctOf(r.score)}` })), 'No calls yet.', ['Provider', 'Worked', 'Calls']),
      povBoard('Fastest', 'typical reply, 3+ working calls',
        top(timed).map((r) => ({ id: r.id, name: m.nameOf(r.id), color: m.colorOf(r.id), value: niceMs(r.avgMs), detail: r.ok.toLocaleString() })), 'Needs a provider with 3 working calls.', ['Provider', 'Typical reply', 'Working calls']),
      povBoard('Busiest', 'calls sent',
        top([...real].sort((a, b) => b.calls - a.calls)).map((r) => ({ id: r.id, name: m.nameOf(r.id), color: m.colorOf(r.id), value: r.calls.toLocaleString(), detail: compact(r.tokens) })), 'No calls yet.', ['Provider', 'Calls sent', 'Tokens']),
      povBoard('Engines', 'attempts delivered, same ranking as Stats',
        engines.map((e) => ({ name: cap(e.engine), color: null, value: pctOf(e.rate), detail: `${e.delivered} of ${e.runs}`, tip: `Score ${pctOf(e.score)}` })), 'No engine has finished an attempt yet.', ['Engine', 'Delivered', 'Attempts'])));
  povFocus(null, root); // a pinned provider stays lit across a redraw
  requestAnimationFrame(povResync); // and so does whatever the pointer is resting on
  return root;
}

const FIX_HINT = {
  auth: 'The key was rejected. Make a fresh one and paste it into data/keys.json.',
  quota: 'Out of credit or free quota. Top up, or wait for the reset.',
  rate_limit: 'Hit its rate limit. It retries by itself.',
  network: "Can't be reached. Check that the server is running and your connection is up.",
  timeout: 'Too slow to answer. Try a smaller or faster model in the picker below.',
  server: 'The provider is having trouble. Test again later.',
  bad_request: 'It rejected the request. Pick a different model in the picker below.',
  unknown: 'Failed for an unknown reason. Open it below to read the error.',
};

/** Jump to a provider or engine card below and open it. */
/** Pick another model for a provider right where you are, instead of scrolling to its row far down the page. */
function changeModel(p) {
  const picker = modelPicker(p);
  const sel = picker.querySelector('select');
  // Load the list of models now, so the choices are there when the box opens.
  setTimeout(() => sel?.dispatchEvent(new Event('focus')), 0);
  return askDialog({
    title: `Model for ${p.name}`, icon: 'edit', body: picker, confirmLabel: 'Done', cancelLabel: 'Close',
    message: `Now using ${p.model || 'its default model'}. A smaller or faster model usually fixes timeouts. The new model is used from the next call.`,
  });
}
function jumpTo(kind, id) {
  openKeys.add(`${kind === 'engine' ? 'eng' : 'prov'}:${id}`);
  const el = document.querySelector(`[data-${kind}="${CSS.escape(id)}"]`);
  if (el) { el.open = true; el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
}

/** Sort every provider, engine and account into: needs a fix, needs config, waiting, or working well. */
function improvement() {
  const t = Date.now();
  const hist = new Map((S.providerHistory?.providers || []).map((r) => [r.id, r]));
  const g = { fix: [], setup: [], wait: [], good: [] };
  const testBtn = (p) => (S.hosted ? null : jobButton({ key: `probe:${p.id}`, label: 'Test now', cls: 'btn sm', expectMs: probeExpectMs(p.health), run: () => testProvider(p) }));
  const keyBtn = (p) => (p.signup && !S.hosted ? h('a', { class: 'btn sm', href: p.signup, target: '_blank', rel: 'noopener noreferrer' }, ico('key'), ' Get a key') : null);
  for (const p of S.providers) {
    const hl = p.health, r = hist.get(p.id), icon = PROVIDER_ICONS[p.id] || '🔌';
    const row = { kind: 'provider', id: p.id, icon, name: p.name };
    const kind = hl.lastError?.kind;
    if (hl.status === 'no-key') g.setup.push({ ...row, why: `Add ${p.missing.join(', ')} in data/keys.json or the environment.${p.limits ? ` Free tier: ${p.limits}.` : ''}`, acts: [keyBtn(p)] });
    else if (hl.status === 'disabled') g.setup.push({ ...row, why: 'Turned off in the config file. Remove it from the disabled list to use it.', acts: [] });
    else if (hl.holdUntil > t) g.wait.push({ ...row, until: hl.holdUntil, why: `${ERR_HEAD[kind] || 'Paused'} · back ${fmtWhen(hl.holdUntil, 'in')}`, acts: [] });
    else if (hl.status === 'error') g.fix.push({ ...row, why: `${ERR_HEAD[kind] || 'Failing'}. ${FIX_HINT[kind] || FIX_HINT.unknown}`, acts: [testBtn(p)] });
    else if (hl.status === 'unchecked') g.setup.push({ ...row, why: 'Has a key but was never tested. A test tells you if it works.', acts: [testBtn(p)] });
    else if (r && r.calls >= 10 && r.rate < 0.8) {
      const seen = probeSeen.get(p.id);
      const tested = seen ? ` Tested ${fmtWhen(seen.at, 'ago')}: ${seen.text}.${seen.ok ? ' The percentage is past calls, so it only rises as new calls succeed. A faster model helps.' : ''}` : '';
      const pick = S.hosted ? null : h('button', { type: 'button', class: 'btn sm', title: 'Open this provider and pick another model', onclick: () => changeModel(p) }, 'Change model');
      g.fix.push({ ...row, why: `Reachable, but only ${pctOf(r.rate)} of its last ${r.calls.toLocaleString()} calls worked. ${r.errors > r.timeouts ? 'Mostly errors: check the model and key.' : 'Mostly timeouts: try a faster model.'}${tested}`, acts: [pick, testBtn(p)] });
    }
    else g.good.push({ ...row, score: r?.score ?? 0, why: r ? `${pctOf(r.rate)} of ${r.calls.toLocaleString()} calls worked${r.avgMs != null ? ` · ${niceMs(r.avgMs)} typical reply` : ''}${r.avgMs > 20000 ? '. Slow: a smaller model would be quicker' : ''}` : 'Working. No calls recorded yet.', acts: [] });
  }
  for (const e of S.engines) {
    if (e.ready) continue;
    const row = { kind: 'engine', id: e.name, icon: '⚙️', name: cap(e.name) };
    if (e.holdUntil) g.wait.push({ ...row, until: e.holdUntil, why: `${(e.reason || 'paused').replace(/^paused: /, '')} · back ${fmtWhen(e.holdUntil, 'in')}`, acts: [] });
    else g.setup.push({ ...row, why: e.reason || 'Not available on this computer.', acts: [] });
  }
  const pausedEngines = new Set(g.wait.filter((x) => x.kind === 'engine').map((x) => x.id));
  for (const a of S.accounts || []) {
    if (pausedEngines.has(a.provider)) continue; // the engine's own line already says it is paused and when it is back
    const row = { kind: null, icon: ACCOUNT_ICONS[a.provider] || '🔑', name: a.label };
    if (a.status === 'auth-required') { g.setup.push({ ...row, why: `Not signed in. Run node src/cli.ts signin ${a.provider}.`, acts: [] }); continue; }
    if (a.status !== 'ok') { g.fix.push({ ...row, why: a.error || 'Usage could not be read.', acts: [] }); continue; }
    const w = (a.windows || []).filter((x) => x.usedPercent != null && !(x.resetsAt && x.resetsAt <= t)).sort((x, y) => y.usedPercent - x.usedPercent)[0];
    if (w && w.usedPercent >= 90) g.wait.push({ ...row, until: w.resetsAt || Infinity, why: `${w.label} at ${Math.round(w.usedPercent)}%${w.resetsAt ? ` · resets ${fmtWhen(w.resetsAt, 'in')}` : ''}`, acts: [] });
  }
  g.wait.sort((a, b) => a.until - b.until);
  g.good.sort((a, b) => b.score - a.score);
  return g;
}

function improvementSection() {
  const g = improvement();
  const card = (cls, icon, title, how, empty, items) => h('div', { class: `pov-card imp-card ${cls}` },
    h('div', { class: 'imp-h' }, ico(icon), h('b', null, title), h('span', { class: 'n label' }, String(items.length))),
    h('div', { class: 'imp-how' }, how),
    items.length
      ? h('div', { class: 'imp-list' }, items.map((i) => h('div', { class: 'imp-row' },
        h('span', { 'aria-hidden': 'true' }, i.icon),
        h('div', { class: 'who' }, i.kind ? h('a', { href: '#providers', onclick: (e) => { e.preventDefault(); jumpTo(i.kind, i.id); } }, i.name) : h('b', null, i.name), h('span', { class: 'why' }, i.why)),
        h('div', { class: 'acts' }, i.acts.filter(Boolean)))))
      : h('div', { class: 'imp-empty' }, empty));
  const line = [`${g.good.length} working well`, g.fix.length && `${g.fix.length} to fix`, g.setup.length && `${g.setup.length} to set up`, g.wait.length && `${g.wait.length} waiting`].filter(Boolean).join(' · ');
  return h('div', null,
    h('h2', null, 'Make them better', h('span', { class: 'muted sm' }, line)),
    h('div', { class: 'imp-grid' },
      card('fix', 'error', 'Fix these', 'Tried and failed. Do what each line says, then Test now.', 'Nothing is failing.', g.fix),
      card('setup', 'key', 'Needs config', 'Each one you add is more capacity when another is busy.', 'Everything is set up.', g.setup),
      card('wait', 'active', 'Waiting', 'Nothing to do. They come back by themselves.', 'Nothing is paused or rate limited.', g.wait),
      card('good', 'done', 'Working well', 'Healthy. Those at the top are the most dependable.', 'Nothing is confirmed working yet. Test a provider.', g.good)));
}

// ───────── statistics ─────────
// SVG charts, no library. Two series per chart at most, each with a legend and a direct label, hover text on every day.
function sv(tag, a, ...kids) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(a || {})) if (v != null) e.setAttribute(k, v);
  for (const k of kids.flat(Infinity)) if (k != null) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}
const CW = 960, CH = 220, PL = 48, PR = 76, PT = 10, PB = 22;
const dayLabel = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' });
function chartAxes(days, yTicks, fmtY) {
  const iw = CW - PL - PR, ih = CH - PT - PB;
  return [
    yTicks.map(([v, y]) => [sv('line', { x1: PL, x2: PL + iw, y1: PT + ih * (1 - y), y2: PT + ih * (1 - y), class: 'ch-grid' }), sv('text', { x: PL - 6, y: PT + ih * (1 - y) + 4, 'text-anchor': 'end', class: 'ch-ax' }, fmtY(v))]),
    [0, Math.floor((days.length - 1) / 2), days.length - 1].map((i) => sv('text', { x: PL + (iw * (i + 0.5)) / days.length, y: CH - 6, 'text-anchor': 'middle', class: 'ch-ax' }, dayLabel(days[i].day))),
  ];
}
function legend(items) {
  return h('div', { class: 'ch-legend' }, items.map(([cls, label]) => h('span', null, h('i', { class: cls }), label)));
}
function qualityChart(days) {
  const iw = CW - PL - PR, ih = CH - PT - PB;
  const x = (i) => PL + (iw * (i + 0.5)) / days.length;
  const y = (v) => PT + ih * (1 - v);
  const line = (k) => {
    let d = '', pen = false;
    days.forEach((p, i) => {
      if (p[k] == null) return (pen = false);
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(p[k]).toFixed(1)}`;
      pen = true;
    });
    return d;
  };
  const last = (k) => [...days].reverse().find((p) => p[k] != null);
  const end = (k, cls, name) => {
    const p = last(k);
    if (!p) return null;
    const i = days.indexOf(p);
    return [sv('circle', { cx: x(i), cy: y(p[k]), r: 4, class: `ch-dot ${cls}` }), sv('text', { x: x(i) + 8, y: y(p[k]) + (k === 'rate7' ? -2 : 10), class: 'ch-lab' }, `${name} ${Math.round(p[k] * 100)}%`)];
  };
  const pct = (v) => (v == null ? '–' : `${Math.round(v * 100)}%`);
  return sv('svg', { viewBox: `0 0 ${CW} ${CH}`, class: 'chart', role: 'img', 'aria-label': 'Share of attempts delivered and delivered with passing checks, 7-day windows, last 30 days' },
    chartAxes(days, [[0, 0], [0.5, 0.5], [1, 1]], (v) => `${v * 100}%`),
    sv('path', { d: line('rate7'), class: 'ch-line c1' }),
    sv('path', { d: line('quality7'), class: 'ch-line c2' }),
    end('rate7', 'c1', 'Delivered'),
    end('quality7', 'c2', 'Checked'),
    days.map((p, i) => sv('rect', { x: x(i) - iw / days.length / 2, y: PT, width: iw / days.length, height: ih, class: 'ch-hit' },
      sv('title', null, `${dayLabel(p.day)}: ${p.runs} attempt${p.runs === 1 ? '' : 's'} that day\n7 days to here: ${pct(p.rate7)} delivered, ${pct(p.quality7)} delivered with checks passing`))));
}
function tokenChart(days) {
  const iw = CW - PL - PR, ih = CH - PT - PB;
  const max = Math.max(1, ...days.map((d) => d.tokensIn + d.tokensOut));
  const step = 10 ** Math.floor(Math.log10(max));
  const top = Math.ceil(max / step) * step;
  const bw = Math.max(2, iw / days.length - 4);
  const x = (i) => PL + (iw * (i + 0.5)) / days.length - bw / 2;
  const hgt = (v) => (ih * v) / top;
  // Rounded top on the upper segment only, square at the baseline; a 2px surface gap between the two segments.
  const seg = (x0, y0, w, hh, round, cls) => {
    if (hh <= 0) return null;
    const r = round ? Math.min(4, w / 2, hh) : 0;
    return sv('path', { class: `ch-bar ${cls}`, d: `M${x0},${y0 + hh}V${y0 + r}Q${x0},${y0} ${x0 + r},${y0}H${x0 + w - r}Q${x0 + w},${y0} ${x0 + w},${y0 + r}V${y0 + hh}Z` });
  };
  return sv('svg', { viewBox: `0 0 ${CW} ${CH}`, class: 'chart', role: 'img', 'aria-label': 'Tokens per day sent and received by the built-in agent, last 30 days' },
    chartAxes(days, [[0, 0], [top / 2, 0.5], [top, 1]], (v) => compact(v)),
    days.map((d, i) => {
      const base = PT + ih;
      const hi = hgt(d.tokensIn), ho = hgt(d.tokensOut);
      const gap = hi > 0 && ho > 0 ? 2 : 0;
      return sv('g', null,
        seg(x(i), base - hi, bw, hi, ho === 0, 'c1'),
        seg(x(i), base - hi - ho - gap, bw, ho, true, 'c2'),
        sv('rect', { x: x(i) - 2, y: PT, width: bw + 4, height: ih, class: 'ch-hit' },
          sv('title', null, `${dayLabel(d.day)}: ${d.tokensEst ? '~' : ''}${(d.tokensIn + d.tokensOut).toLocaleString()} tokens (${d.tokensIn.toLocaleString()} sent, ${d.tokensOut.toLocaleString()} received) in ${d.calls} call${d.calls === 1 ? '' : 's'}${d.tokensEst ? '\nSome counts are estimated' : ''}`)));
    }));
}
function statsView() {
  const st = S.charts;
  if (!st) return h('div', { class: 'empty' }, 'No statistics yet.');
  const t = st.totals;
  const pct = (v) => (v == null ? '–' : `${Math.round(v * 100)}%`);
  const days = st.days;
  const frag = h('div', null,
    h('div', { class: 'kpis' },
      kpi('attempts with a result', t.runs),
      kpi('delivered', pct(t.rate), t.rate == null ? '' : t.rate >= 0.8 ? 's-delivered' : t.rate >= 0.5 ? 's-active' : 's-failed'),
      kpi('delivered with checks passing', pct(t.quality)),
      kpi('tokens (built-in agent)', compact(t.tokensIn + t.tokensOut)),
      kpi('model calls on record', t.calls)),
    h('h2', null, 'Quality over 7-day windows', h('span', { class: 'muted sm' }, 'each point covers that day and the 6 before it')),
    h('div', { class: 'box', style: 'padding:12px' },
      legend([['c1', 'Delivered: attempts that delivered a change'], ['c2', 'Checked: delivered with the repo\'s checks passing']]),
      days.some((d) => d.rate7 != null) ? qualityChart(days) : h('div', { class: 'meta' }, 'No finished attempts in the last 30 days.')),
    h('h2', null, 'Tokens per day', h('span', { class: 'muted sm' }, 'the claude and codex CLIs report no tokens, so this covers the built-in agent\'s providers')),
    h('div', { class: 'box', style: 'padding:12px' },
      legend([['c1', 'Sent'], ['c2', 'Received']]),
      days.some((d) => d.calls) ? tokenChart(days) : h('div', { class: 'meta' }, 'No model calls in the last 30 days.'),
      st.callsSince ? h('div', { class: 'meta' }, 'The call log keeps the latest 500 calls per provider. Oldest call on record: ', when(st.callsSince)) : null),
    h('h2', null, 'Engines', h('span', { class: 'muted sm' }, 'ranked by the low end of a 95% interval, so 2 of 2 does not beat 90 of 100')),
    st.engines.length
      ? h('div', { class: 'box' }, h('table', { class: 'tbl' },
        h('thead', null, h('tr', null, ['Engine', 'Attempts', 'Delivered', 'With checks passing', 'Score', 'Average time'].map((c) => h('th', null, c)))),
        h('tbody', null, st.engines.map((e) => h('tr', null,
          h('td', null, h('b', null, e.engine)), h('td', null, e.runs), h('td', null, `${e.delivered} (${pct(e.rate)})`), h('td', null, e.verified), h('td', null, pct(e.score)), h('td', null, e.avgMs == null ? '–' : fmtMs(e.avgMs)))))))
      : h('div', { class: 'box meta', style: 'padding:12px;display:block' }, 'No engine has finished an attempt yet.'));
  return frag;
}

// ───────── branches: a GitKraken-style graph, refreshed every 2 s while open ─────────
const BR = { repo: null, data: null, error: null, timer: null, loading: false, limit: 200 };
const BRANCH_STATE = {
  default: ['Default branch', ''],
  merging: ['Merging now', 's-running'],
  open: ['Waiting to merge', 's-active'],
  conflict: ['Conflict', 's-failed'],
  merged: ['Merged', 's-delivered'],
};
async function loadBranches() {
  if (view.name !== 'branches' || !BR.repo || BR.loading || S?.hosted) return;
  BR.loading = true;
  try {
    const q = new URLSearchParams({ repo: BR.repo, limit: String(BR.limit), ...(BR.data?.repo.name === BR.repo ? { since: BR.data.sig } : {}) });
    const j = await api(`/api/branches?${q}`);
    BR.error = null;
    if (!j.same) {
      BR.data = j;
      render(true);
    }
  } catch (e) {
    BR.error = e.message;
    render(true);
  } finally {
    BR.loading = false;
  }
}
function watchBranches() {
  clearInterval(BR.timer);
  BR.timer = null;
  if (view.name !== 'branches') return;
  BR.timer = setInterval(loadBranches, 2000);
  void loadBranches();
}
const ROW = 28, LANE = 16;
function graphSvg(g, merging) {
  const w = g.lanes * LANE + 12;
  const cx = (lane) => 10 + lane * LANE;
  const cy = (row) => row * ROW + ROW / 2;
  const cls = (lane) => (lane === 0 ? 'c1' : 'c2');
  const paths = g.edges.map((e) => {
    const x1 = cx(e.fromLane), y1 = cy(e.fromRow), x2 = cx(e.toLane), y2 = cy(e.toRow);
    // Straight down in one lane; otherwise bend near the child (a merge's second parent) or near the parent (a branch start).
    const d = x1 === x2 ? `M${x1},${y1}V${y2}`
      : e.second ? `M${x1},${y1}C${x1},${y1 + ROW * 0.8} ${x2},${y1 + ROW * 0.2} ${x2},${y1 + ROW}V${y2}`
      : `M${x1},${y1}V${y2 - ROW}C${x1},${y2 - ROW * 0.2} ${x2},${y2 - ROW * 0.8} ${x2},${y2}`;
    return sv('path', { d, class: `br-edge ${cls(Math.max(e.fromLane, e.toLane))}` });
  });
  const dots = g.nodes.map((n) => sv('circle', { cx: cx(n.lane), cy: cy(n.row), r: n.merge ? 4 : 5, class: `br-dot ${cls(n.lane)}${n.merge ? ' merge' : ''}${merging && n.refs.includes(merging.branch) ? ' live' : ''}` },
    sv('title', null, `${n.short} ${n.subject}\n${n.author} · ${new Date(n.at).toLocaleString()}${n.merge ? '\nMerge commit' : ''}`)));
  return sv('svg', { width: w, height: g.nodes.length * ROW, class: 'br-svg', 'aria-hidden': 'true' }, paths, dots);
}
function branchesView() {
  const repos = S.repos || [];
  if (S.hosted) return h('div', { class: 'box empty' }, 'The branch graph reads git on the computer, so it is only on the dashboard there.');
  if (!repos.length) return h('div', { class: 'box empty' }, 'No projects found yet.');
  if (!BR.repo || !repos.some((r) => r.name === BR.repo)) {
    BR.repo = (repos.find((r) => S.tasks.some((t) => t.repo === r.name && t.status === 'running')) || repos[0]).name;
    BR.data = null;
    setTimeout(loadBranches);
  }
  const d = BR.data?.repo.name === BR.repo ? BR.data : null;
  const pick = h('select', { 'aria-label': 'Project', style: 'width:auto;min-width:200px', onchange: (e) => { BR.repo = e.target.value; BR.data = null; render(true); void loadBranches(); } }, repos.map((r) => h('option', { value: r.name, selected: r.name === BR.repo }, r.name)));
  const more = d && d.graph.nodes.length >= BR.limit ? h('button', { class: 'btn sm', onclick: () => { BR.limit = Math.min(1000, BR.limit * 2); BR.data = null; void loadBranches(); } }, 'Show more history') : null;
  const top = h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:16px 0 12px' }, pick,
    d ? h('span', { class: 'muted sm' }, `${d.graph.nodes.length} newest commits on every branch · updated `, when(d.generatedAt)) : h('span', { class: 'muted sm' }, BR.error ? '' : 'Reading git…'), h('span', { class: 'grow' }), more);
  if (BR.error && !d) return h('div', null, top, h('div', { class: 'box empty s-failed' }, BR.error));
  if (!d) return h('div', null, top, h('div', { class: 'box empty' }, 'Reading the branches…'));
  const refChip = (r) => {
    const b = d.branches.find((x) => x.name === r);
    const st = b ? BRANCH_STATE[b.state] : null;
    return h('span', { class: `label br-ref ${st ? st[1] : ''}`, title: st ? st[0] : r }, r);
  };
  const rows = d.graph.nodes.map((n) => h('div', { class: 'br-row', style: `height:${ROW}px` },
    n.refs.map(refChip),
    h('span', { class: 'br-subj', title: n.subject }, n.subject),
    h('span', { class: 'muted sm mono' }, n.short), h('span', { class: 'muted sm br-when' }, ago(n.at))));
  const graph = h('div', { class: 'box br-graph' }, h('div', { class: 'br-scroll' }, graphSvg(d.graph, d.merging), h('div', { class: 'br-rows' }, rows)));
  const list = d.branches.map((b) => {
    const [label, cls] = BRANCH_STATE[b.state];
    return h('div', { class: `row${b.taskId ? ' click' : ''}`, onclick: b.taskId && task(b.taskId) ? () => openTask(b.taskId) : null },
      h('div', { class: 'grow' }, h('div', null, h('b', { class: 'mono sm' }, b.name)), h('div', { class: 'meta' }, b.subject, b.detail ? ` · ${b.detail}` : '')),
      h('div', { style: 'text-align:right' }, h('div', { class: `sm ${cls}`, style: 'font-weight:600' }, label), h('div', { class: 'muted sm' }, b.state === 'default' ? '' : b.ahead ? `${b.ahead} commit${b.ahead === 1 ? '' : 's'} ahead · ` : '', ago(b.at))));
  });
  const levelCls = { ok: 's-ok', warn: 's-active', err: 's-failed', info: 'muted' };
  return h('div', null, top,
    d.merging ? h('div', { class: 'box br-live' }, ico('running', 'spin'), h('b', null, d.merging.branch), ' ', h('span', null, d.merging.phase)) : null,
    h('div', { class: 'br-wrap' },
      graph,
      h('div', null,
        h('h2', { style: 'margin-top:0' }, 'Branches', h('span', { class: 'muted sm' }, 'merged counts rebased copies too')),
        h('div', { class: 'box' }, list.length ? list : h('div', { class: 'empty' }, 'No branches.')),
        h('h2', null, 'Activity', h('span', { class: 'muted sm' }, 'this project\'s tasks')),
        activityList(d.events, levelCls))));
}

// One computer's CPU, memory, disk, GPUs and self-hosted runners, as small bars.
const GB = 1024 ** 3;
function meter(label, pct, text, tip) {
  return h('div', { class: 'spend', style: 'padding-left:0', title: tip || '' },
    h('span', { class: 'muted sm', style: 'min-width:62px' }, label),
    h('div', { class: `bar${pct == null ? ' unk' : ''}` }, h('i', { class: pct >= 90 ? 'low' : pct >= 75 ? 'mid' : '', style: `width:${pct ?? 0}%` })),
    h('span', { class: 'muted sm spend-t' }, text));
}
function machineStats(m) {
  const mem = Math.round((100 * m.memory.usedBytes) / m.memory.totalBytes);
  const disk = m.disk ? Math.round((100 * (m.disk.totalBytes - m.disk.freeBytes)) / m.disk.totalBytes) : null;
  return h('div', { class: 'machine' },
    meter('CPU', m.cpu.usagePercent, m.cpu.usagePercent == null ? 'measuring…' : `${Math.round(m.cpu.usagePercent)}% · ${m.cpu.cores} cores${m.cpu.load1 != null ? ` · load ${m.cpu.load1}` : ''}`, m.cpu.model),
    meter('Memory', mem, `${(m.memory.usedBytes / GB).toFixed(1)} of ${(m.memory.totalBytes / GB).toFixed(1)} GB`),
    m.disk ? meter('Disk', disk, `${(m.disk.freeBytes / GB).toFixed(0)} GB free of ${(m.disk.totalBytes / GB).toFixed(0)} GB`, 'The disk holding the autobots data folder, where worktrees are made') : null,
    m.gpus.map((g) => meter('GPU', g.usagePercent, `${g.usagePercent ?? '–'}%${g.tempC != null ? ` · ${g.tempC}°C` : ''}${g.memTotalMB ? ` · ${(g.memUsedMB / 1024).toFixed(1)} of ${(g.memTotalMB / 1024).toFixed(0)} GB` : ''}`, g.name)),
    m.runners.length ? h('div', { class: 'meta' }, 'GitHub runners: ', m.runners.map((r, i) => [i ? ', ' : '', h('span', { class: r.running ? 's-ok' : 's-failed', title: r.name }, r.repo || r.name, r.running ? '' : ' (stopped)')])) : null,
    h('div', { class: 'meta' }, m.os, ' · booted ', when(Date.now() - m.uptimeSec * 1000)));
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
    relabel(go, 'Add');
  } },
    h('b', null, 'Add a computer'),
    S.finding?.on
      ? h('div', { class: 'meta', style: 'margin:4px 0 8px' }, ico('running', 'spin s-running', 12), ' Looking for other computers on this network. Any computer running autobots with the same token shows up here by itself.')
      : h('div', { class: 'meta', style: 'margin:4px 0 8px' }, `Computers are not found automatically here (${S.finding?.why || 'unknown'}). Run autobots on the other computer, then type its address.`),
    (S.nearby || []).map((n) => h('div', { class: 'meta s-failed', style: 'margin:4px 0 8px' },
      n.why === 'token' ? `${n.name || n.ip} (${n.ip}) is on the network but uses a different token. ` : `${n.name || n.ip} (${n.ip}) answered but could not be reached over HTTP; a firewall may be blocking port ${n.port}. `,
      n.why === 'token' ? h('a', { href: '#', onclick: (e) => { e.preventDefault(); addr.value = n.ip; tok.style.display = 'block'; tok.focus(); } }, 'Add it with its token') : null)),
    h('div', { class: 'meta', style: 'margin:8px 0 4px' }, 'Or type its address:'),
    h('div', { style: 'display:flex;gap:8px' }, addr, go),
    tok,
    h('a', { href: '#', class: 'sm', style: 'display:inline-block;margin-top:6px', onclick: (e) => { e.preventDefault(); tok.style.display = 'block'; e.target.remove(); } }, 'It uses a different token'),
  );
  return h('div', { class: 'grid' }, S.computers.map((c) => {
    const d = c.data;
    return h('div', { class: 'box', style: 'padding:12px 16px' },
      h('div', { style: 'display:flex;gap:8px;align-items:center' }, h('span', { class: `dot ${c.online ? 'ok' : 'error'}`, style: 'margin:0' }), h('b', { class: 'grow' }, c.name, c.self ? ' (this computer)' : ''), c.url ? h('a', { href: c.url, target: '_blank', rel: 'noreferrer', class: 'sm' }, 'open') : null, c.self || S.hosted ? null : h('button', { class: 'btn sm', title: 'Stop showing this computer', onclick: async () => (await askDialog({ title: `Remove ${c.name}?`, icon: 'trash', tone: 'danger', message: 'This computer stops showing in the list and its tasks and projects disappear from this dashboard.', note: 'Nothing is deleted on that computer. It is not added again by itself; type its address under “Add a computer” to bring it back.', confirmLabel: 'Remove' })) && act('/api/peers/remove', { name: c.name }, `Removed ${c.name}`) }, 'Remove')),
      c.online && d
        ? [h('div', { class: 'meta' }, h('span', { class: d.paused ? 's-running' : 's-ok', style: 'font-weight:600' }, d.paused ? 'Paused' : 'Running'), ' · loop ', when(d.tickAt), ' · up ', when(d.startedAt, 'elapsed')),
           h('div', { class: 'meta' }, ...(c.self
             ? [`${d.repos} repos · `,h('a', { href: '#tasks', onclick: () => ((view.filter = 'queued'), (view.q = '')) }, `${d.queued} queued`), ' · ', h('a', { href: '#tasks', onclick: () => ((view.filter = 'blocked'), (view.q = '')) }, `${d.blocked} blocked`), ' · ', h('a', { href: '#tasks', onclick: () => ((view.filter = 'done'), (view.q = '')) }, `${d.delivered24h} delivered in 24h`)]
             : [`${d.repos} repos · ${d.queued} queued · ${d.blocked} blocked · ${d.delivered24h} delivered in 24h`])),
           d.machine ? machineStats(d.machine) : null,
           d.running.length ? h('div', { class: 'stack', style: 'margin-top:8px' }, d.running.map((r) => { const open = (c.self || S.hosted) && task(r.id); return h('div', { class: open ? 'click' : null, title: open ? 'Open this task' : null, onclick: open ? () => openTask(r.id) : null }, ico('running', 'spin s-running', 12), ' ', repoTag(r.repo), ' ', r.title, h('div', { class: 'meta' }, r.branch ? h('span', { class: 'mono' }, r.branch) : null, r.branch && r.phase ? ' · ' : null, r.phase || null)); })) : h('div', { class: 'meta' }, 'idle')]
        : h('div', { class: 'meta s-failed' }, c.error || 'offline', c.seenAt ? [' · last seen ', when(c.seenAt)] : ''),
    );
  }).concat(S.hosted ? [] : [form]));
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
  const meta = h('span'); // the one-line summary shown on the folded "Live output" row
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
    meta.textContent = lines.length ? `${lines.length} lines${counts.err ? ` · ${counts.err} error${counts.err === 1 ? '' : 's'}` : ''}` : 'no output yet';
    meta.classList.toggle('s-blocked', counts.err > 0);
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
  const wrapBtn = h('button', { class: 'btn sm', type: 'button', onclick: () => { st.wrap = !st.wrap; save(); relabel(wrapBtn, st.wrap ? 'Wrap' : 'No wrap'); draw(true); } }, st.wrap ? 'Wrap' : 'No wrap');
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
  root.meta = meta;
  draw(true);
  return root;
}

// ───────── tiny, safe markdown (DOM nodes only, never innerHTML) ─────────
function mdInline(s) {
  const out = [];
  const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\*[^*\s][^*\n]*\*)|(\[[^\]\n]+\]\((https?:\/\/[^)\s]+)\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])/g;
  let at = 0;
  for (const m of s.matchAll(re)) {
    if (m.index > at) out.push(s.slice(at, m.index));
    if (m[1]) out.push(h('code', null, m[1].slice(1, -1)));
    else if (m[2]) out.push(h('b', null, mdInline(m[2].slice(2, -2))));
    else if (m[3]) out.push(h('i', null, m[3].slice(1, -1)));
    else if (m[4]) out.push(h('a', { href: m[5], target: '_blank', rel: 'noreferrer' }, m[4].slice(1, m[4].indexOf(']('))));
    else out.push(h('a', { href: m[6], target: '_blank', rel: 'noreferrer' }, m[6]));
    at = m.index + m[0].length;
  }
  if (at < s.length) out.push(s.slice(at));
  return out;
}
function md(text) {
  const root = h('div', { class: 'md' });
  const lines = String(text || '').replace(/\r/g, '').split('\n');
  let list = null;
  let para = [];
  const flush = () => {
    if (para.length) root.append(h('p', null, mdInline(para.join(' '))));
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const fence = /^\s*```(\S*)/.exec(l);
    if (fence) {
      flush();
      list = null;
      const body = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i]);
      const code = body.join('\n');
      root.append(h('div', { class: 'md-code' }, h('div', { class: 'md-code-h' }, h('span', null, fence[1] || 'code'), copyBtn(() => code)), h('pre', null, h('code', null, code))));
      continue;
    }
    const hd = /^(#{1,4})\s+(.*)/.exec(l);
    const li = /^\s*([-*•]|\d+[.)])\s+(.*)/.exec(l);
    if (hd) {
      flush();
      list = null;
      root.append(h(`h${Math.min(6, hd[1].length + 3)}`, null, mdInline(hd[2])));
    } else if (li) {
      flush();
      const ordered = /\d/.test(li[1]);
      if (!list || list.ordered !== ordered) {
        list = { ordered, el: h(ordered ? 'ol' : 'ul') };
        root.append(list.el);
      }
      list.el.append(h('li', null, mdInline(li[2])));
    } else if (/^\s*>\s?/.test(l)) {
      flush();
      list = null;
      root.append(h('blockquote', null, mdInline(l.replace(/^\s*>\s?/, ''))));
    } else if (!l.trim()) {
      flush();
      list = null;
    } else if (list && /^\s{2,}\S/.test(l)) {
      list.el.lastChild?.append(' ', ...mdInline(l.trim()));
    } else {
      list = null;
      para.push(l.trim());
    }
  }
  flush();
  return root;
}

// ───────── point at something on screen (the assistant's highlight_ui tool) ─────────
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function findText(root, text) {
  const want = text.toLowerCase();
  let best = null;
  for (const el of root.querySelectorAll('*')) {
    if (el.closest('.askp, .ask-hl') || !el.getClientRects().length) continue;
    const t = (el.innerText || '').toLowerCase(); // visible text only: not tooltips or hidden labels
    if (!t.includes(want)) continue;
    // The smallest element that still holds the whole text is the one to point at.
    if (!best || t.length < best.len) best = { el, len: t.length };
  }
  return best?.el ?? null;
}
let hlRun = 0;
async function showOnScreen(u) {
  const run = ++hlRun;
  if (matchMedia('(max-width: 760px)').matches) askToggle(false); // on a phone the panel covers the page
  if (u.task && task(u.task)) openTask(u.task);
  else if (u.project) location.hash = `#project/${encodeURIComponent(u.project)}`;
  else if (u.view && u.view !== 'ask' && view.name !== u.view) location.hash = `#${u.view}`;
  if (!u.text) return;
  await sleep(250);
  const where = () => (drawerId ? $('#drawer') : $('#view'));
  let el = findText(where(), u.text) || findText(document.body, u.text);
  if (!el) return toast(`Could not find “${u.text}” on this page`, true);
  // Scroll the window itself (not every scrollable ancestor), or the task panel when it is in there.
  if (el.closest('#drawer')) el.scrollIntoView({ block: 'nearest' });
  else scrollTo({ top: Math.max(0, scrollY + el.getBoundingClientRect().top - innerHeight / 2) }); // instant: a re-render restores scrollY and would cancel a smooth scroll
  $('.ask-hl')?.remove();
  const box = h('div', { class: 'ask-hl', 'aria-hidden': 'true' }, u.note ? h('span', null, u.note) : null);
  document.body.append(box);
  const until = Date.now() + 6000;
  // The page re-renders on every state push, so follow the text rather than one element.
  const follow = () => {
    if (run !== hlRun || Date.now() > until) return box.remove();
    if (!el.isConnected) el = findText(where(), u.text);
    if (!el) return box.remove();
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
    requestAnimationFrame(follow);
  };
  follow();
}
const uiLabel = (u) => [u.task ? `task ${u.task}` : u.project ? u.project : u.view ? (TABS.find((t) => t[0] === u.view)?.[1] || u.view) : null, u.text].filter(Boolean).join(' › ');

// ───────── Ask AI: a docked chat about your code, projects, tasks and computers ─────────
// The question goes to several models at once. The first answer shows as soon as it lands; in Smart mode the
// answers are then merged into one. Every model's own answer stays one click away.
const ASK = { open: false, wide: false, chats: [], cur: null, ctl: null, mode: 'smart', hist: false };
const ASK_KEY = 'ask:chats';
try {
  ASK.chats = JSON.parse(localStorage.getItem(ASK_KEY) || '[]');
  ASK.mode = localStorage.getItem('ask:mode') || 'smart';
  ASK.wide = localStorage.getItem('ask:wide') === '1';
} catch {}
let askEl = null;
const ASK_SUGGEST = ['What are my computers doing right now?', 'Which tasks are blocked, and what do I need to do?', 'What did the bots deliver in the last 24 hours?', 'Where is the code that retries failed tasks?', 'Which AI providers are failing, and why?', 'What is 15% of 2,340?'];
function askSave() {
  try {
    const keep = ASK.chats.slice(0, 30).map((c) => ({ ...c, turns: c.turns.map(({ steps, ...t }) => (t.status === 'asking' || t.status === 'merging' ? { ...t, status: 'done' } : t)) }));
    localStorage.setItem(ASK_KEY, JSON.stringify(keep));
  } catch {}
}
const askCur = () => ASK.chats.find((c) => c.id === ASK.cur) || null;
const shownText = (t) => (t.pick && t.pick !== 'merged' ? t.answers.find((a) => a.provider === t.pick)?.text : null) || t.merged?.text || t.answers[0]?.text || '';
function askNew() {
  ASK.cur = null;
  ASK.hist = false;
  drawAsk(true);
}
function askToggle(force) {
  ASK.open = force ?? !ASK.open;
  if (ASK.open && S?.hosted) return (ASK.open = false), toast('Ask AI runs on your computer. Open the dashboard there to use it.', true);
  if (!askEl) {
    askEl = h('aside', { id: 'askp', class: 'askp', 'aria-label': 'Ask AI' });
    document.body.append(askEl);
  }
  document.body.classList.toggle('ask-on', ASK.open);
  document.body.classList.toggle('ask-wide', ASK.open && ASK.wide);
  $('#askbtn')?.setAttribute('aria-pressed', ASK.open ? 'true' : 'false');
  drawAsk(true);
  if (ASK.open) setTimeout(() => askEl.querySelector('textarea')?.focus(), 30);
}
async function askSend(text) {
  const q = text.trim();
  if (!q || ASK.ctl) return;
  let c = askCur();
  if (!c) {
    c = { id: Math.random().toString(36).slice(2, 10), title: q.length > 60 ? q.slice(0, 59) + '…' : q, at: Date.now(), turns: [] };
    ASK.chats.unshift(c);
    ASK.cur = c.id;
  }
  c.at = Date.now();
  const history = c.turns.map((t) => ({ role: t.role, content: t.role === 'user' ? t.content : shownText(t) })).filter((t) => t.content);
  c.turns.push({ role: 'user', content: q });
  const turn = { role: 'assistant', status: 'asking', answers: [], fails: [], steps: [], providers: [], merged: null, pick: null, t0: Date.now() };
  c.turns.push(turn);
  const ctl = new AbortController();
  ASK.ctl = ctl;
  drawAsk(true);
  let autoShown = false;
  const on = (e) => {
    if (e.type === 'plan') turn.providers = e.providers;
    else if (e.type === 'step') turn.steps = [...turn.steps.slice(-3), { provider: e.provider, text: e.text }];
    else if (e.type === 'answer') {
      turn.answers.push({ provider: e.provider, name: e.name, model: e.model, text: e.text, ms: e.ms, ui: e.ui });
      // Do what the first answer asked to show; later answers only offer it as a button.
      if (!autoShown && e.ui?.length) (autoShown = true), void showOnScreen(e.ui[0]);
    } else if (e.type === 'fail') turn.fails.push({ provider: e.provider, message: e.message });
    else if (e.type === 'merging') (turn.status = 'merging'), (turn.mergeCount = e.count);
    else if (e.type === 'merged') turn.merged = { provider: e.provider, text: e.text, ms: e.ms, ui: e.ui };
    else if (e.type === 'error') turn.error = e.message;
    else if (e.type === 'done') (turn.status = 'done'), (turn.ms = e.ms || Date.now() - turn.t0);
    drawAsk();
  };
  try {
    const r = await fetch('api/ask', { method: 'POST', headers: { 'content-type': 'application/json', 'x-autobots': '1' }, body: JSON.stringify({ messages: [...history, { role: 'user', content: q }], mode: ASK.mode, page: { view: view.name, project: view.name === 'project' ? view.project : undefined, task: drawerId || undefined } }), signal: ctl.signal });
    if (!r.ok) {
      const j = await r.json().catch(() => ({}));
      throw new Error(j.error?.message || `HTTP ${r.status}`);
    }
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
    let buf = '';
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = frame.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
        if (data) try { on(JSON.parse(data)); } catch {}
      }
    }
  } catch (e) {
    if (ctl.signal.aborted) turn.stopped = true;
    else turn.error = e.message === 'Failed to fetch' ? 'Could not reach autobots on this computer.' : e.message;
  }
  if (turn.status !== 'done') (turn.status = 'done'), (turn.ms = Date.now() - turn.t0);
  ASK.ctl = null;
  askSave();
  drawAsk(true);
}
function askStop() {
  ASK.ctl?.abort();
}
function answerCard(t) {
  const asking = t.status !== 'done';
  const pick = t.pick || (t.merged ? 'merged' : t.answers[0]?.provider);
  const tabs = [];
  if (t.merged || t.status === 'merging') tabs.push(h('button', { type: 'button', class: 'at', 'aria-pressed': pick === 'merged' ? 'true' : 'false', disabled: !t.merged || null, title: t.merged ? `All answers merged into one by ${t.merged.provider}` : 'Merging the answers…', onclick: () => ((t.pick = 'merged'), drawAsk(true)) }, t.merged ? [ico('done', '', 14), ' Merged'] : [spinner(10), ' Merging']));
  for (const a of t.answers) tabs.push(h('button', { type: 'button', class: 'at', 'aria-pressed': pick === a.provider ? 'true' : 'false', title: `${a.name} · ${a.model}`, onclick: () => ((t.pick = a.provider), drawAsk(true)) }, PROVIDER_ICONS[a.provider] ? `${PROVIDER_ICONS[a.provider]} ` : '', a.name, h('span', { class: 'muted' }, ` ${fmtMs(a.ms)}`)));
  for (const f of t.fails) tabs.push(h('span', { class: 'at bad', title: f.message }, ico('close', '', 14), ' ', S?.providers?.find((p) => p.id === f.provider)?.name || f.provider));
  const pending = asking ? (t.providers || []).filter((p) => !t.answers.some((a) => a.provider === p.id) && !t.fails.some((f) => f.provider === p.id)) : [];
  for (const p of pending) tabs.push(h('span', { class: 'at wait', title: `${p.name} · ${p.model}` }, spinner(10), ' ', p.name));
  const shown = pick === 'merged' ? t.merged : t.answers.find((a) => a.provider === pick);
  const ui = shown?.ui || [];
  let status;
  if (!t.answers.length && asking) status = h('div', { class: 'ask-st' }, spinner(12), h('span', null, t.providers?.length ? `Asking ${t.providers.map((p) => p.name).join(', ')}…` : 'Gathering context…'), t.steps?.length ? h('div', { class: 'ask-steps' }, t.steps.map((s) => h('div', null, h('span', { class: 'muted' }, `${s.provider}: `), s.text))) : null);
  else if (t.status === 'merging') status = h('div', { class: 'ask-st' }, spinner(12), `Showing the fastest answer. Merging ${t.mergeCount} answers…`);
  else if (!asking && t.answers.length) status = h('div', { class: 'ask-st done' }, t.merged ? `Merged from ${t.answers.length} models` : `${t.answers.length} of ${(t.providers || []).length || t.answers.length} models answered`, t.ms ? ` · ${fmtMs(t.ms)}` : '', t.stopped ? ' · stopped' : '');
  return h('div', { class: 'cm assistant ask-a' },
    tabs.length ? h('div', { class: 'ask-tabs', role: 'group', 'aria-label': 'Answers' }, tabs) : null,
    status,
    shown ? md(shown.text) : null,
    t.error && !t.answers.length ? h('div', { class: 'cm-t err' }, t.error) : null,
    t.stopped && !t.answers.length ? h('div', { class: 'muted sm' }, 'Stopped.') : null,
    ui.length ? h('div', { class: 'cm-a' }, ui.map((u) => h('button', { type: 'button', class: 'btn sm', title: u.note || 'Show it on screen', onclick: () => showOnScreen(u) }, ico('pin'), ' ', uiLabel(u) || 'Show'))) : null,
    shown && !asking ? h('div', { class: 'ask-foot' }, copyBtn(() => shown.text), h('span', { class: 'muted sm' }, pick === 'merged' ? `merged by ${t.merged.provider}` : `${shown.name} · ${shown.model}`)) : null);
}
let askDrawn = 0;
function drawAsk(full) {
  if (!askEl || !ASK.open) return askEl?.replaceChildren();
  // Live events can arrive many times a second: coalesce partial redraws.
  if (!full) {
    if (askDrawn) return;
    askDrawn = requestAnimationFrame(() => ((askDrawn = 0), drawAsk(true)));
    return;
  }
  const c = askCur();
  const oldTa = askEl.querySelector('textarea');
  const draft = oldTa ? oldTa.value : '';
  const hadFocus = document.activeElement === oldTa;
  const msgs = h('div', { class: 'ask-msgs', role: 'log', 'aria-live': 'polite' });
  const atBottom = (() => { const m = askEl.querySelector('.ask-msgs'); return !m || m.scrollHeight - m.scrollTop - m.clientHeight < 60; })();
  const prevTop = askEl.querySelector('.ask-msgs')?.scrollTop ?? 0;
  if (!c) {
    msgs.append(h('div', { class: 'ask-empty' },
      h('div', { class: 'ask-logo' }, ico('sparkle', '', 20)),
      h('b', null, 'Ask anything about your code, projects, tasks and computers'),
      h('p', { class: 'muted sm' }, 'Answers use your code index, task history and live state, and can search the web, do math and point at things on screen. ', ASK.mode === 'smart' ? 'Smart mode asks several models at once, shows the fastest answer, then merges them.' : 'Fast mode shows the first answer that comes back.'),
      h('div', { class: 'ask-sugg' }, ASK_SUGGEST.map((s) => h('button', { type: 'button', class: 'chip', onclick: () => askSend(s) }, s)))));
  } else {
    for (const t of c.turns) msgs.append(t.role === 'user' ? h('div', { class: 'cm user' }, h('div', { class: 'cm-t' }, t.content)) : answerCard(t));
  }
  const ta = h('textarea', { rows: 1, placeholder: c ? 'Ask a follow-up…' : 'Ask about your code, projects, computers…', 'aria-label': 'Ask AI' });
  ta.value = draft;
  const fit = () => ((ta.style.height = 'auto'), (ta.style.height = Math.min(200, ta.scrollHeight) + 'px'));
  ta.addEventListener('input', fit);
  const send = () => {
    const v = ta.value;
    if (!v.trim() || ASK.ctl) return;
    ta.value = '';
    void askSend(v);
  };
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) (e.preventDefault(), send());
    if (e.key === 'Escape') (e.stopPropagation(), askToggle(false));
  });
  const modeBtn = (m, label, tip) => h('button', { type: 'button', 'aria-pressed': ASK.mode === m ? 'true' : 'false', title: tip, onclick: () => { ASK.mode = m; try { localStorage.setItem('ask:mode', m); } catch {} drawAsk(true); } }, label);
  const hist = ASK.hist ? h('div', { class: 'ask-hist', role: 'menu' },
    ASK.chats.length ? ASK.chats.map((x) => h('div', { class: `ask-hi${x.id === ASK.cur ? ' on' : ''}` },
      h('button', { type: 'button', class: 'grow', role: 'menuitem', onclick: () => { ASK.cur = x.id; ASK.hist = false; drawAsk(true); } }, h('span', null, x.title), h('span', { class: 'muted sm' }, ago(x.at))),
      h('button', { type: 'button', class: 'btn sm icon', 'aria-label': 'Delete this chat', title: 'Delete', onclick: () => { ASK.chats = ASK.chats.filter((y) => y !== x); if (ASK.cur === x.id) ASK.cur = null; askSave(); drawAsk(true); } }, ico('close'))))
      : h('div', { class: 'muted sm', style: 'padding:10px' }, 'No earlier chats yet.')) : null;
  askEl.replaceChildren(
    h('div', { class: 'ask-h' },
      h('b', { class: 'ico-l' }, ico('sparkle'), 'Ask AI'),
      h('button', { type: 'button', class: 'btn sm', 'aria-expanded': ASK.hist ? 'true' : 'false', title: 'Earlier chats', onclick: () => ((ASK.hist = !ASK.hist), drawAsk(true)) }, 'History ', ASK.hist ? '▴' : '▾'),
      h('span', { class: 'grow' }),
      h('button', { type: 'button', class: 'btn sm', title: 'Start a new chat', onclick: askNew }, '+ New'),
      h('button', { type: 'button', class: 'btn sm icon ask-wide-b', title: ASK.wide ? 'Narrower' : 'Wider', 'aria-label': ASK.wide ? 'Make narrower' : 'Make wider', onclick: () => { ASK.wide = !ASK.wide; try { localStorage.setItem('ask:wide', ASK.wide ? '1' : ''); } catch {} askToggle(true); } }, ASK.wide ? '⇥' : '⇤'),
      h('button', { type: 'button', class: 'btn sm icon', 'aria-label': 'Close Ask AI', title: 'Close (Esc)', onclick: () => askToggle(false) }, ico('close'))),
    ...(hist ? [hist] : []),
    msgs,
    h('form', { class: 'ask-f', onsubmit: (e) => (e.preventDefault(), send()) },
      ta,
      h('div', { class: 'ask-fb' },
        h('div', { class: 'ask-seg', role: 'group', 'aria-label': 'Answer mode' },
          modeBtn('smart', 'Smart', 'Ask several models at once, show the fastest, then merge their answers'),
          modeBtn('fast', 'Fast', 'Show the first answer that comes back')),
        h('span', { class: 'muted sm grow' }, 'Enter to send · Shift+Enter for a new line'),
        ASK.ctl ? h('button', { type: 'button', class: 'btn sm danger', onclick: askStop }, 'Stop') : h('button', { type: 'submit', class: 'btn sm primary' }, 'Send'))));
  fit();
  if (atBottom) msgs.scrollTop = msgs.scrollHeight;
  else msgs.scrollTop = prevTop;
  if (hadFocus) ta.focus();
}

// ───────── Ask AI about one task: a section inside the task panel ─────────
const chats = new Map(); // task id -> { turns, busy, open, started, ctl, t0 }
const OPENER = 'Why is this in its current state, what went wrong (if anything), and how do I fix it?';
let chatEl = null;
let chatTimer = 0;
const ACTION_NOTE = { retry: 'Queued again', retry_with_prompt: 'Rewritten and queued again', retry_with_engine: 'Queued on the new engine', approve: 'Approved', cancel: 'Cancelled', probe_provider: 'Provider checked', resume_runner: 'Runner resumed' };

function chatOf(id) {
  if (!chats.has(id)) chats.set(id, { turns: [], busy: false, open: false, started: false, ctl: null, t0: 0 });
  return chats.get(id);
}
async function chatSend(id, text, hidden = false) {
  const c = chatOf(id);
  if (c.busy) return;
  c.turns.push({ role: 'user', content: text, hidden });
  c.busy = true;
  c.open = true;
  c.t0 = Date.now();
  c.ctl = new AbortController();
  drawChat();
  clearInterval(chatTimer);
  chatTimer = setInterval(() => chatEl?.querySelector('.cm-wait-t') && (chatEl.querySelector('.cm-wait-t').textContent = `Thinking… ${Math.round((Date.now() - c.t0) / 1000)}s`), 1000);
  try {
    // Not api(): this request can be stopped, and it must not hang the panel if the runner never answers.
    const r = await fetch(`api/tasks/${encodeURIComponent(id)}/chat`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-autobots': '1' }, body: JSON.stringify({ messages: c.turns.map(({ role, content }) => ({ role, content })) }), signal: AbortSignal.any([c.ctl.signal, AbortSignal.timeout(75_000)]) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error?.message || `HTTP ${r.status}`);
    c.turns.push({ role: 'assistant', content: j.reply, actions: j.actions || [], provider: j.provider });
  } catch (e) {
    const stopped = c.ctl?.signal.aborted;
    c.turns.push({ role: 'assistant', content: stopped ? 'Stopped.' : e.name === 'TimeoutError' ? 'No model answered within 75 seconds. Check the Providers tab, then try again.' : e.message, error: !stopped, note: stopped });
  }
  clearInterval(chatTimer);
  c.busy = false;
  c.ctl = null;
  drawChat();
}
async function chatApply(id, turn, a) {
  const c = chatOf(id);
  try {
    await api(`/api/tasks/${id}/apply`, { type: a.type, prompt: a.prompt, value: a.value });
    turn.actions = turn.actions.filter((x) => x !== a);
    c.turns.push({ role: 'assistant', content: `Done: ${ACTION_NOTE[a.type] || a.label}.`, note: true });
    toast(ACTION_NOTE[a.type] || 'Done');
  } catch (e) {
    toast(e.message, true);
  }
  drawChat();
}
function drawChat() {
  if (!chatEl || !drawerId) return;
  const id = drawerId;
  const c = chatOf(id);
  const input = chatEl.querySelector('textarea');
  const draft = input ? input.value : '';
  const hadFocus = document.activeElement === input;
  const msgs = h('div', { class: 'chat-msgs', role: 'log', 'aria-live': 'polite' });
  for (const m of c.turns) {
    if (m.hidden) continue;
    const el = h('div', { class: `cm ${m.role}${m.error ? ' err' : ''}${m.note ? ' note' : ''}` }, m.role === 'assistant' && !m.error && !m.note ? md(m.content) : h('div', { class: 'cm-t' }, m.content));
    if (m.actions?.length) el.append(h('div', { class: 'cm-a' }, m.actions.map((a) => h('button', { class: `btn sm${a.type === 'cancel' ? ' danger' : ' primary'}`, type: 'button', title: a.type === 'retry_with_prompt' ? a.prompt : a.type, onclick: () => chatApply(id, m, a) }, a.label))));
    if (m.role === 'assistant' && m.provider) el.append(h('div', { class: 'meta' }, `via ${m.provider}`));
    msgs.append(el);
  }
  if (c.busy) msgs.append(h('div', { class: 'cm assistant cm-wait' }, spinner(12), h('span', { class: 'cm-wait-t muted' }, `Thinking… ${Math.round((Date.now() - c.t0) / 1000)}s`), h('button', { type: 'button', class: 'btn sm', onclick: () => c.ctl?.abort() }, 'Stop')));
  const ta = h('textarea', { rows: 1, placeholder: 'Ask about this task…', 'aria-label': 'Ask about this task' });
  ta.value = draft;
  const send = () => {
    const v = ta.value.trim();
    if (!v || c.busy) return;
    ta.value = '';
    void chatSend(id, v);
  };
  ta.addEventListener('keydown', (e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), send()));
  const quick = [['Why is it in this state?', OPENER], ['Suggest a better request', 'Rewrite the request so it is clearer and more likely to succeed, and offer it as an action.']].map(([l, q]) => h('button', { type: 'button', class: 'chip', disabled: c.busy || null, onclick: () => chatSend(id, q) }, l));
  chatEl.classList.toggle('open', c.open);
  chatEl.replaceChildren(
    h('button', { type: 'button', class: 'chat-h', 'aria-expanded': c.open ? 'true' : 'false', onclick: () => ((c.open = !c.open), drawChat()) }, h('b', { class: 'ico-l' }, ico('sparkle'), 'Ask AI about this task'), h('span', { class: 'grow' }), c.busy && !c.open ? spinner(12) : null, h('span', { class: 'sm muted' }, c.open ? '▾' : '▸')),
    ...(c.open ? [c.turns.some((m) => !m.hidden) || c.busy ? msgs : null, h('div', { class: 'chips' }, quick), h('form', { class: 'chat-f', onsubmit: (e) => (e.preventDefault(), send()) }, ta, h('button', { class: 'btn primary sm', type: 'submit', disabled: c.busy || null }, 'Send'))].filter(Boolean) : []),
  );
  if (c.open) {
    msgs.scrollTop = msgs.scrollHeight;
    if (hadFocus) ta.focus();
  }
}
/** The task's Ask AI section: one element per open task, kept across drawer re-renders. */
function chatSection() {
  return chatEl;
}
function openChat(id) {
  closeChat();
  if (S?.hosted) return; // the assistant runs on your computer, not on the hosted copy
  chatEl = h('section', { class: 'tchat', 'aria-label': 'Ask AI about this task' });
  const c = chatOf(id);
  // Explain blocked tasks straight away: what went wrong and what to do. Others wait until you ask.
  const t = task(id);
  if (!c.started && t && t.status === 'blocked') {
    c.started = true;
    c.open = true;
    void chatSend(id, OPENER, true);
  }
  drawChat();
}
function closeChat() {
  clearInterval(chatTimer);
  chatEl?.remove();
  chatEl = null;
}

// ───────── your team: you → one orchestrator per computer → its agents ─────────
// Each computer's runner is an orchestrator. Its agents are the engines working on tasks (each in its own worktree
// and branch) and, while a pass runs, the scouts. Every computer reports them in its summary, so this view shows
// the whole team, also on the hosted copy, where only the computer that publishes is connected.
ICONS.branch = '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5" r="1.5"/><path d="M4.5 5v6M11.5 6.5c0 2.5-3 2.5-7 4.5"/>';
ICONS.computer = '<rect x="2" y="2.5" width="12" height="8.5" rx="1.5"/><path d="M6 14h4M8 11v3"/>';
ICONS.scout = '<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3.5 3.5"/>';
ICONS.you = '<circle cx="8" cy="5.5" r="3"/><path d="M2.5 14c.6-3 2.8-4.5 5.5-4.5s4.9 1.5 5.5 4.5"/>';
ICONS.pr = '<circle cx="4" cy="3.5" r="1.6"/><circle cx="4" cy="12.5" r="1.6"/><circle cx="12" cy="12.5" r="1.6"/><path d="M4 5.1v5.8M12 10.9V6.5a2 2 0 0 0-2-2H7.5M9 3l-1.5 1.5L9 6"/>';
ICONS.merged = '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="8" r="1.5"/><path d="M4.5 5v6M4.5 5c0 2.5 2.5 3 5.5 3"/>';
ICONS.idea = '<path d="M6 12.5h4M6.5 14.5h3M8 1.8a4.2 4.2 0 0 0-2.6 7.5c.5.4.6.9.6 1.4h4c0-.5.1-1 .6-1.4A4.2 4.2 0 0 0 8 1.8z"/>';

const DAY_MS = 86_400_000;
/** Every agent at work, on every computer: { kind: 'task' | 'scout', computer, ... }. */
function allAgents() {
  const out = [];
  for (const c of S.computers || []) {
    if (!c.online || !c.data) continue;
    for (const a of c.data.running || []) out.push({ kind: 'task', computer: c, ...a });
    const sc = c.data.scouts;
    if (sc) for (const x of sc.agents || []) if (x.state === 'working') out.push({ kind: 'scout', computer: c, repo: sc.repo, stage: sc.stage, ...x, id: `${c.name}:${x.name}` });
  }
  return out;
}
// The hosted copy merges every publishing computer's tasks, so any agent there can open its task.
const localTask = (a) => (a.computer?.self || S.hosted) && a.kind === 'task' ? task(a.id) : null;
const branchChip = (name, title) => h('span', { class: 'brch', title: title || name }, ico('branch', '', 12), h('span', null, name));

function agentRow(a, { showComputer = false, showRepo = true } = {}) {
  const open = localTask(a);
  if (a.kind === 'scout') {
    return h('div', { class: 'agent' },
      h('span', { class: 'av scout', 'aria-hidden': 'true' }, ico('scout', '', 16)),
      h('div', { class: 'grow' },
        h('div', { class: 'agent-h' }, h('b', null, a.name), h('span', { class: 'label' }, 'scout'), a.provider ? h('span', { class: 'muted sm' }, a.provider) : null),
        h('div', { class: 'agent-t' }, showRepo ? [repoTag(a.repo), ' '] : null, a.doing),
        h('div', { class: 'meta agent-m' }, showComputer ? h('span', null, ico('computer', '', 12), ' ', a.computer.name) : null, h('span', null, when(a.since, 'elapsed')))));
  }
  const info = engineInfo(a.engine);
  const pct = a.steps ? Math.round(((a.done || 0) / a.steps) * 100) : null;
  return h('div', { class: `agent${open ? ' click' : ''}`, role: open ? 'button' : null, tabindex: open ? '0' : null, title: open ? 'Open this task' : null, onclick: open ? () => openTask(a.id) : null, onkeydown: open ? (e) => e.key === 'Enter' && openTask(a.id) : null },
    h('span', { class: 'av', 'aria-hidden': 'true' }, h('i', null, info.icon), h('span', { class: 'ring' })),
    h('div', { class: 'grow' },
      h('div', { class: 'agent-h' }, h('b', null, info.name), showRepo ? repoTag(a.repo) : null, a.attempt > 1 ? h('span', { class: 'label', title: 'Attempt number' }, `try ${a.attempt}`) : null),
      h('div', { class: 'agent-t' }, a.title),
      h('div', { class: 'meta agent-m' },
        a.branch ? branchChip(a.branch, `Works on ${a.branch}${a.base ? `, lands on ${a.base}` : ''}`) : null,
        a.base ? h('span', { class: 'muted' }, '→ ', a.base) : null,
        showComputer ? h('span', { class: 'on-pc' }, ico('computer', '', 12), ' ', a.computer.name) : null),
      h('div', { class: 'meta agent-m' }, h('span', { class: 's-running' }, a.step || a.phase || 'Working'), a.steps ? h('span', null, `${a.done || 0}/${a.steps}`) : null, a.startedAt ? h('span', null, when(a.startedAt, 'elapsed')) : null),
      pct != null ? h('div', { class: 'bar thin' }, h('i', { style: `width:${Math.max(4, pct)}%` })) : null));
}

const REPORT = { delivered: ['delivered', 's-delivered'], merged: ['merged', 's-done'], cancelled: ['cancelled', 'muted'], blocked: ['blocked', 's-blocked'] };
function reportRow(x, c) {
  const local = c?.self || S.hosted ? task(x.id) : null;
  const [icon, cls] = REPORT[x.status] || ['queued', 'muted'];
  const how = x.status === 'merged' ? 'Merged' : x.how === 'pr' ? 'PR opened' : x.how === 'branch' ? 'Left on a branch' : x.status === 'blocked' ? askLine(x) : STATUS[x.status] || x.status;
  return h('div', { class: `report${local ? ' click' : ''}`, onclick: local ? () => openTask(x.id) : null },
    h('span', { class: cls }, ico(icon, '', 14)),
    h('div', { class: 'grow' },
      h('div', { class: 'title sm' }, repoTag(x.repo), ' ', x.title),
      h('div', { class: 'meta' }, h('span', { class: cls }, how), ' · ', when(x.at), x.branch && x.status !== 'merged' ? [' · ', branchChip(x.branch)] : null, x.prUrl ? [' · ', h('a', { href: x.prUrl, target: '_blank', rel: 'noreferrer', onclick: (e) => e.stopPropagation() }, 'pull request')] : null),
      x.status === 'blocked' && askWhy(x) ? h('div', { class: 'meta row-note' }, askWhy(x)) : null));
}

/** One line an orchestrator would say to you about its computer. */
function orchSentence(c) {
  const d = c.data;
  if (!c.online || !d) return c.error ? `Offline: ${c.error}` : 'Offline';
  if (d.paused) return [h('span', { class: 's-attn' }, 'Paused'), ` · ${d.queued} queued`];
  const n = (d.running || []).length + (d.scouts?.agents?.filter((x) => x.state === 'working').length || 0);
  const parts = [n ? h('span', { class: 's-running' }, plural(n, 'agent') + ' working') : 'Idle'];
  if (d.blocked) parts.push(h('b', { class: 's-blocked' }, `${d.blocked} need${d.blocked === 1 ? 's' : ''} you`));
  if (d.queued) parts.push(`${d.queued} queued`);
  parts.push(`${d.delivered24h} delivered today`);
  return parts.flatMap((p, i) => (i ? [' · ', p] : [p]));
}

function orchestratorCard(c, { compact = false } = {}) {
  const d = c.data;
  const ag = allAgents().filter((a) => a.computer === c);
  const state = !c.online ? 'off' : d?.paused ? 'paused' : ag.length ? 'busy' : 'idle';
  const head = h('div', { class: 'orch-h' },
    h('span', { class: `av pc ${state}`, 'aria-hidden': 'true' }, ico('computer', '', 18)),
    h('div', { class: 'grow' },
      h('div', { class: 'orch-n' }, h('b', null, c.name), c.self ? h('span', { class: 'label' }, S.hosted ? 'publishing' : 'this computer') : null),
      h('div', { class: 'meta' }, 'Orchestrator · ', c.online && d ? ['up ', when(d.startedAt, 'elapsed'), ' · checked in ', when(c.seenAt || d.tickAt)] : c.seenAt ? ['last seen ', when(c.seenAt)] : 'never seen')),
    h('span', { class: `dot ${c.online ? (d?.paused ? 'unchecked' : 'ok') : 'error'}`, title: state }));
  const say = h('div', { class: 'orch-say' }, orchSentence(c));
  if (compact) return h('a', { class: 'orch compact', href: '#team' }, head, say);
  const body = [head, say];
  if (ag.length) body.push(h('div', { class: 'tree-l' }, ag.map((a) => agentRow(a))));
  else if (c.online && d) body.push(h('div', { class: 'meta orch-empty' }, d.paused ? 'All work on this computer is paused.' : d.queued ? 'Starting the next task…' : 'No agent is working right now.'));
  const needs = d?.needsYou || [];
  const reps = d?.reports || [];
  if (needs.length || reps.length) {
    const k = `rep:${c.name}`;
    const det = h('details', { class: 'reports', 'data-k': k, open: openKeys.has(k) || (!openKeys.has('~' + k) && needs.length > 0) },
      h('summary', null, ico('chev', 'chev', 12), 'Reports', h('span', { class: 'cnt' }, needs.length + reps.length), needs.length ? h('span', { class: 'cnt attn' }, `${needs.length} need you`) : null),
      needs.map((x) => reportRow(x, c)), reps.map((x) => reportRow(x, c)));
    det.addEventListener('toggle', () => (det.open ? (openKeys.add(k), openKeys.delete('~' + k)) : (openKeys.delete(k), openKeys.add('~' + k))));
    body.push(det);
  }
  return h('section', { class: 'orch' }, body);
}

/** You, at the top of the tree: everything your orchestrators report, in one card. */
function youCard() {
  const comps = S.computers || [];
  const online = comps.filter((c) => c.online);
  const ag = allAgents();
  const need = online.reduce((n, c) => n + (c.data?.blocked || 0), 0);
  const done = online.reduce((n, c) => n + (c.data?.delivered24h || 0), 0);
  const projects = new Set(ag.map((a) => a.repo));
  return h('div', { class: 'you' },
    h('span', { class: 'av you-av', 'aria-hidden': 'true' }, ico('you', '', 18)),
    h('div', { class: 'grow' },
      h('div', { class: 'you-t' }, ag.length ? `${plural(ag.length, 'agent')} working` : 'All quiet', ' ', h('span', { class: 'muted' }, `in ${plural(projects.size, 'project')} on ${online.length}/${plural(comps.length, 'computer')}`)),
      h('div', { class: 'you-k' },
        h('button', { type: 'button', class: `kchip${need ? ' attn' : ''}`, onclick: () => showTasks('blocked') }, h('b', null, need), ' need you'),
        h('button', { type: 'button', class: 'kchip', onclick: () => showTasks('done') }, h('b', null, done), ' delivered today'))));
}

const teamBy = () => { try { return localStorage.getItem('teamBy') || 'computer'; } catch { return 'computer'; } };
function teamView() {
  const by = teamBy();
  const seg = (k, label) => h('button', { type: 'button', class: `seg-b${by === k ? ' on' : ''}`, 'aria-pressed': String(by === k), onclick: () => { try { localStorage.setItem('teamBy', k); } catch {} render(true); } }, label);
  const top = [youCard(), h('div', { class: 'seg', role: 'group', 'aria-label': 'Group agents by' }, seg('computer', 'By computer'), seg('project', 'By project'))];
  if (by === 'project') {
    const ag = allAgents();
    const names = [...new Set([...(S.repos || []).map((r) => r.name), ...ag.map((a) => a.repo)])].filter((n) => ag.some((a) => a.repo === n));
    return h('div', { class: 'team' }, top,
      names.length ? names.map((n) => h('section', { class: 'orch' },
        h('a', { class: 'orch-h', href: `#project/${encodeURIComponent(n)}` }, h('span', { class: 'av pc', 'aria-hidden': 'true' }, ico('repo', '', 18)), h('div', { class: 'grow' }, h('b', null, n), h('div', { class: 'meta' }, S.repos?.find((r) => r.name === n)?.remote || '')), h('span', { class: 'cnt' }, ag.filter((a) => a.repo === n).length), ico('chev', 'muted')),
        h('div', { class: 'tree-l' }, ag.filter((a) => a.repo === n).map((a) => agentRow(a, { showComputer: true, showRepo: false })))))
        : h('div', { class: 'box' }, h('div', { class: 'empty' }, 'No agent is working in any project right now.')));
  }
  const comps = [...(S.computers || [])].sort((a, b) => Number(b.online) - Number(a.online));
  return h('div', { class: 'team' }, top, comps.map((c) => orchestratorCard(c)),
    h('p', { class: 'muted sm', style: 'text-align:center' }, 'Add another computer on the ', h('a', { href: '#computers' }, 'Computers'), ' tab. Each one runs its own orchestrator and reports here.'));
}

// ───────── one project, like a repository page ─────────
function projectView() {
  const name = view.project;
  const r = S.repos?.find((x) => x.name === name);
  const tasks = S.tasks.filter((t) => t.repo === name);
  const ag = allAgents().filter((a) => a.repo === name);
  const blocked = tasks.filter((t) => t.status === 'blocked').sort(byNew);
  const open = tasks.filter((t) => ['inbox', 'queued'].includes(t.status)).sort(byNew);
  const done = tasks.filter((t) => t.status === 'delivered').sort(byNew);
  const ideas = (S.ideas || []).filter((i) => i.repo === name && !i.vetoed);
  const go = (hash, filter) => () => { view.repo = name; view.filter = filter || view.filter; view.q = ''; location.hash = hash; };
  // GitHub-style underline tabs: the orange one is this page; the others open the matching list for this project.
  const utab = (icon, label, n, onclick, attn) => h('button', { type: 'button', class: 'utab', 'aria-current': onclick ? null : 'page', onclick }, ico(icon, '', 16), label, n || n === 0 ? h('span', { class: `cnt${attn && n ? ' attn' : ''}` }, n) : null);
  const paused = r && !switchOn(r, 'run');
  return h('div', { class: 'proj-page' },
    h('div', { class: 'pp-h' },
      h('span', { class: 'av pc', 'aria-hidden': 'true' }, ico('repo', '', 20)),
      h('div', { class: 'grow' }, h('h1', null, name), h('div', { class: 'meta' }, r ? (r.remote || (r.hasOrigin ? 'origin' : 'local only')) : 'not found on disk'))),
    r ? h('div', { class: 'pp-tags' },
      branchChip(r.defaultBranch || 'main', 'Default branch'),
      h('span', { class: 'label' }, !r.hasOrigin ? 'local branch' : { merge: 'merges when checks pass', pr: 'opens pull requests', branch: 'keeps a branch' }[r.deliver] || r.deliver),
      paused ? h('span', { class: 'label paused' }, 'Paused') : null,
      r.deploy ? h('span', { class: 'label' }, 'deploys') : null) : null,
    h('nav', { class: 'utabs', 'aria-label': 'Project sections' },
      utab('repo', 'Overview', null, null),
      utab('queued', 'Open tasks', open.length + tasks.filter((t) => t.status === 'running').length, go('#tasks', 'open')),
      utab('blocked', 'Needs you', blocked.length, go('#tasks', 'blocked'), true),
      utab('idea', 'Ideas', ideas.length, go('#ideas')),
      utab('delivered', 'Delivered', done.length, go('#tasks', 'done'))),
    S.hosted ? null : h('button', { class: 'btn primary wide', type: 'button', onclick: () => newTask(name) }, 'New task for ', name),
    h('h2', { id: 'pp-agents' }, ico('running', ag.length ? 'spin s-running' : ''), 'Agents working', h('span', { class: 'cnt' }, ag.length)),
    ag.length ? h('div', { class: 'box agents' }, ag.map((a) => agentRow(a, { showComputer: true, showRepo: false }))) : h('div', { class: 'box' }, h('div', { class: 'empty' }, 'No agent is working here right now.')),
    blocked.length ? [h('h2', { class: 's-blocked' }, ico('blocked'), 'Needs you'), h('div', { class: 'box' }, blocked.map((t) => taskRow(t)))] : null,
    open.length ? [h('h2', null, 'Up next', h('span', { class: 'cnt' }, open.length)), h('div', { class: 'box' }, open.slice(0, 8).map((t) => taskRow(t)))] : null,
    done.length ? [h('h2', null, ico('delivered', 's-delivered'), 'Recently delivered'), h('div', { class: 'box' }, done.slice(0, 6).map((t) => taskRow(t)))] : null);
}

/** Compact list of projects for phones, like a repository list: tap one to open its page. */
function projectCards() {
  const ag = allAgents();
  return h('div', { class: 'box lis proj-cards' }, (S.repos || []).map((r) => {
    const n = ag.filter((a) => a.repo === r.name).length;
    const b = S.tasks.filter((t) => t.repo === r.name && t.status === 'blocked').length;
    return h('a', { class: `li${isArchived(r.name) ? ' archived' : ''}`, href: `#project/${encodeURIComponent(r.name)}` },
      h('span', { class: 'li-i' }, ico('repo', '', 16)),
      h('span', { class: 'grow' }, h('b', null, r.name), isArchived(r.name) ? [' ', archivedLabel()] : null, movedTo(r.name) ? [' ', movedLabel(r.name)] : null, h('div', { class: 'meta' }, r.remote || (r.hasOrigin ? 'origin' : 'local only'))),
      n ? h('span', { class: 'st s-running', title: `${n} agent${n > 1 ? 's' : ''} working` }, ico('running', 'spin', 12), n) : null,
      b ? h('span', { class: 'cnt attn', title: `${b} need you` }, b) : r.open ? h('span', { class: 'cnt' }, r.open) : null,
      ico('chev', 'muted'));
  }));
}

// ───────── phone tab bar, like the GitHub and Claude apps ─────────
const BAR = [['home', 'Home'], ['team', 'Agents'], ['projects', 'Projects'], ['tasks', 'Tasks']];
function paintTabbar(counts) {
  const cur = view.name === 'project' ? 'projects' : view.name;
  const more = !BAR.some(([k]) => k === cur);
  const ag = allAgents().length;
  const badge = { home: counts.home, team: ag || '', tasks: counts.tasks || '' };
  $('#tabbar').replaceChildren(
    ...BAR.map(([k, label]) => h('a', { href: `#${k}`, 'aria-current': cur === k ? 'page' : null }, tabIcon(k), h('span', null, label), badge[k] ? h('i', { class: `tb-n${k === 'home' ? ' attn' : ''}` }, badge[k]) : null)),
    h('button', { type: 'button', 'aria-current': more ? 'page' : null, 'aria-haspopup': 'true', onclick: openMore }, tabIcon('more'), h('span', null, 'More')));
}
function openMore() {
  const sheet = $('#sheet');
  const close = () => sheet.classList.remove('on');
  const go = (k) => () => { close(); location.hash = `#${k}`; };
  sheet.replaceChildren(
    h('div', { class: 'sheet-bg', onclick: close }),
    h('div', { class: 'sheet-in', role: 'dialog', 'aria-label': 'More' },
      h('div', { class: 'grab' }),
      navTabs().filter(([k]) => !BAR.some(([b]) => b === k)).map(([k, label]) => h('button', { type: 'button', class: 'li', onclick: go(k) }, h('span', { class: 'li-i' }, tabIcon(k)), h('span', { class: 'grow' }, label), ico('chev', 'muted'))),
      S && !S.hosted ? h('button', { type: 'button', class: 'li', onclick: () => { close(); askToggle(true); } }, h('span', { class: 'li-i' }, ico('sparkle')), h('span', { class: 'grow' }, 'Ask AI'), ico('chev', 'muted')) : null,
      S && !S.hosted ? h('button', { type: 'button', class: 'li', onclick: () => { close(); act('/api/runner', { paused: !S.computer.paused }); } }, h('span', { class: 'li-i' }, tabIcon(S.computer.paused ? 'play' : 'pause')), h('span', { class: 'grow' }, S.computer.paused ? 'Resume all work' : 'Pause all work')) : null,
      h('button', { type: 'button', class: 'li', onclick: () => { close(); $('#theme').click(); } }, h('span', { class: 'li-i' }, tabIcon('theme')), h('span', { class: 'grow' }, 'Toggle light or dark'))));
  sheet.classList.add('on');
}

// ───────── drawer ─────────
let drawerId = null;
let logTimer = null;
let logEl = null;
// The address names the open view and, while a task drawer is open, that task: #tasks/<id>.
// Opening or closing the drawer adds a history entry, so Back undoes it; reopening the link restores both.
// A project page keeps its project in the address too: #project/<name>[/<task id>].
function setUrl(name, id) {
  const at = name === 'project' && view.project ? `project/${encodeURIComponent(view.project)}` : name;
  const want = `#${at}${id ? '/' + encodeURIComponent(id) : ''}`;
  if (location.hash !== want) history.pushState(null, '', want);
}
function parseUrl() {
  const [n, ...rest] = location.hash.slice(1).split('/');
  if (n === 'project') return rest[0] ? { name: n, project: decodeURIComponent(rest[0]), id: rest[1] ? decodeURIComponent(rest.slice(1).join('/')) : null } : { name: 'projects', id: null };
  return { name: VIEWS[n] ? n : 'home', id: rest.length ? decodeURIComponent(rest.join('/')) : null };
}
/** The breadcrumb trail in the header, like GitHub's "owner / repo": autobots / Projects / <project> / <task>. The last crumb is the page you are on. */
function paintCrumbs() {
  const nav = $('#crumbs');
  if (!nav) return;
  const trail = [];
  const label = TABS.find((t) => t[0] === view.name)?.[1];
  if (view.name === 'project') {
    trail.push(['Projects', '#projects'], [view.project || '', `#project/${encodeURIComponent(view.project || '')}`]);
  } else if (view.name !== 'home' && label) trail.push([label, `#${view.name}`]);
  const t = drawerId && S && task(drawerId);
  if (t) trail.push([t.title || t.id, null]);
  const all = [['autobots', '#home'], ...trail];
  nav.replaceChildren(h('ol', null, all.map(([text, href], i) => {
    const last = i === all.length - 1;
    return h('li', null, last || !href ? h('span', { 'aria-current': last ? 'page' : null, title: text }, text) : h('a', { href, title: text }, text));
  })));
}
function closeDrawer() {
  drawerId = null;
  paintCrumbs();
  setUrl(view.name, null);
  closeChat();
  clearInterval(logTimer);
  $('#drawer').classList.remove('on');
  $('#scrim').classList.remove('on');
  $('#drawer').setAttribute('aria-hidden', 'true');
}
function openTask(id) {
  drawerId = id;
  paintCrumbs();
  setUrl(view.name, id);
  logEl = makeConsole();
  // Fold state starts fresh for each task: the output is open only while the task is running.
  dOpen.clear();
  if (task(id)?.status === 'running') dOpen.add('output');
  $('#drawer').classList.add('on');
  $('#scrim').classList.add('on');
  $('#drawer').setAttribute('aria-hidden', 'false');
  openChat(id); // before the first draw, so the Ask AI row is already in the panel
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
// A ready-to-paste prompt for a coding agent to fix this task: the request, where it stands, and what went wrong last time.
function fixPrompt(t) {
  const last = t.attempts.at(-1);
  const clip = (s, n = 1500) => (s.length > n ? s.slice(0, n) + '…' : s);
  const lines = ['Fix this issue in the ' + t.repo + ' repository.', '', 'Title: ' + t.title, '', 'Request:', (t.prompt || '').trim()];
  if (t.note) lines.push('', 'Status: ' + (STATUS[t.status] || t.status) + '. ' + t.note);
  if (last) {
    lines.push('', 'Last attempt (' + last.n + ', ' + engineName(last.engine) + (last.outcome ? ', ' + last.outcome : '') + '):');
    if (last.reason) lines.push(last.reason);
    if (last.detail) lines.push('', clip(last.detail));
  }
  lines.push('', 'Make the smallest change that fixes it, run the repository checks, and confirm the result before finishing.');
  // The marker is how autobots learns the task is done, whichever AI or computer does the fix: it watches GitHub and git for it.
  lines.push('', 'When you commit, end the commit message with this line, and put the same line in the pull request description if you open one, so autobots can tell this task is done:', 'Autobots-Task: ' + t.id);
  if (!S.hosted) lines.push('', 'Optional, once it is committed and if you can reach ' + location.origin + ' from where you run, also report it (put the commit sha in place of <sha>):', 'curl -X POST -H "x-autobots: 1" "' + location.origin + '/api/tasks/' + t.id + '/done?commit=<sha>"', 'If that fails, skip it: the line in the commit is enough.');
  return lines.join('\n');
}
async function copyFixPrompt(t, btn) {
  try {
    await navigator.clipboard.writeText(fixPrompt(t));
    relabel(btn, 'Copied!');
  } catch {
    relabel(btn, 'Copy failed');
  }
  setTimeout(() => relabel(btn, 'Copy prompt'), 1500);
}

const DEPLOY = { pending: 'Deploy waiting', running: 'Deploying', succeeded: 'Deployed', failed: 'Deploy failed', superseded: 'Deployed with a newer change' };
function deploySection(d) {
  const cls = d.state === 'succeeded' ? 's-delivered' : d.state === 'failed' ? 's-blocked' : d.state === 'running' ? 's-running' : 'muted';
  return [
    h('h3', null, 'Deploy'),
    h('div', { class: cls }, DEPLOY[d.state] || d.state, ' · ', h('span', { class: 'mono' }, d.commit.slice(0, 7)), d.startedAt ? [' · started ', when(d.startedAt)] : null, d.endedAt ? [' · ended ', when(d.endedAt)] : null),
    d.phase && d.state === 'running' ? h('div', { class: 'meta' }, d.phase) : null,
    d.reason && d.state !== 'succeeded' ? h('div', { class: 'meta' }, d.reason) : null,
    d.url ? h('div', { class: 'meta' }, h('a', { href: d.url, target: '_blank', rel: 'noreferrer' }, d.url)) : null,
    d.fixTask ? h('div', { class: 'meta' }, 'Fix queued: ', h('a', { href: '#', onclick: (e) => (e.preventDefault(), openTask(d.fixTask)) }, d.fixTask)) : null,
    d.detail ? h('pre', { class: 'log mono', style: 'max-height:160px;margin-top:6px' }, d.detail) : null,
  ];
}

// Which folded parts of the task panel are open. Kept outside renderDrawer because the panel is rebuilt on every state update.
const dOpen = new Set();
/** A folded part of the task panel: a one-line summary that opens to the full detail. */
function fold(key, title, meta, ...kids) {
  return h('details', { class: 'dfold', open: dOpen.has(key) || null, ontoggle: (e) => (e.currentTarget.open ? dOpen.add(key) : dOpen.delete(key)) },
    h('summary', null, h('span', { class: 'dfold-t' }, title), meta ? h('span', { class: 'dfold-m' }, meta) : null, h('span', { class: 'dfold-c', 'aria-hidden': 'true' }, ico('chevron', '', 12))),
    h('div', { class: 'dfold-b' }, kids));
}
let menuWired = false;
function renderDrawer() {
  const t = drawerId && task(drawerId);
  const el = $('#drawer');
  if (!t) return drawerId && closeDrawer();
  if (!menuWired) {
    menuWired = true;
    // A click anywhere outside the "more" menu closes it.
    document.addEventListener('click', (e) => { for (const m of document.querySelectorAll('.dmenu[open]')) if (!m.contains(e.target)) (m.open = false, dOpen.delete('menu')); });
  }
  const last = t.attempts.at(-1);
  const base = S.repos?.find((r) => r.name === t.repo)?.defaultBranch || 'main';
  const failedN = t.attempts.filter((a) => a.outcome && a.outcome !== 'delivered').length;

  // Actions: the one or two that move this task forward stay in view, the rest sit in the ⋯ menu.
  const acts = [];
  const menu = [];
  if (t.status === 'inbox') acts.push(h('button', { class: 'btn primary', onclick: () => act(`/api/tasks/${t.id}/approve`, {}, 'Approved') }, 'Approve'));
  if (t.status === 'blocked' || t.status === 'cancelled') acts.push(h('button', { class: 'btn primary', onclick: () => act(`/api/tasks/${t.id}/retry`, {}, 'Queued again') }, 'Retry'));
  if (t.status === 'delivered' && !t.merged && last && (last.delivered === 'branch' || last.delivered === 'pr')) acts.push(h('button', { class: 'btn primary', title: 'Rebase on the newest default branch, run the checks again and merge', onclick: () => act(`/api/tasks/${t.id}/merge`, {}, 'Merging…') }, `Merge to ${base}`));
  if (t.merged && S.repos.find((r) => r.name === t.repo)?.deploy && !['pending', 'running'].includes(t.deploy?.state)) acts.push(h('button', { class: 'btn', onclick: () => act(`/api/tasks/${t.id}/deploy`, {}, 'Deploy queued') }, t.deploy ? 'Deploy again' : 'Deploy'));
  const cancel = h('button', { class: 'btn danger', onclick: () => act(`/api/tasks/${t.id}/cancel`, {}, 'Cancelled') }, 'Cancel');
  const canCancel = ['inbox', 'queued', 'running', 'blocked'].includes(t.status);
  if (canCancel && t.status !== 'blocked') acts.push(cancel);
  if (S.hosted) acts.length = 0; // the read-only copy refuses every change, so offer none
  if (last?.prUrl) acts.push(h('a', { class: 'btn', href: last.prUrl, target: '_blank', rel: 'noreferrer', title: last.prUrl }, 'Open PR'));
  const promptBtn = (cls) => h('button', { class: cls, type: 'button', title: 'Copy a prompt that asks an agent to fix this issue', onclick: (e) => copyFixPrompt(t, e.currentTarget) }, 'Copy prompt');
  // Copy prompt is the way out of a stuck task, so it stays in view there; otherwise it moves into the menu.
  if (['blocked', 'cancelled'].includes(t.status)) acts.push(promptBtn('btn'));
  else menu.push(promptBtn('dmenu-i'));
  menu.push(h('button', { class: 'dmenu-i', type: 'button', title: 'Copy the task id', onclick: async (e) => { const b = e.currentTarget; try { await navigator.clipboard.writeText(t.id); relabel(b, 'Copied!'); } catch { relabel(b, 'Copy failed'); } setTimeout(() => relabel(b, 'Copy task id'), 1500); } }, 'Copy task id'));
  if (canCancel && t.status === 'blocked' && !S.hosted) menu.push(h('button', { class: 'dmenu-i danger', type: 'button', onclick: () => act(`/api/tasks/${t.id}/cancel`, {}, 'Cancelled') }, 'Cancel task'));
  menu.push(h('div', { class: 'dmenu-m' }, h('span', { class: 'mono' }, t.id), ' · from ', t.source));
  const more = h('details', { class: 'dmenu', open: dOpen.has('menu') || null, ontoggle: (e) => (e.currentTarget.open ? dOpen.add('menu') : dOpen.delete('menu')) },
    h('summary', { class: 'btn icon', 'aria-label': 'More actions', title: 'More actions' }, ico('more', '', 16)),
    h('div', { class: 'dmenu-p', onclick: (e) => { const d = e.currentTarget.parentNode; if (e.target.closest('.dmenu-i')) setTimeout(() => (d.open = false), 900); } }, menu));

  // What happened, in a few lines: the note first, then the facts of the latest attempt.
  const problem = last && last.outcome && last.outcome !== 'delivered' ? [last.reason || (last.detail || '').trim().split('\n').find((l) => l.trim())].filter(Boolean).map((s) => (s.length > 220 ? s.slice(0, 220) + '…' : s)) : [];
  const facts = [];
  if (t.merged) facts.push(['Merged', [`into ${t.merged.branch} · `, h('span', { class: 'mono' }, (t.merged.commit || '').slice(0, 7)), ' · ', when(t.merged.at)], 's-delivered']);
  if (last?.prUrl) facts.push(['Pull request', [h('a', { href: last.prUrl, target: '_blank', rel: 'noreferrer' }, '#' + (last.prUrl.match(/\/pull\/(\d+)/)?.[1] || last.prUrl.split('/').pop())), ' ', copyBtn(() => last.prUrl)]]);
  if (last?.files) facts.push(['Changes', [`${last.files} file${last.files > 1 ? 's' : ''}`, last.commit ? [' · ', h('span', { class: 'mono' }, last.commit.slice(0, 7))] : null]]);
  if (last?.outcome === 'delivered' || last?.verified != null) facts.push(['Checks', last.verified != null ? (last.verified ? 'Passed' : 'Failed') : 'Not run: this repo has no checks', last.verified === true ? 's-delivered' : last.verified === false ? 's-blocked' : 'muted']);
  if (problem.length) facts.push(['Error', problem.map((p, i) => h('div', { class: i ? 'mono sm' : '' }, p)), 's-blocked']);
  if (last) facts.push(['Attempt', [`${last.n} of ${t.attempts.length} · ${engineName(last.engine)}`, last.endedAt ? [' · ', when(last.endedAt)] : null]]);
  const summary = facts.length ? h('dl', { class: 'dfacts' }, facts.map(([k, v, c]) => [h('dt', null, k), h('dd', { class: c || null }, v)])) : null;

  const tl = t.attempts.map((a) => h('div', null,
    ico(a.outcome === 'delivered' ? 'delivered' : a.outcome ? 'blocked' : 'running', `${a.outcome === 'delivered' ? 's-delivered' : a.outcome ? 's-blocked' : 's-running spin'}`, 14),
    h('b', null, `Attempt ${a.n}`), ' · ', engineName(a.engine), ' · ', a.outcome || 'running', a.endedAt ? [' · ', when(a.endedAt)] : null,
    a.reason ? h('div', { class: 'meta' }, a.reason) : null,
    a.verified != null ? h('div', { class: 'meta' }, a.verified ? 'Checks passed' : 'Checks failed') : a.outcome === 'delivered' ? h('div', { class: 'meta' }, 'Not verified: this repo has no checks') : null,
    a.files ? h('div', { class: 'meta' }, `${a.files} file${a.files > 1 ? 's' : ''} changed`, a.commit ? ` · ${a.commit.slice(0, 7)}` : '', a.delivered ? ` · ${a.delivered}` : '') : null,
    a.prUrl ? h('div', { class: 'meta' }, h('a', { href: a.prUrl, target: '_blank', rel: 'noreferrer' }, a.prUrl), copyBtn(() => a.prUrl)) : null,
    a.detail ? h('div', null, copyBtn(() => a.detail), h('pre', { class: 'log mono', style: 'max-height:160px;margin-top:6px' }, a.detail)) : null,
  ));
  const noteCls = t.status === 'blocked' ? 's-blocked' : 'muted';
  const note = t.status === 'blocked' && t.ask ? h('div', { class: 's-blocked dnote' }, h('b', null, askLine(t)), h('div', { class: 'muted' }, t.ask.why)) : t.note ? h('div', { class: noteCls + ' dnote' }, t.note) : null;

  el.replaceChildren(
    h('div', { class: 'dh' },
      h('div', { class: 'dtags' }, taskBadge(t), repoTag(t.repo), h('span', { class: 'grow' }), h('button', { class: 'btn sm icon', onclick: closeDrawer, 'aria-label': 'Close' }, ico('close'))),
      h('div', { class: 'title dtitle' }, t.title),
      last?.branch || t.status === 'running' ? h('div', { class: 'meta agent-m', style: 'margin-top:6px' }, branchChip(last?.branch || `autobots/${t.id}`), h('span', { class: 'muted' }, '→ ', base)) : null,
      h('div', { class: 'dact' }, acts, h('span', { class: 'grow' }), more),
      t.phase && t.status === 'running' ? h('div', { class: 'shimmer' }) : null,
      t.phase ? h('div', { class: 'meta' }, t.phase) : null),
    h('div', { class: 'db' },
      note,
      summary,
      t.evidence?.length ? [h('h3', null, 'Screenshot'), t.evidence.map((f) => h('a', { href: `evidence/${f}`, target: '_blank' }, h('img', { class: 'shot', src: `evidence/${f}`, alt: 'Result screenshot' })))] : null,
      t.deploy ? deploySection(t.deploy) : null,
      h('div', { class: 'dfolds' },
        chatSection(),
        fold('request', 'Request', t.prompt ? null : 'not saved', t.prompt ? h('div', { class: 'prompt' }, t.prompt) : h('div', { class: 'muted dempty' }, 'No request text was saved for this task.')),
        fold('attempts', 'Attempts', t.attempts.length ? `${t.attempts.length}${failedN ? ` · ${failedN} failed` : ''}` : 'none yet', t.attempts.length ? h('div', { class: 'tl' }, tl) : h('div', { class: 'muted dempty' }, 'No attempts yet. Progress shows up here once work starts.')),
        fold('output', 'Live output', logEl?.meta, h('div', { class: 'dfold-tools' }, copyBtn(() => logEl?.plain() || '')), logEl))),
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

// ───────── dialog: connection help ─────────
// While it is open it tries to reach the runner every 10 s on its own, shows each try, says what the last failure
// most likely means, and gives the exact command that starts autobots again on that computer, ready to copy.
const RETRY_EVERY = 10; // seconds between the dialog's own tries
let tryCount = 0;
const connTries = []; // newest first, kept while the page is open so reopening the dialog shows the history
let reopenStream = null; // set by listen(): opens the live stream again if the browser gave up on it
/** Where autobots runs from. Remembered in this browser, so a page opened while autobots is down still knows. */
let launchSaved = '';
function launchInfo() {
  if (S?.launch?.dir) {
    const l = { ...S.launch, name: S.computer?.name };
    const j = JSON.stringify(l);
    if (j !== launchSaved) try { localStorage.setItem('autobots-launch', (launchSaved = j)); } catch {}
    return l;
  }
  try { return JSON.parse(localStorage.getItem('autobots-launch') || 'null'); } catch { return null; }
}
/** The commands that start autobots again, one per kind of terminal. */
function restartCommands(l) {
  const win = l?.os ? l.os === 'win32' : /Windows/i.test(navigator.userAgent);
  if (win) {
    const d = l?.dir || 'C:\\path\\to\\autobots';
    return [
      { label: 'Command Prompt', cmd: `cd /d "${d}" && run.bat`, how: 'Press Win+R, type cmd, press Enter, then paste this and press Enter.' },
      { label: 'PowerShell', cmd: `& "${d}\\run.bat"`, how: 'Paste it into any PowerShell window and press Enter.' },
      { label: 'Explorer', cmd: `${d}\\run.bat`, how: 'Paste it into the Win+R box or the File Explorer address bar and press Enter, or double-click run.bat in that folder.' },
    ];
  }
  const d = l?.dir ? `"${l.dir}"` : '~/autobots';
  return [
    { label: 'Terminal', cmd: `cd ${d} && ./run.sh`, how: 'Paste it into a terminal and press Enter. It stops any older copy, starts autobots and opens this page.' },
    { label: 'npm', cmd: `cd ${d} && npm run up`, how: 'Starts the runner only, in the foreground.' },
  ];
}
/** Replaces an element's children; like h(), skips null and flattens arrays. */
const fill = (el, ...kids) => (el.replaceChildren(), add(el, kids));
/** Copies text; on a page served over plain http from another device the clipboard API is missing, so fall back. */
async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: 'position:fixed;opacity:0' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}
/** One try at the same address the page uses (the runner here, the Worker on the hosted copy). */
async function probeRunner() {
  const t0 = performance.now();
  const ms = () => Math.round(performance.now() - t0);
  try {
    const r = await fetch('api/state', { headers: { 'x-autobots': '1' }, cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (r.headers.get('x-autobots-hosted')) hosted = true;
    if (r.status === 401) return { ok: false, kind: 'auth', ms: ms(), msg: 'Sign-in needed (HTTP 401)' };
    if (!r.ok) return { ok: false, kind: 'http', ms: ms(), msg: `Answered with an error (HTTP ${r.status})` };
    const state = await r.json();
    return { ok: true, ms: ms(), state, msg: `Answered in ${ms()} ms` };
  } catch (e) {
    if (navigator.onLine === false) return { ok: false, kind: 'offline', ms: ms(), msg: 'This device is offline' };
    if (e.name === 'TimeoutError' || e.name === 'AbortError') return { ok: false, kind: 'timeout', ms: ms(), msg: 'No answer within 8 seconds' };
    return { ok: false, kind: 'down', ms: ms(), msg: 'Nothing answered at this address' };
  }
}
/** Try now; on success bring the page back to live. Returns the try. */
async function retryConnection() {
  const t = { at: Date.now(), n: ++tryCount, ...(await probeRunner()) };
  connTries.unshift(t);
  connTries.length = Math.min(connTries.length, 8);
  if (t.ok) {
    S = t.state;
    live = true;
    lostAt = null;
    lastOkAt = Date.now();
    reopenStream?.();
    render(true);
  }
  return t;
}
const DIAGNOSIS = {
  down: (hst) => hst ? 'The hosted page did not answer. Check your internet connection, then try again.' : 'Autobots is not running on this computer, or it now uses another address. Start it again with the command below.',
  timeout: (hst) => hst ? 'The hosted page is slow to answer. It usually recovers by itself.' : 'Autobots is running but too busy to answer, or the computer is asleep. Wait a moment, or restart it with the command below.',
  offline: () => 'This device has no network connection. Reconnect to Wi-Fi or the network, and the page will catch up.',
  auth: () => 'Your sign-in ended. Sign in again to continue.',
  http: (hst) => hst ? 'The hosted page answered with an error. Try again in a minute.' : 'Autobots answered with an error. Its terminal window says why; restarting it usually fixes it.',
};

function showConnHelp() {
  let d = $('#connhelp');
  if (!d) {
    d = h('dialog', { id: 'connhelp', class: 'connhelp', 'aria-label': 'Connection to the runner' });
    document.body.append(d);
  }
  d._stop?.();
  const hst = hosted || !!S?.hosted;
  const l = launchInfo();
  const cmds = restartCommands(l);
  let pick = 0;
  let next = RETRY_EVERY;
  let paused = false;
  let probing = false;
  let closeIn = 0; // counts down after reconnecting; 0 = stay open
  let back = false; // reconnected while the dialog was open
  let prevLive = live;

  const statusEl = h('div', { class: 'ch-status', role: 'status', 'aria-live': 'polite' });
  const barFill = h('i');
  const bar = h('div', { class: 'ch-bar', 'aria-hidden': 'true' }, barFill);
  const retryBtn = h('button', { class: 'btn primary', type: 'button', title: 'Try to reach the runner now (R)', onclick: () => tryNow() }, 'Retry now');
  const pauseBtn = h('button', { class: 'btn', type: 'button', onclick: () => { paused = !paused; paint(); } });
  const diagEl = h('div', { class: 'ch-diag' });
  const triesEl = h('ol', { class: 'ch-tries', reversed: true });
  const cmdBox = h('div');

  const paintCmd = () => {
    const c = cmds[pick];
    const btn = h('button', { class: 'btn sm primary', type: 'button', onclick: async () => { relabel(btn, (await copyText(c.cmd)) ? 'Copied!' : 'Select and copy it'); setTimeout(() => relabel(btn, 'Copy'), 1500); } }, 'Copy');
    fill(cmdBox, 
      cmds.length > 1 ? h('div', { class: 'ch-tabs', role: 'tablist' }, cmds.map((x, i) => h('button', { type: 'button', role: 'tab', class: 'chip', 'aria-selected': i === pick ? 'true' : 'false', onclick: () => { pick = i; paintCmd(); } }, x.label))) : null,
      h('div', { class: 'ch-cmd' }, h('code', { class: 'mono', title: 'Click to select' , onclick: (e) => getSelection().selectAllChildren(e.currentTarget) }, c.cmd), btn),
      h('div', { class: 'muted sm' }, c.how, ' It stops any older autobots, starts a fresh one and opens the dashboard.'),
      l?.dir ? null : h('div', { class: 'muted sm' }, 'Replace the folder with the one you cloned autobots into. Once this page connects, it remembers the right folder.'));
  };

  const paint = () => {
    if (!d.open) return;
    const ok = live;
    const since = lostAt ?? pageStart;
    const last = connTries[0];
    if (ok) {
      statusEl.className = 'ch-status ok';
      fill(statusEl, h('b', null, back ? 'Reconnected. Everything is live again.' : 'Connected right now.'),
        closeIn > 0 ? h('span', { class: 'muted sm' }, ` Closing in ${closeIn}s. `, h('button', { class: 'btn sm', type: 'button', onclick: () => { closeIn = 0; paint(); } }, 'Keep open')) : null);
      bar.hidden = true;
      retryBtn.hidden = pauseBtn.hidden = true;
    } else {
      statusEl.className = 'ch-status bad';
      fill(statusEl, 
        h('b', null, 'Disconnected for ', fmtDur(Date.now() - since)),
        h('span', { class: 'muted sm' }, lastOkAt ? ` · last update ${new Date(lastOkAt).toLocaleTimeString()}` : ' · not connected since this page opened'),
        last && !last.ok ? h('div', { class: 'muted sm' }, `Try ${last.n} at ${new Date(last.at).toLocaleTimeString()}: ${last.msg}.`) : null,
        h('div', { class: 'ch-next' }, probing ? [spinner(12, 'Trying'), ' Trying to reach ', hst ? 'the hosted copy' : 'the runner', '…'] : paused ? 'Automatic tries are paused.' : ['Trying again in ', h('b', null, `${next}s`), '…']));
      bar.hidden = paused;
      barFill.style.width = `${probing ? 100 : ((RETRY_EVERY - next) / RETRY_EVERY) * 100}%`;
      retryBtn.hidden = pauseBtn.hidden = false;
      retryBtn.disabled = probing;
      relabel(pauseBtn, paused ? 'Resume auto-retry' : 'Pause auto-retry');
    }
    diagEl.hidden = ok || !last || last.ok;
    if (!diagEl.hidden) {
      fill(diagEl, h('b', null, 'Most likely: '), (DIAGNOSIS[last.kind] || DIAGNOSIS.down)(hst),
        last.kind === 'auth' ? [' ', h('button', { class: 'btn sm primary', type: 'button', onclick: () => (hst ? location.reload() : (d.close(), showLogin())) }, 'Sign in')] : null);
    }
    triesEl.replaceChildren(...connTries.map((t) => h('li', { class: t.ok ? 's-delivered' : 's-blocked' }, h('span', { class: 'mono' }, new Date(t.at).toLocaleTimeString()), ' ', ico(t.ok ? 'check' : 'close', '', 14), ' ', t.msg, t.ok ? '' : h('span', { class: 'muted' }, ` (${t.ms} ms)`))));
    triesEl.parentElement.hidden = !connTries.length;
  };

  const tryNow = async () => {
    if (probing) return;
    probing = true;
    paint();
    const t = await retryConnection();
    probing = false;
    next = RETRY_EVERY;
    if (!t.ok) paint();
    else tick1();
  };

  // Once a second: count down, try when it reaches 0, and close a few seconds after the connection is back
  // (whether this dialog's try or the page's own live stream brought it back).
  const tick1 = (count = false) => {
    if (live && !prevLive) (back = true), (closeIn = 4);
    prevLive = live;
    if (live) {
      if (count && closeIn > 0 && --closeIn === 0) return d.close();
    } else if (count && !paused && !probing && --next <= 0) return tryNow();
    paint();
  };
  const timer = setInterval(() => tick1(true), 1000);
  d._stop = () => { clearInterval(timer); d._stop = null; };
  d.addEventListener('close', () => d._stop?.(), { once: true });
  d.onkeydown = (e) => {
    if (e.target.matches('input,textarea,select') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'r' || e.key === 'R') { e.preventDefault(); tryNow(); }
    e.stopPropagation();
  };

  const li = (title, ...text) => h('li', null, h('b', null, title), ' ', ...text);
  const where = l?.name ? h('b', null, l.name) : 'your computer';
  d.replaceChildren(h('div', { class: 'ch' },
    h('div', { class: 'ch-h' }, h('b', { style: 'font-size:16px' }, hst ? 'Connection to the hosted copy' : 'Connection to the runner'), h('span', { class: 'grow' }), h('button', { class: 'btn sm icon', type: 'button', onclick: () => d.close(), 'aria-label': 'Close' }, ico('close'))),
    h('div', { class: 'ch-card' }, statusEl, bar, h('div', { class: 'ch-acts' }, retryBtn, pauseBtn, h('button', { class: 'btn', type: 'button', title: 'Reload the whole page (F5)', onclick: () => location.reload() }, 'Reload page'))),
    diagEl,
    h('div', null, h('h3', { class: 'ch-t' }, hst ? ['Start autobots on ', where, ' again'] : 'Start autobots again'),
      hst ? h('div', { class: 'muted sm', style: 'margin-bottom:6px' }, 'This copy only updates while autobots runs and publishes from that computer.') : null,
      cmdBox,
      l?.dir ? h('div', { class: 'muted sm', style: 'margin-top:4px' }, 'Autobots runs from ', h('span', { class: 'mono' }, l.dir), l.name ? [' on ', h('b', null, l.name)] : null, '.') : null),
    hst ? null : h('div', { class: 'sm' }, h('h3', { class: 'ch-t' }, 'Check the address'),
      h('div', { class: 'ch-cmd' }, h('code', { class: 'mono' }, location.origin + location.pathname), copyBtn(() => location.origin + location.pathname)),
      h('div', { class: 'muted sm' }, 'When autobots starts it prints its address. If that shows another port, open that address instead.')),
    h('details', { class: 'ch-log' }, h('summary', null, 'Recent tries'), triesEl),
    h('details', { class: 'ch-more' }, h('summary', null, 'Other causes and fixes'),
      h('ol', { style: 'margin:8px 0 0;padding-left:20px;display:grid;gap:6px' },
        li('The computer slept or hibernated.', 'The connection comes back a few seconds after it wakes. No action needed.'),
        li('Autobots just restarted.', 'After an update it is back within about 10 seconds; the countdown above will catch it.'),
        li('Another device, VPN or firewall.', 'From a phone or another PC, both must be on the same network, and a VPN, proxy or antivirus can block the port. Turn the VPN off or allow the port.'),
        li('Sign-in expired.', 'If a token is required, reload the page to sign in again.'),
        li('Still stuck?', 'Read the last lines in the autobots terminal window. The error there names the cause.')))));
  paintCmd();
  d.showModal();
  paint();
  retryBtn.focus();
}

// ───────── drafts ─────────
// Text you are typing is copied to this browser as you type. The page is rebuilt whenever the runner pushes news
// (and when the connection drops), which would otherwise empty the box; this puts it back, and it survives a reload.
const DRAFTS_KEY = 'ab-drafts';
const DRAFT_MAX_AGE = 7 * 86400000;
const DRAFT_SKIP = /token|cookie|secret|password|key/i; // never copy anything that looks like a credential
const draftStore = {
  read() { try { return JSON.parse(localStorage.getItem(DRAFTS_KEY) || '{}'); } catch { return {}; } },
  write(all) { try { Object.keys(all).length ? localStorage.setItem(DRAFTS_KEY, JSON.stringify(all)) : localStorage.removeItem(DRAFTS_KEY); } catch { /* storage full or blocked */ } },
};
const draftName = (el) => el.id || el.name || el.getAttribute('aria-label') || el.placeholder || el.tagName;
/** A key that names the same box again after the page is rebuilt: where it is, what it is called, and which of its kind. */
function draftKey(el) {
  if (!el || !(el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && el.type === 'text')) || el.readOnly || el.closest('.cmd-q, dialog, [data-nodraft]')) return null;
  const root = el.closest('#cmd') || el.closest('#view');
  if (!root) return null;
  const name = draftName(el);
  if (DRAFT_SKIP.test(`${name} ${el.placeholder || ''}`)) return null;
  const scope = root.id === 'cmd' ? 'cmd' : view.name === 'project' ? `project:${view.project || ''}` : view.name;
  const same = [...root.querySelectorAll(el.tagName)].filter((x) => draftName(x) === name);
  return `${scope}|${name}|${same.indexOf(el)}`;
}
function saveDraft(el) {
  const k = draftKey(el);
  if (!k) return;
  const all = draftStore.read();
  if (el.value.trim()) all[k] = { v: el.value, t: Date.now() };
  else delete all[k];
  draftStore.write(all);
}
/** Call after you clear a box on purpose (sent, queued), so the old text does not come back. */
function forgetDraft(el) {
  const k = draftKey(el);
  if (!k) return;
  const all = draftStore.read();
  if (k in all) (delete all[k], draftStore.write(all));
}
/** Put saved text back into any matching box in `root` that is empty. */
function restoreDrafts(root) {
  if (!root) return;
  const all = draftStore.read();
  if (!Object.keys(all).length) return;
  for (const el of root.querySelectorAll('textarea, input[type=text]')) {
    const d = all[draftKey(el)];
    if (d && !el.value) { el.value = d.v; el.dispatchEvent(new Event('input', { bubbles: true })); }
  }
}
/** Every non-empty saved draft, newest first, for the lost-connection screen. */
function savedDrafts() {
  const all = draftStore.read();
  const old = Object.keys(all).filter((k) => !(Date.now() - all[k].t < DRAFT_MAX_AGE));
  if (old.length) (old.forEach((k) => delete all[k]), draftStore.write(all));
  return Object.entries(all).filter(([, d]) => d.v?.trim()).sort((a, b) => b[1].t - a[1].t).map(([k, d]) => ({ label: k.startsWith('cmd|goal') ? 'Your prompt' : k.split('|')[1], text: d.v }));
}
document.addEventListener('input', (e) => saveDraft(e.target));

// ───────── lost connection ─────────
// A full-screen, blurred notice instead of a thin banner: nothing on the page is live, so nothing should look usable.
// It is a modal dialog, so it also sits above any other open dialog and keeps the keyboard out of the page behind it.
const LOST_GRACE_MS = 3000; // a blip shorter than this never shows it
let lostEl = null; // { d, status, since } while shown
let lostTimer = null;
let lostGrace = null;
let lostNext = RETRY_EVERY;
let lostBusy = false;
let lostHidden = null; // the outage (its start time) the user chose to hide this screen for

function syncLost() {
  clearTimeout(lostGrace);
  const since = lostAt ?? pageStart;
  if (live || !S) return closeLost();
  if (lostHidden === since) return closeLost(true);
  const wait = LOST_GRACE_MS - (Date.now() - since);
  if (wait > 0 && !lostEl) return void (lostGrace = setTimeout(syncLost, wait));
  if (!lostEl) openLost(since);
}
function closeLost(quiet) {
  clearInterval(lostTimer);
  lostTimer = null;
  if (!lostEl) return;
  const { d } = lostEl;
  lostEl = null;
  d.close();
  d.remove();
  if (!quiet && live) toast('Reconnected. Everything is live again.');
}
async function retryLost() {
  if (lostBusy || !lostEl) return;
  lostBusy = true;
  paintLost();
  const t = await retryConnection(); // on success this re-renders, which closes the screen
  lostBusy = false;
  lostNext = RETRY_EVERY;
  paintLost();
  return t;
}
function paintLost() {
  if (!lostEl) return;
  const last = connTries[0];
  const hst = hosted || !!S?.hosted;
  fill(lostEl.status,
    h('div', null, lostBusy ? [spinner(12, 'Trying'), ` Trying to reach ${hst ? 'the hosted copy' : 'the runner'}…`] : ['Retrying automatically in ', h('b', null, `${lostNext}s`), '…']),
    last && !last.ok ? h('div', { class: 'muted sm' }, `Last try ${new Date(last.at).toLocaleTimeString()}: ${last.msg}.`) : null);
  lostEl.retry.disabled = lostBusy;
}
function openLost(since) {
  const hst = hosted || !!S?.hosted;
  const target = hst ? 'the hosted copy' : 'the runner';
  const d = h('dialog', { class: 'lost', 'aria-label': `Lost connection to ${target}` });
  d.addEventListener('cancel', (e) => e.preventDefault()); // Escape must not dismiss it
  const status = h('div', { class: 'lost-status', role: 'status', 'aria-live': 'polite' });
  const retry = h('button', { class: 'btn primary', type: 'button', title: 'Try to reach it right now', onclick: () => { retryLost().then((t) => t && !t.ok && toast(`Still no connection: ${t.msg}`, true)); } }, 'Retry now');
  const drafts = savedDrafts();
  d.append(h('div', { class: 'lost-card' },
    h('div', { class: 'lost-h' }, h('span', { class: 'lost-ico', 'aria-hidden': 'true' }, ico('bolt', '', 20)), h('h2', null, lastOkAt ? `Lost connection to ${target}` : `Cannot reach ${target}`)),
    h('p', { class: 'muted' }, lastOkAt ? ['The last update came ', when(lastOkAt), '. '] : ['Nothing has connected since this page opened ', when(since), '. '], hst ? 'This copy updates again once autobots is back on that computer.' : 'The page will catch up by itself when it is back.'),
    status,
    h('div', { class: 'lost-acts' }, retry,
      h('button', { class: 'btn', type: 'button', onclick: showConnHelp, title: 'Possible causes, the restart command, and the tries so far' }, 'Why? How to fix'),
      h('button', { class: 'btn', type: 'button', title: 'Reload the whole page. Text you were typing is kept.', onclick: () => location.reload() }, 'Reload page')),
    h('div', { class: 'lost-keep' },
      h('div', null, h('b', null, ico('check'), 'Nothing you typed is lost.'), ' ', 'Text in boxes is kept on this device and comes back after a reload or restart.'),
      drafts.length ? h('div', { class: 'lost-drafts' }, drafts.slice(0, 4).map((x) => h('div', { class: 'lost-draft' }, h('span', { class: 'lost-dl muted sm' }, x.label), h('span', { class: 'lost-dt' }, x.text.length > 120 ? x.text.slice(0, 120) + '…' : x.text), copyBtn(() => x.text)))) : null),
    h('button', { class: 'lost-hide', type: 'button', onclick: () => { lostHidden = since; closeLost(true); } }, 'Hide this and look at the page anyway')));
  document.body.append(d);
  lostEl = { d, status, retry };
  lostNext = RETRY_EVERY;
  d.showModal();
  paintLost();
  retry.focus();
  clearInterval(lostTimer);
  lostTimer = setInterval(() => {
    if (!lostEl) return;
    if (live) return syncLost();
    if (!lostBusy && --lostNext <= 0) return void retryLost();
    paintLost();
  }, 1000);
}

// ───────── shell ─────────
const view ={ name: 'home' };
const TABS = [['home', 'Overview'], ['team', 'Agents'], ['tasks', 'Tasks'], ['projects', 'Projects'], ['branches', 'Branches'], ['ideas', 'Ideas'], ['providers', 'Providers'], ['stats', 'Stats'], ['computers', 'Computers'], ['activity', 'Activity'], ['onboarding', 'Setup'], ['settings', 'Settings']];
/** Once setup is finished (or on the read-only copy, which has none) the Setup tab goes away; Settings links to it instead. */
const setupHidden = () => !S.onboarding || S.onboarding.done;
/** The tabs to list in the sidebar, the More sheet and the Go to menu. The Setup page itself stays reachable at #onboarding. */
const navTabs = () => TABS.filter(([k]) => k !== 'onboarding' || !setupHidden());
// Themes. 'system' follows the OS; 'dark'/'light' are built in; the rest are custom (CSS in app.css).
const THEMES = [
  { id: 'system', name: 'Match my computer', note: 'Light or dark, whichever your system uses' },
  { id: 'dark', name: 'Midnight Coder', note: 'The classic dark look', colors: ['#0d1117', '#2f81f7', '#e6edf3'] },
  { id: 'light', name: 'Daytime Paper', note: 'Plain white, easy on sunny days', colors: ['#ffffff', '#0969da', '#1f2328'] },
  { id: 'brushed-toaster', name: 'Brushed Toaster', note: 'Grey metal, glossy blue buttons, very 2006', colors: ['#e6e6e6', '#1f5fbf', '#111111'] },
  { id: 'frosted-phone-2027', name: 'Tomorrow Phone', note: 'Soft glass cards and rounded everything', colors: ['#f2f2f7', '#007aff', '#000000'] },
  { id: 'beige-brick-box', name: 'Beige Brick Box', note: 'Grey window frames and a blue title bar, 1998 style', colors: ['#c0c0c0', '#000080', '#000000'] },
  { id: 'frosted-gummy-bear', name: 'Frosted Gummy Bear', note: 'Sky-blue glass with a soft glow', colors: ['#cfe3f3', '#1e6fd0', '#0b2540'] },
  { id: 'pea-soup-handheld', name: 'Pea Soup Handheld', note: 'Four shades of green, pixel font, no color', colors: ['#9bbc0f', '#0f380f', '#306230'] },
];
const currentTheme = () => { try { return localStorage.getItem('theme') || 'system'; } catch { return 'system'; } };
function applyTheme(id) {
  if (!id || id === 'system') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = id;
  try { localStorage.setItem('theme', id || 'system'); } catch {}
  if (view.name === 'settings') render(true);
}
function settingsView() {
  const cur = currentTheme();
  const grid = h('div', { class: 'theme-grid', role: 'group', 'aria-label': 'Theme' }, THEMES.map((t) => {
    // Swatch colors are inline so every card shows its own theme, whatever theme the page is in now.
    const sw = t.colors
      ? h('div', { class: 'sw', style: `background:${t.colors[0]};color:${t.colors[2]}`, 'aria-hidden': 'true' }, h('div', { class: 'sw-bar', style: `background:${t.colors[1]}` }), h('div', { class: 'sw-dots' }, t.colors.map((c) => h('i', { style: `background:${c}` }))))
      : h('div', { class: 'sw sw-sys', 'aria-hidden': 'true' }, h('div', { class: 'sw-bar' }));
    return h('button', { type: 'button', class: 'theme-opt', 'aria-pressed': cur === t.id ? 'true' : 'false', title: t.note, onclick: () => applyTheme(t.id) },
      sw, h('b', null, t.name), h('span', { class: 'muted sm' }, t.note));
  }));
  const ob = S.onboarding;
  return h('div', null,
    h('h2', null, 'Settings'),
    h('h3', null, 'Theme'),
    h('p', { class: 'muted sm' }, 'Pick a look. It is saved in this browser only.'),
    grid,
    ob && !S.hosted ? [
      h('h3', null, 'Setup'),
      h('p', { class: 'muted sm' }, ob.done ? 'Setup is finished. Come back to change your project folders, sign in an engine or add API keys.' : 'Setup is not finished yet.'),
      h('div', { class: 'box' }, ob.steps.map((s) => h('div', { class: 'row', style: 'padding:8px 16px;align-items:center;flex-wrap:wrap;row-gap:2px' },
        h('span', { class: `dot ${SU_DOT[s.status]}`, style: 'margin-top:0' }), h('b', { style: 'min-width:110px' }, s.label), h('span', { class: 'meta', style: 'margin:0;flex:1 1 220px;min-width:0;overflow-wrap:anywhere' }, s.detail)))),
      h('div', { style: 'margin-top:10px' }, h('a', { class: 'btn', href: '#onboarding' }, ob.done ? 'Open setup' : 'Continue setup')),
    ] : null);
}
// Inline SVG icons for the header tabs (static strings, stroke uses currentColor).
const TAB_ICONS = {
  home: '<path d="M2 7.5 8 2.5l6 5V14H10v-3.5H6V14H2z"/>',
  team: '<rect x="3.5" y="5.5" width="9" height="7" rx="2"/><path d="M8 2.5v3M1.5 9v1.5M14.5 9v1.5"/><circle cx="6.3" cy="9" r=".6" fill="currentColor"/><circle cx="9.7" cy="9" r=".6" fill="currentColor"/>',
  pause: '<path d="M5.5 3.5v9M10.5 3.5v9"/>',
  play: '<path d="M4.5 2.8v10.4L13 8z"/>',
  theme: '<circle cx="8" cy="8" r="6"/><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor"/>',
  more: '<circle cx="3.5" cy="8" r="1" fill="currentColor"/><circle cx="8" cy="8" r="1" fill="currentColor"/><circle cx="12.5" cy="8" r="1" fill="currentColor"/>',
  tasks: '<rect x="2" y="2" width="12" height="12" rx="2"/><path d="m5 8.3 2 2 4-4.3"/>',
  projects: '<path d="M2 4.5c0-.8.7-1.5 1.5-1.5h3l1.5 1.5h4.5c.8 0 1.5.7 1.5 1.5v6c0 .8-.7 1.5-1.5 1.5h-9c-.8 0-1.5-.7-1.5-1.5z"/><path d="M5.5 8.5h5M5.5 10.8h3"/>',
  ideas: '<path d="M6 12.5h4M6.5 14.5h3M8 1.8a4.2 4.2 0 0 0-2.6 7.5c.5.4.6.9.6 1.4h4c0-.5.1-1 .6-1.4A4.2 4.2 0 0 0 8 1.8z"/>',
  branches: '<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="6" r="1.5"/><path d="M4.5 5v6M11.5 7.5c0 2.5-3 2.5-7 3.5"/>',
  stats: '<path d="M2.5 13.5h11"/><path d="M4.5 11V8M8 11V4.5M11.5 11V6.5"/>',
  providers: '<path d="M6 2v3M10 2v3M4 5h8v2.5a4 4 0 0 1-8 0zM8 11.5V14"/>',
  computers: '<rect x="2" y="2.5" width="12" height="8.5" rx="1.5"/><path d="M6 14h4M8 11v3"/>',
  activity: '<path d="M1.5 8h3l2-4.5 3 9 2-4.5h3"/>',
  onboarding: '<path d="M2.5 4.2l1.2 1.2 2-2.2M2.5 9.2l1.2 1.2 2-2.2M8 4.5h5.5M8 9.5h5.5M2.5 13h11"/>',
  settings: '<circle cx="8" cy="8" r="2.2"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.3 3.3l1.4 1.4M11.3 11.3l1.4 1.4M3.3 12.7l1.4-1.4M11.3 4.7l1.4-1.4"/>',
};
const tabIcon = (k) => {
  const s = document.createElement('span');
  s.className = 'ico';
  s.setAttribute('aria-hidden', 'true');
  for (const [n, d] of Object.entries(TAB_ICONS)) ICONS[n] ??= d;
  s.append(ico(k, '', 16));
  return s;
};
// ───────── first-run setup ─────────
// The Setup tab: pick the folders that hold your git projects (with a scan of this computer), get the engines
// signed in, and add API keys. Everything the user types or finds lives in SU, so the page can be rebuilt
// by a state push without losing a half-typed key or a finished scan.
const SU = { scan: null, scanId: 0, picked: new Set(), preselected: 0, path: '', keys: {}, busy: new Set(), results: {}, allKeys: false, timer: 0, repo: '', task: '', queued: null };
const SU_DOT = { ok: 'ok', warn: 'unchecked', todo: 'error' };

function suRepaint() { if (view.name === 'onboarding') render(true); }

function suPoll() {
  clearTimeout(SU.timer);
  if (!SU.scanId) return;
  api(`/api/onboarding/scan?id=${SU.scanId}`).then(({ scan }) => {
    if (!scan) return;
    SU.scan = scan;
    if (scan.state !== 'running' && SU.preselected !== scan.id) {
      // First look at a finished scan: tick the folders that hold the most projects, so one click is enough.
      SU.preselected = scan.id;
      SU.picked = new Set(scan.suggestions.filter((s) => s.count >= 2).slice(0, 5).map((s) => s.dir));
      if (!SU.picked.size && scan.suggestions[0]) SU.picked.add(scan.suggestions[0].dir);
    }
    suRepaint();
    if (scan.state === 'running') SU.timer = setTimeout(suPoll, 700);
  }).catch(() => { SU.timer = setTimeout(suPoll, 2000); });
}
async function suScan(mode, path = '') {
  try {
    const { id } = await api('/api/onboarding/scan', { mode, path });
    SU.scanId = id;
    SU.scan = { id, mode, state: 'running', dirs: 0, repos: [], suggestions: [], truncated: false, from: [] };
    SU.picked = new Set();
    suRepaint();
    suPoll();
  } catch (e) { toast(e.message, true); }
}
async function suSaveRoots(roots, msg) {
  try {
    const r = await api('/api/onboarding/roots', { roots });
    toast(msg || `Saved. ${r.repos} project${r.repos === 1 ? '' : 's'} found.`);
    SU.picked = new Set();
  } catch (e) { toast(e.message, true); }
  suRepaint();
}
async function suSaveKey(p, name) {
  const k = `${p.id}:${name}`;
  const value = (SU.keys[k] || '').trim();
  if (!value) return toast(`Paste the ${name} first`, true);
  SU.busy.add(p.id);
  suRepaint();
  try {
    const r = await api(`/api/providers/${p.id}/key`, { var: name, value });
    delete SU.keys[k];
    const hl = r.health;
    SU.results[p.id] = hl?.status === 'ok' ? { ok: true, text: `works, ${hl.latencyMs} ms` } : r.missing?.length ? { ok: true, text: `saved; still needs ${r.missing.join(', ')}` } : { ok: false, text: hl?.lastError?.message || hl?.status || 'no answer' };
    if (hl?.status === 'ok') toast(`${p.name} works`);
    else if (!r.missing?.length) toast(`${p.name}: saved, but the test failed (${SU.results[p.id].text})`, true);
  } catch (e) { toast(e.message, true); }
  SU.busy.delete(p.id);
  suRepaint();
}

function suCard(step, title, ...kids) {
  return h('div', { class: 'box', 'data-step': step?.id || null },
    h('div', { class: 'box-h' }, step ? h('span', { class: `dot ${SU_DOT[step.status]}`, style: 'margin-top:0', title: step.status === 'ok' ? 'Done' : step.status === 'warn' ? 'Optional' : 'To do' }) : null, h('span', { class: 'grow' }, title), step ? h('span', { class: `pill ${step.status === 'ok' ? 'ok' : step.status === 'todo' ? 'bad' : 'warn'}` }, step.status === 'ok' ? 'Done' : step.status === 'todo' ? 'To do' : 'Optional') : null),
    h('div', { class: 'stack', style: 'padding:12px 16px' }, ...kids));
}

function suFolders(ob) {
  const sc = SU.scan;
  const roots = ob.roots;
  const current = h('div', { class: 'stack' }, roots.map((d) => h('div', { class: 'row', style: 'align-items:center;border:0;padding:0' },
    h('span', { class: 'mono grow', style: 'overflow-wrap:anywhere' }, d),
    h('button', { class: 'btn sm', type: 'button', disabled: roots.length < 2 || null, title: roots.length < 2 ? 'Keep at least one folder' : 'Stop looking for projects here', onclick: () => suSaveRoots(roots.filter((x) => x !== d), 'Folder removed') }, 'Remove'))));
  const path = h('input', { type: 'text', placeholder: ob.platform === 'win32' ? 'C:\\Users\\you\\code' : '/home/you/code', 'aria-label': 'Folder path', value: SU.path, style: 'flex:1;min-width:180px', oninput: (e) => { SU.path = e.target.value; }, onkeydown: (e) => { if (e.key === 'Enter') suScan('folder', SU.path); } });
  const scanning = sc?.state === 'running';
  const sug = sc?.suggestions || [];
  const pickedList = [...SU.picked];
  const results = !sc ? null : h('div', { class: 'stack', 'aria-live': 'polite' },
    h('div', { class: 'meta' }, scanning ? [spinner(13, 'Scanning'), ` Looking… ${sc.repos.length} project${sc.repos.length === 1 ? '' : 's'} so far in ${sc.dirs} folders`] : `Found ${sc.repos.length} project${sc.repos.length === 1 ? '' : 's'} in ${sc.dirs} folders${sc.truncated ? ' (stopped at the time limit; scan a smaller folder for the rest)' : ''}.`),
    sug.length ? h('div', { class: 'box' }, sug.slice(0, 40).map((s) => {
      const id = `su-${btoa(unescape(encodeURIComponent(s.dir))).replace(/\W/g, '').slice(0, 24)}`;
      const known = roots.includes(s.dir);
      return h('label', { class: 'row', for: id, style: 'padding:8px 12px;align-items:center;font-weight:400;display:flex;gap:10px' },
        h('input', { id, type: 'checkbox', style: 'width:auto', checked: known || SU.picked.has(s.dir) || null, disabled: known || null, onchange: (e) => { if (e.target.checked) SU.picked.add(s.dir); else SU.picked.delete(s.dir); suRepaint(); } }),
        h('div', { class: 'grow' }, h('div', { class: 'mono', style: 'overflow-wrap:anywhere' }, s.dir), h('div', { class: 'meta' }, `${s.count} project${s.count === 1 ? '' : 's'}: ${s.sample.join(', ')}${s.count > s.sample.length ? ', …' : ''}`)),
        known ? h('span', { class: 'pill ok' }, 'In use') : null);
    })) : (scanning ? null : h('div', { class: 'meta' }, 'No git projects found there. Try another folder, or scan the whole computer.')),
    pickedList.length ? h('div', null, h('button', { class: 'btn primary', type: 'button', onclick: () => suSaveRoots([...new Set([...roots, ...pickedList])]) }, `Add ${pickedList.length} folder${pickedList.length === 1 ? '' : 's'}`), ' ',
      h('button', { class: 'btn', type: 'button', title: 'Use only the ticked folders and stop looking in the current ones', onclick: () => suSaveRoots(pickedList) }, 'Use only these')) : null);
  return [
    h('div', { class: 'meta' }, 'Autobots works on the git projects inside these folders (each project is a folder that has a .git inside, up to two levels down).'),
    current,
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' },
      h('button', { class: 'btn primary', type: 'button', disabled: scanning || null, onclick: () => suScan('common') }, 'Scan this computer for git projects'),
      h('button', { class: 'btn', type: 'button', disabled: scanning || null, title: 'Walks every drive: can take a few minutes', onclick: () => suScan('drive') }, 'Scan every drive (slow)'),
      scanning ? h('button', { class: 'btn', type: 'button', onclick: () => api('/api/onboarding/scan/cancel', {}).then(suPoll) }, 'Stop') : null),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, path,
      h('button', { class: 'btn', type: 'button', disabled: scanning || !SU.path.trim() || null, onclick: () => suScan('folder', SU.path) }, 'Scan this folder'),
      h('button', { class: 'btn', type: 'button', disabled: !SU.path.trim() || null, title: 'Add it as a project folder without scanning', onclick: () => suSaveRoots([...new Set([...roots, SU.path.trim()])]).then(() => { SU.path = ''; suRepaint(); }) }, 'Add this folder')),
    results,
  ];
}

/** A shell command the user can copy, with its button. */
function suCmd(text) {
  return h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' }, h('code', { class: 'mono', style: 'overflow-wrap:anywhere;flex:1;min-width:0' }, text), copyBtn(() => text));
}

function suBasics(ob) {
  return [
    h('div', { class: 'meta' }, `Checked on this computer (${ob.os}). Node.js and Git are required; the GitHub CLI lets autobots open pull requests and read CI results.`),
    (ob.basics || []).map((b) => h('div', { class: 'stack', style: 'gap:4px' },
      h('div', { class: 'row', style: 'align-items:center;border:0;padding:0' }, h('span', { class: `dot ${b.ok ? 'ok' : b.required ? 'error' : 'unchecked'}`, style: 'margin-top:0' }), h('b', { style: 'min-width:110px' }, b.label), h('span', { class: 'meta', style: 'margin:0' }, b.detail)),
      b.ok ? null : suCmd(b.fix))),
  ];
}

function suEngines(ob) {
  const help = ob.engineHelp || [];
  return [
    h('div', { class: 'meta' }, 'Engines are the coding agent CLIs that write the code. One ready engine is enough to start. After installing, sign in once in a terminal, then reload this page.'),
    S.engines.map((e) => h('div', { class: 'row', style: 'align-items:center;border:0;padding:0' }, engineHead(e))),
    help.map((g) => h('div', { class: 'box', 'data-engine-help': g.name }, h('div', { class: 'stack', style: 'padding:10px 14px' },
      h('div', { class: 'row', style: 'align-items:center;border:0;padding:0' }, h('b', { class: 'grow' }, g.label), h('a', { class: 'btn sm', href: g.docs, target: '_blank', rel: 'noopener noreferrer' }, 'Docs')),
      g.install ? [h('div', { class: 'meta' }, `1. Install it on ${ob.os}:`), suCmd(g.install)] : null,
      h('div', { class: 'meta' }, `${g.install ? '2. ' : ''}Sign in: ${g.signIn}.`)))),
    h('div', { class: 'meta' }, 'Subscription accounts (optional): link Claude or ChatGPT so the dashboard shows how much of the plan is used, and can pause an engine at a spend cap.'),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' },
      h('button', { class: 'btn', type: 'button', onclick: () => addAccount('claude') }, 'Sign in to Claude'),
      h('button', { class: 'btn', type: 'button', onclick: () => addAccount('codex') }, 'Sign in to ChatGPT (Codex)'),
      (S.accounts || []).length ? h('span', { class: 'muted sm' }, `Linked: ${S.accounts.map((a) => a.label).slice(0, 4).join(', ')}`) : null),
  ];
}

async function suQueue() {
  const prompt = SU.task.trim();
  if (!SU.repo) return toast('Pick a project first', true);
  if (!prompt) return toast('Pick an idea or describe the task', true);
  try {
    const { id } = await api('/api/tasks', { repo: SU.repo, prompt });
    SU.queued = { id, repo: SU.repo };
    SU.task = '';
    toast(`Queued on ${SU.repo}`);
  } catch (e) { toast(e.message, true); }
  suRepaint();
}

function suFirstTask(ob) {
  const repos = S.repos || [];
  if (!repos.length) return [h('div', { class: 'meta' }, 'Pick a project folder in step 2 first; then give autobots something small to do here.')];
  if (!SU.repo || !repos.some((r) => r.name === SU.repo)) SU.repo = repos[0].name;
  return [
    h('div', { class: 'meta' }, 'Start small to see the whole loop: autobots works in its own branch, runs the project\'s checks, and shows every attempt. Nothing lands without passing.'),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' },
      h('label', { class: 'muted sm', for: 'su-repo' }, 'Project'),
      h('select', { id: 'su-repo', onchange: (e) => { SU.repo = e.target.value; } }, repos.map((r) => h('option', { value: r.name, selected: r.name === SU.repo || null }, r.name)))),
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap' }, (ob.starters || []).map((t) => h('button', { class: `btn sm${SU.task === t.prompt ? ' primary' : ''}`, type: 'button', title: t.prompt, onclick: () => { SU.task = t.prompt; suRepaint(); } }, t.title))),
    h('textarea', { rows: 3, 'aria-label': 'First task', placeholder: 'Pick an idea above, or describe what you want done', value: SU.task, oninput: (e) => { SU.task = e.target.value; } }),
    h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap' },
      h('button', { class: 'btn primary', type: 'button', onclick: suQueue }, 'Queue this task'),
      SU.queued ? h('span', { class: 'meta s-ok', role: 'status' }, `Queued on ${SU.queued.repo}. `, h('a', { href: '#tasks' }, 'Watch it on the Tasks tab')) : null),
  ];
}

function suKeys() {
  const need = S.providers.filter((p) => p.health.status === 'no-key');
  const have = S.providers.filter((p) => p.health.status !== 'no-key' && p.health.status !== 'disabled');
  const shown = SU.allKeys ? need : need.slice(0, 5);
  const row = (p) => {
    const res = SU.results[p.id];
    const busy = SU.busy.has(p.id);
    return h('div', { class: 'box', 'data-provider': p.id }, h('div', { class: 'stack', style: 'padding:10px 14px' },
      h('div', { class: 'row', style: 'align-items:center;border:0;padding:0' }, h('b', { class: 'grow' }, p.name), p.limits ? h('span', { class: 'muted sm' }, p.limits) : null,
        p.signup ? h('a', { class: 'btn sm', href: p.signup, target: '_blank', rel: 'noopener noreferrer' }, 'Get a key') : null),
      p.missing.map((v) => h('form', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center', onsubmit: (e) => { e.preventDefault(); suSaveKey(p, v); } },
        h('span', { class: 'mono muted sm', style: 'min-width:120px' }, v),
        h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', 'data-nodraft': '', placeholder: 'paste it here', 'aria-label': `${p.name} ${v}`, value: SU.keys[`${p.id}:${v}`] || '', style: 'flex:1;min-width:160px', oninput: (e) => { SU.keys[`${p.id}:${v}`] = e.target.value; } }),
        h('button', { class: 'btn sm primary', type: 'submit', disabled: busy || null }, busy ? 'Testing…' : 'Save and test'))),
      res ? h('div', { class: `meta ${res.ok ? 's-ok' : 's-failed'}`, role: 'status' }, `${p.name}: ${res.text}`) : null));
  };
  return [
    h('div', { class: 'meta' }, 'A key lets autobots plan work and answer questions through that provider. Several have a free tier. Keys are saved only in data/keys.json on this computer, and tested right away.'),
    have.length ? h('div', { class: 'meta' }, h('b', { class: 's-ok' }, 'With a key: '), have.map((p) => p.name).join(', ')) : null,
    shown.map(row),
    need.length > 5 ? h('div', null, h('button', { class: 'btn sm', type: 'button', onclick: () => { SU.allKeys = !SU.allKeys; suRepaint(); } }, SU.allKeys ? 'Show fewer providers' : `Show all ${need.length} providers`)) : null,
    !need.length ? h('div', { class: 'meta' }, 'Every provider already has its key.') : null,
  ];
}

function setupView() {
  const ob = S.onboarding;
  if (!ob) return h('div', { class: 'box' }, h('div', { class: 'empty' }, 'Setup is not available on this copy.'));
  const by = Object.fromEntries(ob.steps.map((s) => [s.id, s]));
  const todo = ob.steps.filter((s) => s.status === 'todo').length;
  return h('div', { class: 'stack' },
    h('h2', null, 'Setup'),
    h('p', { class: 'muted sm' }, ob.done ? 'Setup was finished. You can come back here any time to change folders or add keys.' : 'A few steps get autobots working: where your projects are, a coding engine, optionally API keys, and a first task. Nothing here is permanent.'),
    ob.next ? h('div', { class: 'bn warn', role: 'status', 'data-next': '' }, h('b', null, 'Next: '), ob.next) : null,
    h('div', { class: 'box' }, ob.steps.map((s) => h('div', { class: 'row', style: 'padding:8px 16px;align-items:center;flex-wrap:wrap;row-gap:2px' },
      h('span', { class: `dot ${SU_DOT[s.status]}`, style: 'margin-top:0' }), h('b', { style: 'min-width:110px' }, s.label), h('span', { class: 'meta', style: 'margin:0;flex:1 1 220px;min-width:0;overflow-wrap:anywhere' }, s.detail)))),
    by.basics && by.basics.status !== 'ok' ? suCard(by.basics, 'Before you start', ...suBasics(ob)) : null,
    suCard(by.folders, '1. Your project folders', ...suFolders(ob)),
    suCard(by.engines, '2. Engines and accounts', ...suEngines(ob)),
    suCard(by.providers, '3. API keys', ...suKeys()),
    suCard(by.firstTask, '4. A first task', ...suFirstTask(ob)),
    h('div', { style: 'display:flex;gap:10px;align-items:center;flex-wrap:wrap' },
      h('button', { class: 'btn primary', type: 'button', onclick: async () => { try { if (!ob.done) { await api('/api/onboarding/done', {}); toast('Setup finished. You can find it again in Settings.'); } location.hash = ob.done ? '#settings' : '#home'; } catch (e) { toast(e.message, true); } } }, ob.done ? 'Back to settings' : todo ? 'Skip for now' : 'Finish setup'),
      h('span', { class: 'muted sm' }, 'Prefer the terminal? Run "npm run onboard".')));
}

const VIEWS = { home: homeView, team: teamView, project: projectView, tasks: tasksView, projects: projectsView, branches: branchesView, ideas: ideasView, providers: providersView, stats: statsView, computers: computersView, activity: activityView, onboarding: setupView, settings: settingsView };
let lastSig = '';
let cmdBuilt = false;

// The top box. It works on ONE project, found from what you write ("In Hexalt, add…"), from the project page you are on, or from the
// picker. When none is named it asks "In which project?" with suggestions. Queued work may come back with a few questions from the
// AI first. Words like "all projects" plan a goal across every repo.
const CMD = { repo: '', last: '', mode: 'work', sig: '', set: null, paint: null };
const CMD_ALL = '*';
function buildCmd() {
  if (cmdBuilt) return;
  cmdBuilt = true;
  try {
    CMD.last = localStorage.getItem('ab-cmd-repo') || ''; // only a suggestion: a sentence that names no project is never sent to it unasked
    CMD.mode = localStorage.getItem('ab-cmd-mode') === 'ask' ? 'ask' : 'work';
  } catch { /* ignore */ }
  const scope = h('select', { id: 'cmd-scope', 'aria-label': 'Which project is this for?' });
  const seg = h('div', { class: 'ask-seg', role: 'group', 'aria-label': 'What to do' });
  const ta = h('textarea', { id: 'goal', rows: 2, 'aria-label': 'Describe what you want' });
  const btn = h('button', { class: 'btn primary', type: 'submit' });
  const qbox = h('div', { class: 'cmd-q', hidden: true });
  const chipsEl = h('div', { class: 'chips' });
  const fit = () => ((ta.style.height = 'auto'), (ta.style.height = Math.min(180, ta.scrollHeight) + 'px'));
  const clear = () => ((ta.value = ''), forgetDraft(ta)); // sent on purpose: the saved copy must not come back
  const all = () => CMD.repo === CMD_ALL;
  let pending = null; // questions the AI asked: { repo, text, qs }

  const paint = () => {
    const repos = (S?.repos || []).map((r) => r.name);
    if (CMD.repo && CMD.repo !== CMD_ALL && S && !repos.includes(CMD.repo)) CMD.repo = '';
    if (CMD.repo === CMD_ALL && !pending && !CMD.keepAll) CMD.repo = ''; // "all projects" is never the starting point
    const sig = repos.join('|');
    if (sig !== CMD.sig) {
      CMD.sig = sig;
      scope.replaceChildren(h('option', { value: '' }, 'Project: detect from what I write'), ...repos.map((n) => h('option', { value: n }, n)), h('option', { value: CMD_ALL }, 'All projects (plan across every repo)'));
    }
    scope.value = CMD.repo;
    seg.replaceChildren(...[['work', 'Queue work'], ['ask', 'Ask']].map(([k, label]) => h('button', { type: 'button', 'aria-pressed': CMD.mode === k ? 'true' : 'false', onclick: () => { CMD.mode = k; try { localStorage.setItem('ab-cmd-mode', k); } catch { /* ignore */ } pending = null; paint(); ta.focus(); } }, label)));
    seg.hidden = all();
    const name = CMD.repo && !all() ? CMD.repo : '';
    ta.placeholder = !CMD.repo ? 'Tell the bots what to do or ask a question. Name the project, e.g. "In Hexalt, add a dark mode toggle"' : all() ? 'Tell the bots what to do across all your projects… e.g. "Ensure all projects have a version defined like V1.0.0"' : CMD.mode === 'ask' ? `Ask about ${name}… e.g. "How does login work here?"` : `What should the bots do in ${name}?`;
    btn.textContent = all() ? 'Plan it' : CMD.mode === 'ask' ? 'Ask' : 'Queue it';
    btn.disabled = false;
    chipsEl.hidden = !all();
    qbox.hidden = !pending;
    if (pending) (pending.pick ? drawPicker : drawQuestions)();
  };
  CMD.set = (repo) => {
    if (!repo || repo === CMD.repo) return;
    CMD.repo = repo;
    pending = null;
    paint();
  };
  CMD.paint = paint;
  // Picking "All projects" is a deliberate choice for this visit only; it is not remembered.
  scope.onchange = () => {
    CMD.repo = scope.value;
    CMD.keepAll = CMD.repo === CMD_ALL;
    pending = null;
    if (CMD.repo && CMD.repo !== CMD_ALL) remember(CMD.repo);
    paint();
    ta.focus();
  };
  const remember = (repo) => {
    CMD.last = repo;
    try { localStorage.setItem('ab-cmd-repo', repo); } catch { /* ignore */ }
  };

  const queued = (r) => toast(`Queued: ${r.title}`, false, { label: 'Open', run: () => openTask(r.id) });
  function drawQuestions() {
    const inputs = pending.qs.map((q) => h('label', { class: 'cmd-qi' }, h('span', null, q), h('input', { type: 'text', placeholder: 'Your answer' })));
    const go = async (skip) => {
      const answers = pending.qs.map((q, i) => ({ q, a: inputs[i].querySelector('input').value.trim() })).filter((x) => x.a);
      qbox.querySelectorAll('button').forEach((b) => (b.disabled = true));
      try {
        const r = await api('/api/intake', { repo: pending.repo, text: pending.text, answers, skip });
        pending = null;
        clear();
        fit();
        paint();
        queued(r);
      } catch (x) {
        toast(x.message, true);
        qbox.querySelectorAll('button').forEach((b) => (b.disabled = false));
      }
    };
    qbox.replaceChildren(
      h('div', { class: 'cmd-qh' }, h('b', { class: 'ico-l' }, ico('sparkle'), `A few questions before this is queued for ${pending.repo}`), h('span', { class: 'muted sm' }, 'Answer what you can; blank ones are skipped.')),
      ...inputs,
      h('div', { class: 'cmd-qa' },
        h('button', { type: 'button', class: 'btn primary sm', onclick: () => go(false) }, 'Send answers & queue'),
        h('button', { type: 'button', class: 'btn sm', title: 'Queue exactly what you wrote, without the questions', onclick: () => go(true) }, 'Skip, queue as written'),
        h('button', { type: 'button', class: 'btn sm', onclick: () => { pending = null; paint(); ta.focus(); } }, 'Cancel')));
    qbox.querySelectorAll('input').forEach((i) => i.addEventListener('keydown', (e) => e.key === 'Enter' && (e.preventDefault(), go(false))));
  }

  // Projects to offer when the text names none: the ones it hints at, the one you are looking at, then the most recently used.
  const suggest = (hints) => {
    const names = (S?.repos || []).map((r) => r.name);
    const recent = [...(S?.tasks || [])].sort((a, b) => b.created - a.created).map((t) => t.repo);
    const out = [];
    for (const n of [...hints, view.name === 'project' ? view.project : '', CMD.last, ...recent]) if (n && names.includes(n) && !out.includes(n)) out.push(n);
    return out.slice(0, 5);
  };
  function drawPicker() {
    const choose = (repo) => {
      if (repo !== CMD_ALL) remember(repo);
      go(repo, pending.text);
    };
    const pick = h('select', { 'aria-label': 'Which project?', onchange: (e) => e.target.value && choose(e.target.value) }, h('option', { value: '' }, 'Pick a project…'), ...(S?.repos || []).map((r) => h('option', { value: r.name }, r.name)), h('option', { value: CMD_ALL }, 'All projects (plan across every repo)'));
    qbox.replaceChildren(
      h('div', { class: 'cmd-qh' }, h('b', { class: 'ico-l' }, ico('sparkle'), 'In which project?'), h('span', { class: 'muted sm' }, 'Your text did not name one. Next time, start with it: "In Hexalt, …"')),
      pending.suggestions.length ? h('div', { class: 'chips' }, pending.suggestions.map((n) => h('button', { type: 'button', class: 'chip', onclick: () => choose(n) }, n))) : null,
      h('div', { class: 'cmd-qa' }, pick, h('button', { type: 'button', class: 'btn sm', onclick: () => { pending = null; paint(); ta.focus(); } }, 'Cancel')));
  }

  // Send `text` to `repo` (or, when repo is CMD_ALL, plan it across every project).
  async function go(repo, text) {
    pending = null;
    btn.disabled = true;
    try {
      if (repo === CMD_ALL) {
        await api('/api/goals', { text });
        toast('Planning across your repos…');
        clear();
      } else if (CMD.mode === 'ask') {
        clear();
        askToggle(true);
        askSend(`About the "${repo}" project: ${text}`);
      } else {
        btn.textContent = `Reading ${repo}…`;
        const r = await api('/api/intake', { repo, text });
        if (r.questions) pending = { repo, text, qs: r.questions };
        else (clear(), queued(r));
      }
      fit();
    } catch (x) {
      toast(x.message, true);
    } finally {
      paint();
    }
  }

  const submit = async (e) => {
    e?.preventDefault();
    const text = ta.value.trim();
    if (!text || pending) return;
    btn.disabled = true;
    let found = { repo: null, all: false, candidates: [] };
    try { found = await api('/api/route', { text }); } catch { /* no answer: fall back to the picker below */ }
    const repo = found.all ? CMD_ALL : found.repo || CMD.repo; // a project named in the text wins over the one selected above
    if (repo) return go(repo, text);
    pending = { pick: true, text, suggestions: suggest(found.candidates || []) };
    paint();
  };
  ta.addEventListener('input', fit);
  ta.addEventListener('keydown', (e) => e.key === 'Enter' && !e.shiftKey && (e.preventDefault(), submit()));
  for (const c of ['Ensure all projects have a version defined like V1.0.0', 'Add a README to every repo that lacks one', 'Add a LICENSE file where missing', 'Fix any failing CI']) chipsEl.append(h('button', { type: 'button', class: 'chip', onclick: () => ((ta.value = c), fit(), ta.focus()) }, c));
  $('#cmd').replaceChildren(h('div', { class: 'cmd-top' }, scope, seg), h('form', { onsubmit: submit }, h('div', { class: 'grow' }, ta), btn), qbox, chipsEl);
  paint();
}

// The sidebar sticks just under the header, so tell the CSS how tall the header is right now.
function sizeHeader() {
  const hh = $('.hdr')?.offsetHeight;
  if (hh) document.documentElement.style.setProperty('--hdr-h', `${hh}px`);
}
addEventListener('resize', sizeHeader);

// Show or hide the sidebar (desktop); the choice is remembered on this device.
function initSidebar() {
  const btn = $('#sidebtn');
  const set = (off) => {
    document.body.classList.toggle('side-off', off);
    btn.setAttribute('aria-expanded', String(!off));
    try { localStorage.setItem('ab-side-off', off ? '1' : '0'); } catch { /* ignore */ }
  };
  let off = false;
  try { off = localStorage.getItem('ab-side-off') === '1'; } catch { /* ignore */ }
  document.body.classList.toggle('side-off', off);
  btn.setAttribute('aria-expanded', String(!off));
  btn.onclick = () => set(!document.body.classList.contains('side-off'));
}

function render(force) {
  if (!S) return;
  launchInfo(); // remember where autobots runs from, for the connection help
  const sig = sigOf(S, view.name + (view.filter || '') + (view.q || '') + '|' + (view.repo || '') + '|' + (view.name === 'project' ? view.project : ''));
  const changed = force || sig !== lastSig;
  lastSig = sig;
  $('#cmd').hidden = (view.name !== 'home' && view.name !== 'project') || !!S.hosted; // the hosted copy cannot plan goals
  $('#app').classList.toggle('wide', view.name === 'projects'); // the Projects table needs the room
  CMD.paint?.();
  restoreDrafts($('#cmd')); // the command box keeps its text across a reload
  // header
  const open = S.tasks.filter(isOpen).length;
  const blocked = S.tasks.filter((t) => t.status === 'blocked').length;
  const okP = S.providers.filter((p) => p.health.status === 'ok').length;
  const counts = { tasks: open, projects: (S.repos || []).length, ideas: S.ideas.filter((i) => !i.vetoed).length, providers: `${okP}/${S.providers.filter((p) => p.health.status !== 'no-key' && p.health.status !== 'disabled').length}`, computers: S.computers.filter((c) => c.online).length, home: blocked || '', team: allAgents().length, onboarding: (S.onboarding?.steps || []).filter((s) => s.status === 'todo').length || '' };
  // The finished Setup page lives under Settings, so Settings is the tab that lights up while it is open.
  const navCur = view.name === 'project' ? 'projects' : view.name === 'onboarding' && setupHidden() ? 'settings' : view.name;
  paintTabbar(counts);
  $('#nav').replaceChildren(...navTabs().flatMap(([k, label]) => [
    k === 'providers' ? h('div', { class: 'nav-sep', role: 'separator' }) : null,
    h('a', { href: `#${k}`, 'aria-current': navCur === k ? 'page' : null }, tabIcon(k), label, counts[k] || counts[k] === 0 ? h('span', { class: `cnt${k === 'home' && blocked ? ' attn' : ''}` }, counts[k]) : null),
  ]).filter(Boolean));
  paintCrumbs();
  sizeHeader();
  const pause = $('#pause');
  relabel(pause, S.computer.paused ? 'Resume' : 'Pause');
  pause.className = `btn sm${S.computer.paused ? ' primary' : ''}`;
  const stalled = S.hosted ? Date.now() - (S.pushedAt ?? 0) > HOSTED_STALE_MS : Date.now() - S.computer.tickAt > 30000 && S.computer.tickAt > 0;
  pause.style.display = S.hosted ? 'none' : ''; // the hosted copy cannot pause the runner
  $('#askbtn').hidden = !!S.hosted; // Ask AI runs on your computer, not on the hosted copy
  const pill = $('#live');
  pill.className = `pill ${!live ? 'bad' : stalled ? 'warn' : 'ok'}`;
  pill.textContent = !live ? 'Reconnecting…' : S.hosted ? (stalled ? 'Copy is out of date' : 'Read-only copy') : stalled ? 'Runner stalled' : S.computer.paused ? 'Paused' : S.computer.running.length ? `${S.computer.running.length} running` : 'Idle';
  const running = live && !stalled && !S.computer.paused && S.computer.running.length > 0;
  pill.onclick = !live ? showConnHelp : running ? () => showTasks('running') : () => (location.hash = '#activity');
  pill.onkeydown = (e) => e.key === 'Enter' && pill.onclick();
  pill.setAttribute('role', 'button');
  pill.tabIndex = 0;
  pill.title = !live ? 'Connection lost: click for causes and how to fix' : running ? 'Show the running tasks' : S.computer.paused && live ? 'Work is paused. Press Resume in the header to continue.' : 'Show recent activity';
  const b = [];
  syncLost(); // while disconnected this is the full-screen notice; the thin banner is only for the other states
  if (!live) {
    if (lostHidden === (lostAt ?? pageStart)) b.push(h('div', { class: 'bn' }, lastOkAt ? 'Lost connection to the runner ' : 'Cannot reach the runner ', when(lostAt ?? pageStart), '. Retrying automatically… ', h('button', { class: 'btn sm', type: 'button', onclick: () => { lostHidden = null; syncLost(); } }, 'Show full screen notice')));
  }
  else if (S.hosted) b.push(h('div', { class: `bn${stalled ? ' warn' : ''}` }, 'Read-only copy of ', h('b', null, S.computer.name), ', updated ', when(S.pushedAt), '. ', stalled ? 'Autobots may be off or not publishing. ' : '', 'Make changes from the dashboard on the computer itself.'));
  else if (stalled) b.push(h('div', { class: 'bn' }, 'The runner loop has not ticked for over 30 s. It may be stuck: check the terminal running autobots.'));
  if (live && !S.hosted && S.onboarding?.needs && view.name !== 'onboarding') b.push(h('div', { class: 'bn warn' }, 'Welcome to Autobots. A few things are left before it can work: ', h('a', { href: '#onboarding' }, 'finish setup'), '.'));
  else if (live && !S.providers.some((p) => p.health.status !== 'no-key' && p.health.status !== 'disabled') && !S.engines.some((e) => e.ready)) b.push(h('div', { class: 'bn warn' }, 'No engine or AI provider is ready, so nothing can run. See the Providers tab.'));
  else if (S.computer.paused) b.push(h('div', { class: 'bn warn' }, 'All work is paused. Press Resume in the header to continue.'));
  $('#banner').replaceChildren(...b);
  if (!changed || dragging) return; // a drag in progress re-renders when it ends
  const root = $('#view');
  const y = scrollY;
  // Rebuilding the view empties every text box in it. Remember what was being typed and where the cursor was.
  const ae = document.activeElement;
  const typing = root.contains(ae) && draftKey(ae) ? { key: draftKey(ae), from: ae.selectionStart, to: ae.selectionEnd } : null;
  // Keep keyboard focus on the same control across a rebuild, so ↑ ↓ on a project keep working.
  const fe = document.activeElement?.closest?.('.proj-row') && document.activeElement;
  const keep = fe && { name: fe.closest('.proj-row').dataset.name, title: fe.classList.contains('grip') ? null : fe.title };
  root.replaceChildren(VIEWS[view.name]());
  restoreDrafts(root);
  if (typing) {
    const el = [...root.querySelectorAll('textarea, input[type=text]')].find((x) => draftKey(x) === typing.key);
    if (el) { el.focus({ preventScroll: true }); try { el.setSelectionRange(typing.from, typing.to); } catch { /* not selectable */ } }
  }
  scrollTo(0, y);
  if (keep) {
    const btn = keep.title && $(`.proj-row[data-name="${CSS.escape(keep.name)}"] [title="${CSS.escape(keep.title)}"]`);
    if (btn && !btn.disabled) btn.focus({ preventScroll: true });
    else refocus(keep.name);
  }
  if (drawerId) renderDrawer();
}

function route() {
  const { name, id, project } = parseUrl();
  view.name = name;
  watchBranches();
  if (project) view.project = project;
  if (name === 'project' && project) CMD.set?.(project);
  document.title = `${name === 'project' ? project : TABS.find((t) => t[0] === view.name)[1]} · Autobots`;
  paintCrumbs();
  render(true);
  if (!S) return; // boot calls route again once the state has loaded
  if (id && id !== drawerId && task(id)) openTask(id);
  else if (drawerId && drawerId !== id) closeDrawer();
  else if (id && !drawerId && !task(id)) setUrl(view.name, null); // task no longer exists
}

function showLogin() {
  $('#app').replaceChildren(
    h('div', { class: 'box', style: 'max-width:420px;margin:60px auto;padding:20px' }, h('h2', null, 'Enter the access token'), h('p', { class: 'muted' }, 'Asked once. This browser stays signed in.'),
      h('form', { onsubmit: async (e) => { e.preventDefault(); try { await api('/api/login', { token: e.target.t.value }); location.reload(); } catch (x) { toast(x.message, true); } } },
        h('input', { name: 't', type: 'password', autocomplete: 'current-password', required: true, autofocus: true, 'aria-label': 'Token' }), h('div', { style: 'margin-top:12px' }, h('button', { class: 'btn primary' }, 'Continue')))),
  );
}

// ───────── first-load screen ─────────
// Shown until the first state arrives: a skeleton shaped like the page, with a card on top that says which step the
// runner is on, how long it has taken, and a progress bar. Steps are real: they move when the request does.
const BOOT_STEPS = [
  ['Contacting the runner', 'Asking autobots for its current state.'],
  ['Receiving your projects, tasks and providers', 'Downloading the state from the runner.'],
  ['Building the dashboard', 'Drawing the sidebar and the page.'],
];
const BOOT_CAP = [26, 72, 96]; // the bar creeps toward this while a step runs, and never claims to be finished early
function bootLoader() {
  const t0 = Date.now();
  let step = 0;
  let pct = 2;
  let detail = '';
  const bar = h('i');
  const top = h('div', { class: 'boot-top', role: 'progressbar', 'aria-label': 'Loading Autobots', 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i'));
  const pctEl = h('span', { class: 'boot-pct' });
  const timeEl = h('span', { class: 'boot-time' });
  const title = h('div', { class: 'boot-title' });
  const sub = h('div', { class: 'muted sm boot-sub' });
  const list = h('ol', { class: 'boot-steps' }, BOOT_STEPS.map(([label]) => h('li', null, h('span', { class: 'boot-mark', 'aria-hidden': 'true' }), label)));
  const slow = h('div', { class: 'boot-slow', hidden: true });
  const card = h('div', { class: 'boot-card box', role: 'status', 'aria-live': 'polite' },
    h('div', { class: 'boot-head' }, spinner(16, 'Loading'), title, h('span', { class: 'boot-meta' }, pctEl, timeEl)),
    h('div', { class: 'boot-bar' }, bar), sub, list, slow);
  const row = (w) => h('div', { class: 'sk-row' }, h('i', { class: 'sk sk-dot' }), h('div', { class: 'sk-col' }, h('i', { class: 'sk', style: `width:${w}%` }), h('i', { class: 'sk sk-sm', style: `width:${Math.max(18, w - 28)}%` })), h('i', { class: 'sk sk-pill' }));
  const skeleton = h('div', { class: 'sk-page', 'aria-hidden': 'true' },
    h('i', { class: 'sk sk-h' }),
    h('div', { class: 'box' }, [62, 48, 70, 54, 66, 42].map(row)));
  const el = h('div', { class: 'boot' }, skeleton, card);
  const navSkeleton = [58, 72, 50, 66, 44, 62, 54].map((w) => h('i', { class: 'sk sk-nav', style: `width:${w}%` }));
  const paint = () => {
    const total = BOOT_STEPS.length;
    title.textContent = BOOT_STEPS[step][0] + '…';
    sub.textContent = BOOT_STEPS[step][1] + (detail ? ' ' + detail : '');
    [...list.children].forEach((li, i) => { li.className = i < step ? 'done' : i === step ? 'now' : ''; });
    const p = Math.round(pct);
    bar.style.width = top.firstChild.style.width = p + '%';
    top.setAttribute('aria-valuenow', p);
    pctEl.textContent = `${p}%`;
    timeEl.textContent = `${((Date.now() - t0) / 1000).toFixed(1)}s`;
    const secs = (Date.now() - t0) / 1000;
    slow.hidden = secs < 6;
    if (secs >= 6) slow.textContent = step === 0 ? 'Still waiting for the runner. It may be starting up or busy. If this lasts, check the terminal running autobots.' : 'This is taking longer than usual. The runner may be busy reading your projects.';
  };
  const timer = setInterval(() => { pct += (BOOT_CAP[step] - pct) * 0.07; paint(); }, 120);
  document.body.append(top);
  $('#nav')?.replaceChildren(...navSkeleton);
  paint();
  return {
    el,
    /** Move to a step (0-based), with an optional detail like "42 KB so far". */
    set(i, d = '') {
      if (i > step) pct = Math.max(pct, [2, 28, 74][i] ?? pct);
      step = Math.max(step, i);
      detail = d;
      paint();
    },
    stop(ok = true) {
      clearInterval(timer);
      if (ok) {
        pct = 100;
        top.firstChild.style.width = '100%';
        top.classList.add('end');
        setTimeout(() => top.remove(), 400);
      } else top.remove();
    },
  };
}
const fmtKB = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB` : `${(n / 1048576).toFixed(1)} MB`);

function boot() {
  $('#app').replaceChildren(h('section', { id: 'cmd', class: 'cmd' }), h('div', { id: 'view', style: 'margin-top:4px' }));
  buildCmd();
  initSidebar();
  sizeHeader();
  $('#pause').onclick = () => act('/api/runner', { paused: !S.computer.paused });
  $('#scrim').onclick = closeDrawer;
  $('#askbtn').onclick = () => askToggle();
  $('#theme').onclick = () => {
    const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  };
  applyTheme(currentTheme());
  addEventListener('hashchange', route);
  addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('#newtask').open) $('#newtask').close();
      else if (!drawerId && ASK.open) askToggle(false);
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
    if (e.key === 'a' && S && !S.hosted) (e.preventDefault(), askToggle());
    if (e.key === 'g') { location.hash = '#home'; setTimeout(() => $('#goal')?.focus(), 0); e.preventDefault(); }
  });
  const apply = (s) => { S = s; render(); };
  const loader = bootLoader();
  $('#cmd').hidden = true; // render() shows it again, for the pages that have it, once the state is in
  $('#view').replaceChildren(loader.el);
  const failed = (e) => {
    loader.stop(false);
    // 401 swaps in the login form (no #view), so only show the error when the page is still there.
    if ($('#view') && !S) $('#nav')?.replaceChildren();
    if ($('#view') && !S) $('#view').replaceChildren(h('div', { class: 'box' }, h('div', { class: 'empty err' }, `Could not load the runner state (${e.message}). Retrying as the connection comes back… `, h('button', { class: 'btn sm', type: 'button', onclick: showConnHelp }, 'Why? How to fix'))));
  };
  const listen = () => {
    // The hosted copy has no live stream: it reloads the last pushed state every 30 s instead.
    if (hosted) {
      live = !!S;
      setInterval(() => api('/api/state').then((s) => { live = true; lostAt = null; lastOkAt = Date.now(); apply(s); }, (e) => { live = false; lostAt ??= Date.now(); if (S) render(true); else failed(e); }), HOSTED_POLL_MS);
      return;
    }
    const open = () => {
      const es = new EventSource('api/events');
      es.addEventListener('state', (e) => { live = true; lostAt = null; lastOkAt = Date.now(); apply(JSON.parse(e.data)); });
      es.onerror = () => { live = false; lostAt ??= Date.now(); if (S) render(true); };
      return es;
    };
    let es = open();
    // The browser stops retrying for good after some failures (a 5xx, a wrong content type): open a fresh stream then.
    reopenStream = () => { if (es.readyState === EventSource.CLOSED) es = open(); };
  };
  api('/api/state', undefined, (what, n) => (what === 'headers' ? loader.set(1) : loader.set(1, `${fmtKB(n)} so far.`))).then((s) => {
    loader.set(2);
    S = s;
    if (hosted) { live = true; lastOkAt = Date.now(); }
    // A first-time user lands on Setup, once per browser session (the banner keeps pointing at it after that).
    try { if (!hosted && s.onboarding?.needs && !location.hash && !sessionStorage.getItem('ab-setup-seen')) { sessionStorage.setItem('ab-setup-seen', '1'); location.hash = '#onboarding'; } } catch { /* no sessionStorage: no redirect */ }
    route();
    loader.stop();
    listen();
  }, (e) => { failed(e); listen(); });
}
// ───────── global context menu (self-contained) ─────────
// Items: { label, icon, run, hint, danger, checked, current, sub: [items] } or { sep: true }.
// Submenus open on hover, click, Enter, Space or →, and close on ← or Escape. Every item is reachable by keyboard.
(() => {
  const MENU_ICONS = {
    copy: '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 3.5v-.5A1.5 1.5 0 0 0 9 1.5H3A1.5 1.5 0 0 0 1.5 3v6A1.5 1.5 0 0 0 3 10.5h.5"/>',
    external: '<path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3"/>',
    link: '<path d="M6.8 9.2a3 3 0 0 0 4.2 0l2-2a3 3 0 0 0-4.2-4.2l-.9.9M9.2 6.8a3 3 0 0 0-4.2 0l-2 2a3 3 0 0 0 4.2 4.2l.9-.9"/>',
    open: '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5"/><path d="M9.5 2.5v11M11.3 6h1.4M11.3 8.5h1.4"/>',
    approve: '<circle cx="8" cy="8" r="6"/><path d="M5.2 8.3l2 2 3.7-4"/>',
    retry: '<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M12.5 1.8v2.7H9.8"/>',
    cancel: '<circle cx="8" cy="8" r="6"/><path d="M5.7 5.7l4.6 4.6M10.3 5.7l-4.6 4.6"/>',
    pr: '<circle cx="4" cy="3.5" r="1.6"/><circle cx="4" cy="12.5" r="1.6"/><circle cx="12" cy="12.5" r="1.6"/><path d="M4 5.1v5.8M12 10.9V6.5a2 2 0 0 0-2-2H7.5M9 3l-1.5 1.5L9 6"/>',
    hash: '<path d="M6 2 4.5 14M11.5 2 10 14M2.5 5.5h11M2 10.5h11"/>',
    text: '<path d="M2.5 4h11M2.5 8h11M2.5 12h7"/>',
    key: '<circle cx="5" cy="11" r="3"/><path d="M7.2 8.8 13.5 2.5M11 5l2 2M12.5 3.5l1.5 1.5"/>',
    test: '<path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z"/>',
    tag: '<path d="M2 2.5h5.5l6.5 6.5-5 5-6.5-6.5z"/><circle cx="5" cy="5.5" r="1" fill="currentColor"/>',
    plus: '<path d="M8 3v10M3 8h10"/>',
    pause: '<path d="M5.5 3.5v9M10.5 3.5v9"/>',
    play: '<path d="M4.5 2.8v10.4L13 8z"/>',
    goto: '<circle cx="8" cy="8" r="6"/><path d="m10.6 5.4-1.5 3.7-3.7 1.5 1.5-3.7z"/>',
    theme: '<circle cx="8" cy="8" r="6"/><path d="M8 2a6 6 0 0 1 0 12z" fill="currentColor"/>',
    contrast: '<circle cx="8" cy="8" r="2.6"/><path d="M8 1.5v1.6M8 12.9v1.6M1.5 8h1.6M12.9 8h1.6M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"/>',
    swatch: '<rect x="2.5" y="2.5" width="11" height="11" rx="3" fill="currentColor"/>',
    reload: '<path d="M2.5 8a5.5 5.5 0 0 1 9.4-3.9l1.6 1.6M13.5 2.5v3.2h-3.2M13.5 8a5.5 5.5 0 0 1-9.4 3.9l-1.6-1.6M2.5 13.5v-3.2h3.2"/>',
    check: '<path d="M3 8.5l3.2 3L13 4.5"/>',
    more: '<path d="M6 3.5 10.5 8 6 12.5"/>',
    ...TAB_ICONS,
  };
  const svg = (k, cls) => {
    const s = document.createElement('span');
    s.className = cls;
    s.setAttribute('aria-hidden', 'true');
    // Static, trusted strings only.
    for (const [n, d] of Object.entries(MENU_ICONS)) if (n !== 'more') ICONS[n] ??= d;
    if (ICONS[k]) s.append(ico(k, '', 16));
    return s;
  };
  // One entry per open panel: the root menu, then each open submenu.
  let stack = [];
  let returnFocus = null;
  let hoverTimer = 0;
  const copy = (text, msg = 'Copied') => navigator.clipboard.writeText(text).then(() => toast(msg), () => toast('Copy failed', true));
  const newTab = (url) => window.open(url, '_blank', 'noopener,noreferrer');
  const isOpen = () => stack.length > 0;
  function closeMenu(restore = false) {
    clearTimeout(hoverTimer);
    if (!stack.length) return;
    for (const p of stack) p.el.remove();
    stack = [];
    if (restore && returnFocus?.isConnected) returnFocus.focus({ preventScroll: true });
    returnFocus = null;
  }
  // Close every panel deeper than `level`, and mark its trigger closed.
  function closeFrom(level) {
    while (stack.length > level + 1) {
      const p = stack.pop();
      p.el.remove();
      p.owner?.setAttribute('aria-expanded', 'false');
    }
  }
  const levelOf = (el) => stack.findIndex((p) => p.el.contains(el));
  const itemsIn = (level) => [...stack[level].el.querySelectorAll(':scope > .ctx-item')];

  function itemsFor(target) {
    const items = [];
    const sel = String(getSelection() || '').trim();
    if (sel) items.push({ label: 'Copy', icon: 'copy', run: () => copy(sel) });
    const a = target.closest('a[href]');
    if (a && !sel) {
      items.push({ label: 'Open link in new tab', icon: 'external', run: () => newTab(a.href) });
      items.push({ label: 'Copy link address', icon: 'link', run: () => copy(a.href) });
    }
    const tEl = target.closest('[data-task]');
    const t = tEl && S && task(tEl.dataset.task);
    if (t) {
      if (items.length) items.push({ sep: true });
      const pr = t.attempts?.findLast?.((x) => x.prUrl)?.prUrl;
      items.push({ label: 'Open task', icon: 'open', run: () => openTask(t.id) });
      if (pr) items.push({ label: 'Open pull request', icon: 'pr', run: () => newTab(pr) });
      if (t.status === 'inbox') items.push({ label: 'Approve', icon: 'approve', run: () => act(`/api/tasks/${t.id}/approve`, {}, 'Approved') });
      if (t.status === 'blocked' || t.status === 'cancelled') items.push({ label: 'Retry', icon: 'retry', run: () => act(`/api/tasks/${t.id}/retry`, {}, 'Queued again') });
      items.push({
        label: 'Copy',
        icon: 'copy',
        sub: [
          { label: 'Task id', icon: 'hash', run: () => copy(t.id, 'Task id copied') },
          { label: 'Task title', icon: 'text', run: () => copy(t.title, 'Title copied') },
          { label: 'Link to this task', icon: 'link', run: () => copy(`${location.origin}${location.pathname}#tasks/${encodeURIComponent(t.id)}`, 'Link copied') },
          pr ? { label: 'Pull request link', icon: 'pr', run: () => copy(pr, 'Pull request link copied') } : null,
        ].filter(Boolean),
      });
      if (['inbox', 'queued', 'running', 'blocked'].includes(t.status)) items.push({ sep: true }, { label: 'Cancel task', icon: 'cancel', danger: true, run: () => act(`/api/tasks/${t.id}/cancel`, {}, 'Cancelled') });
    }
    const pEl = target.closest('[data-provider]');
    if (pEl) {
      if (items.length) items.push({ sep: true });
      const p = S && S.providers.find((x) => x.id === pEl.dataset.provider);
      if (p && p.health.status !== 'no-key' && p.health.status !== 'disabled') items.push({ label: 'Test now', icon: 'test', run: () => (pEl.querySelector('.test-now') ? pEl.querySelector('.test-now').click() : testProvider(p).catch((e) => toast(e.message, true))) });
      if (pEl.dataset.signup && p && p.missing.length) items.push({ label: 'Open API key page', icon: 'key', run: () => newTab(pEl.dataset.signup) });
      items.push({ label: 'Copy provider name', icon: 'tag', run: () => copy(pEl.dataset.pname || pEl.dataset.provider) });
    }
    if (!items.length || !sel) {
      if (items.length) items.push({ sep: true });
      if (S) items.push({ label: 'New task', icon: 'plus', hint: 'C', run: () => newTask() });
      if (S && !S.hosted) items.push({ label: 'Ask AI', icon: 'text', hint: 'A', run: () => askToggle(true) });
      // The read-only hosted copy hides the header's pause button, so the menu leaves it out too.
      if (S && !S.hosted) items.push({ label: S.computer.paused ? 'Resume work' : 'Pause work', icon: S.computer.paused ? 'play' : 'pause', run: () => $('#pause')?.click() });
      items.push({ label: 'Go to', icon: 'goto', sub: navTabs().map(([k, label]) => ({ label, icon: k, current: view.name === k, run: () => (location.hash = `#${k}`) })) });
      const cur = currentTheme();
      items.push({
        label: 'Theme',
        icon: 'theme',
        sub: [
          { label: 'Switch light / dark', icon: 'contrast', run: () => $('#theme')?.click() },
          { sep: true },
          ...THEMES.map((th) => ({ label: th.name, icon: th.colors ? 'swatch' : 'computers', swatch: th.colors?.[1], checked: cur === th.id, run: () => applyTheme(th.id) })),
        ],
      });
      items.push({ sep: true }, { label: 'Reload', icon: 'reload', run: () => location.reload() });
    }
    return items;
  }

  function buildPanel(items, label) {
    const el = h('div', { class: 'ctxmenu', role: 'menu', 'aria-label': label, 'aria-orientation': 'vertical' });
    for (const it of items) {
      if (it.sep) { el.append(h('div', { class: 'ctx-sep', role: 'separator' })); continue; }
      const radio = typeof it.checked === 'boolean';
      const b = h('button', {
        class: `ctx-item${it.danger ? ' danger' : ''}${it.current || it.checked ? ' on' : ''}`,
        role: radio ? 'menuitemradio' : 'menuitem',
        type: 'button',
        tabindex: '-1',
        'aria-checked': radio ? String(it.checked) : null,
        'aria-current': it.current ? 'page' : null,
        'aria-haspopup': it.sub ? 'menu' : null,
        'aria-expanded': it.sub ? 'false' : null,
      });
      const ic = svg(it.icon, 'ctx-ico');
      if (it.swatch) ic.style.color = it.swatch;
      b.append(ic, h('span', { class: 'ctx-label' }, it.label));
      if (it.sub) b.append(svg('chevron', 'ctx-end'));
      else if (it.checked || it.current) b.append(svg('check', 'ctx-end'));
      else if (it.hint) b.append(h('kbd', { class: 'ctx-end ctx-kbd', 'aria-hidden': 'true' }, it.hint));
      b._item = it;
      b.addEventListener('click', () => {
        if (it.sub) return openSub(b, true);
        closeMenu(true);
        it.run();
      });
      b.addEventListener('mouseenter', () => {
        const level = levelOf(b);
        b.focus({ preventScroll: true });
        clearTimeout(hoverTimer);
        // A short delay lets the pointer cross other items on its way into an open submenu.
        if (it.sub) hoverTimer = setTimeout(() => openSub(b, false), 120);
        else if (stack.length > level + 1) hoverTimer = setTimeout(() => closeFrom(level), 220);
      });
      el.append(b);
    }
    // Reaching a submenu cancels the pending close that crossing its siblings scheduled.
    el.addEventListener('mouseenter', () => { if (levelOf(el) > 0) clearTimeout(hoverTimer); });
    return el;
  }

  function place(el, x, y, flipX) {
    el.style.visibility = 'hidden';
    document.body.append(el);
    // offsetWidth/Height ignore the open animation's scale, so the clamp uses the settled size.
    const r = { width: el.offsetWidth, height: el.offsetHeight };
    const left = x + r.width > innerWidth - 4 && flipX != null ? flipX - r.width : x;
    el.style.left = Math.max(4, Math.min(left, innerWidth - r.width - 4)) + 'px';
    el.style.top = Math.max(4, Math.min(y, innerHeight - r.height - 4)) + 'px';
    el.style.visibility = '';
  }

  function openSub(owner, focusFirst) {
    const level = levelOf(owner);
    if (level < 0) return;
    const already = stack[level + 1]?.owner === owner;
    if (!already) {
      closeFrom(level);
      const el = buildPanel(owner._item.sub, owner._item.label);
      el.classList.add('sub');
      const r = owner.getBoundingClientRect();
      place(el, r.right + 2, r.top - 5, r.left - 2);
      owner.setAttribute('aria-expanded', 'true');
      stack.push({ el, owner });
    }
    if (focusFirst) stack[level + 1].el.querySelector('.ctx-item')?.focus({ preventScroll: true });
  }

  function openMenu(x, y, items) {
    closeMenu();
    returnFocus = document.activeElement;
    const el = buildPanel(items, 'Context menu');
    stack.push({ el, owner: null });
    place(el, x, y);
    el.querySelector('.ctx-item')?.focus({ preventScroll: true });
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
    if (!isOpen()) return;
    let level = levelOf(document.activeElement);
    if (level < 0) level = stack.length - 1;
    const els = itemsIn(level);
    const i = els.indexOf(document.activeElement);
    const cur = els[i];
    const stop = () => (e.preventDefault(), e.stopPropagation());
    const go = (n) => (stop(), els[(n + els.length) % els.length]?.focus({ preventScroll: true }));
    const back = () => { stop(); const owner = stack[level].owner; closeFrom(level - 1); owner.focus({ preventScroll: true }); };
    if (e.key === 'Escape') level > 0 ? back() : (stop(), closeMenu(true));
    else if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? -1 : i - 1);
    else if (e.key === 'Home') go(0);
    else if (e.key === 'End') go(-1);
    else if (e.key === 'ArrowRight') { stop(); if (cur?._item.sub) openSub(cur, true); }
    else if (e.key === 'ArrowLeft') { stop(); if (level > 0) back(); }
    else if (e.key === 'Tab') closeMenu();
    else if (e.key === 'Enter' || e.key === ' ') { if (cur) (stop(), cur.click()); }
    else if (e.key.length === 1 && /\S/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Type a letter to jump to the next item that starts with it.
      stop();
      const k = e.key.toLowerCase();
      const order = [...els.slice(i + 1), ...els.slice(0, i + 1)];
      order.find((b) => b._item.label.toLowerCase().startsWith(k))?.focus({ preventScroll: true });
    }
  }, true);
  document.addEventListener('mousedown', (e) => { if (isOpen() && !e.target.closest?.('.ctxmenu')) closeMenu(); }, true);
  addEventListener('scroll', () => closeMenu(), true);
  addEventListener('resize', () => closeMenu());
  addEventListener('blur', () => closeMenu());
})();

boot();
