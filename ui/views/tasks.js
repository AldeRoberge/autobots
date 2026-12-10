// @ts-check
// The Tasks tab.
import { repoPicker, sortFn, sortPicker, taskRow } from '../components.js';
import { newTask } from '../dialogs/new-task.js';
import { act } from '../lib/dialog.js';
import { $, h } from '../lib/dom.js';
import { view } from '../shell/nav.js';
import { render } from '../shell/render.js';
import { S, isOpen } from '../state.js';
import { peerTasks } from './peer-tasks.js';

// Empty-state text per filter: say what the list is for and what to do next.
const EMPTY_HINT = {
  open: 'Nothing open right now. Describe a change above or click "New task".',
  running: 'Nothing is running right now. Queued tasks start on their own.',
  queued: 'The queue is empty. New tasks wait here until a bot picks them up.',
  blocked: 'Nothing needs you. Blocked tasks appear here with the reason.',
  done: 'No finished tasks yet. Delivered and cancelled tasks show up here.',
};
export function tasksView() {
  // With nothing open but tasks waiting on you, open on those instead of an empty list.
  const f = view.filter || (!S.tasks.some(isOpen) && S.tasks.some((t) => t.status === 'blocked') ? 'blocked' : 'open');
  const q = (view.q || '').toLowerCase();
  const sets = { open: (t) => isOpen(t), running: (t) => t.status === 'running', queued: (t) => t.status === 'queued' || t.status === 'inbox', blocked: (t) => t.status === 'blocked', done: (t) => t.status === 'delivered' || t.status === 'cancelled', all: () => true };
  const list = S.tasks.filter(sets[f]).filter((t) => !view.repo || t.repo === view.repo).filter((t) => !q || `${t.title} ${t.repo} ${t.id} ${t.source}`.toLowerCase().includes(q)).sort(sortFn('tasks'));
  const inRepo = (t) => !view.repo || t.repo === view.repo;
  const seg = (k, label) => h('button', { class: `btn${f === k ? ' primary' : ''}`, onclick: () => ((view.filter = k), render(true)) }, label, ' ', h('span', { class: 'cnt' }, S.tasks.filter(inRepo).filter(sets[k]).length));
  return h(
    'div',
    null,
    h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;align-items:center' }, seg('open', 'Open'), seg('running', 'Running'), seg('queued', 'Queued'), seg('blocked', 'Blocked'), seg('done', 'Done'), seg('all', 'All'), repoPicker(S.tasks.filter(sets[f])), sortPicker('tasks'), h('input', { id: 'tq', placeholder: 'Filter… (press /)', title: 'Filter by title, project, id or source',value: view.q || '', style: 'flex:1;min-width:140px;width:auto', oninput: (e) => ((view.q = e.target.value), render(true), $('#tq')?.focus(), $('#tq')?.setSelectionRange(99, 99)) }), S.tasks.some((t) => t.status === 'inbox') ? h('button', { class: 'btn', title: 'Queue every task waiting for approval', onclick: () => act('/api/inbox/approve', {}, 'Approved all') }, 'Approve all') : null, h('button', { class: 'btn primary', onclick: () => newTask(view.repo || undefined) }, 'New task')),
    h('div', { class: 'box' }, list.length ? list.map((t) => taskRow(t, true, null, f === 'blocked')) : h('div', { class: 'empty' }, S.tasks.length ? (view.repo ? `No ${f === 'all' ? '' : f + ' '}tasks for ${view.repo}.` : (view.q ? `No tasks match "${view.q}".` : EMPTY_HINT[f] || 'No tasks match this filter.')) : 'No tasks yet. Click "New task" above to queue one.')),
    peerTasks((t) => sets[f](t) && (!q || `${t.title} ${t.repo} ${t.id} ${t.source}`.toLowerCase().includes(q)), view.repo),
  );
}
