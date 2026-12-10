// @ts-check
// The task panel (drawer), and the address bar state for views and tasks.
import { repoTag } from '../components.js';
import { api } from '../lib/api.js';
import { copyBtn } from '../lib/clipboard.js';
import { makeConsole } from '../lib/console.js';
import { act } from '../lib/dialog.js';
import { $, h, ico, relabel } from '../lib/dom.js';
import { compact, when } from '../lib/format.js';
import { savedOf, usd } from '../views/providers-overview.js';
import { chatSection, closeChat, openChat } from './task-chat.js';
import { TABS, view } from '../shell/nav.js';
import { VIEWS } from '../shell/render.js';
import { S, STATUS, askLine, engineName, task, taskBadge } from '../state.js';
import { branchChip } from '../views/team.js';
import { diffBody, diffMeta, prTextBox } from '../views/task-diff.js';

// ───────── drawer ─────────
export let drawerId = null;
let logTimer = null;
let logEl = null;
// The address names the open view and, while a task drawer is open, that task: #tasks/<id>.
// Opening or closing the drawer adds a history entry, so Back undoes it; reopening the link restores both.
// A project page keeps its project in the address too: #project/<name>[/<task id>].
export function setUrl(name, id) {
  const at = name === 'project' && view.project ? `project/${encodeURIComponent(view.project)}` : name;
  const want = `#${at}${id ? '/' + encodeURIComponent(id) : ''}`;
  if (location.hash !== want) history.pushState(null, '', want);
}
export function parseUrl() {
  const [n, ...rest] = location.hash.slice(1).split('/');
  if (n === 'project') return rest[0] ? { name: n, project: decodeURIComponent(rest[0]), id: rest[1] ? decodeURIComponent(rest.slice(1).join('/')) : null } : { name: 'projects', id: null };
  return { name: VIEWS[n === 'stats' ? 'activity' : n] ? (n === 'stats' ? 'activity' : n) : n ? 'notfound' : 'home', id: rest.length ? decodeURIComponent(rest.join('/')) : null };
}
/** The breadcrumb trail in the header, like GitHub's "owner / repo": autobots / Projects / <project> / <task>. The last crumb is the page you are on. */
export function paintCrumbs() {
  const nav = $('#crumbs');
  if (!nav) return;
  const trail = [];
  const label = TABS.find((t) => t[0] === view.name)?.[1];
  if (view.name === 'project') {
    trail.push(['Projects', '#projects'], [view.project || '', `#project/${encodeURIComponent(view.project || '')}`]);
  } else if (view.name !== 'home' && label) trail.push([label, `#${view.name}`]);
  const t = drawerId && S && task(drawerId);
  if (t) trail.push([t.title || t.id, null]);
  const all = [['autobots', '#home'], ...trail];
  nav.replaceChildren(h('ol', null, all.map(([text, href], i) => {
    const last = i === all.length - 1;
    return h('li', null, last || !href ? h('span', { 'aria-current': last ? 'page' : null, title: text }, text) : h('a', { href, title: text }, text));
  })));
}
export function closeDrawer() {
  drawerId = null;
  paintCrumbs();
  setUrl(view.name, null);
  closeChat();
  clearInterval(logTimer);
  $('#drawer').classList.remove('on');
  $('#scrim').classList.remove('on');
  $('#drawer').setAttribute('aria-hidden', 'true');
}
export function openTask(id) {
  drawerId = id;
  paintCrumbs();
  setUrl(view.name, id);
  logEl = makeConsole();
  // Fold state starts fresh for each task: the output is open only while the task is running.
  dOpen.clear();
  if (task(id)?.status === 'running') dOpen.add('output');
  $('#drawer').classList.add('on');
  $('#scrim').classList.add('on');
  $('#drawer').setAttribute('aria-hidden', 'false');
  openChat(id); // before the first draw, so the Ask AI row is already in the panel
  renderDrawer();
  const poll = async () => {
    if (!drawerId) return;
    try {
      const r = await api(`/api/tasks/${drawerId}/log`);
      logEl.setText(r.text || '');
    } catch (e) {
      logEl.setError(`Could not load output (${e.message}). Retrying…`);
    }
  };
  clearInterval(logTimer);
  void poll();
  logTimer = setInterval(poll, 1500);
}
// A ready-to-paste prompt for a coding agent to fix this task: the request, where it stands, and what went wrong last time.
function fixPrompt(t) {
  const last = t.attempts.at(-1);
  const clip = (s, n = 1500) => (s.length > n ? s.slice(0, n) + '…' : s);
  const lines = ['Fix this issue in the ' + t.repo + ' repository.', '', 'Title: ' + t.title, '', 'Request:', (t.prompt || '').trim()];
  if (t.note) lines.push('', 'Status: ' + (STATUS[t.status] || t.status) + '. ' + t.note);
  if (last) {
    lines.push('', 'Last attempt (' + last.n + ', ' + engineName(last.engine) + (last.outcome ? ', ' + last.outcome : '') + '):');
    if (last.reason) lines.push(last.reason);
    if (last.detail) lines.push('', clip(last.detail));
  }
  lines.push('', 'Make the smallest change that fixes it, run the repository checks, and confirm the result before finishing.');
  // The marker is how autobots learns the task is done, whichever AI or computer does the fix: it watches GitHub and git for it.
  lines.push('', 'When you commit, end the commit message with this line, and put the same line in the pull request description if you open one, so autobots can tell this task is done:', 'Autobots-Task: ' + t.id);
  if (!S.hosted) lines.push('', 'Optional, once it is committed and if you can reach ' + location.origin + ' from where you run, also report it (put the commit sha in place of <sha>):', 'curl -X POST -H "x-autobots: 1" "' + location.origin + '/api/tasks/' + t.id + '/done?commit=<sha>"', 'If that fails, skip it: the line in the commit is enough.');
  return lines.join('\n');
}
async function copyFixPrompt(t, btn) {
  try {
    await navigator.clipboard.writeText(fixPrompt(t));
    relabel(btn, 'Copied!');
  } catch {
    relabel(btn, 'Copy failed');
  }
  setTimeout(() => relabel(btn, 'Copy prompt'), 1500);
}

