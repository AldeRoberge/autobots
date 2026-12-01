// @ts-check
// Keeps typed text across re-renders and reloads, per text box, in this browser.
import { view } from '../shell/nav.js';

// ───────── drafts ─────────
// Text you are typing is copied to this browser as you type. The page is rebuilt whenever the runner pushes news
// (and when the connection drops), which would otherwise empty the box; this puts it back, and it survives a reload.
const DRAFTS_KEY = 'ab-drafts';
const DRAFT_MAX_AGE = 7 * 86400000;
const DRAFT_SKIP = /token|cookie|secret|password|key/i; // never copy anything that looks like a credential
const draftStore = {
  read() { try { return JSON.parse(localStorage.getItem(DRAFTS_KEY) || '{}'); } catch { return {}; } },
  write(all) { try { Object.keys(all).length ? localStorage.setItem(DRAFTS_KEY, JSON.stringify(all)) : localStorage.removeItem(DRAFTS_KEY); } catch { /* storage full or blocked */ } },
};
const draftName = (el) => el.id || el.name || el.getAttribute('aria-label') || el.placeholder || el.tagName;
/** A key that names the same box again after the page is rebuilt: where it is, what it is called, and which of its kind. */
export function draftKey(el) {
  if (!el || !(el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && el.type === 'text')) || el.readOnly || el.closest('.cmd-q, dialog, [data-nodraft]')) return null;
  const root = el.closest('#cmd') || el.closest('#view');
  if (!root) return null;
  const name = draftName(el);
  if (DRAFT_SKIP.test(`${name} ${el.placeholder || ''}`)) return null;
  const scope = root.id === 'cmd' ? 'cmd' : view.name === 'project' ? `project:${view.project || ''}` : view.name;
  const same = [...root.querySelectorAll(el.tagName)].filter((x) => draftName(x) === name);
  return `${scope}|${name}|${same.indexOf(el)}`;
}
function saveDraft(el) {
  const k = draftKey(el);
  if (!k) return;
  const all = draftStore.read();
  if (el.value.trim()) all[k] = { v: el.value, t: Date.now() };
  else delete all[k];
  draftStore.write(all);
}
/** Call after you clear a box on purpose (sent, queued), so the old text does not come back. */
export function forgetDraft(el) {
  const k = draftKey(el);
  if (!k) return;
  const all = draftStore.read();
  if (k in all) (delete all[k], draftStore.write(all));
}
/** Put saved text back into any matching box in `root` that is empty. */
export function restoreDrafts(root) {
  if (!root) return;
  const all = draftStore.read();
  if (!Object.keys(all).length) return;
  for (const el of root.querySelectorAll('textarea, input[type=text]')) {
    const d = all[draftKey(el)];
    if (d && !el.value) { el.value = d.v; el.dispatchEvent(new Event('input', { bubbles: true })); }
  }
}
/** Every non-empty saved draft, newest first, for the lost-connection screen. */
export function savedDrafts() {
  const all = draftStore.read();
  const old = Object.keys(all).filter((k) => !(Date.now() - all[k].t < DRAFT_MAX_AGE));
  if (old.length) (old.forEach((k) => delete all[k]), draftStore.write(all));
  return Object.entries(all).filter(([, d]) => d.v?.trim()).sort((a, b) => b[1].t - a[1].t).map(([k, d]) => ({ label: k.startsWith('cmd|goal') ? 'Your prompt' : k.split('|')[1], text: d.v }));
}
document.addEventListener('input', (e) => saveDraft(e.target));
