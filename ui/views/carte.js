// @ts-check
// The Carte tab: a node map of who calls and who answers. One node per caller (app) and per provider; a wire per
// (caller, provider) pair that has traffic today. Wires run dashed while a call is on them, red-marked when a provider
// failed that caller's request (the call then went on to another provider). Drag nodes to arrange them: positions are
// kept on this computer. Pan with the background, zoom with the wheel, click a node for its numbers.
import '../lib/graphcanvas.js';
import { h, sv } from '../lib/dom.js';
import { compact } from '../lib/format.js';
import { view } from '../shell/nav.js';

const GC = /** @type {any} */ (globalThis).GraphCanvas;
const NODE_W = 230;
const APP_H = 110;
const PROV_H = 124;
const COLORS = { local: '#60a5fa', openai: '#10a37f', gemini: '#a78bfa', anthropic: '#d97757', groq: '#f97316', cerebras: '#22d3ee', openrouter: '#818cf8', mistral: '#fb7185', deepseek: '#38bdf8', zai: '#facc15' };
const colorOf = (/** @type {string} */ id) => /** @type {Record<string, string>} */ (COLORS)[id] || '#9ca3af';

/** Module state: kept across re-renders, so the canvas keeps its pan and zoom. */
const CARTE = {
  /** @type {any} */ gc: null,
  /** @type {HTMLElement | null} */ host: null,
  /** @type {HTMLElement | null} */ side: null,
  /** @type {any} */ data: null,
  /** @type {Record<string, {x: number, y: number}>} */ pos: load('ab-carte-pos', {}),
  /** @type {string | null} */ sel: null,
  dragging: false,
  fitted: false,
  /** @type {ReturnType<typeof setInterval> | 0} */ timer: 0,
  /** Providers' counts at the previous poll, to see who was used since. */
  /** @type {Record<string, {requests: number, inFlight: number}>} */ prev: {},
  /** Until when each provider blinks (ms since epoch). */
  /** @type {Record<string, number>} */ blinkUntil: {},
};
const BLINK_MS = 1400;

