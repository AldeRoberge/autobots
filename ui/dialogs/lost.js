// @ts-check
// The full-screen lost-connection notice.
import { connTries, retryConnection, showConnHelp } from './connection.js';
import { hosted } from '../lib/api.js';
import { copyBtn } from '../lib/clipboard.js';
import { toast } from '../lib/dialog.js';
import { fill, h, ico } from '../lib/dom.js';
import { savedDrafts } from '../lib/drafts.js';
import { when } from '../lib/format.js';
import { spinner } from '../lib/progress.js';
import { RETRY_EVERY, S, lastOkAt, live, lostAt, pageStart } from '../state.js';

// ───────── lost connection ─────────
// A full-screen, blurred notice instead of a thin banner: nothing on the page is live, so nothing should look usable.
// It is a modal dialog, so it also sits above any other open dialog and keeps the keyboard out of the page behind it.
const LOST_GRACE_MS = 3000; // a blip shorter than this never shows it
let lostEl = null; // { d, status, since } while shown
let lostTimer = null;
let lostGrace = null;
let lostNext = RETRY_EVERY;
let lostBusy = false;
export let lostHidden = null; // the outage (its start time) the user chose to hide this screen for
export function setLostHidden(v) { lostHidden = v; }

export function syncLost() {
  clearTimeout(lostGrace);
  const since = lostAt ?? pageStart;
  if (live || !S) return closeLost();
  if (lostHidden === since) return closeLost(true);
  const wait = LOST_GRACE_MS - (Date.now() - since);
  if (wait > 0 && !lostEl) return void (lostGrace = setTimeout(syncLost, wait));
  if (!lostEl) openLost(since);
}
function closeLost(quiet) {
  clearInterval(lostTimer);
  lostTimer = null;
  if (!lostEl) return;
  const { d } = lostEl;
  lostEl = null;
  d.close();
  d.remove();
  if (!quiet && live) toast('Reconnected. Everything is live again.');
}
async function retryLost() {
  if (lostBusy || !lostEl) return;
  lostBusy = true;
  paintLost();
  const t = await retryConnection(); // on success this re-renders, which closes the screen
  lostBusy = false;
  lostNext = RETRY_EVERY;
  paintLost();
  return t;
}
function paintLost() {
  if (!lostEl) return;
  const last = connTries[0];
  const hst = hosted || !!S?.hosted;
  fill(lostEl.status,
    h('div', null, lostBusy ? [spinner(12, 'Trying'), ` Trying to reach ${hst ? 'the hosted copy' : 'the runner'}…`] : ['Retrying automatically in ', h('b', null, `${lostNext}s`), '…']),
    last && !last.ok ? h('div', { class: 'muted sm' }, `Last try ${new Date(last.at).toLocaleTimeString()}: ${last.msg}.`) : null);
  lostEl.retry.disabled = lostBusy;
}
function openLost(since) {
  const hst = hosted || !!S?.hosted;
  const target = hst ? 'the hosted copy' : 'the runner';
  const d = h('dialog', { class: 'lost', 'aria-label': `Lost connection to ${target}` });
  d.addEventListener('cancel', (e) => e.preventDefault()); // Escape must not dismiss it
  const status = h('div', { class: 'lost-status', role: 'status', 'aria-live': 'polite' });
  const retry = h('button', { class: 'btn primary', type: 'button', title: 'Try to reach it right now', onclick: () => { retryLost().then((t) => t && !t.ok && toast(`Still no connection: ${t.msg}`, true)); } }, 'Retry now');
  const drafts = savedDrafts();
  d.append(h('div', { class: 'lost-card' },
    h('div', { class: 'lost-h' }, h('span', { class: 'lost-ico', 'aria-hidden': 'true' }, ico('bolt', '', 20)), h('h2', null, lastOkAt ? `Lost connection to ${target}` : `Cannot reach ${target}`)),
    h('p', { class: 'muted' }, lastOkAt ? ['The last update came ', when(lastOkAt), '. '] : ['Nothing has connected since this page opened ', when(since), '. '], hst ? 'This copy updates again once autobots is back on that computer.' : 'The page will catch up by itself when it is back.'),
    status,
    h('div', { class: 'lost-acts' }, retry,
      h('button', { class: 'btn', type: 'button', onclick: showConnHelp, title: 'Possible causes, the restart command, and the tries so far' }, 'Why? How to fix'),
      h('button', { class: 'btn', type: 'button', title: 'Reload the whole page. Text you were typing is kept.', onclick: () => location.reload() }, 'Reload page')),
    h('div', { class: 'lost-keep' },
      h('div', null, h('b', null, ico('check'), 'Nothing you typed is lost.'), ' ', 'Text in boxes is kept on this device and comes back after a reload or restart.'),
      drafts.length ? h('div', { class: 'lost-drafts' }, drafts.slice(0, 4).map((x) => h('div', { class: 'lost-draft' }, h('span', { class: 'lost-dl muted sm' }, x.label), h('span', { class: 'lost-dt' }, x.text.length > 120 ? x.text.slice(0, 120) + '…' : x.text), copyBtn(() => x.text)))) : null),
    h('button', { class: 'lost-hide', type: 'button', onclick: () => { lostHidden = since; closeLost(true); } }, 'Hide this and look at the page anyway')));
  document.body.append(d);
  lostEl = { d, status, retry };
  lostNext = RETRY_EVERY;
  d.showModal();
  paintLost();
  retry.focus();
  clearInterval(lostTimer);
  lostTimer = setInterval(() => {
    if (!lostEl) return;
    if (live) return syncLost();
    if (!lostBusy && --lostNext <= 0) return void retryLost();
    paintLost();
  }, 1000);
}
