// @ts-check
// The IDE work surface: a file tree on the left, tabs of read-only code on the right, and a diff view of what the
// agent changed. Self-contained: mountWorkspace(el, { repo, task }) fills `el` and needs nothing else from the page.
import { api } from '../lib/api.js';
import { h } from '../lib/dom.js';
import { codeLine } from '../lib/syntax.js';

/**
 * @param {HTMLElement} el where to draw
 * @param {{ repo: string, task?: string }} opts a project, and optionally one task whose worktree to show
 * @returns {{ open: (path: string, diff?: boolean) => void, refresh: () => void, destroy: () => void }}
 */
export function mountWorkspace(el, opts) {
  const q = (/** @type {Record<string,string>} */ more) => new URLSearchParams({ repo: opts.repo, ...(opts.task ? { task: opts.task } : {}), ...more }).toString();
  /** @type {{ path: string, diff: boolean }[]} */
  const tabs = [];
  let active = -1;
  /** @type {Set<string>} */
  const openDirs = new Set(['']);
  /** @type {Map<string, any[]>} */
  const cache = new Map();
  /** @type {Map<string, string>} change status by path */
  let changes = new Map();
  let tab = /** @type {'files'|'changes'} */ ('files');

  const side = h('div', { class: 'ws-side' });
  const tabsEl = h('div', { class: 'ws-tabs', role: 'tablist' });
  const body = h('div', { class: 'ws-body' });
  const root = h('div', { class: 'ws' }, side, h('div', { class: 'ws-main' }, tabsEl, body));
  el.replaceChildren(root);

  async function dir(path) {
    if (!cache.has(path)) cache.set(path, (await api(`/api/files/tree?${q({ path })}`)).entries);
    return cache.get(path) ?? [];
  }

  async function drawDir(path, into, depth) {
    for (const e of await dir(path)) {
      const st = changes.get(e.path);
      const row = h('div', { class: `ws-row${st ? ' ws-' + st : ''}`, style: `padding-left:${8 + depth * 14}px`, role: 'treeitem', tabindex: '0', title: e.path }, h('span', { class: 'ws-ic' }, e.type === 'dir' ? (openDirs.has(e.path) ? '▾' : '▸') : ''), e.name, st ? h('span', { class: 'ws-st' }, st) : null);
      const act = async () => {
        if (e.type === 'file') return open(e.path);
        if (openDirs.has(e.path)) openDirs.delete(e.path); else openDirs.add(e.path);
        drawSide();
      };
      row.onclick = act;
      row.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); act(); } };
      into.append(row);
      if (e.type === 'dir' && openDirs.has(e.path)) await drawDir(e.path, into, depth + 1);
    }
  }

  async function loadChanges() {
    try {
      changes = new Map((await api(`/api/files/changes?${q({})}`)).files.map((/** @type {any} */ f) => [f.path, f.status]));
    } catch { changes = new Map(); }
  }

  async function drawSide() {
    const list = h('div', { class: 'ws-tree', role: 'tree' });
    const head = h('div', { class: 'ws-head' },
      ['files', 'changes'].map((t) => h('button', { class: `ws-seg${tab === t ? ' on' : ''}`, onclick: () => { tab = /** @type {any} */ (t); drawSide(); } }, t === 'files' ? 'Files' : `Changes${changes.size ? ` (${changes.size})` : ''}`)));
    side.replaceChildren(head, list);
    try {
      if (tab === 'files') await drawDir('', list, 0);
      else if (!changes.size) list.append(h('div', { class: 'ws-empty' }, 'No changes yet.'));
      else {
        for (const [path, st] of changes) {
          const row = h('div', { class: `ws-row ws-${st}`, style: 'padding-left:8px', tabindex: '0', title: path, onclick: () => open(path, true) }, h('span', { class: 'ws-st' }, st), path);
          row.onkeydown = (ev) => { if (ev.key === 'Enter') open(path, true); };
          list.append(row);
        }
      }
    } catch (e) { list.append(h('div', { class: 'ws-empty' }, `Could not load files: ${/** @type {Error} */ (e).message}`)); }
  }

  function drawTabs() {
    tabsEl.replaceChildren(...tabs.map((t, i) => h('div', { class: `ws-tab${i === active ? ' on' : ''}`, role: 'tab', title: t.path },
      h('span', { onclick: () => { active = i; drawTabs(); drawBody(); } }, `${t.path.split('/').pop()}${t.diff ? ' (diff)' : ''}`),
      h('button', { class: 'ws-x', 'aria-label': 'Close', onclick: () => { tabs.splice(i, 1); active = Math.min(active, tabs.length - 1); drawTabs(); drawBody(); } }, '×'))));
  }

  async function drawBody() {
    const t = tabs[active];
    if (!t) return body.replaceChildren(h('div', { class: 'ws-empty' }, 'Pick a file to read it.'));
    body.replaceChildren(h('div', { class: 'ws-empty' }, 'Loading…'));
    try {
      if (t.diff) {
        const { diff } = await api(`/api/files/diff?${q({ path: t.path })}`);
        if (tabs[active] !== t) return;
        body.replaceChildren(h('pre', { class: 'ws-code ws-diff' }, (diff || 'No changes.').split('\n').map((l) => h('div', { class: l.startsWith('+') && !l.startsWith('+++') ? 'df-add' : l.startsWith('-') && !l.startsWith('---') ? 'df-del' : l.startsWith('@@') ? 'df-hunk' : '' }, l || ' '))));
      } else {
        const f = await api(`/api/files/read?${q({ path: t.path })}`);
        if (tabs[active] !== t) return;
        if (f.binary) return body.replaceChildren(h('div', { class: 'ws-empty' }, 'Binary file, not shown.'));
        const lines = f.text.split('\n');
        body.replaceChildren(
          h('div', { class: 'ws-code-wrap' },
            h('div', { class: 'ws-gutter', 'aria-hidden': 'true' }, lines.map((_, i) => h('div', null, i + 1))),
            h('pre', { class: 'ws-code' }, lines.map((l) => h('div', null, l ? codeLine(l, f.language) : ' ')))),
          f.truncated ? h('div', { class: 'ws-empty' }, 'Only the first 512 KB is shown.') : null);
      }
    } catch (e) { body.replaceChildren(h('div', { class: 'ws-empty' }, `Could not open this file: ${/** @type {Error} */ (e).message}`)); }
  }

  function open(path, diff = false) {
    let i = tabs.findIndex((t) => t.path === path && t.diff === diff);
    if (i < 0) { tabs.push({ path, diff }); i = tabs.length - 1; }
    active = i;
    drawTabs();
    drawBody();
  }

  async function refresh() {
    cache.clear();
    await loadChanges();
    await drawSide();
    drawBody();
  }
  refresh();
  drawTabs();
  return { open, refresh, destroy: () => el.replaceChildren() };
}
