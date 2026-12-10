// @ts-check
// Providers tab: the overview charts and the "make them better" list.
import { kpi } from '../components.js';
import { askDialog } from '../lib/dialog.js';
import { h, ico, sv } from '../lib/dom.js';
import { cap, compact, fmtWhen, niceMs } from '../lib/format.js';
import { jobButton } from '../lib/jobs.js';
import { render } from '../shell/render.js';
import { PROVIDER_ICONS, S, openKeys } from '../state.js';
import { ACCOUNT_ICONS } from './accounts.js';
import { ERR_HEAD, modelPicker, probeExpectMs, probeSeen, providerKeyForm, testProvider } from './providers.js';
import { dayLabel } from './stats.js';

// ───────── providers overview and "make them better" ─────────
// Built from S.providerHistory (a per-day roll-up kept for months, so it outlives the 500-call log), the live provider health, engines and accounts.
const POV = { metric: 'calls' };
const POV_METRICS = {
  calls: ['Calls', (r) => r.calls, (v) => v.toLocaleString()],
  tokens: ['Tokens', (r) => r.tokens, (v) => compact(v)],
  failed: ['Failures', (r) => r.errors + r.timeouts, (v) => v.toLocaleString()],
};
/**
 * What the same tokens would have cost on OpenAI's API, in USD per million tokens [in, out]. Each provider's model is matched to the
 * closest OpenAI tier by size: small models to gpt-5-nano, mid-size to gpt-5-mini, large or unknown to gpt-5. List prices; a rough guide.
 */
