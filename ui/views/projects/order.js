// @ts-check
// Projects tab: the priority order (drag, arrows, keyboard) saved on the runner.
import { api } from '../../lib/api.js';
import { toast } from '../../lib/dialog.js';
import { $, NS } from '../../lib/dom.js';
import { render } from '../../shell/render.js';
import { S } from '../../state.js';

// ───────── projects: your priority order ─────────
// The runner saves the order (state.json), so it is the same in every browser and survives restarts.
// Higher projects run first among tasks of the same priority, and are scouted first.
export let dragging = false; // while a row is being dragged, state pushes must not rebuild the list under the pointer
export const GRIP = '<circle cx="6" cy="4" r="1" fill="currentColor"/><circle cx="10" cy="4" r="1" fill="currentColor"/><circle cx="6" cy="8" r="1" fill="currentColor"/><circle cx="10" cy="8" r="1" fill="currentColor"/><circle cx="6" cy="12" r="1" fill="currentColor"/><circle cx="10" cy="12" r="1" fill="currentColor"/>';
export const ARROW = { up: '<path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/>', down: '<path d="M8 3v10M3.5 8.5 8 13l4.5-4.5"/>', top: '<path d="M3 2.5h10M8 14V5.5M4 9.5l4-4 4 4"/>' };
export const svg = (paths, size = 14) => {
  const e = document.createElementNS(NS, 'svg');
  e.setAttribute('viewBox', '0 0 16 16');
  e.setAttribute('width', String(size));
  e.setAttribute('height', String(size));
  e.setAttribute('class', 'ico');
  e.setAttribute('aria-hidden', 'true');
  e.innerHTML = paths; // static, trusted strings only
  return e;
};

/** Save a new order: show it at once, then tell the runner. `focus` names the project whose grip gets focus back. */
export async function saveOrder(names, focus, msg = 'Project order saved') {
  const by = new Map(S.repos.map((r) => [r.name, r]));
  const prev = { repos: S.repos, manualOrder: S.manualOrder };
  if (names) {
    S.repos = names.map((n) => by.get(n)).filter(Boolean).map((r) => ({ ...r, ranked: true }));
    S.manualOrder = true;
  } else {
    S.repos = [...S.repos].sort((a, b) => a.name.localeCompare(b.name)).map((r) => ({ ...r, ranked: false }));
    S.manualOrder = false;
  }
  render(true);
  refocus(focus);
  try {
    await api('/api/repos/order', { order: names });
    const back = prev.manualOrder ? prev.repos.map((r) => r.name) : null;
    toast(msg, false, { label: 'Undo', icon: 'undo', run: () => saveOrder(back, focus, 'Order restored') });
  } catch (e) {
    Object.assign(S, prev);
    render(true);
    toast(`Could not save the order: ${e.message}`, true);
  }
}
export const refocus = (name) => name && $(`tr.p-row[data-name="${CSS.escape(name)}"] .grip`)?.focus({ preventScroll: true });

export function moveTo(name, to) {
  const names = S.repos.map((r) => r.name);
  const from = names.indexOf(name);
  to = Math.max(0, Math.min(names.length - 1, to));
  if (from < 0 || from === to) return;
  names.splice(to, 0, ...names.splice(from, 1));
  saveOrder(names, name, `Moved ${name} to #${to + 1}`);
}

/** Pointer-driven drag (mouse, pen and touch alike). Neighbours slide out of the way as the row passes them. */
export function startDrag(e, row, list) {
  if (e.button !== 0) return;
  e.preventDefault();
  const grip = e.currentTarget;
  grip.setPointerCapture(e.pointerId);
  grip.focus({ preventScroll: true });
  dragging = true;
  // `list` is the table body. Its detail, note and progress rows are hidden while sorting (see .sorting in the CSS), so only project rows count here.
  list.classList.add('sorting');
  const rows = () => [...list.children].filter((x) => x.classList.contains('p-row'));
  const prevRow = (x) => { let p = x.previousElementSibling; while (p && !p.classList.contains('p-row')) p = p.previousElementSibling; return p; };
  const nextRow = (x) => { let n = x.nextElementSibling; while (n && !n.classList.contains('p-row')) n = n.nextElementSibling; return n; };
  const base = rows()[0].offsetTop; // the top slot; offsetTop ignores transforms and every row shares its origin
  const y = (x) => x.offsetTop - base; // position inside the body
  const before = rows().map((x) => x.dataset.name).join('\n');
  const grab = e.clientY - row.getBoundingClientRect().top;
  row.classList.add('dragging');
  const renumber = () => rows().forEach((x, i) => (x.querySelector('.rank').textContent = i + 1));
  // FLIP: move the row in the DOM, then animate the rows that changed place from where they were.
  const shift = (fn) => {
    const sibs = rows().filter((x) => x !== row);
    const was = sibs.map(y);
    fn();
    sibs.forEach((x, i) => {
      const d = was[i] - y(x);
      if (!d) return;
      x.style.transition = 'none';
      x.style.transform = `translateY(${d}px)`;
      void x.offsetHeight;
      x.style.transition = '';
      x.style.transform = '';
    });
    renumber();
  };
  const move = (ev) => {
    if (ev.clientY < 70) scrollBy(0, -14);
    else if (ev.clientY > innerHeight - 50) scrollBy(0, 14);
    const raw = ev.clientY - list.getBoundingClientRect().top - grab;
    const top = Math.max(0, Math.min(list.getBoundingClientRect().height - row.offsetHeight, raw)); // the row stays inside the list
    const mid = raw + row.offsetHeight / 2; // but the pointer decides, so it can pass the first and last rows
    for (let p = prevRow(row); p && mid < y(p) + p.offsetHeight / 2; p = prevRow(row)) shift(() => list.insertBefore(row, p));
    for (let n = nextRow(row); n && mid > y(n) + n.offsetHeight / 2; n = nextRow(row)) shift(() => n.after(row));
    row.style.transform = `translateY(${top - y(row)}px)`;
  };
  const end = () => {
    grip.removeEventListener('pointermove', move);
    grip.removeEventListener('pointerup', end);
    grip.removeEventListener('pointercancel', end);
    row.classList.remove('dragging');
    row.classList.add('settling');
    row.style.transform = '';
    list.classList.remove('sorting');
    const names = rows().map((x) => x.dataset.name);
    setTimeout(() => {
      dragging = false;
      if (names.join('\n') !== before) saveOrder(names, row.dataset.name, `Moved ${row.dataset.name} to #${names.indexOf(row.dataset.name) + 1}`);
      else (render(true), refocus(row.dataset.name));
    }, 160);
  };
  grip.addEventListener('pointermove', move);
  grip.addEventListener('pointerup', end);
  grip.addEventListener('pointercancel', end);
}