const DEPLOY = { pending: 'Deploy waiting', running: 'Deploying', succeeded: 'Deployed', failed: 'Deploy failed', superseded: 'Deployed with a newer change' };
function deploySection(d) {
  const cls = d.state === 'succeeded' ? 's-delivered' : d.state === 'failed' ? 's-blocked' : d.state === 'running' ? 's-running' : 'muted';
  return [
    h('h3', null, 'Deploy'),
    h('div', { class: cls }, DEPLOY[d.state] || d.state, ' · ', h('span', { class: 'mono' }, d.commit.slice(0, 7)), d.startedAt ? [' · started ', when(d.startedAt)] : null, d.endedAt ? [' · ended ', when(d.endedAt)] : null),
    d.phase && d.state === 'running' ? h('div', { class: 'meta' }, d.phase) : null,
    d.reason && d.state !== 'succeeded' ? h('div', { class: 'meta' }, d.reason) : null,
    d.url ? h('div', { class: 'meta' }, h('a', { href: d.url, target: '_blank', rel: 'noreferrer' }, d.url)) : null,
    d.fixTask ? h('div', { class: 'meta' }, 'Fix queued: ', h('a', { href: '#', onclick: (e) => (e.preventDefault(), openTask(d.fixTask)) }, d.fixTask)) : null,
    d.detail ? h('pre', { class: 'log mono', style: 'max-height:160px;margin-top:6px' }, d.detail) : null,
  ];
}

