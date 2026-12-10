// @ts-check
// The Branches tab: a commit graph of every branch, refreshed while open.
import { api } from '../lib/api.js';
import { h, ico, sv } from '../lib/dom.js';
import { ago, when } from '../lib/format.js';
import { openTask } from '../panels/drawer.js';
import { view } from '../shell/nav.js';
import { render } from '../shell/render.js';
import { S, task } from '../state.js';
import { activityList } from './activity.js';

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
export function watchBranches() {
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
export function branchesView() {
  const repos = S.repos || [];
  if (S.hosted) return h('div', { class: 'box empty' }, 'The branch graph reads git on the computer, so it is only on the dashboard there.');
  if (!repos.length) return h('div', { class: 'box empty' }, h('div', { class: 'empty-t' }, 'No projects yet'), h('a', { class: 'btn sm primary', href: '#onboarding', style: 'margin-top:10px' }, 'Find my projects'));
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
        h('h2', null, 'Activity'),
        activityList(d.events, levelCls))));
}
