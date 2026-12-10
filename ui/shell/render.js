// @ts-check
// render() and route(): draw the header, banners and the current view from S.
import { showTasks, sigOf } from '../components.js';
import { launchInfo, showConnHelp } from '../dialogs/connection.js';
import { lostHidden, setLostHidden, syncLost } from '../dialogs/lost.js';
import { $, h, relabel } from '../lib/dom.js';
import { draftKey, restoreDrafts } from '../lib/drafts.js';
import { when } from '../lib/format.js';
import { closeDrawer, drawerId, openTask, paintCrumbs, parseUrl, renderDrawer, setUrl } from '../panels/drawer.js';
import { CMD } from './command.js';
import { TABS, navTabs, setupHidden, tabIcon, view } from './nav.js';
import { paintTabbar } from './tabbar.js';
import { HOSTED_STALE_MS, S, isOpen, lastOkAt, live, lostAt, pageStart, task } from '../state.js';
import { activityView, busyOps } from '../views/activity.js';
import { branchesView, watchBranches } from '../views/branches.js';
import { computersView } from '../views/computers.js';
import { homeView } from '../views/home.js';
import { ideasView } from '../views/ideas.js';
import { ideView } from '../views/ide.js';
import { projectView } from '../views/project.js';
import { dragging, refocus } from '../views/projects/order.js';
import { projectsView } from '../views/projects/table.js';
import { providersView } from '../views/providers.js';
import { requestsView } from '../views/requests.js';
import { carteView } from '../views/carte.js';
import { notFoundView } from '../views/notfound.js';
import { settingsView } from '../views/settings.js';
import { setupView } from '../views/setup.js';
import { tasksView } from '../views/tasks.js';
import { usageView } from '../views/usage.js';
import { allAgents, teamView } from '../views/team.js';

export const VIEWS = { home: homeView, team: teamView, project: projectView, tasks: tasksView, projects: projectsView, ide: ideView, branches: branchesView, ideas: ideasView, providers: providersView, usage: usageView, requests: requestsView, carte: carteView, computers: computersView, activity: activityView, onboarding: setupView, settings: settingsView, notfound: notFoundView };
let lastSig = '';

// The sidebar sticks just under the header, so tell the CSS how tall the header is right now.
export function sizeHeader() {
  const hh = $('.hdr')?.offsetHeight;
  if (hh) document.documentElement.style.setProperty('--hdr-h', `${hh}px`);
}
addEventListener('resize', sizeHeader);

// Show or hide the sidebar (desktop); the choice is remembered on this device.
export function initSidebar() {
  const btn = $('#sidebtn');
  // Menu lines while the sidebar is hidden; a "collapse" icon (panel with a left arrow) while it is open.
  const icon = (off) => { const p = btn.querySelector('svg'); if (p) p.innerHTML = off ? '<path d="M2 4h12M2 8h12M2 12h12"/>' : '<rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M6 2.5v11M11 6 9 8l2 2"/>'; btn.title = off ? 'Show the sidebar' : 'Collapse the sidebar'; };
  const set = (off) => {
    document.body.classList.toggle('side-off', off);
    btn.setAttribute('aria-expanded', String(!off));
    icon(off);
    try { localStorage.setItem('ab-side-off', off ? '1' : '0'); } catch { /* ignore */ }
  };
  let off = false;
  try { off = localStorage.getItem('ab-side-off') === '1'; } catch { /* ignore */ }
  document.body.classList.toggle('side-off', off);
  btn.setAttribute('aria-expanded', String(!off));
  icon(off);
  btn.onclick = () => set(!document.body.classList.contains('side-off'));
}

