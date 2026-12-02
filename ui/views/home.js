// @ts-check
// The Overview tab.
import { goalCard, kpi, repoTag, showTasks, taskRow } from '../components.js';
import { api } from '../lib/api.js';
import { copyText } from '../lib/clipboard.js';
import { askDialog, toast } from '../lib/dialog.js';
import { h, ico } from '../lib/dom.js';
import { when } from '../lib/format.js';
import { openTask } from '../panels/drawer.js';
import { tabIcon } from '../shell/nav.js';
import { render } from '../shell/render.js';
import { S, byNew } from '../state.js';
import { orchestratorCard } from './team.js';

// ───────── views ─────────
export function homeView() {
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
  if (blocked.length) frag.append(...attention(blocked.sort(byNew)));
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

// ───────── Needs your attention: batch selection ─────────
// Which blocked tasks are ticked, and the last one clicked (the anchor for a shift-click range). Kept at module level so
// a selection survives the view being rebuilt by runner updates.
const PICK = { ids: /** @type {Set<string>} */ (new Set()), last: '', busy: '' };

/** The heading and the list of blocked tasks. With two or more, each row gets a tick box and the list a bar to act on the ticked ones. */
function attention(blocked) {
  for (const id of PICK.ids) if (!blocked.some((t) => t.id === id)) PICK.ids.delete(id); // retried, cancelled or unblocked since
  if (!blocked.some((t) => t.id === PICK.last)) PICK.last = '';
  const many = blocked.length > 1;
  const retryAll = many ? h('button', { class: 'btn sm primary', style: 'margin-left:auto', type: 'button', disabled: !!PICK.busy || null, onclick: () => run('retry', blocked) }, 'Retry all') : null;
  const head = h('h2', { class: 's-blocked' }, ico('blocked'), 'Needs your attention', retryAll);
  if (!many || S.hosted) return [head, h('div', { class: 'box' }, blocked.map((t) => taskRow(t)))]; // the hosted copy refuses every change
  const ids = blocked.map((t) => t.id);
  const picked = () => blocked.filter((t) => PICK.ids.has(t.id));
  const toggle = (id) => (/** @type {MouseEvent} */ e) => {
    const on = !PICK.ids.has(id);
    // Shift-click ticks (or unticks) everything between the last row clicked and this one, like a file list.
    const range = e.shiftKey && PICK.last && PICK.last !== id ? ids.slice(Math.min(ids.indexOf(PICK.last), ids.indexOf(id)), Math.max(ids.indexOf(PICK.last), ids.indexOf(id)) + 1) : [id];
    range.forEach((x) => (on ? PICK.ids.add(x) : PICK.ids.delete(x)));
    PICK.last = id;
    paint();
  };
  const rows = blocked.map((t) => taskRow(t, true, { on: PICK.ids.has(t.id), toggle: toggle(t.id) }));
  const all = h('input', { type: 'checkbox', 'aria-label': 'Select all tasks that need you', onclick: (e) => { e.stopPropagation(); setAll(e.target.checked); } });
  const allLabel = h('span', { class: 'pick-n' });
  const acts = h('div', { class: 'pick-acts' });
  const bar = h('div', { class: 'pick-bar', role: 'toolbar', 'aria-label': 'Act on the selected tasks' },
    h('label', { class: 'pick-all', title: 'Select all or none' }, h('span', { class: 'row-pick' }, all), allLabel), acts);
  const setAll = (on) => { ids.forEach((x) => (on ? PICK.ids.add(x) : PICK.ids.delete(x))); PICK.last = ''; paint(); };
  const box = h('div', { class: 'box pick-list', onkeydown: (e) => { if (e.key === 'Escape' && PICK.ids.size) { e.stopPropagation(); setAll(false); } } }, bar, rows);
  // Repaint the ticks and the bar in place: rebuilding the view would lose focus and scroll.
  function paint() {
    const n = PICK.ids.size;
    rows.forEach((r, i) => { const on = PICK.ids.has(ids[i]); r.classList.toggle('picked', on); const b = r.querySelector('.row-pick input'); if (b) b.checked = on; });
    all.checked = n > 0 && n === ids.length;
    all.indeterminate = n > 0 && n < ids.length;
    allLabel.textContent = n ? `${n} of ${ids.length} selected` : 'Select all';
    bar.classList.toggle('on', n > 0);
    const busy = !!PICK.busy;
    retryAll && (retryAll.disabled = busy);
    acts.replaceChildren(...(n
      ? [
        h('button', { type: 'button', class: 'btn sm primary', disabled: busy || null, title: 'Queue the selected tasks again, unchanged', onclick: () => run('retry', picked()) }, PICK.busy === 'retry' ? 'Retrying…' : `Retry ${n}`),
        h('button', { type: 'button', class: 'btn sm danger', disabled: busy || null, title: 'Cancel the selected tasks. You can retry a cancelled task later.', onclick: () => run('cancel', picked()) }, PICK.busy === 'cancel' ? 'Cancelling…' : `Cancel ${n}`),
        h('button', { type: 'button', class: 'btn sm', disabled: busy || null, title: 'Copy the selected task IDs, one per line', onclick: async () => toast(await copyText(picked().map((t) => t.id).join('\n')) ? (n === 1 ? 'Copied 1 task ID' : `Copied ${n} task IDs`) : 'Copy failed', false) }, 'Copy IDs'),
        h('button', { type: 'button', class: 'btn sm', disabled: busy || null, title: 'Untick every task (Esc)', onclick: () => setAll(false) }, 'Deselect'),
      ]
      : [h('span', { class: 'muted sm pick-hint' }, 'Tick tasks to retry, cancel or copy several at once. Shift-click selects a range.')]));
  }
  paint();
  return [head, box];
}

/** Retry or cancel a list of blocked tasks, one request at a time like Retry all, then say how it went. */
async function run(op, list) {
  if (!list.length || PICK.busy) return;
  const n = list.length;
  if (op === 'cancel' && n > 1 && !(await askDialog({
    title: `Cancel ${n} tasks?`, icon: 'cancelled', tone: 'danger', items: list.map((t) => `${t.repo}: ${t.title}`), itemsLabel: `Applies to ${n} tasks`,
    message: 'They stop waiting for you and move to Cancelled.', note: 'Nothing they changed is deleted, and you can retry a cancelled task later.',
    confirmLabel: `Cancel ${n} tasks`, cancelLabel: 'Keep them',
  }))) return;
  PICK.busy = op;
  render(true);
  const failed = [];
  for (const t of list) {
    try { await api(`/api/tasks/${t.id}/${op}`, {}); PICK.ids.delete(t.id); } catch (e) { failed.push(`${t.id}: ${e.message}`); }
  }
  PICK.busy = '';
  render(true);
  const ok = n - failed.length;
  if (ok) toast(op === 'retry' ? (ok === 1 ? 'Queued again' : `Queued ${ok} tasks again`) : ok === 1 ? 'Cancelled' : `Cancelled ${ok} tasks`);
  if (failed.length) toast(`Failed for ${failed.length} of ${n}: ${failed[0]}`, true);
}
