// @ts-check
// The Activity tab: what just happened, then the statistics behind it.
import { kpi } from '../components.js';
import { h, ico } from '../lib/dom.js';
import { when } from '../lib/format.js';
import { openTask } from '../panels/drawer.js';
import { view } from '../shell/nav.js';
import { render } from '../shell/render.js';
import { S, task } from '../state.js';
import { statsView } from './stats.js';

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

export function activityView() {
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
    activityList(ev, cls),
    h('h2', null, 'Statistics'),
    statsView());
}

export function activityList(ev, cls) {
  return h('div', { class: 'box' }, ev.length ? ev.map((a) => h('div', { class: 'row click', onclick: a.task && task(a.task) ? () => openTask(a.task) : null }, h('span', { class: cls[a.level] || '', style: 'margin-top:2px' }, ico(a.level === 'ok' ? 'check' : a.level === 'err' ? 'error' : a.level === 'warn' ? 'attention' : 'skipped', '', 14)), h('div', { class: 'grow' }, a.msg), h('span', { class: 'muted sm' }, when(a.t)))) : h('div', { class: 'empty' }, 'No activity yet.'));
}