/** Cost for display: '$1.23', or 'Gratuit' when nothing was charged. */
const costLabel = (/** @type {number} */ n) => (n > 0 ? (n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`) : 'Gratuit');

function load(/** @type {string} */ key, /** @type {any} */ fallback) {
  try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; }
}
function saveLayout() {
  try { localStorage.setItem('ab-carte-pos', JSON.stringify(CARTE.pos)); } catch { /* private mode: layout is not kept */ }
}
const money = (/** @type {number} */ n) => (n === 0 ? '$0' : n < 0.01 ? `$${n.toFixed(4)}` : `$${n.toFixed(2)}`);

/** Where a node sits when the user has not moved it: callers in a column on the left, providers on the right. */
function place(/** @type {string} */ key, /** @type {number} */ col, /** @type {number} */ row) {
  if (!CARTE.pos[key]) CARTE.pos[key] = { x: col === 0 ? 0 : 620, y: 40 + row * 150 };
  return CARTE.pos[key];
}

/** Refresh the map from the server, every two seconds while the tab is open. */
function startPolling() {
  if (CARTE.timer) return;
  CARTE.timer = setInterval(async () => {
    if (view.name !== 'carte' || CARTE.dragging) return;
    try {
      CARTE.data = await (await fetch('api/graph', { cache: 'no-store' })).json();
      paint();
    } catch {
      /* offline for a moment: keep the last picture */
    }
  }, 2000);
}

/** Creates the canvas once, and moves it into each new host the tab builds. */
function mount(/** @type {HTMLElement} */ host) {
  CARTE.host = host;
  if (!CARTE.gc) {
    CARTE.gc = GC.create(host, { view: { x: 40, y: 40, k: 1 } });
  } else {
    host.appendChild(CARTE.gc.el);
  }
  startPolling();
  refresh();
}

/** Fetches the graph now (the tab just opened), then paints it. */
async function refresh() {
  try {
    CARTE.data = await (await fetch('api/graph', { cache: 'no-store' })).json();
    paint();
  } catch {
    /* offline: the polling below tries again */
  }
}

/** Draws every node and wire from the latest data. Node positions come from the saved layout. */
function paint() {
  const gc = CARTE.gc;
  const d = CARTE.data;
  if (!gc || !d || CARTE.dragging) return;
  const world = gc.world;
  for (const el of [...world.querySelectorAll('.nd')]) el.remove();

  d.apps.forEach((/** @type {any} */ a, /** @type {number} */ i) => {
    const n = place(`app:${a.id}`, 0, i);
    world.appendChild(nodeEl(`app:${a.id}`, h('div', { class: 'nd carte-n' + (a.running ? ' busy' : '') + (a.requests ? '' : ' quiet') },
      h('div', { class: 'h' }, h('span', { class: 't' }, a.id)),
      h('div', { class: 'big' }, money(a.costUsd)),
      h('div', { class: 'sm' }, `${a.requests} requests today`),
      h('div', { class: 'cnts' },
        h('span', { class: 'cnt r' + (a.running ? ' on' : '') }, `${a.running} running`),
        h('span', { class: 'cnt d' }, `${a.ok} ok`),
        a.errors ? h('span', { class: 'cnt q on' }, `${a.errors} errors`) : null)), n));
  });

  const now = Date.now();
  for (const p of d.providers) {
    const before = CARTE.prev[p.id];
    const used = before && (p.requests > before.requests || p.inFlight > 0);
    if (used) CARTE.blinkUntil[p.id] = now + BLINK_MS;
    CARTE.prev[p.id] = { requests: p.requests, inFlight: p.inFlight };
  }
  d.providers.forEach((/** @type {any} */ p, /** @type {number} */ i) => {
    const n = place(`prov:${p.id}`, 1, i);
    const blink = (CARTE.blinkUntil[p.id] ?? 0) > now ? ' blink' : '';
    const slots = p.limit ? `${p.inFlight}/${p.limit} slots` : 'no slots yet';
    world.appendChild(nodeEl(`prov:${p.id}`, h('div', { class: 'nd prov carte-n' + (p.inFlight ? ' busy' : '') + (p.status === 'error' ? ' quiet' : '') + blink, style: `--c:${colorOf(p.id)}` },
      h('div', { class: 'h' }, h('span', { class: 't' }, p.name)),
      h('div', { class: 'big' }, costLabel(p.costUsd)),
      h('div', { class: 'sm' }, `${p.requests} requests today${p.errors ? ` · ${p.errors} failed` : ''}`),
      h('div', { class: 'cnts' },
        h('span', { class: 'cnt r' + (p.inFlight ? ' on' : '') }, slots),
        p.waiting ? h('span', { class: 'cnt q on' }, `${p.waiting} waiting`) : null,
        h('span', { class: 'cnt' }, p.model || '')) ), n));
  });

  drawWires();
  paintTop();
  paintSide();
  if (!CARTE.fitted && d.apps.length + d.providers.length) fit();
}

/** The five providers used most today, as chips in the top right: a chip blinks while its provider is in use. */
function paintTop() {
  const box = CARTE.host?.querySelector('.carte-top');
  const d = CARTE.data;
  if (!box || !d) return;
  const now = Date.now();
  const top = [...d.providers].sort((a, b) => b.requests - a.requests || b.inFlight - a.inFlight).slice(0, 5);
  box.replaceChildren(...top.map((/** @type {any} */ p) => h('span', { class: 'carte-chip' + ((CARTE.blinkUntil[p.id] ?? 0) > now ? ' blink' : ''), style: `--c:${colorOf(p.id)}`, title: `${p.name}: ${p.requests} requests today` },
    h('span', { class: 'dot' }), p.name, ' ', h('b', null, String(p.requests)), p.costUsd > 0 ? h('span', { class: 'cost' }, ` ${costLabel(p.costUsd)}`) : h('span', { class: 'free' }, ' gratuit'))));
}

/** A node element, wired to the drag and click handlers of the engine. */
function nodeEl(/** @type {string} */ key, /** @type {HTMLElement} */ el, /** @type {{x: number, y: number}} */ n) {
  el.style.left = `${n.x}px`;
  el.style.top = `${n.y}px`;
  el.dataset.key = key;
  const gc = CARTE.gc;
  gc.dragNode(el, {
    node: n,
    onStart: () => { CARTE.dragging = true; },
    onMove: (/** @type {number} */ x, /** @type {number} */ y) => {
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      drawWires();
    },
    onEnd: (/** @type {boolean} */ moved) => {
      CARTE.dragging = false;
      if (moved) saveLayout();
    },
    onClick: () => {
      CARTE.sel = key;
      paintSide();
    },
  });
  return el;
}

/** Wires between the callers and providers that have traffic, each drawn from node to node. */
function drawWires() {
  const gc = CARTE.gc;
  const d = CARTE.data;
  if (!gc || !d) return;
  const svg = gc.svg;
  for (const el of [...svg.querySelectorAll('path')]) el.remove();
  const box = (/** @type {string} */ key, /** @type {number} */ w, /** @type {number} */ hgt) => {
    const p = CARTE.pos[key];
    return p ? { x: p.x, y: p.y, w, h: hgt } : null;
  };
  for (const e of d.edges) {
    const a = box(`app:${e.app}`, NODE_W, APP_H);
    const b = box(`prov:${e.provider}`, NODE_W, PROV_H);
    if (!a || !b) continue;
    const { d: path } = GC.wireBetween(a, b);
    const width = (1 + Math.min(6, Math.log2(1 + e.requests))).toFixed(1);
    const cls = 'wire' + (e.running ? ' hot' : '');
    const tip = `${e.app} → ${e.provider}: ${e.requests} requests today, ${money(e.costUsd)}${e.failed ? `, ${e.failed} failed here and retried elsewhere` : ''}`;
    svg.appendChild(sv('path', { d: path, class: cls, 'stroke-width': width, style: `stroke:${e.failed ? '#f87171' : colorOf(e.provider)}` }, sv('title', null, tip)));
  }
}

/** The panel with the numbers of the node the user clicked. */
function paintSide() {
  const host = CARTE.host;
  const d = CARTE.data;
  if (!host || !d) return;
  if (!CARTE.side || !host.contains(CARTE.side)) {
    CARTE.side = h('div', { class: 'carte-side' });
    host.appendChild(CARTE.side);
  }
  const side = CARTE.side;
  side.replaceChildren();
  const key = CARTE.sel;
  if (!key) {
    side.append(h('div', { class: 'muted sm' }, 'Click a node to see its numbers. Drag nodes to arrange them.'));
    return;
  }
  if (key.startsWith('app:')) {
    const id = key.slice(4);
    const a = d.apps.find((/** @type {any} */ x) => x.id === id);
    if (!a) return;
    side.append(
      h('h3', null, id),
      h('div', { class: 'big' }, money(a.costUsd)),
      h('div', { class: 'sm muted' }, `${a.requests} requests · ${compact(a.tokensIn)} in → ${compact(a.tokensOut)} out`),
      h('div', { class: 'sm' }, `${a.ok} ok · ${a.errors} errors · ${a.running} running`),
      h('h4', null, 'Answered by'),
      ...d.edges.filter((/** @type {any} */ e) => e.app === id).map((/** @type {any} */ e) => h('div', { class: 'sm' },
        `${e.provider}: ${e.requests}${e.failed ? ` · ${e.failed} failed here` : ''}`)));
  } else {
    const id = key.slice(5);
    const p = d.providers.find((/** @type {any} */ x) => x.id === id);
    if (!p) return;
    side.append(
      h('h3', null, p.name),
      h('div', { class: 'big' }, money(p.costUsd)),
      h('div', { class: 'sm muted' }, `${p.model || 'no model'} · ${p.status}`),
      h('div', { class: 'sm' }, `${p.requests} requests today · ${p.errors} failed`),
      h('div', { class: 'sm' }, p.limit ? `${p.inFlight} running of ${p.limit} slots (max ${p.max}) · ${p.waiting} waiting` : 'no slots in use yet'),
      h('h4', null, 'Callers'),
      ...d.edges.filter((/** @type {any} */ e) => e.provider === id).map((/** @type {any} */ e) => h('div', { class: 'sm' },
        `${e.app}: ${e.requests}${e.failed ? ` · ${e.failed} failed here` : ''}`)));
  }
}

/** Frames the whole map in the window the first time it has content. */
function fit() {
  const gc = CARTE.gc;
  const size = gc.size();
  const keys = Object.keys(CARTE.pos);
  if (!keys.length) return;
  const xs = keys.map((k) => CARTE.pos[k].x);
  const ys = keys.map((k) => CARTE.pos[k].y);
  const box = { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs) + NODE_W, y1: Math.max(...ys) + PROV_H };
  gc.setView(GC.fitView(box, size.w, size.h, 60, 1, 0.25));
  CARTE.fitted = true;
}

/** Puts the nodes back in their default places. */
function resetLayout() {
  CARTE.pos = {};
  saveLayout();
  CARTE.fitted = false;
  paint();
}

export function carteView() {
  const host = h('div', { class: 'carte-host' });
  const hdr = h('div', { class: 'carte-bar' },
    h('span', { class: 'muted sm' }, CARTE.data
      ? `${CARTE.data.totals.requests} requests today · ${money(CARTE.data.totals.costUsd)} · ${CARTE.data.totals.running} running`
      : 'Waiting for the first requests…'),
    h('span', { class: 'grow' }),
    h('div', { class: 'carte-top' }),
    h('button', { class: 'btn sm', onclick: () => resetLayout() }, 'Reset layout'));
  host.appendChild(hdr);
  // The canvas is attached after this view is in the page, so it can measure itself.
  requestAnimationFrame(() => mount(host));
  return host;
}
