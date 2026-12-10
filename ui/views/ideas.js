// @ts-check
// The Ideas tab: what the scouts propose, with veto and restore.
import { repoPicker, repoTag, sortFn, sortPicker } from '../components.js';
import { api } from '../lib/api.js';
import { act, toast } from '../lib/dialog.js';
import { h, ico } from '../lib/dom.js';
import { when } from '../lib/format.js';
import { spinner } from '../lib/progress.js';
import { openTask } from '../panels/drawer.js';
import { view } from '../shell/nav.js';
import { render } from '../shell/render.js';
import { S, openKeys, switchOn, task } from '../state.js';

// What each scout is doing right now (or why none is running), replacing the static explainer.
const SCOUT_STAGE = { reading: 'Reading', proposing: 'Proposing changes for', reviewing: 'Reviewing proposals for', picking: 'Picking the best idea for' };
function scoutsNow() {
  const sc = S.scouts;
  if (!sc) return h('div', { class: 'grow' });
  const live = !!sc.repo;
  return h('div', { class: 'box grow scouts' },
    h('div', { class: `box-h${!live && /^Daily limit/.test(sc.waiting || '') ? ' scout-limit' : ''}` }, live ? spinner(12, 'Scouting') : h('span', { class: 'dot', style: 'margin:0' }), live ? [SCOUT_STAGE[sc.stage] || sc.stage, ' ', repoTag(sc.repo), h('span', { class: 'muted sm', style: 'font-weight:400' }, 'for ', when(sc.since, 'elapsed'))] : h('span', { style: 'font-weight:400' }, sc.waiting || 'Idle', limitResumes(sc.waiting) ? [' Scouts resume ', when(limitResumes(sc.waiting), 'in'), '.'] : null), sc.repo ? null : sc.since ? h('span', { class: 'muted sm', style: 'margin-left:auto;font-weight:400' }, 'last pass ', when(sc.since)) : null),
    sc.agents.map((a) => h('div', { class: 'row', style: 'align-items:center;padding:6px 16px' },
      a.state === 'working' ? spinner(12, a.name + ' is working') : h('span', { class: `dot ${a.state === 'failed' ? 'error' : a.state === 'done' ? 'ok' : ''}`, style: 'margin:0' }),
      h('b', { style: 'min-width:130px' }, a.name),
      h('span', { class: `grow${a.state === 'failed' ? ' s-failed' : a.state === 'working' ? '' : ' muted'}` }, a.doing),
      a.provider ? h('span', { class: 'label' }, a.provider) : null,
      h('span', { class: 'muted sm' }, when(a.since, a.state === 'working' ? 'elapsed' : 'ago')))));
}
/** When the daily scout limit lifts: the moment the oldest of the scout tasks that count against it is 24 hours old. */
function limitResumes(text) {
  const m = /\((\d+) scout tasks/.exec(text || '');
  if (!m) return null;
  const day = 24 * 3600e3;
  const made = S.tasks.filter((x) => x.source === 'scout' && x.created > Date.now() - day).map((x) => x.created).sort((a, b) => a - b);
  const at = made[made.length - Number(m[1])];
  return at ? at + day : null;
}
/** The state tabs on the list, in the order people care about. */
const IDEA_TABS = [['debating', 'Under review'], ['picked', 'Picked'], ['rejected', 'Dropped']];
let ideaTab = '';
const IDEA_STATUS = { debating: ['active', 'Under review'], picked: ['delivered', 'Picked'], rejected: ['cancelled', 'Dropped'] };
const quoteTitle = (t) => `“${t.length > 60 ? t.slice(0, 59) + '…' : t}”`;
/** Veto an idea: it never becomes a task and scouts never propose it again. The notice offers Undo. */
function vetoIdea(i) {
  api(`/api/ideas/${encodeURIComponent(i.id)}/veto`, {})
    .then((r) => {
      i.vetoed = r.vetoed || { at: Date.now() }; // move it at once; the state stream confirms it
      render(true);
      toast(`Vetoed ${quoteTitle(i.title)}. ${r.task === 'cancelled' ? 'Its task was cancelled.' : r.task === 'kept' ? 'Its change was already delivered, so that stays.' : 'Scouts won’t propose it again.'}`, false, { label: 'Undo', icon: 'undo', run: () => restoreIdea(i, true) });
    })
    .catch((e) => toast(e.message, true));
}
/** Undo a veto, from the notice's Undo or the Vetoed section's Restore. */
function restoreIdea(i, undo = false) {
  api(`/api/ideas/${encodeURIComponent(i.id)}/restore`, {})
    .then((r) => {
      delete i.vetoed;
      render(true);
      toast(`${undo ? 'Veto undone' : `Restored ${quoteTitle(i.title)}`}.${r.task === 'restored' ? ' Its task is back.' : ''}`);
    })
    .catch((e) => toast(e.message, true));
}
/** Ideas you vetoed, collapsed under the list, each with Restore. */
function vetoedIdeas(list) {
  if (!list.length) return null;
  const key = 'ideas:vetoed';
  const d = h('details', { class: 'box vetoed-ideas', 'data-k': key, open: openKeys.has(key) },
    h('summary', { class: 'box-h' }, ico('chev', 'chev'), h('span', { class: 'grow' }, 'Vetoed', h('span', { class: 'cnt' }, list.length)), h('span', { class: 'muted sm vetoed-hint' }, 'Never queued, never proposed again')),
    list.map((i) => h('div', { class: 'row vetoed-row' },
      h('div', { class: 'grow vetoed-main' },
        h('div', { class: 'vetoed-title' }, repoTag(i.repo), h('span', { title: i.prompt }, i.title)),
        h('div', { class: 'meta' }, 'proposed by ', h('b', null, i.proposedBy), ' · vetoed ', when(i.vetoed.at))),
      h('button', { type: 'button', class: 'btn sm', title: 'Restore: scouts may pick it again, and a task the veto cancelled goes back to where it was', 'aria-label': `Restore idea: ${i.title}`, onclick: () => restoreIdea(i) }, ico('undo', '', 12), 'Restore'))));
  d.addEventListener('toggle', () => (d.open ? openKeys.add(key) : openKeys.delete(key)));
  return d;
}
/** Which projects have idea generation off, said once above the list, with a way to change it. */
function ideasOffNote() {
  const off = (S.repos || []).filter((r) => !switchOn(r, 'ideas') || r.locked?.ideas).map((r) => r.name).filter((n) => !view.repo || n === view.repo);
  if (!off.length) return null;
  const names = off.length > 4 ? `${off.slice(0, 4).join(', ')} and ${off.length - 4} more` : off.join(', ');
  return h('p', { class: 'muted sm ideas-off' }, `Idea generation is off for ${names}. `, h('a', { href: '#projects' }, 'Change it in Projects'), '.');
}
export function ideasView() {
  const all = S.ideas.filter((i) => !i.vetoed);
  const mine = (i) => !view.repo || i.repo === view.repo;
  const list = all.filter(mine).sort(sortFn('ideas'));
  const byState = Object.fromEntries(IDEA_TABS.map(([k]) => [k, list.filter((i) => i.status === k)]));
  const cur = ideaTab || IDEA_TABS.find(([k]) => byState[k].length)?.[0] || 'debating';
  const shown = byState[cur] || [];
  const tabs = list.length ? h('div', { class: 'ideas-tabs', role: 'tablist', 'aria-label': 'Ideas by state' }, IDEA_TABS.map(([k, label]) => h('button', { type: 'button', role: 'tab', class: `btn${cur === k ? ' primary' : ''}`, 'aria-selected': String(cur === k), onclick: () => { ideaTab = k; render(true); } }, label, ' ', h('span', { class: 'cnt' }, byState[k].length)))) : null;
  const vetoed = S.ideas.filter((i) => i.vetoed && mine(i)).sort((a, b) => b.vetoed.at - a.vetoed.at);
  return h(
    'div',
    { class: 'ideas-view' },
    h('h2', null, 'Ideas', h('span', { class: 'cnt' }, all.length)),
    h('div', { class: 'ideas-toolbar-top' }, scoutsNow(), h('button', { class: 'btn', onclick: () => act('/api/scout', { on: !S.computer.scouting }, S.computer.scouting ? 'Scouts paused' : 'Scouts resumed') }, S.computer.scouting ? 'Pause scouts' : 'Resume scouts')),
    S.ideas.length ? h('div', { class: 'ideas-toolbar' }, repoPicker(S.ideas), sortPicker('ideas')) : null,
    ideasOffNote(),
    tabs,
    list.length && !shown.length ? h('div', { class: 'box' }, h('div', { class: 'empty' }, 'Nothing in this state.')) : null,
    shown.length
      ? h('div', { class: 'stack' }, shown.map((i) => {
          const key = `idea:${i.id}`;
          const d = h('details', { class: 'box', 'data-k': key, open: openKeys.has(key) },
            h('summary', { class: 'box-h' }, ico('chev', 'chev'), h('span', { class: 'grow' }, repoTag(i.repo), ' ', h('span', { 'data-notr': '' }, i.title)), i.score != null ? h('span', { class: 'score', title: 'Score = average value − 0.7 × average risk − 0.3 × average effort' }, `score ${i.score}`) : null, h('span', { class: `st s-${(IDEA_STATUS[i.status] || [])[0] || 'active'}` }, (IDEA_STATUS[i.status] || [])[1] || i.status),
              cur === 'rejected' ? null : h('button', { type: 'button', class: 'btn sm idea-veto', title: 'Veto: never turn this idea into a task, and stop scouts proposing it again', 'aria-label': `Veto idea: ${i.title}`, onclick: (e) => (e.preventDefault(), e.stopPropagation(), vetoIdea(i)) }, ico('veto', '', 12), 'Veto')),
            h('div', { class: 'row idea-body' }, h('div', { class: 'idea-prompt', 'data-notr': '' }, i.prompt), h('div', { class: 'meta idea-meta' }, 'proposed by ', h('b', null, i.proposedBy), ' for ', h('b', null, i.repo), ' · ', when(i.created), i.taskId && task(i.taskId) ? [' · ', h('a', { href: '#', onclick: (e) => (e.preventDefault(), openTask(i.taskId)) }, 'view task')] : null),
              i.opinions.map((o) => h('div', { class: 'op idea-op' }, h('b', null, o.agent), o.provider ? h('span', { class: 'label', style: 'margin-left:6px' }, o.provider) : null, o.value != null ? h('span', { class: 'score', style: 'margin-left:8px' }, `value ${o.value} · risk ${o.risk} · effort ${o.effort}`) : null, h('div', null, o.text)))),
          );
          d.addEventListener('toggle', () => (d.open ? openKeys.add(key) : openKeys.delete(key)));
          return d;
        }))
      : list.length ? null : h('div', { class: 'box' }, h('div', { class: 'empty ideas-empty' }, S.ideas.length && view.repo
          ? [h('b', null, 'No ideas yet'), h('div', { class: 'muted sm' }, vetoed.length ? `Nothing open for ${view.repo}. The ideas you vetoed are below.` : `No ideas for ${view.repo} yet.`)]
          : S.ideas.length
            ? [h('b', null, 'Nothing open'), h('div', { class: 'muted sm' }, 'You vetoed every idea so far. New ones show up after the next scout pass.')]
          : S.computer.scouting
            ? [h('b', null, 'Waiting for the first pass'), h('div', { class: 'muted sm' }, 'Scouts have not proposed anything yet. The first pass starts shortly after the runner boots.')]
            : [h('b', null, 'Scouts are paused'), h('div', { class: 'muted sm' }, 'Resume scouts to get new ideas.')])),
    vetoedIdeas(vetoed),
  );
}
