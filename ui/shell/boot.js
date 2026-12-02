// @ts-check
// Start-up: the first-load screen, keyboard shortcuts and the live state stream.
import { setReopenStream, showConnHelp } from '../dialogs/connection.js';
import { newTask } from '../dialogs/new-task.js';
import { api, hosted } from '../lib/api.js';
import { act, toast } from '../lib/dialog.js';
import { $, h } from '../lib/dom.js';
import { fmtKB } from '../lib/format.js';
import { spinner } from '../lib/progress.js';
import { watchTasks } from '../lib/task-notify.js';
import { openPalette } from './palette.js';
import { ideStartBlank } from '../views/ide.js';
import { ASK, askToggle } from '../panels/ask.js';
import { closeDrawer, drawerId } from '../panels/drawer.js';
import { buildCmd } from './command.js';
import { initSidebar, render, route, sizeHeader } from './render.js';
import { HOSTED_POLL_MS, S, lostAt, setLastOkAt, setLive, setLostAt, setS } from '../state.js';
import { applyTheme, currentTheme } from '../views/settings.js';

// ───────── first-load screen ─────────
// Shown until the first state arrives: a skeleton shaped like the page, with a card on top that says which step the
// runner is on, how long it has taken, and a progress bar. Steps are real: they move when the request does.
const BOOT_STEPS = [
  ['Contacting the runner', 'Asking autobots for its current state.'],
  ['Receiving your projects, tasks and providers', 'Downloading the state from the runner.'],
  ['Building the dashboard', 'Drawing the sidebar and the page.'],
];
const BOOT_CAP = [26, 72, 96]; // the bar creeps toward this while a step runs, and never claims to be finished early
function bootLoader() {
  const t0 = Date.now();
  let step = 0;
  let pct = 2;
  let detail = '';
  const bar = h('i');
  const top = h('div', { class: 'boot-top', role: 'progressbar', 'aria-label': 'Loading Autobots', 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i'));
  const pctEl = h('span', { class: 'boot-pct' });
  const timeEl = h('span', { class: 'boot-time' });
  const title = h('div', { class: 'boot-title' });
  const sub = h('div', { class: 'muted sm boot-sub' });
  const list = h('ol', { class: 'boot-steps' }, BOOT_STEPS.map(([label]) => h('li', null, h('span', { class: 'boot-mark', 'aria-hidden': 'true' }), label)));
  const slow = h('div', { class: 'boot-slow', hidden: true });
  const card = h('div', { class: 'boot-card box', role: 'status', 'aria-live': 'polite' },
    h('div', { class: 'boot-head' }, spinner(16, 'Loading'), title, h('span', { class: 'boot-meta' }, pctEl, timeEl)),
    h('div', { class: 'boot-bar' }, bar), sub, list, slow);
  const row = (w) => h('div', { class: 'sk-row' }, h('i', { class: 'sk sk-dot' }), h('div', { class: 'sk-col' }, h('i', { class: 'sk', style: `width:${w}%` }), h('i', { class: 'sk sk-sm', style: `width:${Math.max(18, w - 28)}%` })), h('i', { class: 'sk sk-pill' }));
  const skeleton = h('div', { class: 'sk-page', 'aria-hidden': 'true' },
    h('i', { class: 'sk sk-h' }),
    h('div', { class: 'box' }, [62, 48, 70, 54, 66, 42].map(row)));
  const el = h('div', { class: 'boot' }, skeleton, card);
  const navSkeleton = [58, 72, 50, 66, 44, 62, 54].map((w) => h('i', { class: 'sk sk-nav', style: `width:${w}%` }));
  const paint = () => {
    const total = BOOT_STEPS.length;
    title.textContent = BOOT_STEPS[step][0] + '…';
    sub.textContent = BOOT_STEPS[step][1] + (detail ? ' ' + detail : '');
    [...list.children].forEach((li, i) => { li.className = i < step ? 'done' : i === step ? 'now' : ''; });
    const p = Math.round(pct);
    bar.style.width = top.firstChild.style.width = p + '%';
    top.setAttribute('aria-valuenow', p);
    pctEl.textContent = `${p}%`;
    timeEl.textContent = `${((Date.now() - t0) / 1000).toFixed(1)}s`;
    const secs = (Date.now() - t0) / 1000;
    slow.hidden = secs < 6;
    if (secs >= 6) slow.textContent = step === 0 ? 'Still waiting for the runner. It may be starting up or busy. If this lasts, check the terminal running autobots.' : 'This is taking longer than usual. The runner may be busy reading your projects.';
  };
  const timer = setInterval(() => { pct += (BOOT_CAP[step] - pct) * 0.07; paint(); }, 120);
  document.body.append(top);
  $('#nav')?.replaceChildren(...navSkeleton);
  paint();
  return {
    el,
    /** Move to a step (0-based), with an optional detail like "42 KB so far". */
    set(i, d = '') {
      if (i > step) pct = Math.max(pct, [2, 28, 74][i] ?? pct);
      step = Math.max(step, i);
      detail = d;
      paint();
    },
    stop(ok = true) {
      clearInterval(timer);
      if (ok) {
        pct = 100;
        top.firstChild.style.width = '100%';
        top.classList.add('end');
        setTimeout(() => top.remove(), 400);
      } else top.remove();
    },
  };
}

export function boot() {
  $('#app').replaceChildren(h('section', { id: 'cmd', class: 'cmd' }), h('div', { id: 'view', style: 'margin-top:4px' }));
  buildCmd();
  initSidebar();
  sizeHeader();
  $('#pause').onclick = () => act('/api/runner', { paused: !S.computer.paused });
  $('#scrim').onclick = closeDrawer;
  $('#askbtn').onclick = () => { ideStartBlank(); if (location.hash === '#ide') render(true); else location.hash = '#ide'; };
  $('#theme').onclick = () => {
    const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark');
    applyTheme(cur === 'dark' ? 'light' : 'dark');
  };
  applyTheme(currentTheme());
  addEventListener('hashchange', route);
  addEventListener('keydown', (e) => {
    if (document.querySelector('dialog.task-detail[open]')) return;
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
      if (S) (e.preventDefault(), openPalette());
      return;
    }
    if (e.key === 'Escape') {
      if (document.querySelector('dialog.pal[open]')) return; // the palette closes itself
      if ($('#newtask').open) $('#newtask').close();
      else if (!drawerId && ASK.open) askToggle(false);
      closeDrawer();
      return;
    }
    if (/** @type {Element} */ (e.target).matches('input,textarea,select') || e.metaKey || e.ctrlKey) return;
    if (e.key === '/') {
      const q = $('#tq');
      if (q && !$('#newtask').open) (e.preventDefault(), q.focus(), q.select());
      return;
    }
    if (e.key === 'c' && S) (e.preventDefault(), newTask());
    if (e.key === 'a' && S && !S.hosted) (e.preventDefault(), askToggle());
    if (e.key === 'g') { location.hash = '#home'; setTimeout(() => $('#goal')?.focus(), 0); e.preventDefault(); }
  });
  const apply = (s) => { setS(s); watchTasks(s.tasks); render(); };
  const refresh = /** @type {HTMLButtonElement} */ ($('#refresh'));
  refresh.onclick = async () => {
    refresh.disabled = true;
    try {
      const previous = S;
      const state = await api('/api/state');
      // Preserve any live update that arrived while the request was in flight.
      if (S === previous) apply(state);
    } catch (e) {
      toast(e.message, true);
    } finally {
      refresh.disabled = false;
    }
  };
  const loader = bootLoader();
  $('#cmd').hidden = true; // render() shows it again, for the pages that have it, once the state is in
  $('#view').replaceChildren(loader.el);
  const failed = (e) => {
    loader.stop(false);
    // 401 swaps in the login form (no #view), so only show the error when the page is still there.
    if ($('#view') && !S) $('#nav')?.replaceChildren();
    if ($('#view') && !S) $('#view').replaceChildren(h('div', { class: 'box' }, h('div', { class: 'empty err' }, `Could not load the runner state (${e.message}). Retrying as the connection comes back… `, h('button', { class: 'btn sm', type: 'button', onclick: showConnHelp }, 'Why? How to fix'))));
  };
  const listen = () => {
    refresh.disabled = !$('#view');
    // The hosted copy has no live stream: it reloads the last pushed state every 30 s instead.
    if (hosted) {
      setLive(!!S);
      setInterval(() => api('/api/state').then((s) => { setLive(true); setLostAt(null); setLastOkAt(Date.now()); apply(s); }, (e) => { setLive(false); setLostAt(lostAt ?? Date.now()); if (S) render(true); else failed(e); }), HOSTED_POLL_MS);
      return;
    }
    const open = () => {
      const es = new EventSource('api/events');
      es.addEventListener('state', (e) => { setLive(true); setLostAt(null); setLastOkAt(Date.now()); apply(JSON.parse(e.data)); });
      es.onerror = () => { setLive(false); setLostAt(lostAt ?? Date.now()); if (S) render(true); };
      return es;
    };
    let es = open();
    // The browser stops retrying for good after some failures (a 5xx, a wrong content type): open a fresh stream then.
    setReopenStream(() => { if (es.readyState === EventSource.CLOSED) es = open(); });
  };
  api('/api/state', undefined, (what, n) => (what === 'headers' ? loader.set(1) : loader.set(1, `${fmtKB(n)} so far.`))).then((s) => {
    loader.set(2);
    setS(s);
    watchTasks(s.tasks);
    if (hosted) { setLive(true); setLastOkAt(Date.now()); }
    // A first-time user lands on Setup, once per browser session (the banner keeps pointing at it after that).
    try { if (!hosted && s.onboarding?.needs && !location.hash && !sessionStorage.getItem('ab-setup-seen')) { sessionStorage.setItem('ab-setup-seen', '1'); location.hash = '#onboarding'; } } catch { /* no sessionStorage: no redirect */ }
    route();
    loader.stop();
    listen();
  }, (e) => { failed(e); listen(); });
}
