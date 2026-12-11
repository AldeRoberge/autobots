// @ts-check
// The Requests tab: every call made to the OpenAI-compatible endpoint (/v1), live. Each call is a thread of attempts:
// when a provider fails, the thread shows the retry on the next one. Under it, each provider's slots (running, waiting,
// current limit) show how the work is spread and how far the concurrency has grown.
import { kpi } from '../components.js';
import { copyBtn } from '../lib/clipboard.js';
import { h } from '../lib/dom.js';
import { compact, fmtMs, when } from '../lib/format.js';
import { view } from '../shell/nav.js';
import { render } from '../shell/render.js';

/** Live state, kept outside the view so the feed keeps running while another tab is open. */
const REQ = {
  /** @type {Map<string, any>} */
  active: new Map(),
  /** @type {any[]} */
  recent: [],
  /** @type {any} */
  totals: null,
  /** @type {any[]} */
  lanes: [],
  /** The shared queue of local models: { limit, inFlight, waiting, load }. @type {any} */
  local: null,
  /** @type {EventSource | null} */
  es: null,
  /** @type {Set<string>} */
  open: new Set(),
  /** @type {ReturnType<typeof setTimeout> | 0} */
  paint: 0,
  /** @type {ReturnType<typeof setTimeout> | 0} */
  refetch: 0,
};

const money = (/** @type {number} */ n) => (n === 0 ? '$0' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);

/** Re-draw the tab at most a few times a second while requests stream in. */
function schedule() {
  if (view.name !== 'requests' || REQ.paint) return;
  REQ.paint = setTimeout(() => {
    REQ.paint = 0;
    render(true);
  }, 250);
}

/** Totals and slots: fetch the snapshot again, once per burst. */
function refetch() {
  if (REQ.refetch) return;
  REQ.refetch = setTimeout(async () => {
    REQ.refetch = 0;
    try {
      const body = await (await fetch('api/requests', { cache: 'no-store' })).json();
      REQ.totals = body.totals;
      REQ.lanes = body.lanes ?? REQ.lanes;
      REQ.local = body.local ?? REQ.local;
      schedule();
    } catch {
      /* the stream reconnects on its own; the next event refetches */
    }
  }, 400);
}

/** Opens the live feed once. The browser reconnects it by itself after a drop, and each reconnect starts with a snapshot. */
export function ensureRequestFeed() {
  if (REQ.es || typeof EventSource === 'undefined') return;
  const es = new EventSource('api/requests/stream');
  REQ.es = es;
  es.addEventListener('snapshot', (/** @type {MessageEvent} */ e) => {
    const d = JSON.parse(e.data);
    REQ.active = new Map(d.active.map((/** @type {any} */ x) => [x.id, x]));
    REQ.recent = d.recent;
    REQ.totals = d.totals;
    REQ.lanes = d.lanes ?? [];
    REQ.local = d.local ?? null;
    schedule();
  });
  es.addEventListener('start', (/** @type {MessageEvent} */ e) => {
    const x = JSON.parse(e.data);
    REQ.active.set(x.id, x);
    refetch();
    schedule();
  });
  // A provider attempt started or ended: the whole entry comes back, so the thread redraws in place.
  for (const type of ['note', 'attempt']) {
    es.addEventListener(type, (/** @type {MessageEvent} */ e) => {
      const x = JSON.parse(e.data);
      if (REQ.active.has(x.id)) REQ.active.set(x.id, x);
      refetch();
      schedule();
    });
  }
  es.addEventListener('done', (/** @type {MessageEvent} */ e) => {
    const x = JSON.parse(e.data);
    REQ.active.delete(x.id);
    REQ.recent.unshift(x);
    if (REQ.recent.length > 100) REQ.recent.length = 100;
    refetch();
    schedule();
  });
  // Slots move without any request ending (a limit grows, a wait starts): look again every few seconds.
  setInterval(() => {
    if (view.name === 'requests') refetch();
  }, 2000);
}

