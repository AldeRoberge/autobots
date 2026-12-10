// @ts-check
// Building blocks shared by several views: task rows, goal cards, KPI tiles, project tags and pickers, sorting.
import { copyBtn, copyText } from './lib/clipboard.js';
import { openTaskDetail } from './dialogs/task-detail.js';
import { act, toast } from './lib/dialog.js';
import { h, ico } from './lib/dom.js';
import { when } from './lib/format.js';
import { tr } from './lib/i18n.js';
import { menuButton } from './lib/popmenu.js';
import { closeDrawer, drawerId, openTask } from './panels/drawer.js';
import { view } from './shell/nav.js';
import { render } from './shell/render.js';
import { S, askLine, badge, openKeys, task, taskBadge } from './state.js';

// Which project a task, idea or goal item is about. Always shown first so a card is never ambiguous.
// Clicking it lists every task for that project.
export function repoTag(name) {
  const r = S?.repos?.find((x) => x.name === name);
  const tip = ['Project: ' + name, r?.remote ? 'origin: ' + r.remote : r ? 'no origin (local only)' : 'not found on disk', 'Click to see all tasks for this project'].join('\n');
  return h('button', { type: 'button', class: 'repo', title: tip, 'aria-label': 'Project ' + name + ', show its tasks', onclick: (e) => { e.stopPropagation(); e.preventDefault(); showRepo(name); } },
    ico('repo', '', 12), h('span', null, name), r?.remote && r.remote.split('/').pop().toLowerCase() !== name.split('/').pop().toLowerCase() ? h('span', { class: 'repo-r' }, r.remote) : null);
}
// A project name anywhere opens that project's page: its agents, what needs you, what is next and what landed.
export function showRepo(name) {
  if (drawerId) closeDrawer();
  view.project = name;
  location.hash = `#project/${encodeURIComponent(name)}`;
}
// Project picker shared by Tasks and Ideas: narrows the list to one repo.
export function repoPicker(items) {
  // Your project order (A to Z until you set one), then any project no longer on disk, A to Z.
  const names = [...new Set([...(S.repos || []).map((r) => r.name), ...items.map((x) => x.repo).sort((a, b) => a.localeCompare(b))])];
  const n = (name) => items.filter((x) => x.repo === name).length;
  return h('select', { class: 'repo-pick', 'aria-label': 'Project', title: 'Show only one project', onchange: (e) => ((view.repo = e.target.value || ''), render(true)) },
    h('option', { value: '', selected: !view.repo }, `All projects (${items.length})`),
    names.map((r) => h('option', { value: r, selected: view.repo === r }, `${r} (${n(r)})`)));
}

export function sigOf(s, view) {
  const { now, ...r } = s;
  r.computer = { ...r.computer, tickAt: 0 };
  r.computers = r.computers.map((c) => ({ ...c, seenAt: 0, data: c.data && { ...c.data, tickAt: 0 } }));
  return view + JSON.stringify(r);
}

// ───────── components ─────────
/**
 * One task as a list row. `pick` adds a tick box at the front for batch selection: `on` is whether it is ticked, and
 * `toggle` gets the click (so it can read shiftKey for a range). Ticking never opens the task.
 * @param {any} t @param {boolean} [onClick] @param {{ on: boolean, toggle: (e: MouseEvent) => void } | null} [pick]
 */
export function taskRow(t, onClick = true, pick = null, calm = false) {
  const a = t.attempts.at(-1);
  const meta = [h('span', { class: 'mono' }, t.id), h('span', null, 'opened ', when(t.created))];
  // The hosted copy merges every computer that publishes, so say where each task lives and on which branch.
  if (t.computer) meta.push(h('span', null, 'on ', h('b', null, t.computer)));
  if (t.computer && t.status === 'running') meta.push(h('span', { class: 'mono' }, `autobots/${t.id}`));
  if (t.status === 'running' && a) meta.push(h('span', null, `attempt ${a.n} · `, when(a.startedAt, 'elapsed')));
  else if (t.attempts.length) meta.push(h('span', null, `${t.attempts.length} attempt${t.attempts.length > 1 ? 's' : ''}`));
  const gone = S?.repos && ['inbox', 'queued', 'blocked'].includes(t.status) && !S.repos.some((r) => r.name === t.repo);
  const line = gone ? 'Project not found on disk or ignored. This task will be cancelled.' : t.status === 'running' ? t.phase : t.status === 'blocked' && t.ask ? [askLine(t), '. ', t.ask.why] : t.note || t.phase || a?.reason;
  return h(
    'div',
    {
      class: `row${onClick ? ' click' : ''}${pick?.on ? ' picked' : ''}`, 'data-task': t.id,
      tabindex: onClick ? '0' : null, 'aria-haspopup': onClick ? 'dialog' : null,
      onclick: onClick ? (e) => openTaskDetail(t, e.currentTarget) : null,
      onkeydown: onClick ? (e) => {
        if (e.target === e.currentTarget && e.key === 'Enter' && !e.repeat) {
          e.preventDefault();
          openTaskDetail(t, e.currentTarget);
        }
      } : null,
    },
    pick ? pickBox(t, pick) : null,
    h('span', { class: `row-ico s-${t.status}`, 'aria-hidden': 'true' }, ico(t.status, t.status === 'running' ? 'spin' : '')),
    h(
      'div',
      { class: 'grow' },
      h('div', { class: 'title' }, repoTag(t.repo), ' ', h('span', { 'data-notr': '' }, t.title), ' ', t.status === 'blocked' && !calm ? taskBadge(t) : null, ' ', t.priority === 1 ? h('span', { class: 'label p1' }, 'p1') : null, ' ', t.source !== 'manual' ? h('span', { class: 'label' }, t.source) : null),
      h('div', { class: 'meta' }, ...meta),
      line ? h('div', { class: `meta row-note ${t.status === 'blocked' ? 's-blocked' : ''}`, title: [line].flat().map((x) => tr(String(x))).join('') }, line) : null,
      t.status === 'running' ? h('div', { class: 'shimmer' }) : null,
    ),
    h('div', { class: 'row-acts' }, rowActions(t), t.status === 'blocked' ? null : taskBadge(t)),
  );
}

