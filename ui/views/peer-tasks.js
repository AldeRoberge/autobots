// @ts-check
// Tasks that run on the other linked computers, listed under your own and steered from here.
// Every action is sent to the owning computer (POST /api/peers/act), which does it with its own token and rules.
import { api } from '../lib/api.js';
import { toast } from '../lib/dialog.js';
import { h, ico } from '../lib/dom.js';
import { when } from '../lib/format.js';
import { S, badge } from '../state.js';

const LABEL = { approve: 'Approve', retry: 'Retry', cancel: 'Cancel', merge: 'Merge' };
const DONE = { approve: 'Approved', retry: 'Queued again', cancel: 'Cancelled', merge: 'Merging…' };

/** Ask another computer to do something. Shows its answer, or why it could not. */
export async function actOn(computer, path, body, ok) {
  try {
    await api('/api/peers/act', { name: computer, path, body: body ?? {} });
    if (ok) toast(`${ok} on ${computer}`);
  } catch (e) { toast(e.message, true); }
}

/** The other computers that share their tasks, online or not (offline ones show their last known list). */
export const linked = () => (S.computers || []).filter((c) => !c.self && c.feed);

/**
 * One box per linked computer with its matching tasks.
 * @param {(t: any) => boolean} match status filter and search
 * @param {string} [repo] only this project
 */
export function peerTasks(match, repo) {
  if (S.hosted) return [];
  return linked().map((c) => {
    const list = c.feed.tasks.filter((t) => (!repo || t.repo === repo) && match(t));
    if (!list.length) return null;
    return h('div', { class: 'box', style: 'margin-top:12px' },
      h('div', { class: 'meta', style: 'padding:8px 12px;display:flex;gap:8px;align-items:center' }, h('span', { class: `dot ${c.online ? 'ok' : 'error'}`, style: 'margin:0' }), h('b', null, `On ${c.name}`), c.online ? null : h('span', null, 'offline, last known list')),
      list.map((t) => h('div', { class: 'row', 'data-task': t.id },
        h('span', { class: `row-ico s-${t.status}`, 'aria-hidden': 'true' }, ico(t.status, t.status === 'running' ? 'spin' : '')),
        h('div', { class: 'grow' }, h('div', { 'data-notr': '' }, t.title), h('div', { class: 'meta' }, h('span', { class: 'mono' }, t.id), h('span', null, t.repo), h('span', null, 'updated ', when(t.updated)), t.note ? h('span', null, t.note) : null)),
        badge(t.status),
        c.online ? t.actions.map((a) => h('button', { class: `btn sm${a === 'cancel' ? ' danger' : ''}`, type: 'button', onclick: (e) => { e.currentTarget.disabled = true; actOn(c.name, `/api/tasks/${t.id}/${a}`, {}, DONE[a]); } }, LABEL[a])) : null)));
  }).filter(Boolean);
}