// Which folded parts of the task panel are open. Kept outside renderDrawer because the panel is rebuilt on every state update.
const dOpen = new Set();
/** A folded part of the task panel: a one-line summary that opens to the full detail. */
function fold(key, title, meta, ...kids) {
  // The Changes part loads its diff when opened, so opening it redraws the panel once.
  return h('details', { class: 'dfold', open: dOpen.has(key) || null, ontoggle: (e) => ((e.currentTarget.open ? dOpen.add(key) : dOpen.delete(key)), key === 'changes' && renderDrawer()) },
    h('summary', null, h('span', { class: 'dfold-t' }, title), meta ? h('span', { class: 'dfold-m' }, meta) : null, h('span', { class: 'dfold-c', 'aria-hidden': 'true' }, ico('chevron', '', 12))),
    h('div', { class: 'dfold-b' }, kids));
}
let menuWired = false;
export function renderDrawer() {
  const t = drawerId && task(drawerId);
  const el = $('#drawer');
  if (!t) return drawerId && closeDrawer();
  if (!menuWired) {
    menuWired = true;
    // A click anywhere outside the "more" menu closes it.
    document.addEventListener('click', (e) => { for (const m of /** @type {NodeListOf<HTMLDetailsElement>} */ (document.querySelectorAll('.dmenu[open]'))) if (!m.contains(/** @type {Node} */ (e.target))) (m.open = false, dOpen.delete('menu')); });
  }
  const last = t.attempts.at(-1);
  const base = S.repos?.find((r) => r.name === t.repo)?.defaultBranch || 'main';
  const failedN = t.attempts.filter((a) => a.outcome && a.outcome !== 'delivered').length;

  // Actions: the one or two that move this task forward stay in view, the rest sit in the ⋯ menu.
  const acts = [];
  const menu = [];
  if (t.status === 'inbox') acts.push(h('button', { class: 'btn primary', onclick: () => act(`/api/tasks/${t.id}/approve`, {}, 'Approved') }, 'Approve'));
  if (t.status === 'blocked' || t.status === 'cancelled') acts.push(h('button', { class: 'btn primary', onclick: () => act(`/api/tasks/${t.id}/retry`, {}, 'Queued again') }, 'Retry'));
  if (t.status === 'delivered' && !t.merged && last && (last.delivered === 'branch' || last.delivered === 'pr')) acts.push(h('button', { class: 'btn primary', title: 'Rebase on the newest default branch, run the checks again and merge', onclick: () => act(`/api/tasks/${t.id}/merge`, {}, 'Merging…') }, `Merge to ${base}`));
  if (t.merged && S.repos.find((r) => r.name === t.repo)?.deploy && !['pending', 'running'].includes(t.deploy?.state)) acts.push(h('button', { class: 'btn', onclick: () => act(`/api/tasks/${t.id}/deploy`, {}, 'Deploy queued') }, t.deploy ? 'Deploy again' : 'Deploy'));
  const cancel = h('button', { class: 'btn danger', onclick: () => act(`/api/tasks/${t.id}/cancel`, {}, 'Cancelled') }, 'Cancel');
  const canCancel = ['inbox', 'queued', 'running', 'blocked'].includes(t.status);
  if (canCancel && t.status !== 'blocked') acts.push(cancel);
  if (S.hosted) acts.length = 0; // the read-only copy refuses every change, so offer none
  if (last?.prUrl) acts.push(h('a', { class: 'btn', href: last.prUrl, target: '_blank', rel: 'noreferrer', title: last.prUrl }, 'Open PR'));
  const promptBtn = (cls) => h('button', { class: cls, type: 'button', title: 'Copy a prompt that asks an agent to fix this issue', onclick: (e) => copyFixPrompt(t, e.currentTarget) }, 'Copy prompt');
  // Copy prompt is the way out of a stuck task, so it stays in view there; otherwise it moves into the menu.
  if (['blocked', 'cancelled'].includes(t.status)) acts.push(promptBtn('btn'));
  else menu.push(promptBtn('dmenu-i'));
  menu.push(h('button', { class: 'dmenu-i', type: 'button', title: 'Copy the task id', onclick: async (e) => { const b = e.currentTarget; try { await navigator.clipboard.writeText(t.id); relabel(b, 'Copied!'); } catch { relabel(b, 'Copy failed'); } setTimeout(() => relabel(b, 'Copy task id'), 1500); } }, 'Copy task id'));
  if (canCancel && t.status === 'blocked' && !S.hosted) menu.push(h('button', { class: 'dmenu-i danger', type: 'button', onclick: () => act(`/api/tasks/${t.id}/cancel`, {}, 'Cancelled') }, 'Cancel task'));
  // A stuck task can be handed to a different engine than the one that failed it.
  if (['blocked', 'cancelled'].includes(t.status) && !S.hosted) {
    for (const e of (S.engines || []).filter((x) => x.ready && x.name !== last?.engine)) {
      menu.push(h('button', { class: 'dmenu-i', type: 'button', onclick: () => act(`/api/tasks/${t.id}/apply`, { type: 'retry_with_engine', value: e.name }, 'Queued on the new engine') }, `Retry with ${engineName(e.name)}`));
    }
  }
  menu.push(h('div', { class: 'dmenu-m' }, h('span', { class: 'mono' }, t.id), ' · from ', t.source));
  const more = h('details', { class: 'dmenu', open: dOpen.has('menu') || null, ontoggle: (e) => (e.currentTarget.open ? dOpen.add('menu') : dOpen.delete('menu')) },
    h('summary', { class: 'btn icon', 'aria-label': 'More actions', title: 'More actions' }, ico('more', '', 16)),
    h('div', { class: 'dmenu-p', onclick: (e) => { const d = e.currentTarget.parentNode; if (e.target.closest('.dmenu-i')) setTimeout(() => (d.open = false), 900); } }, menu));

  // What happened, in a few lines: the note first, then the facts of the latest attempt.
  const problem = last && last.outcome && last.outcome !== 'delivered' ? [last.reason || (last.detail || '').trim().split('\n').find((l) => l.trim())].filter(Boolean).map((s) => (s.length > 220 ? s.slice(0, 220) + '…' : s)) : [];
  const facts = [];
  if (t.merged) facts.push(['Merged', [`into ${t.merged.branch} · `, h('span', { class: 'mono' }, (t.merged.commit || '').slice(0, 7)), ' · ', when(t.merged.at)], 's-delivered']);
  if (last?.prUrl) facts.push(['Pull request', [h('a', { href: last.prUrl, target: '_blank', rel: 'noreferrer' }, '#' + (last.prUrl.match(/\/pull\/(\d+)/)?.[1] || last.prUrl.split('/').pop())), ' ', copyBtn(() => last.prUrl)]]);
  if (last?.files) facts.push(['Changes', [`${last.files} file${last.files > 1 ? 's' : ''}`, last.commit ? [' · ', h('span', { class: 'mono' }, last.commit.slice(0, 7))] : null]]);
  if (last?.outcome === 'delivered' || last?.verified != null) facts.push(['Checks', last.verified != null ? (last.verified ? 'Passed' : 'Failed') : 'Not run: this repo has no checks', last.verified === true ? 's-delivered' : last.verified === false ? 's-blocked' : 'muted']);
  if (problem.length) facts.push(['Error', problem.map((p, i) => h('div', { class: i ? 'mono sm' : '' }, p)), 's-blocked']);
  // What the built-in agent sent and got back over every attempt. CLI engines do not report tokens, so those show nothing.
  const used = t.attempts.flatMap((a) => a.tokens || []);
  if (used.length) {
    const sum = (f) => used.reduce((n, u) => n + f(u), 0);
    facts.push(['Tokens', [`${compact(sum((u) => u.in))} in · ${compact(sum((u) => u.out))} out · about ${usd(sum((u) => savedOf(u.model, u.in, u.out)))} at OpenAI prices`]]);
  }
  if (last) facts.push(['Attempt',[`${last.n} of ${t.attempts.length} · ${engineName(last.engine)}`, last.endedAt ? [' · ', when(last.endedAt)] : null]]);
  const summary = facts.length ? h('dl', { class: 'dfacts' }, facts.map(([k, v, c]) => [h('dt', null, k), h('dd', { class: c || null }, v)])) : null;

  const tl = t.attempts.map((a) => h('div', null,
    ico(a.outcome === 'delivered' ? 'delivered' : a.outcome ? 'blocked' : 'running', `${a.outcome === 'delivered' ? 's-delivered' : a.outcome ? 's-blocked' : 's-running spin'}`, 14),
    h('b', null, `Attempt ${a.n}`), ' · ', engineName(a.engine), ' · ', a.outcome || 'running', a.endedAt ? [' · ', when(a.endedAt)] : null,
    a.reason ? h('div', { class: 'meta' }, a.reason) : null,
    a.verified != null ? h('div', { class: 'meta' }, a.verified ? 'Checks passed' : 'Checks failed') : a.outcome === 'delivered' ? h('div', { class: 'meta' }, 'Not verified: this repo has no checks') : null,
    a.files ? h('div', { class: 'meta' }, `${a.files} file${a.files > 1 ? 's' : ''} changed`, a.commit ? ` · ${a.commit.slice(0, 7)}` : '', a.delivered ? ` · ${a.delivered}` : '') : null,
    a.prUrl ? h('div', { class: 'meta' }, h('a', { href: a.prUrl, target: '_blank', rel: 'noreferrer' }, a.prUrl), copyBtn(() => a.prUrl)) : null,
    a.detail ? h('div', null, copyBtn(() => a.detail), h('pre', { class: 'log mono', style: 'max-height:160px;margin-top:6px' }, a.detail)) : null,
  ));
  const noteCls = t.status === 'blocked' ? 's-blocked' : 'muted';
  const note = t.status === 'blocked' && t.ask ? h('div', { class: 's-blocked dnote' }, h('b', null, askLine(t)), h('div', { class: 'muted' }, t.ask.why)) : t.note ? h('div', { class: noteCls + ' dnote' }, t.note) : null;

  el.replaceChildren(
    h('div', { class: 'dh' },
      h('div', { class: 'dtags' }, taskBadge(t), repoTag(t.repo), h('span', { class: 'grow' }), h('button', { class: 'btn sm icon', onclick: closeDrawer, 'aria-label': 'Close' }, ico('close'))),
      h('div', { class: 'title dtitle' }, t.title),
      last?.branch || t.status === 'running' ? h('div', { class: 'meta agent-m', style: 'margin-top:6px' }, branchChip(last?.branch || `autobots/${t.id}`), h('span', { class: 'muted' }, '→ ', base)) : null,
      h('div', { class: 'dact' }, acts, h('span', { class: 'grow' }), more),
      t.phase && t.status === 'running' ? h('div', { class: 'shimmer' }) : null,
      t.phase ? h('div', { class: 'meta' }, t.phase) : null),
    h('div', { class: 'db' },
      note,
      summary,
      t.evidence?.length ? [h('h3', null, 'Screenshot'), t.evidence.map((f) => h('a', { href: `evidence/${f}`, target: '_blank' }, h('img', { class: 'shot', src: `evidence/${f}`, alt: 'Result screenshot' })))] : null,
      t.deploy ? deploySection(t.deploy) : null,
      h('div', { class: 'dfolds' },
        chatSection(),
        fold('request', 'Request', t.prompt ? null : 'not saved', t.prompt ? h('div', { class: 'prompt' }, t.prompt) : h('div', { class: 'muted dempty' }, 'No request text was saved for this task.')),
        fold('attempts', 'Attempts', t.attempts.length ? `${t.attempts.length}${failedN ? ` · ${failedN} failed` : ''}` : 'none yet', t.attempts.length ? h('div', { class: 'tl' }, tl) : h('div', { class: 'muted dempty' }, 'No attempts yet. Progress shows up here once work starts.')),
        fold('changes', 'Changes', diffMeta(t), dOpen.has('changes') ? h('div', null, diffBody(t, renderDrawer), h('div', { style: 'margin-top:12px' }, prTextBox(t, renderDrawer))) : null),
        fold('output', 'Live output', logEl?.meta, h('div', { class: 'dfold-tools' }, copyBtn(() => logEl?.plain() || '')), logEl))),
  );
}