export function render(force) {
  if (!S) return;
  launchInfo(); // remember where autobots runs from, for the connection help
  // The IDE tab keeps its own chat state, so runner updates must not rebuild it.
  const sig = view.name === 'ide' ? 'ide' : sigOf(S, view.name + (view.filter || '') + (view.q || '') + '|' + (view.repo || '') + '|' + (view.name === 'project' ? view.project : ''));
  const changed = force || sig !== lastSig;
  lastSig = sig;
  $('#cmd').hidden = (view.name !== 'home' && view.name !== 'project') || !!S.hosted; // the hosted copy cannot plan goals
  $('#app').classList.toggle('wide', view.name === 'projects'); // the Projects table needs the room
  CMD.paint?.();
  restoreDrafts($('#cmd')); // the command box keeps its text across a reload
  // header
  const open = S.tasks.filter(isOpen).length;
  const blocked = S.tasks.filter((t) => t.status === 'blocked').length;
  const okP = S.providers.filter((p) => p.health.status === 'ok').length;
  const counts = { tasks: blocked || open, projects: (S.repos || []).length, ideas: S.ideas.filter((i) => !i.vetoed).length, providers: `${okP}/${S.providers.filter((p) => p.health.status !== 'no-key' && p.health.status !== 'disabled').length}`, computers: S.computers.filter((c) => c.online).length, activity: busyOps().length || '', usage: S.subscriptions?.fleet?.leftPercent != null ? `${Math.round(S.subscriptions.fleet.leftPercent)}%` : '', home: blocked || '', team: allAgents().length, onboarding: (S.onboarding?.steps || []).filter((s) => s.status === 'todo').length || '' };
  // The finished Setup page lives under Settings, so Settings is the tab that lights up while it is open.
  const navCur = view.name === 'project' ? 'projects' : view.name === 'onboarding' && setupHidden() ? 'settings' : view.name;
  paintTabbar(counts);
  $('#nav').replaceChildren(...navTabs().flatMap(([k, label]) => [
    k === 'providers' ? h('div', { class: 'nav-sep', role: 'separator' }) : null,
    h('a', { href: `#${k}`, 'aria-current': navCur === k ? 'page' : null }, tabIcon(k), label, counts[k] || counts[k] === 0 ? h('span', { class: `cnt${((k === 'home' || k === 'tasks') && blocked) || (k === 'usage' && ['slow-down', 'out'].includes(S.subscriptions?.fleet?.level)) ? ' attn' : ''}`, ...(k === 'usage' ? { title: 'Left across all subscriptions this cycle' } : k === 'providers' ? { title: 'Providers answering, out of those set up' } : {}) }, counts[k]) : null),
  ]).filter(Boolean));
  paintCrumbs();
  sizeHeader();
  const pause = $('#pause');
  relabel(pause, S.computer.paused ? 'Resume' : 'Pause');
  pause.className = `btn sm${S.computer.paused ? ' primary' : ''}`;
  const stalled = S.hosted ? Date.now() - (S.pushedAt ?? 0) > HOSTED_STALE_MS : Date.now() - S.computer.tickAt > 30000 && S.computer.tickAt > 0;
  pause.style.display = S.hosted ? 'none' : ''; // the hosted copy cannot pause the runner
  $('#askbtn').hidden = !!S.hosted; // Ask AI runs on your computer, not on the hosted copy
  const pill = $('#live');
  pill.className = `pill ${!live ? 'bad' : stalled ? 'warn' : 'ok'}`;
  pill.textContent = !live ? 'Reconnecting…' : S.hosted ? (stalled ? 'Copy is out of date' : 'Read-only copy') : stalled ? 'Runner stalled' : S.computer.paused ? 'Paused' : S.computer.running.length ? `${S.computer.running.length} running` : 'Idle';
  const running = live && !stalled && !S.computer.paused && S.computer.running.length > 0;
  pill.onclick = !live ? showConnHelp : running ? () => showTasks('running') : () => (location.hash = '#activity');
  pill.onkeydown = (e) => e.key === 'Enter' && pill.onclick();
  pill.setAttribute('role', 'button');
  pill.tabIndex = 0;
  pill.title = !live ? 'Connection lost: click for causes and how to fix' : running ? 'Show the running tasks' : S.computer.paused && live ? 'Work is paused. Press Resume in the header to continue.' : 'Show recent activity';
  const b = [];
  syncLost(); // while disconnected this is the full-screen notice; the thin banner is only for the other states
  if (!live) {
    if (lostHidden === (lostAt ?? pageStart)) b.push(h('div', { class: 'bn' }, lastOkAt ? 'Lost connection to the runner ' : 'Cannot reach the runner ', when(lostAt ?? pageStart), '. Retrying automatically… ', h('button', { class: 'btn sm', type: 'button', onclick: () => { setLostHidden(null); syncLost(); } }, 'Show full screen notice')));
  }
  else if (S.hosted) b.push(h('div', { class: `bn${stalled ? ' warn' : ''}` }, 'Read-only copy of ', h('b', null, S.computer.name), ', updated ', when(S.pushedAt), '. ', stalled ? 'Autobots may be off or not publishing. ' : '', 'Make changes from the dashboard on the computer itself.'));
  else if (stalled) b.push(h('div', { class: 'bn' }, 'The runner loop has not ticked for over 30 s. It may be stuck: check the terminal running autobots.'));
  if (live && !S.hosted && S.onboarding?.needs && view.name !== 'onboarding') b.push(h('div', { class: 'bn warn' }, 'Welcome to Autobots. A few things are left before it can work: ', h('a', { href: '#onboarding' }, 'finish setup'), '.'));
  else if (live && !S.providers.some((p) => p.health.status !== 'no-key' && p.health.status !== 'disabled') && !S.engines.some((e) => e.ready)) b.push(h('div', { class: 'bn warn' }, 'No engine or AI provider is ready, so nothing can run. See the Providers tab.'));
  else if (S.computer.paused) b.push(h('div', { class: 'bn warn' }, 'All work is paused. Press Resume in the header to continue.'));
  $('#banner').replaceChildren(...b);
  if (!changed || dragging) return; // a drag in progress re-renders when it ends
  const root = $('#view');
  const y = scrollY;
  // Rebuilding the view empties every text box in it. Remember what was being typed and where the cursor was.
  const ae = /** @type {HTMLInputElement} */ (document.activeElement);
  const typing = root.contains(ae) && draftKey(ae) ? { key: draftKey(ae), from: ae.selectionStart, to: ae.selectionEnd } : null;
  // Keep keyboard focus on the same control across a rebuild, so ↑ ↓ on a project keep working.
  const fe = document.activeElement?.closest?.('.proj-row') && /** @type {HTMLElement} */ (document.activeElement);
  const keep = fe && { name: /** @type {HTMLElement} */ (fe.closest('.proj-row')).dataset.name, title: fe.classList.contains('grip') ? null : fe.title };
  const selectedTask = ae.matches('.row[data-task][tabindex]') ? ae.dataset.task : null;
  root.replaceChildren(VIEWS[view.name]());
  restoreDrafts(root);
  if (selectedTask) $(`.row[data-task="${CSS.escape(selectedTask)}"][tabindex]`, root)?.focus({ preventScroll: true });
  if (typing) {
    const el = [...root.querySelectorAll('textarea, input[type=text]')].find((x) => draftKey(x) === typing.key);
    if (el) { el.focus({ preventScroll: true }); try { el.setSelectionRange(typing.from, typing.to); } catch { /* not selectable */ } }
  }
  scrollTo(0, y);
  if (keep) {
    const btn = keep.title && $(`.proj-row[data-name="${CSS.escape(keep.name)}"] [title="${CSS.escape(keep.title)}"]`);
    if (btn && !btn.disabled) btn.focus({ preventScroll: true });
    else refocus(keep.name);
  }
  if (drawerId) renderDrawer();
}

export function route() {
  const { name, id, project } = parseUrl();
  view.name = name;
  watchBranches();
  if (project) view.project = project;
  if (name === 'project' && project) CMD.set?.(project);
  document.title = `${name === 'project' ? project : name === 'notfound' ? 'Page not found' : TABS.find((t) => t[0] === view.name)[1]} · Autobots`;
  paintCrumbs();
  render(true);
  if (!S) return; // boot calls route again once the state has loaded
  if (id && id !== drawerId && task(id)) openTask(id);
  else if (drawerId && drawerId !== id) closeDrawer();
  else if (id && !drawerId && !task(id)) setUrl(view.name, null); // task no longer exists
}
