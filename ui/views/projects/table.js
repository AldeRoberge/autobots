// @ts-check
// Projects tab: the one projects table (live git status, columns, selection) and projectsView().
import { repoTag, showRepo } from '../../components.js';
import { api, hosted } from '../../lib/api.js';
import { askDialog, toast } from '../../lib/dialog.js';
import { $, h, ico } from '../../lib/dom.js';
import { ago, when } from '../../lib/format.js';
import { view } from '../../shell/nav.js';
import { render } from '../../shell/render.js';
import { S, SWITCHES, switchOn } from '../../state.js';
import { projectCards } from '../project.js';
import { bulkOp, jobBanner, jobBtnLabel, pollJob, progBody } from './bulk.js';
import { factCell, factsBar } from './facts.js';
import { ARROW, GRIP, dragging, moveTo, saveOrder, startDrag, svg } from './order.js';
import { switchCells } from './switches.js';
import { menuButton } from '../../lib/popmenu.js';

// ───────── projects: live status table ─────────
// One row per project: branch, what is waiting to push or pull, local changes, pull requests, CI. Tick rows
// (shift-click for a range) to fetch, pull or push them together. Pull is fast-forward only and push never
// forces, so a bulk action cannot damage a clone; a row that cannot do it says why.
/** Everything the projects table knows and remembers between redraws. `sort` is [column, 1 ascending | -1 descending]. */
export const PS = { data: null, at: 0, loading: false, err: '', sel: new Set(), last: null, sort: /** @type {[string, number]} */ (['rank', 1]), q: '', busy: '', notes: new Map(), timer: 0, open: new Set(), det: new Map(), job: null, jobTimer: 0, sig: '', skew: 0,
  /** '' for this computer, else the name of the linked computer whose projects the table shows. */
  computer: '',
  /** Options for Update and Sync: save conflicting local commits for a task to reapply, and land other branches on the default branch. */
  fix: true, merge: true, again: 0 };
