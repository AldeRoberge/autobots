// @ts-check
// The Activity tab.
import { kpi, repoTag } from '../components.js';
import { h, ico } from '../lib/dom.js';
import { fmtDur, when } from '../lib/format.js';
import { openTask } from '../panels/drawer.js';
import { view } from '../shell/nav.js';
import { render } from '../shell/render.js';
import { S, task } from '../state.js';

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

// ───────── happening now: every operation in flight ─────────
/** What each kind of operation is called, and the icon it gets. */
const OP_KIND = {
  runner: ['Runner', 'active'], task: ['Task', 'running'], scout: ['Scouting', 'planning'], plan: ['Goal planning', 'planning'],
  ci: ['CI check', 'check'], provider: ['Model call', 'running'], probe: ['Provider check', 'check'], scan: ['Project scan', 'repo'],
  index: ['Code index', 'repo'], merge: ['Merge', 'delivered'], deploy: ['Deploy', 'delivered'], assistant: ['Assistant', 'running'],
  facts: ['Project facts', 'repo'], orchestrate: ['Orchestrator', 'planning'],
};
const opKind = (k) => OP_KIND[k] || [k, 'running'];
const OP_COUNT = {
  runner: ['runner job', 'runner jobs'], task: ['task', 'tasks'], scout: ['scout step', 'scout steps'], plan: ['planning step', 'planning steps'],
  ci: ['CI check', 'CI checks'], provider: ['model call', 'model calls'], probe: ['provider check', 'provider checks'], scan: ['project scan', 'project scans'],
  index: ['index update', 'index updates'], merge: ['merge', 'merges'], deploy: ['deploy', 'deploys'], assistant: ['assistant answer', 'assistant answers'],
  facts: ['facts read', 'facts reads'], orchestrate: ['triage pass', 'triage passes'],
};
/** Counts per kind, most first: "3 tasks · 2 model calls". */
function opCounts(ops) {
  const n = {};
  for (const o of ops) n[o.kind] = (n[o.kind] || 0) + 1;
  return Object.entries(n).sort((a, b) => b[1] - a[1]).map(([k, c]) => { const w = OP_COUNT[k] || [k, k + 's']; return `${c} ${w[c === 1 ? 0 : 1]}`; });
}
/** The operations that count as work on the tab: everything but the always-on runner loop. */
export const busyOps = () => (S.ops || []).filter((o) => o.kind !== 'runner');

function opRow(o) {
  const [kind] = opKind(o.kind);
  const open = o.task && task(o.task) ? () => openTask(o.task) : null;
  return h('div', { class: `row opr${open ? ' click' : ''}${o.depth ? ' sub' : ''}`, style: o.depth ? `--d:${Math.min(o.depth, 4)}` : null, 'data-op': o.id, title: open ? 'Open this task' : null, onclick: open },
    h('span', { class: 'op-ic s-running' }, ico('running', 'spin', o.depth ? 12 : 14)),
    h('div', { class: 'grow' },
      h('div', { class: 'op-t' }, o.project ? repoTag(o.project) : h('span', { class: 'label', title: 'Not tied to one project' }, 'All projects'), ' ', h('span', { class: 'op-title' }, o.title), ' ', h('span', { class: 'label' }, kind)),
      h('div', { class: 'meta' }, h('span', { class: 'op-step' }, o.step), o.stepAt > o.startedAt + 1500 ? h('span', null, 'for ', when(o.stepAt, 'elapsed')) : null, o.detail ? h('span', null, o.detail) : null)),
    h('div', { class: 'op-when muted sm', title: `Started ${new Date(o.startedAt).toLocaleString()}` },
      h('div', null, when(o.startedAt, 'elapsed')), h('div', null, 'started ', new Date(o.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }))));
}

const OP_END = { ok: ['check', 's-ok', 'Finished'], failed: ['error', 's-failed', 'Failed'], cancelled: ['cancelled', 'muted', 'Cancelled'] };
function doneOpRow(o) {
  const [icon, cls, word] = OP_END[o.outcome] || OP_END.ok;
  const open = o.task && task(o.task) ? () => openTask(o.task) : null;
  return h('div', { class: `row opr${open ? ' click' : ''}`, onclick: open },
    h('span', { class: `op-ic ${cls}`, title: word }, ico(icon, '', 14)),
    h('div', { class: 'grow' },
      h('div', { class: 'op-t' }, o.project ? repoTag(o.project) : h('span', { class: 'label' }, 'All projects'), ' ', h('span', { class: 'op-title' }, o.title), ' ', h('span', { class: 'label' }, opKind(o.kind)[0])),
      h('div', { class: 'meta' }, h('span', { class: cls === 'muted' ? '' : cls }, word), o.note ? h('span', null, o.note) : h('span', null, 'last step: ', o.step))),
    h('div', { class: 'op-when muted sm' }, h('div', null, fmtDur(o.endedAt - o.startedAt)), h('div', null, when(o.endedAt))));
}

function opsPanel() {
  const ops = S.ops || [];
  const done = S.opsDone || [];
  const work = busyOps();
  const head = h('div', { class: 'box-h' },
    work.length ? ico('running', 'spin s-running', 14) : h('span', { class: 'dot ok', style: 'margin:0' }),
    h('span', null, 'Happening now'),
    h('span', { class: 'cnt' }, ops.length),
    h('span', { class: 'muted sm grow op-sum', style: 'font-weight:400' }, work.length ? opCounts(work).join(' · ') : 'Only the runner loop is active. Nothing else is in flight.'),
    h('span', { class: 'live-dot', title: 'Updates live as operations start and finish' }, 'live'));
  const now = h('div', { class: 'box ops' }, head, ops.length ? ops.map(opRow) : h('div', { class: 'empty' }, 'Nothing is running right now.'));
  const past = done.length
    ? h('details', { class: 'box ops', style: 'margin-top:12px', open: view.opsDoneOpen || null, ontoggle: (e) => (view.opsDoneOpen = e.currentTarget.open) },
        h('summary', { class: 'box-h' }, ico('chev', 'chev'), h('span', null, 'Just finished'), h('span', { class: 'cnt' }, done.length), h('span', { class: 'muted sm grow', style: 'font-weight:400' }, `the last ${done.length} operations to end, newest first`)),
        done.map(doneOpRow))
    : null;
  return h('div', { style: 'margin-bottom:20px' }, now, past);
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
    opsPanel(),
    h('h2', null, 'Event log'),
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

export function activityList(ev, cls) {
  return h('div', { class: 'box' }, ev.length ? ev.map((a) => h('div', { class: 'row click', onclick: a.task && task(a.task) ? () => openTask(a.task) : null }, h('span', { class: cls[a.level] || '', style: 'margin-top:2px' }, ico(a.level === 'ok' ? 'check' : a.level === 'err' ? 'error' : a.level === 'warn' ? 'attention' : 'skipped', '', 14)), h('div', { class: 'grow' }, a.msg), h('span', { class: 'muted sm' }, when(a.t)))) : h('div', { class: 'empty' }, 'No activity yet.'));
}
