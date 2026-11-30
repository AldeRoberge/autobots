// @ts-check
// Copy to clipboard: the Copy button and a fallback for pages served over plain http.
import { h, relabel } from './dom.js';

// ───────── clipboard ─────────
// getText is a function so the copied text is read at click time (e.g. the live log, which keeps changing).
export function copyBtn(getText) {
  const b = h('button', { class: 'btn sm copy', type: 'button', title: 'Copy to clipboard' }, 'Copy');
  b.addEventListener('click', async (e) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(getText());
      relabel(b, 'Copied!');
    } catch {
      relabel(b, 'Copy failed');
    }
    setTimeout(() => relabel(b, 'Copy'), 1500);
  });
  return b;
}
/** Copies text; on a page served over plain http from another device the clipboard API is missing, so fall back. */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: 'position:fixed;opacity:0' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  }
}