/** `?computer=…` (or `&computer=…`) when the table shows another computer's projects. */
export const onComputer = (sep) => (PS.computer ? `${sep}computer=${encodeURIComponent(PS.computer)}` : '');
// The server answers from its cache at once and reads git again behind it, so the table is there immediately and
// fills in newer numbers a moment later. `force` waits for a fresh read (Refresh, or after an action).
export async function loadStatus(force, again) {
  if (hosted || S?.hosted || PS.loading || (!force && !again && PS.data && Date.now() - PS.at < 20000)) return;
  PS.loading = !!force || !PS.data;
  paintStatus();
  try {
    const cp = PS.computer;
    const j = await api('/api/repos/status' + (force ? '?fresh=1' + onComputer('&') : onComputer('?')));
    if (cp !== PS.computer) return; // switched computers while it was reading
    const flags = (d) => d.map((x) => (x.github?.archived ? x.name + '!' : '') + (x.github?.movedTo ? x.name + '>' + x.github.movedTo : '')).join();
    const before = PS.data ? flags(PS.data) : null;
    if (j.at) { PS.data = j.repos; PS.at = j.at; }
    PS.err = '';
    clearTimeout(PS.again);
    if (j.refreshing || !j.at) PS.again = setTimeout(() => (view.name === 'projects' && !document.hidden ? loadStatus(false, true) : 0), 3000);
    // The priority list and the phone cards are built from the runner's state, so redraw them once archived projects are known.
    if (PS.data && before !== flags(PS.data) && view.name === 'projects') queueMicrotask(() => render(true));
  } catch (e) {
    PS.err = e.message;
  } finally {
    PS.loading = false;
    paintStatus();
  }
}
/** Projects archived on GitHub, known once the status has been read. They are shown greyed out. */
export const isArchived = (name) => !!PS.data?.find((x) => x.name === name)?.github?.archived;
/** Where GitHub now keeps a project that was moved to an organization or renamed (its origin still has the old address), or ''. */
export const movedTo = (name) => PS.data?.find((x) => x.name === name)?.github?.movedTo || '';
export const movedLabel = (name) => h('span', { class: 'label moved', title: `GitHub now calls this repository ${movedTo(name)}. Its origin still points at the old address.` }, '→ ', movedTo(name));
/** Ask first, then point this project's origin at its new GitHub address. The runner checks the new address works and puts the old one back if not. */
async function followMove(name) {
  const to = movedTo(name);
  const row = PS.data?.find((x) => x.name === name);
  const from = S.repos?.find((r) => r.name === name)?.remote || '';
  // What this clone has that the new address may not: unpushed commits on the current branch, and uncommitted files.
  let d = null;
  try { d = await api('/api/repos/detail?name=' + encodeURIComponent(name)); } catch { /* the summary below just leaves out the commit list */ }
  const ahead = row?.ahead || 0, behind = row?.behind || 0, changed = row?.changed || 0, archived = !!row?.github?.archived;
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const subjects = (d?.outgoing || []).map((c) => c.subject);
  const notes = [];
  if (changed) notes.push(`${plural(changed, 'file')} with uncommitted changes stay in your working folder, and are not pushed.`);
  if (behind) notes.push(`The remote has ${plural(behind, 'newer commit')} you do not have yet. Pull after updating.`);
  if (ahead && archived) notes.push('The new repository is archived (read-only), so these commits cannot be pushed there.');
  if (!ahead && !changed && !behind) notes.push('This branch has nothing the new repository lacks.');
  notes.push('Your files, branches and history stay as they are. If the new address cannot be reached, origin is left as it was.');
  const canPush = ahead > 0 && !archived;
  const choice = await askDialog({ title: `Use the new repository for ${name}?`, icon: 'refresh',
    confirmLabel: canPush ? `Update and push ${plural(ahead, 'commit')}` : 'Update origin', altLabel: canPush ? 'Update only' : null,
    message: `GitHub moved ${from} to ${to}. This changes the "origin" address of the clone on this computer to the new one.${row?.branch ? ` You are on ${row.branch}.` : ''}`,
    ...(ahead ? { items: subjects.length ? subjects.slice(0, 6).concat(subjects.length > 6 ? [`and ${subjects.length - 6} more`] : []) : [plural(ahead, 'commit')], itemsLabel: `${plural(ahead, 'commit')} on ${row?.branch || 'this branch'} not on the remote yet` } : {}),
    note: notes.join('\n') });
  if (!choice) return;
  try {
    const r = await api('/api/repos/origin', { repo: name, push: choice === true && canPush });
    if (r.push) toast(r.push.ok ? `${name} now uses ${to}. ${r.push.detail}` : `${name} now uses ${to}, but the push failed: ${r.push.detail}`, !r.push.ok);
    else toast(`${name} now uses ${to}`);
    PS.at = 0;
    loadStatus(true);
  } catch (e) {
    toast(e.message, true);
  }
}
export const archivedLabel = () => h('span', { class: 'label archived', title: 'This repository is archived on GitHub: read-only there, so nothing can be pushed to it' }, 'Archived');
/** One row per project, in the runner's priority order, with live git and GitHub status joined on when it has been read. */
export const statusRows = () => {
  // Another computer's projects: only what its status says (its priority, switches and GitHub facts stay on that computer).
  if (PS.computer) return (PS.data || []).map((x, i) => ({ ...x, loaded: true, rank: i + 1, open: 0, repo: { name: x.name, defaultBranch: x.defaultBranch } }));
  const st = new Map((PS.data || []).map((x) => [x.name, x]));
  return (S.repos || []).map((r, i) => ({ ...(st.get(r.name) || {}), loaded: st.has(r.name), name: r.name, rank: i + 1, open: r.open || 0, repo: r }));
};
const SCOL = {
  rank: (x) => x.rank,
  name: (x) => x.name.toLowerCase(),
  branch: (x) => x.branch || '',
  sync: (x) => (x.ahead || 0) + (x.behind || 0) * 1000,
  changed: (x) => x.changed || 0,
  prs: (x) => x.github?.prs ?? -1,
  ci: (x) => ({ failure: 0, running: 1, none: 2, success: 3 }[x.github?.ci] ?? 4),
  version: (x) => x.version || x.head || '',
  last: (x) => x.lastCommitAt || 0,
  open: (x) => x.open,
  status: (x) => ({ bad: 0, warn: 1, info: 2, ok: 3, muted: 4 }[x.repo.view?.status?.tone] ?? 5),
  deploy: (x) => -(x.repo.view?.deploy?.at || 0),
};
/** Columns you can hide, remembered in this browser. 'sw:' keys are the switches. Everything not listed here (#, project) always shows. */
const COL_DEFAULT_OFF = ['last', 'order'];
const colsHidden = (() => { try { const s = localStorage.getItem('projcols'); return new Set(s ? JSON.parse(s) : COL_DEFAULT_OFF); } catch { return new Set(COL_DEFAULT_OFF); } })();
const colOn = (k) => !colsHidden.has(k);
const saveCols = () => { try { localStorage.setItem('projcols', JSON.stringify([...colsHidden])); } catch { /* private mode: the choice lasts until reload */ } };
let colMenuOpen = false;
/** Read from GitHub by the runner every 30 minutes (src/projects.ts), so they also show in the read-only copy, which has no local clones. */
const PS_FACTS = [
  ['status', 'Status', 'One word for the whole project: failing CI, a failed deploy or an offline site make it red. Hover a badge for every reason'],
  ['deploy', 'Last deployment', 'The newest deploy: a deploy, release, publish or Pages workflow run on the default branch, a GitHub deployment, or a deploy autobots ran'],
];
const PS_STATUS = [['branch', 'Branch'], ['sync', 'Sync'], ['changed', 'Changes'], ['version', 'Version'], ['prs', 'PRs'], ['ci', 'CI'], ['last', 'Last commit']];
const pill = (cls, text, title) => h('span', { class: `pill ${cls}`, title }, text);
/** The project's name cell: expander (status needs a local checkout), labels, and where it pushes. */
function nameCell(x, ro) {
  const r = x.repo;
  const paused = !switchOn(r, 'run');
  return h('td', { class: 'p-name' },
    h('div', { class: 'proj-title' },
      ro ? null : h('button', { type: 'button', class: 'p-exp', 'aria-expanded': String(PS.open.has(x.name)), 'aria-label': `Details for ${x.name}`, title: 'Changed files and commits', onclick: (e) => { e.stopPropagation(); toggleDetail(x.name); } }, PS.open.has(x.name) ? '▾' : '▸'),
      repoTag(x.name), r.view?.version ? h('span', { class: 'label ver', title: 'Version: the latest release, else the latest tag, else package.json on the default branch' }, r.view.version) : null, x.github?.archived ? archivedLabel() : null,
      x.github?.movedTo ? [movedLabel(x.name), ' ', PS.busy || PS.computer ? null : h('button', { type: 'button', class: 'btn sm', title: 'Point origin at the new address', onclick: (e) => { e.stopPropagation(); followMove(x.name); } }, 'Update origin')] : null,
      S.manualOrder && !PS.computer && !r.ranked ? h('span', { class: 'label', title: 'Found after you set the order. It sits below your placed projects until you move it.' }, 'new') : null,
      paused ? h('span', { class: 'label paused', title: 'Run tasks is off: queued tasks for this project wait until you turn it back on' }, 'Paused') : null));
}
/** Where the project lives, when it last pushed and what happens to finished work: one cell each, so rows stay one line. */
const REPO_COLS = [['remote', 'Repository'], ['pushed', 'Pushed'], ['deliver', 'Delivery']];
function repoCell(x, k) {
  const r = x.repo;
  if (k === 'remote') return h('td', { class: 'p-meta' }, r.remote && r.view?.htmlUrl ? h('a', { href: r.view.htmlUrl, target: '_blank', rel: 'noopener noreferrer', title: `Open ${r.remote} on GitHub` }, r.remote) : r.remote || (r.hasOrigin ? 'origin' : 'local only'));
  if (k === 'pushed') return h('td', { class: 'p-meta', title: 'Last push to GitHub' }, r.view?.pushedAt ? when(r.view.pushedAt) : h('span', { class: 'muted' }, '–'));
  return h('td', { class: 'p-meta' }, !r.hasOrigin ? 'local branch (no origin)' : { merge: 'merges to ' + (r.defaultBranch || 'main') + ' when checks pass', pr: 'opens pull requests', branch: 'keeps a local branch' }[r.deliver] || r.deliver);
}
const openCell = (x) => h('td', null, x.open ? h('a', { href: '#tasks', onclick: (e) => (e.preventDefault(), showRepo(x.name)) }, x.open) : h('span', { class: 'muted' }, '0'));
/** The git and GitHub cells (branch to last commit); a row whose status is not read yet shows dashes. */
function statusCells(x) {
  if (!x.loaded) return PS_STATUS.map(() => h('td', { class: 'muted' }, PS.data || PS.err ? '–' : '…'));
  const g = x.github;
  const sync = !x.upstream ? pill('muted', 'no upstream', 'This branch is not tracking a remote branch') : !x.ahead && !x.behind ? pill('ok', 'in sync', `Up to date with ${x.upstream} (as of the last fetch)`) : h('span', { class: 'pills' }, x.ahead ? pill('info', `↑${x.ahead}`, `${x.ahead} commit(s) to push to ${x.upstream}`) : null, x.behind ? pill('warn', `↓${x.behind}`, `${x.behind} commit(s) to pull from ${x.upstream}`) : null);
  const ci = !g ? pill('muted', '–', 'GitHub status unavailable (not a GitHub project, gh missing, or no answer)') : g.ci === 'success' ? pill('ok', 'passing', 'Latest default-branch runs passed') : g.ci === 'failure' ? h('a', { class: 'pill bad', href: g.ciUrl || '#', target: '_blank', rel: 'noopener noreferrer', title: 'A workflow on the default branch is failing. Open the run.' }, 'failing') : g.ci === 'running' ? pill('info', `running ${g.running}`, `${g.running} workflow run(s) in progress`) : pill('muted', 'none', 'No workflow runs found');
  const vci = x.repo.view?.ci, ciErr = vci?.tone === 'bad' ? vci.detail : '';
  const prUrl = x.repo.view?.prs?.url;
  return [
    h('td', null, h('span', { class: 'mono' }, x.branch || '–'),
      x.branch && x.defaultBranch && !x.onDefault ? [' ', pill('warn', `not ${x.defaultBranch}`, `On ${x.branch}; the default branch is ${x.defaultBranch}. “Update to main” switches it.`)] : null,
      x.midway ? [' ', pill('bad', `${x.midway} stuck`, `A ${x.midway} was left half done${x.conflicted ? ` with ${x.conflicted} conflicted file(s)` : ''}`)] : null),
    h('td', null, sync),
    h('td', null, x.changed ? pill('warn', `${x.changed} file${x.changed === 1 ? '' : 's'}`, 'Uncommitted changes in the working tree') : pill('muted', 'clean', 'No uncommitted changes')),
    h('td', { title: `What this clone has checked out${x.describe ? ` (git describe: ${x.describe})` : ''}` }, x.version ? h('span', { class: 'mono' }, 'v' + x.version, ' ') : null, x.head ? h('span', { class: 'mono muted' }, x.head) : (x.version ? null : h('span', { class: 'muted' }, '–'))),
    h('td', null, g ? (g.prs ? (prUrl ? h('a', { href: prUrl, target: '_blank', rel: 'noopener noreferrer' }, pill('info', String(g.prs), `${g.prs} open pull request(s)`)) : pill('info', String(g.prs), `${g.prs} open pull request(s)`)) : h('span', { class: 'muted' }, '0')) : h('span', { class: 'muted' }, '–')),
    h('td', null, ci, ciErr ? h('div', { class: 'f-det err', title: ciErr }, h('span', { class: 'f-txt' }, ciErr)) : null),
    h('td', { title: x.lastCommit || '' }, x.lastCommitAt ? when(x.lastCommitAt) : h('span', { class: 'muted' }, '–')),
  ];
}
async function toggleDetail(name) {
  if (PS.open.has(name)) { PS.open.delete(name); return paintStatus(); }
  PS.open.add(name);
  paintStatus();
  try { PS.det.set(name, await api('/api/repos/detail?name=' + encodeURIComponent(name) + onComputer('&'))); } catch (e) { PS.det.set(name, { error: e.message }); }
  paintStatus();
}
function detailBody(name) {
  const d = PS.det.get(name);
  if (!d) return h('span', { class: 'muted' }, 'Reading…');
  if (d.error) return h('span', { class: 'bad' }, d.error);
  const list = (title, items, f) => items.length ? h('div', { class: 'det-col' }, h('b', null, title), h('ul', null, items.map((i) => h('li', null, f(i))))) : null;
  const c = (i) => [h('span', { class: 'mono muted' }, i.sha + ' '), i.subject];
  return h('div', { class: 'det' },
    list('Changed files', d.files, (f) => [h('span', { class: 'mono muted' }, f.code + ' '), f.path]) && h('div', { class: 'det-col' }, h('b', null, 'Changed files'), h('ul', null, d.files.map((f) => h('li', null, h('span', { class: 'mono muted' }, f.code + ' '), f.path)), d.filesMore ? h('li', { class: 'muted' }, `…and ${d.filesMore} more`) : null)),
    list('Will be pushed', d.outgoing, c),
    list('Will be pulled', d.incoming, c),
    list('Recent commits', d.recent, (i) => [h('span', { class: 'mono muted' }, i.sha + ' '), i.subject, ' ', h('span', { class: 'muted' }, ago(i.at))]),
    !d.files.length && !d.outgoing.length && !d.incoming.length && !d.recent.length ? h('span', { class: 'muted' }, 'Nothing to show.') : null);
}
function statusRowsView() {
  const q = PS.q.trim().toLowerCase();
  const [key, dir] = PS.sort;
  return statusRows()
    .filter((x) => !q || `${x.name} ${x.branch || ''}`.toLowerCase().includes(q) || (q === 'dirty' && x.changed) || (q === 'failing' && x.github?.ci === 'failure') || (q === 'behind' && x.behind) || (q === 'ahead' && x.ahead))
    .sort((a, b) => { const A = SCOL[key](a), B = SCOL[key](b); return (A < B ? -1 : A > B ? 1 : 0) * dir || a.rank - b.rank; });
}
export let statusBox = null;
/** Redraw the table, unless it is off screen or a row is being dragged (the drag redraws when it ends). */
export function paintStatus() {
  if (!statusBox || !statusBox.isConnected || dragging) return;
  buildStatus();
}
const orderBtn = (kind, label, onclick, disabled) => h('button', { type: 'button', class: 'btn sm icon', title: label, 'aria-label': label, disabled, onclick }, svg(ARROW[kind]));
/** @type {[string, string[][]][]} */
const COL_GROUPS = [
  ['Repository', REPO_COLS.map(([k, l]) => [k, l])],
  ['Health from GitHub', PS_FACTS.map(([k, l]) => [k, l])],
  ['Git and GitHub status', PS_STATUS.map(([k, l]) => [k, l])],
  ['Tasks', [['open', 'Open tasks']]],
  ['What autobots does on its own', SWITCHES.map(([k, l]) => ['sw:' + k, l])],
  ['Order', [['order', 'Up / down buttons']]],
];
const COL_CHOICES = COL_GROUPS.flatMap(([, list]) => list);
/** The Columns button and its list of tick boxes. The choice is kept in this browser. */
function columnMenu() {
  const box = h('div', { class: 'colmenu', role: 'group', 'aria-label': 'Columns to show' },
    COL_GROUPS.map(([title, list]) => h('div', { class: 'colgrp' }, h('div', { class: 'colh' }, title),
      list.map(([k, label]) => h('label', null, h('input', { type: 'checkbox', checked: colOn(k), onchange: (e) => { e.target.checked ? colsHidden.delete(k) : colsHidden.add(k); saveCols(); paintStatus(); } }), h('span', null, label))))),
    h('div', { class: 'colfoot' }, h('button', { type: 'button', class: 'linkbtn', onclick: () => { COL_CHOICES.forEach(([k]) => colsHidden.delete(k)); saveCols(); paintStatus(); } }, 'Show all'), h('button', { type: 'button', class: 'linkbtn', onclick: () => { COL_DEFAULT_OFF.forEach((k) => colsHidden.add(k)); COL_CHOICES.forEach(([k]) => { if (!COL_DEFAULT_OFF.includes(k)) colsHidden.delete(k); }); saveCols(); paintStatus(); } }, 'Reset')));
  return h('span', { class: 'colwrap' },
    h('button', { type: 'button', class: 'btn sm', 'aria-expanded': String(colMenuOpen), title: 'Choose which columns to show', onclick: (e) => { e.stopPropagation(); colMenuOpen = !colMenuOpen; paintStatus(); } }, 'Columns'),
    colMenuOpen ? box : null);
}
document.addEventListener('click', (e) => { const t = /** @type {Element} */ (e.target); if (colMenuOpen && t.isConnected && !t.closest('.colwrap')) { colMenuOpen = false; paintStatus(); } });
document.addEventListener('keydown', (e) => { if (colMenuOpen && e.key === 'Escape') { colMenuOpen = false; paintStatus(); } });
/** One tab per computer when there are several: the table then shows, and acts on, that computer's projects. */
function computerTabs() {
  const list = S.computers || [];
  if (list.length < 2) return null;
  return h('div', { class: 'ptabs', role: 'tablist', 'aria-label': 'Computer' }, list.map((c) => {
    const key = c.self ? '' : c.name;
    return h('button', { type: 'button', role: 'tab', class: `btn sm${PS.computer === key ? ' primary' : ''}`, 'aria-selected': String(PS.computer === key), disabled: (!c.online && !c.self) || !!PS.busy, title: c.online || c.self ? `Show the projects on ${c.name}` : `${c.name} is offline`,
      onclick: () => {
        if (PS.computer === key) return;
        PS.computer = key; PS.data = null; PS.at = 0; PS.sel.clear(); PS.notes.clear(); PS.open.clear(); PS.det.clear(); PS.err = ''; PS.job = null;
        if (key) PS.sort = ['name', 1];
        paintStatus(); loadStatus(true); pollJob();
      } }, c.name, c.self ? ' (this one)' : '');
  }));
}
/** Fill the table box. Also called while the box is still detached, so the table exists as soon as the page does. */
function buildStatus() {
  const ro = !!S.hosted; // the read-only copy shows priority and switches, but has no local checkouts to read or change
  // Another computer's projects: its git status only. Its priority, switches, tasks and GitHub facts stay on its own dashboard.
  const far = !!PS.computer;
  const FAR_OFF = ['remote', 'pushed', 'deliver', 'status', 'deploy', 'open', 'order'];
  const on = (k) => colOn(k) && !(far && (k.startsWith('sw:') || FAR_OFF.includes(k)));
  const everyone = far ? statusRows() : S.repos || [];
  if (!everyone.length && far) {
    statusBox.replaceChildren(...[computerTabs(), PS.err ? h('p', { class: 'bad sm' }, `Could not read the projects on ${PS.computer}: ${PS.err}`) : null, h('div', { class: 'box' }, h('div', { class: 'empty' }, PS.data ? `No projects on ${PS.computer}.` : `Reading the projects on ${PS.computer}…`))].filter(Boolean));
    return;
  }
  // The runner starts with no projects until its first scan of the folders ends, so an empty list before then means "not read yet".
  if (!everyone.length && !ro && !S.computer?.scanAt) {
    statusBox.replaceChildren(h('div', { class: 'box' }, h('div', { class: 'empty' }, ico('running', 'spin', 14), ' Looking for projects…')));
    return;
  }
  if (!everyone.length) {
    statusBox.replaceChildren(h('div', { class: 'box' }, h('div', { class: 'empty' },
      h('div', { class: 'empty-t' }, 'No projects yet'),
      h('p', { class: 'muted sm', style: 'margin:4px 0 0' }, 'autobots adds every git repo it finds in the folders it scans.'),
      h('a', { class: 'btn sm primary', href: '#onboarding', style: 'margin-top:10px' }, 'Find my projects'))));
    return;
  }
  const rows = statusRowsView();
  const shown = new Set(rows.map((x) => x.name));
  const selShown = rows.filter((x) => PS.sel.has(x.name)).length;
  const all = h('input', { type: 'checkbox', 'aria-label': 'Select all shown', checked: rows.length > 0 && selShown === rows.length, onchange: (e) => { rows.forEach((x) => (e.target.checked ? PS.sel.add(x.name) : PS.sel.delete(x.name))); paintStatus(); } });
  all.indeterminate = selShown > 0 && selShown < rows.length;
  // Priority order can only be edited while the rows are shown in that order: sorted by # ascending and not filtered.
  const canOrder = !ro && !far && PS.sort[0] === 'rank' && PS.sort[1] > 0 && !PS.q.trim();
  const last = everyone.length - 1;
  const sortTh = (k, label, cls = '', tip = '') => h('th', { class: cls, title: tip || null, 'aria-sort': PS.sort[0] === k ? (PS.sort[1] > 0 ? 'ascending' : 'descending') : 'none' },
    h('button', { type: 'button', class: 'th-btn', onclick: () => { PS.sort = PS.sort[0] === k ? [k, -PS.sort[1]] : [k, 1]; paintStatus(); } }, label, PS.sort[0] === k ? ico(PS.sort[1] > 0 ? 'arrowUp' : 'arrowDown', '', 14) : ''));
  const th = [
    ro ? null : h('th', { class: 'p-chk' }, all),
    ro ? null : h('th', { class: 'p-grip' }),
    sortTh('rank', '#', 'p-rank', 'Priority: projects higher up run first when tasks have the same priority, and are scouted first'),
    sortTh('name', 'Project'),
    REPO_COLS.filter(([k]) => on(k)).map(([k, label]) => h('th', null, label)),
    PS_FACTS.filter(([k]) => on(k)).map(([k, label, tip]) => sortTh(k, label, '', tip)),
    ro ? null : PS_STATUS.filter(([k]) => on(k)).map(([k, label]) => sortTh(k, label)),
    on('open') ? sortTh('open', 'Open tasks') : null,
    SWITCHES.filter(([k]) => on('sw:' + k)).map(([k, label, tip]) => h('th', { class: 'p-sw th-sw', title: `${tip}.`, 'data-col': k }, label)),
    ro || !on('order') ? null : h('th', { class: 'p-acts' }, 'Order'),
  ];
  const lead = ro ? 1 : 3; // columns before the project name: tick box, grip, rank
  const span = lead + 1 + REPO_COLS.filter(([k]) => on(k)).length + PS_FACTS.filter(([k]) => on(k)).length + (ro ? 0 : PS_STATUS.filter(([k]) => on(k)).length) + (on('open') ? 1 : 0) + SWITCHES.filter(([k]) => on('sw:' + k)).length + (ro || !on('order') ? 0 : 1); // every shown column
  const n = PS.sel.size;
  // What each button would do to the ticked projects right now: how many it touches, and a tooltip that says what happens.
  const picked = statusRows().filter((x) => PS.sel.has(x.name));
  const plural = (k, w) => `${k} ${w}${k === 1 ? '' : 's'}`;
  const sum = (list, f) => list.reduce((a, x) => a + f(x), 0);
  const effect = {
    fetch: () => { const k = picked.length; return [k, `Fetch ${plural(k, 'project')}: asks each remote for news. No file in your working folders changes; ahead/behind numbers refresh.`]; },
    pull: () => {
      const list = picked.filter((x) => x.behind), c = sum(list, (x) => x.behind), blocked = list.filter((x) => x.changed).length;
      return [list.length, list.length
        ? `Pull ${plural(list.length, 'project')}: merges ${plural(c, 'commit')} from the remote, fast-forward only.${blocked ? ` ${plural(blocked, 'project')} ha${blocked === 1 ? 's' : 've'} uncommitted changes and may be refused.` : ''} A project that would need a real merge is left as it is.`
        : 'Nothing to pull in the selection as of the last fetch. Fetch first to check the remotes.'];
    },
    commit: () => {
      const list = picked.filter((x) => x.changed), c = sum(list, (x) => x.changed);
      return [list.length, list.length
        ? `Commit ${plural(list.length, 'project')}: stages and commits ${plural(c, 'changed file')} each with its own message (AI drafts them, you edit). Nothing is pushed.`
        : 'No uncommitted changes in the selection.'];
    },
    push: () => {
      const list = picked.filter((x) => x.ahead), c = sum(list, (x) => x.ahead);
      return [list.length, list.length
        ? `Push ${plural(list.length, 'project')}: sends ${plural(c, 'commit')} to the remote. Never forces; a project the remote moved ahead of is refused.`
        : 'No unpushed commits in the selection.'];
    },
    sync: () => { const k = picked.length; return [k, `Sync ${plural(k, 'project')}: fetch, put local commits on top of the remote's when both moved, then push. Never forces.${PS.fix ? ' Local commits that conflict are saved on a branch and a task is queued to reapply them.' : ' A conflict leaves the project as it was.'}`]; },
    update: () => {
      const k = picked.length, off = picked.filter((x) => x.loaded && x.branch && !x.onDefault).length;
      return [k, `Update ${plural(k, 'project')} to the default branch and bring each level with its remote.${off ? ` ${plural(off, 'project')} ${off === 1 ? 'is' : 'are'} on another branch${PS.merge ? ': its work is committed, pushed and merged into the default branch first' : ' and will be switched'}.` : ''} Uncommitted changes go into a git stash, never discarded.`];
    },
  };
  // The single-project git steps share one menu; each entry says how many ticked projects it would touch.
  const GIT_OPS = [['fetch', 'Fetch', 'fetch', 'Ask the remotes for news. Changes no file in your working folders.'], ['sync', 'Sync', 'refresh', 'Fetch, put local commits on top of the remote’s when both moved, then push. Never forces.'], ['pull', 'Pull', 'pull', 'Fast-forward each selected project to its remote. Refuses if it would need a merge.'], ['commit', 'Commit', 'commit', 'Stage and commit every change in each selected project, each with its own message that AI drafts and you can edit.'], ['push', 'Push', 'push', 'Push each selected project’s unpushed commits. Never forces.'], ['update', 'Update to main', 'merge', 'Switch each selected project to its default branch and bring it level with the remote. Uncommitted changes go into a stash.']];
  const gitBusy = GIT_OPS.some(([op]) => op === PS.busy);
  const gitMenu = menuButton({
    label: gitBusy ? (PS.job ? jobBtnLabel(PS.job) : 'Working…') : n ? `Git (${n})` : 'Git', title: n ? 'Act on the ticked projects' : 'Fetch, sync, pull, commit or push: tick projects first.', disabled: !n || !!PS.busy, attrs: gitBusy ? { 'data-opbtn': PS.busy } : {},
    items: () => GIT_OPS.map(([op, label, icon, tip]) => { const [count, info] = n ? effect[op]() : [0, tip]; return { label: `${label} (${count})`, icon, title: info, disabled: !count && op !== 'fetch', run: () => bulkOp(op) }; }),
  });
  const jobRows = new Map((PS.job?.rows || []).map((r) => [r.name, r]));
  let tbody = null; // the drag handlers below need it, and it is created once the rows exist
  const under = (cls, content, name) => h('tr', { class: cls, 'data-name': name }, h('td', { colspan: lead }), h('td', { colspan: span - lead }, content)); // a line under a project's row
  const body = rows.map((x) => {
    const note = PS.notes.get(x.name);
    const jr = jobRows.get(x.name);
    const i = x.rank - 1;
    const grip = ro ? null : h('button', { type: 'button', class: 'grip', disabled: !canOrder || null,
      title: canOrder ? 'Drag to reorder (or focus and use ↑ ↓, Home, End)' : 'To reorder, sort by # (ascending) and clear the filter',
      'aria-label': `Reorder ${x.name}, priority ${x.rank} of ${everyone.length}`,
      onkeydown: (e) => {
        const to = { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: last }[e.key];
        if (to === undefined || e.metaKey || e.ctrlKey) return;
        e.preventDefault();
        moveTo(x.name, to);
      } }, svg(GRIP, 16));
    const tr = h('tr', { class: 'p-row' + (PS.sel.has(x.name) ? ' sel' : '') + (x.github?.archived ? ' archived' : '') + (x.repo.view?.status?.tone === 'bad' ? ' failing' : '') + (switchOn(x.repo, 'run') ? '' : ' paused'), 'data-name': x.name,
      onclick: (e) => {
        if (e.target.closest('a,button,input')) return;
        PS.sel.has(x.name) ? PS.sel.delete(x.name) : PS.sel.add(x.name);
        PS.last = x.name;
        paintStatus();
      } },
      ro ? null : h('td', { class: 'p-chk' }, h('input', { type: 'checkbox', 'aria-label': `Select ${x.name}`, checked: PS.sel.has(x.name), onclick: (e) => {
        e.stopPropagation();
        if (e.shiftKey && PS.last && shown.has(PS.last)) {
          const names = rows.map((r) => r.name); const a = names.indexOf(PS.last), b = names.indexOf(x.name);
          names.slice(Math.min(a, b), Math.max(a, b) + 1).forEach((m) => PS.sel.add(m));
        } else e.target.checked ? PS.sel.add(x.name) : PS.sel.delete(x.name);
        PS.last = x.name;
        paintStatus();
      } })),
      ro ? null : h('td', { class: 'p-grip' }, grip),
      h('td', { class: 'p-rank rank', 'aria-hidden': 'true' }, x.rank),
      nameCell(x, ro),
      REPO_COLS.filter(([k]) => on(k)).map(([k]) => repoCell(x, k)),
      PS_FACTS.filter(([k]) => on(k)).map(([k, label]) => h('td', { class: 'p-fact', 'data-col': k }, factCell(x.repo, k, label, x.repo.view?.[k]))),
      ro ? null : statusCells(x).filter((_, j) => on(PS_STATUS[j][0])),
      on('open') ? openCell(x) : null,
      switchCells(x.repo, ro).filter((_, j) => on('sw:' + SWITCHES[j][0])),
      ro || !on('order') ? null : h('td', { class: 'p-acts' }, h('div', { class: 'proj-acts' },
        orderBtn('top', `Move ${x.name} to the top`, () => moveTo(x.name, 0), !canOrder || i === 0),
        orderBtn('up', `Move ${x.name} up`, () => moveTo(x.name, i - 1), !canOrder || i === 0),
        orderBtn('down', `Move ${x.name} down`, () => moveTo(x.name, i + 1), !canOrder || i === last))));
    if (grip && canOrder) grip.addEventListener('pointerdown', (e) => startDrag(e, tr, tbody));
    const det = PS.open.has(x.name) && !ro ? under('p-det', detailBody(x.name)) : null;
    if (jr) {
      if (jr.state === 'running') tr.classList.add('working');
      return [tr, det, under('p-prog', progBody(jr), x.name)];
    }
    if (!note && !x.error) return det ? [tr, det] : tr;
    return [tr, det, under('p-note', x.error ? h('span', { class: 'bad' }, x.error) : h('span', { class: note.ok ? 'ok' : 'bad' }, `${{ fetch: 'Fetch', pull: 'Pull', push: 'Push', commit: 'Commit', sync: 'Sync', update: 'Update', all: 'Update all' }[note.op]}: ${note.text}`))];
  });
  tbody = h('tbody', null, body);
  statusBox.replaceChildren(...[
    far ? null : factsBar(ro),
    ro ? null : h('div', { class: 'ptools' },
      h('input', { type: 'search', class: 'ptq', placeholder: 'Filter: name, branch, or dirty / behind / ahead / failing', 'aria-label': 'Filter projects', value: PS.q, oninput: (e) => { PS.q = e.target.value; const pos = e.target.selectionStart; paintStatus(); const el = $('.ptq'); el?.focus(); el?.setSelectionRange(pos, pos); } }),
      h('span', { class: 'grow muted sm' }, n ? `${n} selected` : `${rows.length} of ${everyone.length} projects`),
      h('button', { type: 'button', class: 'btn sm primary', 'data-opbtn': 'all', disabled: !PS.data || !!PS.busy || !rows.length, title: 'For every project shown: commit local changes, fetch, pull, fix conflicts (conflicting commits are saved on a branch and a task is queued to reapply them), then push. Never forces.', onclick: () => bulkOp('all', rows.map((x) => x.name)) }, PS.busy === 'all' ? (PS.job ? jobBtnLabel(PS.job) : 'Working…') : 'Update all'),
      menuButton({ title: 'Options for Update all', caret: true, disabled: !PS.data || !!PS.busy, items: [
        { label: 'Merge other branches into main', checked: PS.merge, title: 'Update, for a project on another branch: commit its work, push the branch, merge it into the default branch, push that, then stay on the default branch. Off: just stash the changes and switch.', run: () => { PS.merge = !PS.merge; paintStatus(); } },
        { label: 'Fix conflicts with a task', checked: PS.fix, title: 'Update and Sync: when local commits conflict with the remote, save them on a branch and queue a task to reapply them', run: () => { PS.fix = !PS.fix; paintStatus(); } },
      ] }),
      gitMenu,
      columnMenu(),
      h('button', { type: 'button', class: 'btn sm', disabled: PS.loading, title: 'Read git and GitHub again', onclick: () => loadStatus(true) }, PS.loading ? 'Refreshing…' : 'Refresh')),
    ro ? null : computerTabs(),
    PS.job && !PS.job.endedAt ? jobBanner(PS.job) : null,
    PS.err ? h('p', { class: 'bad sm' }, `Could not read project status${PS.computer ? ' on ' + PS.computer : ''}: ${PS.err}`) : null,
    h('div', { class: 'box ptable-wrap' }, h('table', { class: `ptable${ro ? ' ro' : ''}` }, h('thead', null, h('tr', null, th)), tbody), rows.length ? null : h('div', { class: 'empty' }, 'No project matches.')),
    !ro && !canOrder ? h('p', { class: 'muted sm', style: 'margin:6px 0 0' }, 'Reordering is off while the table is sorted by another column or filtered. ', h('button', { type: 'button', class: 'linkbtn', onclick: () => { PS.sort = ['rank', 1]; PS.q = ''; paintStatus(); } }, 'Show in priority order')) : null,
    PS.at ? h('p', { class: 'muted sm', style: 'margin:6px 0 0' }, 'Read ', when(PS.at), '. Ahead and behind compare with the last fetch; GitHub data is cached for 90 seconds.') : null,
  ].filter(Boolean));
}
/** The one projects table: priority order, live git status, and what autobots may do on its own, per project. */
function statusSection() {
  const ro = !!S.hosted;
  statusBox = h('div', { class: 'pstatus' });
  clearInterval(PS.timer);
  buildStatus(); // built now, while detached, so focus can return to a grip or switch right after a redraw
  if (!ro) {
    PS.timer = setInterval(() => (view.name === 'projects' && !document.hidden ? loadStatus() : 0), 30000);
    queueMicrotask(() => { loadStatus(); pollJob(); }); // pollJob picks up a bulk job already running
  }
  return h('div', { class: 'pstatus-sec' },
    h('div', { class: 'proj-head' },
      h('div', { class: 'grow' },
        h('h2', null, 'Projects', h('span', { class: 'label', title: S.manualOrder ? 'You set this order by hand' : 'No custom order yet: projects are listed A to Z' }, S.manualOrder ? 'Custom order' : 'A to Z')),
      ),
      S.manualOrder && !ro ? h('button', { type: 'button', class: 'btn sm', title: 'Forget your order and list projects A to Z', onclick: async () => (await askDialog({ title: 'Reset the project order?', icon: 'undo', message: 'Projects go back to A to Z. The order you set by hand is forgotten.', note: 'Tasks still run by priority; only the tie-break between projects changes.', confirmLabel: 'Reset to A to Z' })) && saveOrder(null, null, 'Back to A to Z') }, 'Reset to A to Z') : null),
    statusBox);
}

export function projectsView() {
  return h('div', null,
    h('div', { class: 'phone-only' }, h('h2', null, 'Projects', h('span', { class: 'cnt' }, (S.repos || []).length)), projectCards()),
    statusSection());
}