/** One attempt in a request's thread: the provider, what happened, how long it took. */
function step(/** @type {any} */ a, /** @type {boolean} */ last) {
  const label = a.outcome === 'running' ? 'trying' : a.outcome === 'ok' ? 'answered' : a.outcome === 'aborted' ? 'stopped' : last ? 'failed' : 'failed, next provider';
  const cls = a.outcome === 'ok' ? 's-ok' : a.outcome === 'running' ? 's-active' : a.outcome === 'aborted' ? 'muted' : 's-failed';
  return h('div', { class: `req-step ${a.outcome}` },
    h('span', { class: 'req-dot' }),
    h('div', { class: 'grow' },
      h('div', null, h('b', null, a.provider), ' ', h('span', { class: 'muted sm' }, a.model), ' ', h('span', { class: cls }, label)),
      a.message ? h('div', { class: 'muted sm' }, `${a.kind ?? 'error'}: ${a.message}`) : null),
    a.outcome === 'running'
      ? h('span', { class: 'muted sm', 'data-since': String(a.startedAt) }, fmtMs(Date.now() - a.startedAt))
      : h('span', { class: 'muted sm' }, a.latencyMs != null ? fmtMs(a.latencyMs) : ''));
}

/** The thread of a request: one step per provider tried, in order. */
function thread(/** @type {any} */ x) {
  const steps = x.attempts ?? [];
  if (!steps.length) return null;
  return h('div', { class: 'req-thread' }, steps.map((/** @type {any} */ a, /** @type {number} */ i) => step(a, i === steps.length - 1)));
}

/** One row of the table: the caller, what answered, the numbers, and the thread when it is opened. */
function row(/** @type {any} */ x) {
  const status = x.status === 'ok' ? 'ok' : x.status === 'running' ? 'running' : x.status === 'aborted' ? 'muted' : 'err';
  const cls = { ok: 's-ok', running: 's-active', muted: 'muted', err: 's-failed' }[status];
  const label = { ok: 'ok', running: 'running', muted: 'stopped', err: 'error' }[status];
  const open = REQ.open.has(x.id);
  const tries = (x.attempts ?? []).length;
  const tokens = x.tokensIn != null || x.tokensOut != null ? `${compact(x.tokensIn ?? 0)} → ${compact(x.tokensOut ?? 0)}` : '–';
  return [
    h('tr', { class: 'click', onclick: () => { open ? REQ.open.delete(x.id) : REQ.open.add(x.id); render(true); } },
      h('td', null, when(x.endedAt ?? x.startedAt)),
      h('td', null, h('b', null, x.app)),
      h('td', null, x.provider ?? '–', h('div', { class: 'muted sm' }, x.usedModel ?? x.model), tries > 1 ? h('div', { class: 'req-retry sm' }, `↺ retried, ${tries} providers`) : null),
      h('td', null, h('span', { class: cls }, label)),
      h('td', { class: 'num' }, tokens),
      h('td', { class: 'num' }, x.costUsd != null ? money(x.costUsd) : '–'),
      h('td', { class: 'num' }, x.durationMs != null ? fmtMs(x.durationMs) : '–')),
    open ? h('tr', { class: 'req-detail' }, h('td', { colspan: '7' },
      thread(x),
      x.preview ? h('div', null, h('span', { class: 'muted sm' }, 'Asked: '), x.preview) : null,
      x.reply ? h('div', null, h('span', { class: 'muted sm' }, 'Answered: '), x.reply) : null,
      x.error ? h('div', { class: 's-failed' }, `${x.error.kind}: ${x.error.message}`) : null,
      h('div', { class: 'muted sm' }, `Request ${x.id}, model asked: ${x.model}, ${x.stream ? 'streamed' : 'not streamed'}`))) : null,
  ];
}

/** Each provider's slots: how many calls run, how many wait, and the limit the provider has earned so far. */
function lanesBox() {
  if (!REQ.lanes.length && !REQ.local) return null;
  const q = REQ.local;
  // One short piece per phrase, so each can be translated on its own.
  const bits = q ? [`${q.inFlight} running`, ...(q.waiting ? [`${q.waiting} waiting`] : []), ...(q.load.level === 'overloaded' ? ['Waiting for a calmer computer'] : q.load.level === 'busy' ? ['Easing off the load'] : []), ...(q.load.reason ? q.load.reason.split(', ') : [])] : [];
  return h('div', { class: 'box req-lanes' }, q ? h('div', { class: 'row' },
    h('b', null, 'On this computer'),
    h('span', { class: 'grow muted sm' }, bits.flatMap((b, i) => [i ? ' · ' : '', h('span', null, b)])),
    h('span', { class: 'muted sm' }, `${q.limit} at a time`)) : null, REQ.lanes.map((/** @type {any} */ l) => h('div', { class: 'row' },
    h('b', null, l.id),
    h('span', { class: 'grow muted sm' }, `${l.inFlight} running${l.waiting ? `, ${l.waiting} waiting` : ''}`),
    h('span', { class: 'req-bar', title: `limit ${l.limit} of ${l.max}` }, h('i', { style: `width:${Math.min(100, (l.inFlight / Math.max(1, l.limit)) * 100)}%` })),
    h('span', { class: 'muted sm' }, `limit ${l.limit}/${l.max}`))));
}

