// @ts-check
// Point at something on screen: the Ask AI assistant's highlight_ui tool.
import { toast } from './dialog.js';
import { $, h } from './dom.js';
import { sleep } from './format.js';
import { askToggle } from '../panels/ask.js';
import { drawerId, openTask } from '../panels/drawer.js';
import { TABS, view } from '../shell/nav.js';
import { task } from '../state.js';

// ───────── point at something on screen (the assistant's highlight_ui tool) ─────────
function findText(root, text) {
  const want = text.toLowerCase();
  let best = null;
  for (const el of root.querySelectorAll('*')) {
    if (el.closest('.askp, .ask-hl') || !el.getClientRects().length) continue;
    const t = (el.innerText || '').toLowerCase(); // visible text only: not tooltips or hidden labels
    if (!t.includes(want)) continue;
    // The smallest element that still holds the whole text is the one to point at.
    if (!best || t.length < best.len) best = { el, len: t.length };
  }
  return best?.el ?? null;
}
let hlRun = 0;
export async function showOnScreen(u) {
  const run = ++hlRun;
  if (matchMedia('(max-width: 760px)').matches) askToggle(false); // on a phone the panel covers the page
  if (u.task && task(u.task)) openTask(u.task);
  else if (u.project) location.hash = `#project/${encodeURIComponent(u.project)}`;
  else if (u.view && u.view !== 'ask' && view.name !== u.view) location.hash = `#${u.view}`;
  if (!u.text) return;
  await sleep(250);
  const where = () => (drawerId ? $('#drawer') : $('#view'));
  let el = findText(where(), u.text) || findText(document.body, u.text);
  if (!el) return toast(`Could not find “${u.text}” on this page`, true);
  // Scroll the window itself (not every scrollable ancestor), or the task panel when it is in there.
  if (el.closest('#drawer')) el.scrollIntoView({ block: 'nearest' });
  else scrollTo({ top: Math.max(0, scrollY + el.getBoundingClientRect().top - innerHeight / 2) }); // instant: a re-render restores scrollY and would cancel a smooth scroll
  $('.ask-hl')?.remove();
  const box = h('div', { class: 'ask-hl', 'aria-hidden': 'true' }, u.note ? h('span', null, u.note) : null);
  document.body.append(box);
  const until = Date.now() + 6000;
  // The page re-renders on every state push, so follow the text rather than one element.
  const follow = () => {
    if (run !== hlRun || Date.now() > until) return box.remove();
    if (!el.isConnected) el = findText(where(), u.text);
    if (!el) return box.remove();
    const r = el.getBoundingClientRect();
    Object.assign(box.style, { left: `${r.left - 4}px`, top: `${r.top - 4}px`, width: `${r.width + 8}px`, height: `${r.height + 8}px` });
    requestAnimationFrame(follow);
  };
  follow();
}
export const uiLabel = (u) => [u.task ? `task ${u.task}` : u.project ? u.project : u.view ? (TABS.find((t) => t[0] === u.view)?.[1] || u.view) : null, u.text].filter(Boolean).join(' › ');