/** @type {Record<string, [string, number, number]>} */
const OPENAI_TIERS = {
  nano: ['gpt-5-nano', 0.05, 0.4],
  mini: ['gpt-5-mini', 0.25, 2],
  full: ['gpt-5', 1.25, 10],
};
function openaiTier(model) {
  const m = String(model || '').toLowerCase();
  const size = Number(/(\d+(?:\.\d+)?)\s*b\b/.exec(m)?.[1]);
  if (/nano|tiny|\b(1|3)b\b|-8b|-7b/.test(m) || (size && size <= 10)) return OPENAI_TIERS.nano;
  if (/mini|small|flash|lite|haiku|-(20|32|70|72|120)b|gpt-oss-120b|scout|maverick/.test(m) || (size && size < 200)) return OPENAI_TIERS.mini;
  return OPENAI_TIERS.full;
}
/** Money saved by one provider's tokens versus the OpenAI tier of its current model. */
export const savedOf = (model, tin, tout) => { const [, pi, po] = openaiTier(model); return (tin * pi + tout * po) / 1e6; };
export const usd = (v) => (v >= 100 ? `$${Math.round(v).toLocaleString()}` : v >= 0.01 || v === 0 ? `$${v.toFixed(2)}` : '<$0.01');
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
  const modelOf = (id) => S.providers.find((p) => p.id === id)?.model;
  for (const r of ranked) r.saved = savedOf(modelOf(r.id), r.tokensIn || 0, r.tokensOut || 0);
  const colorOf = new Map(series.map((s) => [s.id, s.color]));
  const calls = ranked.reduce((s, r) => s + r.calls, 0);
  const ok = ranked.reduce((s, r) => s + r.ok, 0);
  const okLat = ranked.reduce((s, r) => s + (r.avgMs == null ? 0 : r.avgMs * r.ok), 0);
  const okLatN = ranked.reduce((s, r) => s + (r.avgMs == null ? 0 : r.ok), 0);
  return {
    days: hist.days, starts: hist.starts || hist.days.map((d) => Date.parse(d + 'T00:00:00Z')), stepMs: hist.stepMs || 86400000, series, ranked, nameOf,
    colorOf: (id) => colorOf.get(id) || 'var(--s-other)',
    total: { calls, ok, rate: calls ? ok / calls : null, avgMs: okLatN ? Math.round(okLat / okLatN) : null, tokens: ranked.reduce((s, r) => s + r.tokens, 0), saved: ranked.reduce((s, r) => s + r.saved, 0) },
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
const povNow = () => /** @type {HTMLElement | null} */ (document.querySelector('.pov-root'))?.dataset.focus || '';
function povFocus(id, root = /** @type {HTMLElement | null} */ (document.querySelector('.pov-root'))) {
  if (!root) return;
  const f = id || POV_FOCUS.pin || '';
  root.classList.toggle('pov-focus', !!f);
  root.dataset.focus = f;
  for (const el of /** @type {NodeListOf<HTMLElement>} */ (root.querySelectorAll('[data-s]'))) {
    el.classList.toggle('on', el.dataset.s === f);
    if (el.hasAttribute('tabindex')) el.setAttribute('aria-pressed', String(!!POV_FOCUS.pin && el.dataset.s === POV_FOCUS.pin));
  }
  for (const d of /** @type {NodeListOf<Element & { _center?: (f: string) => void }>} */ (root.querySelectorAll('.pov-donut'))) d._center?.(f);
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
  povFocus(/** @type {HTMLElement | null | undefined} */ (el?.closest?.('.pov-root [data-s]'))?.dataset.s);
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
    if (z && !z.contains(e.relatedTarget)) { z._last = undefined; if (z._pick) povFocus(null); if (!/** @type {Element | null} */ (e.relatedTarget)?.closest?.('.pov-z')) hideTip(); }
  });
  document.addEventListener('click', (e) => {
    const el = dataS(e);
    if (!el || /** @type {Element} */ (e.target).closest('a,button')) return;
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

export function providersOverview() {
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
  // Say who the failures are, so an amber 67% is not a mystery.
  const lost = real.map((x) => ({ id: x.id, bad: x.calls - x.ok })).filter((x) => x.bad > 0).sort((x, y) => y.bad - x.bad);
  const allBad = lost.reduce((n, x) => n + x.bad, 0);
  const failedLine = t.rate != null && t.rate < 0.9 && lost.length ? h('p', { class: 'muted pov-why' }, `${pctOf(1 - t.rate)} of calls failed, mostly ${m.nameOf(lost[0].id)} (${lost[0].bad.toLocaleString()} of ${allBad.toLocaleString()} failures).`) : null;
  const root = h('div', { class: 'pov-root' }, head,
    h('div', { class: 'pov-kpis' },
      kpi('calls', t.calls.toLocaleString()),
      Object.assign(kpi('worked', pctOf(t.rate), rateCls), { title: 'Calls that worked, last 30 days. Green from 80%, amber from 50%, red below.' }),
      kpi('typical reply', t.avgMs == null ? '–' : niceMs(t.avgMs)),
      kpi('tokens', compact(t.tokens)),
      Object.assign(kpi('money saved', usd(t.saved), 's-delivered'), { title: "What these tokens would have cost on OpenAI instead. Each provider's model is priced as the closest of gpt-5-nano, gpt-5-mini or gpt-5 (list prices, last 30 days)." }),
      kpi('providers used', String(real.length))),
    failedLine,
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
      povBoard('Engines', 'attempts delivered, same ranking as Activity',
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
  const el = /** @type {HTMLDetailsElement | null} */ (document.querySelector(`[data-${kind}="${CSS.escape(id)}"]`));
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
    if (hl.status === 'no-key' && !S.hosted) g.setup.push({ ...row, why: `Paste ${p.missing.join(', ')} below. It is saved to data/keys.json and tested right away.${p.limits ? ` Free tier: ${p.limits}.` : ''}`, form: providerKeyForm(p), acts: [keyBtn(p)] });
    else if (hl.status === 'no-key') g.setup.push({ ...row, why: `Add ${p.missing.join(', ')} in data/keys.json or the environment.${p.limits ? ` Free tier: ${p.limits}.` : ''}`, acts: [keyBtn(p)] });
    else if (hl.status === 'disabled') g.setup.push({ ...row, why: 'Turned off in the config file. Remove it from the disabled list to use it.', acts: [] });
    else if (hl.holdUntil > t) g.wait.push({ ...row, until: hl.holdUntil, why: `${ERR_HEAD[kind] || 'Paused'} · back ${fmtWhen(hl.holdUntil, 'in')}`, acts: [] });
    else if (hl.status === 'error') g.fix.push({ ...row, why: `${ERR_HEAD[kind] || 'Failing'}. ${FIX_HINT[kind] || FIX_HINT.unknown}`, acts: [testBtn(p)] });
    else if (hl.status === 'unchecked') g.setup.push({ ...row, why: 'Has a key but was never tested. A test tells you if it works.', acts: [testBtn(p)] });
    else if (r && r.calls >= 10 && r.rate < 0.8) {
      const seen = probeSeen.get(p.id);
      const tested = seen ? ` Tested ${fmtWhen(seen.at, 'ago')}: ${seen.text}.${seen.ok ? ' The percentage is past calls, so it only rises as new calls succeed. A faster model helps.' : ''}` : '';
      const pick = S.hosted ? null : h('button', { type: 'button', class: 'btn sm', title: 'Open this provider and pick another model', onclick: () => changeModel(p) }, 'Change model');
      g.fix.push({ ...row, why: `Reachable, but ${r.ok ? `only ${pctOf(r.rate)}` : 'none'} of its last ${r.calls.toLocaleString()} calls worked. ${r.errors > r.timeouts ? 'Mostly errors: check the model and key.' : 'Mostly timeouts: try a faster model.'}${tested}`, acts: [pick, testBtn(p)] });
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

export function improvementSection() {
  const g = improvement();
  const card = (cls, icon, title, how, empty, items) => h('div', { class: `pov-card imp-card ${cls}` },
    h('div', { class: 'imp-h' }, ico(icon), h('b', null, title), h('span', { class: 'n label' }, String(items.length))),
    h('div', { class: 'imp-how' }, how),
    items.length
      ? h('div', { class: 'imp-list' }, items.map((i) => h('div', { class: 'imp-row' },
        h('span', { 'aria-hidden': 'true' }, i.icon),
        h('div', { class: 'who' }, i.kind ? h('a', { href: '#providers', onclick: (e) => { e.preventDefault(); jumpTo(i.kind, i.id); } }, i.name) : h('b', null, i.name), h('span', { class: 'why' }, i.why), i.form || null),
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
