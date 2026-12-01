// @ts-check
// The Overview tab.
import { goalCard, kpi, repoTag, showTasks, taskRow } from '../components.js';
import { act, toast } from '../lib/dialog.js';
import { h, ico } from '../lib/dom.js';
import { when } from '../lib/format.js';
import { openTask } from '../panels/drawer.js';
import { tabIcon } from '../shell/nav.js';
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
  if (blocked.length) frag.append(h('h2', { class: 's-blocked' }, ico('blocked'), 'Needs your attention', blocked.length > 1 ? h('button', { class: 'btn sm primary', style: 'margin-left:auto', type: 'button', onclick: async (e) => { e.currentTarget.disabled = true; for (const t of blocked) await act(`/api/tasks/${t.id}/retry`, {}); toast(`Queued ${blocked.length} tasks again`); } }, 'Retry all') : null), h('div', { class: 'box' }, blocked.sort(byNew).map((t) => taskRow(t))));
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
