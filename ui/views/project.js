// @ts-check
// One project, like a repository page.
import { taskRow } from '../components.js';
import { newTask } from '../dialogs/new-task.js';
import { h, ico } from '../lib/dom.js';
import { view } from '../shell/nav.js';
import { S, byNew, switchOn } from '../state.js';
import { archivedLabel, isArchived, movedLabel, movedTo } from './projects/table.js';
import { agentRow, allAgents, branchChip } from './team.js';

// ───────── one project, like a repository page ─────────
export function projectView() {
  const name = view.project;
  const r = S.repos?.find((x) => x.name === name);
  const tasks = S.tasks.filter((t) => t.repo === name);
  const ag = allAgents().filter((a) => a.repo === name);
  const blocked = tasks.filter((t) => t.status === 'blocked').sort(byNew);
  const open = tasks.filter((t) => ['inbox', 'queued'].includes(t.status)).sort(byNew);
  const done = tasks.filter((t) => t.status === 'delivered').sort(byNew);
  const ideas = (S.ideas || []).filter((i) => i.repo === name && !i.vetoed);
  const go = (hash, filter) => () => { view.repo = name; view.filter = filter || view.filter; view.q = ''; location.hash = hash; };
  // GitHub-style underline tabs: the orange one is this page; the others open the matching list for this project.
  const utab = (icon, label, n, onclick, attn) => h('button', { type: 'button', class: 'utab', 'aria-current': onclick ? null : 'page', onclick }, ico(icon, '', 16), label, n || n === 0 ? h('span', { class: `cnt${attn && n ? ' attn' : ''}` }, n) : null);
  const paused = r && !switchOn(r, 'run');
  return h('div', { class: 'proj-page' },
    h('div', { class: 'pp-h' },
      h('span', { class: 'av pc', 'aria-hidden': 'true' }, ico('repo', '', 20)),
      h('div', { class: 'grow' }, h('h1', null, name), h('div', { class: 'meta' }, r ? (r.remote || (r.hasOrigin ? 'origin' : 'local only')) : 'not found on disk'))),
    r ? h('div', { class: 'pp-tags' },
      branchChip(r.defaultBranch || 'main', 'Default branch'),
      h('span', { class: 'label' }, !r.hasOrigin ? 'local branch' : { merge: 'merges when checks pass', pr: 'opens pull requests', branch: 'keeps a branch' }[r.deliver] || r.deliver),
      paused ? h('span', { class: 'label paused' }, 'Paused') : null,
      r.deploy ? h('span', { class: 'label' }, 'deploys') : null) : null,
    h('nav', { class: 'utabs', 'aria-label': 'Project sections' },
      utab('repo', 'Overview', null, null),
      utab('queued', 'Open tasks', open.length + tasks.filter((t) => t.status === 'running').length, go('#tasks', 'open')),
      utab('blocked', 'Needs you', blocked.length, go('#tasks', 'blocked'), true),
      utab('idea', 'Ideas', ideas.length, go('#ideas')),
      utab('delivered', 'Delivered', done.length, go('#tasks', 'done'))),
    S.hosted ? null : h('button', { class: 'btn primary wide', type: 'button', onclick: () => newTask(name) }, 'New task for ', name),
    h('h2', { id: 'pp-agents' }, ico('running', ag.length ? 'spin s-running' : ''), 'Agents working', h('span', { class: 'cnt' }, ag.length)),
    ag.length ? h('div', { class: 'box agents' }, ag.map((a) => agentRow(a, { showComputer: true, showRepo: false }))) : h('div', { class: 'box' }, h('div', { class: 'empty' }, 'No agent is working here right now.')),
    blocked.length ? [h('h2', { class: 's-blocked' }, ico('blocked'), 'Needs you'), h('div', { class: 'box' }, blocked.map((t) => taskRow(t, true, null, true)))] : null,
    open.length ? [h('h2', null, 'Up next', h('span', { class: 'cnt' }, open.length)), h('div', { class: 'box' }, open.slice(0, 8).map((t) => taskRow(t)))] : null,
    done.length ? [h('h2', null, ico('delivered', 's-delivered'), 'Recently delivered'), h('div', { class: 'box' }, done.slice(0, 6).map((t) => taskRow(t)))] : null);
}

/** Compact list of projects for phones, like a repository list: tap one to open its page. */
export function projectCards() {
  const ag = allAgents();
  return h('div', { class: 'box lis proj-cards' }, (S.repos || []).map((r) => {
    const n = ag.filter((a) => a.repo === r.name).length;
    const b = S.tasks.filter((t) => t.repo === r.name && t.status === 'blocked').length;
    return h('a', { class: `li${isArchived(r.name) ? ' archived' : ''}`, href: `#project/${encodeURIComponent(r.name)}` },
      h('span', { class: 'li-i' }, ico('repo', '', 16)),
      h('span', { class: 'grow' }, h('b', null, r.name), isArchived(r.name) ? [' ', archivedLabel()] : null, movedTo(r.name) ? [' ', movedLabel(r.name)] : null, h('div', { class: 'meta' }, r.remote || (r.hasOrigin ? 'origin' : 'local only'))),
      n ? h('span', { class: 'st s-running', title: `${n} agent${n > 1 ? 's' : ''} working` }, ico('running', 'spin', 12), n) : null,
      b ? h('span', { class: 'cnt attn', title: `${b} need you` }, b) : r.open ? h('span', { class: 'cnt' }, r.open) : null,
      ico('chev', 'muted'));
  }));
}