/** How to point a tool at this computer. */
function connectBox() {
  const base = `${location.origin}/v1`;
  const py = `from openai import OpenAI\nclient = OpenAI(base_url="${base}", api_key="<autobots token, or any text when none is set>",\n                default_headers={"X-VVD-App": "my-tool"})`;
  const curl = `curl ${base}/chat/completions -H "X-VVD-App: my-tool" -H "Content-Type: application/json" \\\n  -d '{"model": "auto", "messages": [{"role": "user", "content": "Hello"}]}'`;
  return h('div', { class: 'box req-connect' },
    h('div', { class: 'row' }, h('div', { class: 'grow' }, h('b', null, 'Point a tool here'), h('div', { class: 'muted sm' }, 'Any OpenAI SDK or curl works. Send X-VVD-App with a name for the tool, so its calls are counted under it.'))),
    h('div', { class: 'row' }, h('code', { class: 'grow' }, base), copyBtn(() => base)),
    h('pre', { class: 'req-code' }, py), h('pre', { class: 'req-code' }, curl));
}

/** Keeps the "running for" timers ticking without redrawing the table. */
function tick() {
  for (const el of document.querySelectorAll('[data-since]')) {
    const since = Number(el.getAttribute('data-since'));
    el.textContent = fmtMs(Date.now() - since);
  }
}
setInterval(tick, 1000);

export function requestsView() {
  ensureRequestFeed();
  const t = REQ.totals;
  const day = t?.day?.all ?? { requests: 0, errors: 0, tokensIn: 0, tokensOut: 0, costUsd: 0 };
  const month = t?.month ?? { costUsd: 0 };
  const active = [...REQ.active.values()];
  const apps = [...new Set(REQ.recent.map((x) => x.app))].sort();
  const app = view.app && apps.includes(view.app) ? view.app : '';
  const rows = REQ.recent.filter((x) => !app || x.app === app);

  return h('div', null,
    h('div', { class: 'kpis' },
      kpi('running now', active.length, active.length ? 's-active' : ''),
      kpi('requests today', day.requests),
      kpi('errors today', day.errors, day.errors ? 's-failed' : ''),
      kpi('tokens today', compact(day.tokensIn + day.tokensOut)),
      kpi('cost today', money(day.costUsd)),
      kpi('cost this month', money(month.costUsd))),
    lanesBox(),
    connectBox(),
    active.length ? h('h2', null, 'Running now') : null,
    active.length ? h('div', { class: 'box' }, active.map((x) => h('div', { class: 'row req-live' },
      h('span', { class: 's-active' }, '●'),
      h('div', { class: 'grow' },
        h('div', null, h('b', null, x.app), ' ', h('span', { class: 'muted sm' }, x.model)),
        thread(x) ?? h('div', { class: 'muted sm' }, x.note ?? 'waiting for a free provider')),
      h('span', { class: 'muted sm', 'data-since': String(x.startedAt) }, fmtMs(Date.now() - x.startedAt))))) : null,
    h('div', { class: 'row', style: 'margin:12px 0 8px' },
      h('h2', { class: 'grow', style: 'margin:0' }, 'Recent requests'),
      apps.length ? h('select', { class: 'repo-pick', 'aria-label': 'Filter by app', onchange: (/** @type {any} */ e) => { view.app = e.target.value; render(true); } },
        h('option', { value: '', selected: !app }, 'All apps'),
        apps.map((a) => h('option', { value: a, selected: a === app }, a))) : null),
    rows.length
      ? h('div', { class: 'box req-table' }, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'When'), h('th', null, 'App'), h('th', null, 'Answered by'), h('th', null, 'Status'), h('th', { class: 'num' }, 'Tokens in → out'), h('th', { class: 'num' }, 'Cost'), h('th', { class: 'num' }, 'Time'))),
        h('tbody', null, rows.flatMap(row))))
      : h('div', { class: 'box' }, h('div', { class: 'empty' }, 'No requests yet. Point a tool at the address above and its calls will appear here as they happen.')));
}
