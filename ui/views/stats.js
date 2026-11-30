// @ts-check
// The Stats tab.
import { kpi } from '../components.js';
import { h, sv } from '../lib/dom.js';
import { compact, fmtMs, when } from '../lib/format.js';
import { S } from '../state.js';

// ───────── statistics ─────────
// SVG charts, no library. Two series per chart at most, each with a legend and a direct label, hover text on every day.
const CW = 960, CH = 220, PL = 48, PR = 76, PT = 10, PB = 22;
export const dayLabel = (d) => new Date(d + 'T00:00:00Z').toLocaleDateString([], { month: 'short', day: 'numeric', timeZone: 'UTC' });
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
export function statsView() {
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
