// @ts-check
// A small drop-down menu on a button: the "⋯" on a row, "Git ▾" on the Projects toolbar.
// The list is added to the page body and placed with fixed coordinates, so a box with overflow:hidden never clips it.
import { h, ico } from './dom.js';

/**
 * @typedef {object} MenuItem
 * @property {string} [label]
 * @property {string} [icon] icon name shown before the label
 * @property {() => void} [run]
 * @property {boolean} [danger]
 * @property {boolean} [checked] a tick-box item: shows a check mark while on
 * @property {boolean} [disabled]
 * @property {string} [title] tooltip
 * @property {boolean} [sep] a divider instead of an item
 */

/** @type {HTMLElement | null} */
let openMenu = null;
/** @type {HTMLElement | null} */
let openFor = null;

/** Close the open menu, if any. */
export function closeMenus() {
  openMenu?.remove();
  openFor?.setAttribute('aria-expanded', 'false');
  openMenu = null;
  openFor = null;
}
document.addEventListener('click', (e) => { if (openMenu && !(/** @type {Element} */ (e.target)).closest?.('.popmenu, [aria-haspopup="menu"]')) closeMenus(); });
document.addEventListener('keydown', (e) => { if (openMenu && e.key === 'Escape') { const f = openFor; closeMenus(); f?.focus(); } });
addEventListener('scroll', () => closeMenus(), true);
addEventListener('resize', () => closeMenus());
addEventListener('hashchange', () => closeMenus());

/**
 * A button that opens a menu.
 * @param {{ label?: string, icon?: string, title?: string, disabled?: boolean, caret?: boolean, cls?: string, attrs?: Record<string, string>, items: MenuItem[] | (() => MenuItem[]) }} o
 */
export function menuButton({ label = '', icon = '', title = '', disabled = false, caret = true, cls = 'btn sm', attrs = {}, items }) {
  const b = h('button', { type: 'button', class: cls, title, 'aria-label': label ? null : title || 'More', disabled: disabled || null, 'aria-haspopup': 'menu', 'aria-expanded': 'false', ...attrs },
    icon ? ico(icon, '', 14) : null, label, caret ? ico('chev', 'popcaret', 12) : null);
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();
    const was = openFor === b;
    closeMenus();
    if (was) return;
    const list = typeof items === 'function' ? items() : items;
    const m = h('div', { class: 'popmenu', role: 'menu' }, list.map((it) => it.sep
      ? h('hr', { role: 'separator' })
      : h('button', { type: 'button', role: it.checked === undefined ? 'menuitem' : 'menuitemcheckbox', 'aria-checked': it.checked === undefined ? null : String(!!it.checked), class: it.danger ? 'danger' : '', title: it.title || null, disabled: it.disabled || null,
        onclick: (ev) => { ev.stopPropagation(); closeMenus(); it.run?.(); } },
      h('span', { class: 'pm-ico' }, it.checked !== undefined ? (it.checked ? ico('check', '', 14) : null) : it.icon ? ico(it.icon, '', 14) : null), it.label)));
    document.body.append(m);
    const r = b.getBoundingClientRect();
    const top = r.bottom + 4 + m.offsetHeight > innerHeight - 8 ? Math.max(8, r.top - 4 - m.offsetHeight) : r.bottom + 4;
    m.style.top = `${top}px`;
    m.style.left = `${Math.max(8, Math.min(r.right - m.offsetWidth, innerWidth - m.offsetWidth - 8))}px`;
    openMenu = m;
    openFor = b;
    b.setAttribute('aria-expanded', 'true');
    m.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
  });
  return b;
}