// The tick box in front of a row. Its cell is a bigger target than the box itself; a click anywhere in it toggles,
// and never reaches the row (which would open the task).
function pickBox(t, pick) {
  const box = h('input', { type: 'checkbox', checked: pick.on, 'aria-label': `Select ${t.title}`, onclick: (e) => { e.stopPropagation(); pick.toggle(e); } });
  return h('span', { class: 'row-pick', title: 'Select. Shift-click selects a range.', onclick: (e) => { e.stopPropagation(); if (e.target !== box) pick.toggle(e); } }, box);
}

// Inline per-row actions, mirroring the drawer and context menu. Clicks never open the drawer.
function rowActions(t) {
  const btn = (label, cls, path, ok) => h('button', { class: `btn sm ${cls}`, type: 'button', onclick: async (e) => { e.stopPropagation(); e.currentTarget.disabled = true; await act(`/api/tasks/${t.id}/${path}`, {}, ok); } }, label);
  const out = [];
  if (S?.hosted) return [copyBtn(() => t.id)]; // the read-only copy refuses every change
  if (t.status === 'inbox') out.push(btn('Approve', 'primary', 'approve', 'Approved'));
  // A blocked task has one main action. The rest sit in a menu, and the state is a chip beside the title, never among the buttons.
  if (t.status === 'blocked') {
    // Retrying a task whose project is gone can never work, so Cancel is the main action and Retry moves into the menu.
    const gone = S?.repos && !S.repos.some((r) => r.name === t.repo);
    return [gone ? btn('Cancel', 'danger', 'cancel', 'Cancelled') : btn('Retry', 'primary', 'retry', 'Queued again'), menuButton({ icon: 'more', title: 'More actions', caret: false, cls: 'btn sm icon', items: [
      gone ? { label: 'Retry', icon: 'undo', run: () => act(`/api/tasks/${t.id}/retry`, {}, 'Queued again') } : { label: 'Cancel the task', icon: 'cancelled', danger: true, run: () => act(`/api/tasks/${t.id}/cancel`, {}, 'Cancelled') },
      { label: 'Copy the ID', icon: 'copy', run: async () => { await copyText(t.id); toast('Copied', false); } },
      { label: 'Open the log', icon: 'external', run: () => openTaskDetail(t) },
    ] })];
  }
  if (t.status === 'blocked' || t.status === 'cancelled') out.push(btn('Retry', 'primary', 'retry', 'Queued again'));
  if (['inbox', 'queued', 'running', 'blocked'].includes(t.status)) out.push(btn('Cancel', 'danger', 'cancel', 'Cancelled'));
  out.push(copyBtn(() => t.id));
  return out;
}

export function goalCard(g) {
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
export function showTasks(filter) {
  view.filter = filter;
  view.q = '';
  view.repo = '';
  if (location.hash === '#tasks') render(true);
  else location.hash = '#tasks';
}

export function kpi(label, value, cls = '', onclick = null) {
  const el = h('div', { class: onclick ? 'kpi click' : 'kpi', ...(onclick ? { role: 'button', tabindex: '0', title: `Show ${label}` } : {}) }, h('b', { class: cls }, String(value)), h('span', null, label));
  if (onclick) {
    el.onclick = onclick;
    el.onkeydown = (e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onclick());
  }
  return el;
}
// Sort control shared by Tasks and Ideas. Newest first by default.
const SORTS = {
  tasks: [['new', 'Newest first', (a, b) => b.created - a.created], ['updated', 'Recently updated', (a, b) => b.updated - a.updated], ['old', 'Oldest first', (a, b) => a.created - b.created], ['priority', 'Priority', (a, b) => a.priority - b.priority || b.created - a.created]],
  ideas: [['new', 'Newest first', (a, b) => b.created - a.created], ['old', 'Oldest first', (a, b) => a.created - b.created], ['score', 'Highest score', (a, b) => (b.score ?? -99) - (a.score ?? -99) || b.created - a.created]],
};
const sortKey = (k) => { try { return localStorage.getItem('sort:' + k) || 'new'; } catch { return 'new'; } };
export const sortFn = (k) => (SORTS[k].find((x) => x[0] === sortKey(k)) || SORTS[k][0])[2];
export const sortPicker = (k) => h('select', { class: 'repo-pick', 'aria-label': 'Sort', title: 'Sort order', onchange: (e) => { try { localStorage.setItem('sort:' + k, e.target.value); } catch {} render(true); } },
  SORTS[k].map(([v, label]) => h('option', { value: v, selected: sortKey(k) === v }, label)));
