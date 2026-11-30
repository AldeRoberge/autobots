// @ts-check
// Connection help: retries, diagnosis and restart commands when the runner cannot be reached.
import { hosted, setHosted, showLogin } from '../lib/api.js';
import { copyBtn, copyText } from '../lib/clipboard.js';
import { $, fill, h, ico, relabel } from '../lib/dom.js';
import { fmtDur } from '../lib/format.js';
import { spinner } from '../lib/progress.js';
import { render } from '../shell/render.js';
import { RETRY_EVERY, S, lastOkAt, live, lostAt, pageStart, setLastOkAt, setLive, setLostAt, setS } from '../state.js';

// ───────── dialog: connection help ─────────
// While it is open it tries to reach the runner every 10 s on its own, shows each try, says what the last failure
// most likely means, and gives the exact command that starts autobots again on that computer, ready to copy.
let tryCount = 0;
export const connTries = []; // newest first, kept while the page is open so reopening the dialog shows the history
let reopenStream = null; // set by listen(): opens the live stream again if the browser gave up on it
export function setReopenStream(f) { reopenStream = f; }
/** Where autobots runs from. Remembered in this browser, so a page opened while autobots is down still knows. */
let launchSaved = '';
export function launchInfo() {
  if (S?.launch?.dir) {
    const l = { ...S.launch, name: S.computer?.name };
    const j = JSON.stringify(l);
    if (j !== launchSaved) try { localStorage.setItem('autobots-launch', (launchSaved = j)); } catch {}
    return l;
  }
  try { return JSON.parse(localStorage.getItem('autobots-launch') || 'null'); } catch { return null; }
}
/** The commands that start autobots again, one per kind of terminal. */
function restartCommands(l) {
  const win = l?.os ? l.os === 'win32' : /Windows/i.test(navigator.userAgent);
  if (win) {
    const d = l?.dir || 'C:\\path\\to\\autobots';
    return [
      { label: 'Command Prompt', cmd: `cd /d "${d}" && run.bat`, how: 'Press Win+R, type cmd, press Enter, then paste this and press Enter.' },
      { label: 'PowerShell', cmd: `& "${d}\\run.bat"`, how: 'Paste it into any PowerShell window and press Enter.' },
      { label: 'Explorer', cmd: `${d}\\run.bat`, how: 'Paste it into the Win+R box or the File Explorer address bar and press Enter, or double-click run.bat in that folder.' },
    ];
  }
  const d = l?.dir ? `"${l.dir}"` : '~/autobots';
  return [
    { label: 'Terminal', cmd: `cd ${d} && ./run.sh`, how: 'Paste it into a terminal and press Enter. It stops any older copy, starts autobots and opens this page.' },
    { label: 'npm', cmd: `cd ${d} && npm run up`, how: 'Starts the runner only, in the foreground.' },
  ];
}
/** One try at the same address the page uses (the runner here, the Worker on the hosted copy). */
async function probeRunner() {
  const t0 = performance.now();
  const ms = () => Math.round(performance.now() - t0);
  try {
    const r = await fetch('api/state', { headers: { 'x-autobots': '1' }, cache: 'no-store', signal: AbortSignal.timeout(8000) });
    if (r.headers.get('x-autobots-hosted')) setHosted();
    if (r.status === 401) return { ok: false, kind: 'auth', ms: ms(), msg: 'Sign-in needed (HTTP 401)' };
    if (!r.ok) return { ok: false, kind: 'http', ms: ms(), msg: `Answered with an error (HTTP ${r.status})` };
    const state = await r.json();
    return { ok: true, ms: ms(), state, msg: `Answered in ${ms()} ms` };
  } catch (e) {
    if (navigator.onLine === false) return { ok: false, kind: 'offline', ms: ms(), msg: 'This device is offline' };
    if (e.name === 'TimeoutError' || e.name === 'AbortError') return { ok: false, kind: 'timeout', ms: ms(), msg: 'No answer within 8 seconds' };
    return { ok: false, kind: 'down', ms: ms(), msg: 'Nothing answered at this address' };
  }
}
/** Try now; on success bring the page back to live. Returns the try. */
export async function retryConnection() {
  const t = { at: Date.now(), n: ++tryCount, ...(await probeRunner()) };
  connTries.unshift(t);
  connTries.length = Math.min(connTries.length, 8);
  if (t.ok) {
    setS(t.state);
    setLive(true);
    setLostAt(null);
    setLastOkAt(Date.now());
    reopenStream?.();
    render(true);
  }
  return t;
}
const DIAGNOSIS = {
  down: (hst) => hst ? 'The hosted page did not answer. Check your internet connection, then try again.' : 'Autobots is not running on this computer, or it now uses another address. Start it again with the command below.',
  timeout: (hst) => hst ? 'The hosted page is slow to answer. It usually recovers by itself.' : 'Autobots is running but too busy to answer, or the computer is asleep. Wait a moment, or restart it with the command below.',
  offline: () => 'This device has no network connection. Reconnect to Wi-Fi or the network, and the page will catch up.',
  auth: () => 'Your sign-in ended. Sign in again to continue.',
  http: (hst) => hst ? 'The hosted page answered with an error. Try again in a minute.' : 'Autobots answered with an error. Its terminal window says why; restarting it usually fixes it.',
};

export function showConnHelp() {
  let d = $('#connhelp');
  if (!d) {
    d = h('dialog', { id: 'connhelp', class: 'connhelp', 'aria-label': 'Connection to the runner' });
    document.body.append(d);
  }
  d._stop?.();
  const hst = hosted || !!S?.hosted;
  const l = launchInfo();
  const cmds = restartCommands(l);
  let pick = 0;
  let next = RETRY_EVERY;
  let paused = false;
  let probing = false;
  let closeIn = 0; // counts down after reconnecting; 0 = stay open
  let back = false; // reconnected while the dialog was open
  let prevLive = live;

  const statusEl = h('div', { class: 'ch-status', role: 'status', 'aria-live': 'polite' });
  const barFill = h('i');
  const bar = h('div', { class: 'ch-bar', 'aria-hidden': 'true' }, barFill);
  const retryBtn = h('button', { class: 'btn primary', type: 'button', title: 'Try to reach the runner now (R)', onclick: () => tryNow() }, 'Retry now');
  const pauseBtn = h('button', { class: 'btn', type: 'button', onclick: () => { paused = !paused; paint(); } });
  const diagEl = h('div', { class: 'ch-diag' });
  const triesEl = h('ol', { class: 'ch-tries', reversed: true });
  const cmdBox = h('div');

  const paintCmd = () => {
    const c = cmds[pick];
    const btn = h('button', { class: 'btn sm primary', type: 'button', onclick: async () => { relabel(btn, (await copyText(c.cmd)) ? 'Copied!' : 'Select and copy it'); setTimeout(() => relabel(btn, 'Copy'), 1500); } }, 'Copy');
    fill(cmdBox, 
      cmds.length > 1 ? h('div', { class: 'ch-tabs', role: 'tablist' }, cmds.map((x, i) => h('button', { type: 'button', role: 'tab', class: 'chip', 'aria-selected': i === pick ? 'true' : 'false', onclick: () => { pick = i; paintCmd(); } }, x.label))) : null,
      h('div', { class: 'ch-cmd' }, h('code', { class: 'mono', title: 'Click to select' , onclick: (e) => getSelection().selectAllChildren(e.currentTarget) }, c.cmd), btn),
      h('div', { class: 'muted sm' }, c.how, ' It stops any older autobots, starts a fresh one and opens the dashboard.'),
      l?.dir ? null : h('div', { class: 'muted sm' }, 'Replace the folder with the one you cloned autobots into. Once this page connects, it remembers the right folder.'));
  };

  const paint = () => {
    if (!d.open) return;
    const ok = live;
    const since = lostAt ?? pageStart;
    const last = connTries[0];
    if (ok) {
      statusEl.className = 'ch-status ok';
      fill(statusEl, h('b', null, back ? 'Reconnected. Everything is live again.' : 'Connected right now.'),
        closeIn > 0 ? h('span', { class: 'muted sm' }, ` Closing in ${closeIn}s. `, h('button', { class: 'btn sm', type: 'button', onclick: () => { closeIn = 0; paint(); } }, 'Keep open')) : null);
      bar.hidden = true;
      retryBtn.hidden = pauseBtn.hidden = true;
    } else {
      statusEl.className = 'ch-status bad';
      fill(statusEl, 
        h('b', null, 'Disconnected for ', fmtDur(Date.now() - since)),
        h('span', { class: 'muted sm' }, lastOkAt ? ` · last update ${new Date(lastOkAt).toLocaleTimeString()}` : ' · not connected since this page opened'),
        last && !last.ok ? h('div', { class: 'muted sm' }, `Try ${last.n} at ${new Date(last.at).toLocaleTimeString()}: ${last.msg}.`) : null,
        h('div', { class: 'ch-next' }, probing ? [spinner(12, 'Trying'), ' Trying to reach ', hst ? 'the hosted copy' : 'the runner', '…'] : paused ? 'Automatic tries are paused.' : ['Trying again in ', h('b', null, `${next}s`), '…']));
      bar.hidden = paused;
      barFill.style.width = `${probing ? 100 : ((RETRY_EVERY - next) / RETRY_EVERY) * 100}%`;
      retryBtn.hidden = pauseBtn.hidden = false;
      retryBtn.disabled = probing;
      relabel(pauseBtn, paused ? 'Resume auto-retry' : 'Pause auto-retry');
    }
    diagEl.hidden = ok || !last || last.ok;
    if (!diagEl.hidden) {
      fill(diagEl, h('b', null, 'Most likely: '), (DIAGNOSIS[last.kind] || DIAGNOSIS.down)(hst),
        last.kind === 'auth' ? [' ', h('button', { class: 'btn sm primary', type: 'button', onclick: () => (hst ? location.reload() : (d.close(), showLogin())) }, 'Sign in')] : null);
    }
    triesEl.replaceChildren(...connTries.map((t) => h('li', { class: t.ok ? 's-delivered' : 's-blocked' }, h('span', { class: 'mono' }, new Date(t.at).toLocaleTimeString()), ' ', ico(t.ok ? 'check' : 'close', '', 14), ' ', t.msg, t.ok ? '' : h('span', { class: 'muted' }, ` (${t.ms} ms)`))));
    triesEl.parentElement.hidden = !connTries.length;
  };

  const tryNow = async () => {
    if (probing) return;
    probing = true;
    paint();
    const t = await retryConnection();
    probing = false;
    next = RETRY_EVERY;
    if (!t.ok) paint();
    else tick1();
  };

  // Once a second: count down, try when it reaches 0, and close a few seconds after the connection is back
  // (whether this dialog's try or the page's own live stream brought it back).
  const tick1 = (count = false) => {
    if (live && !prevLive) (back = true), (closeIn = 4);
    prevLive = live;
    if (live) {
      if (count && closeIn > 0 && --closeIn === 0) return d.close();
    } else if (count && !paused && !probing && --next <= 0) return tryNow();
    paint();
  };
  const timer = setInterval(() => tick1(true), 1000);
  d._stop = () => { clearInterval(timer); d._stop = null; };
  d.addEventListener('close', () => d._stop?.(), { once: true });
  d.onkeydown = (e) => {
    if (e.target.matches('input,textarea,select') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'r' || e.key === 'R') { e.preventDefault(); tryNow(); }
    e.stopPropagation();
  };

  const li = (title, ...text) => h('li', null, h('b', null, title), ' ', ...text);
  const where = l?.name ? h('b', null, l.name) : 'your computer';
  d.replaceChildren(h('div', { class: 'ch' },
    h('div', { class: 'ch-h' }, h('b', { style: 'font-size:16px' }, hst ? 'Connection to the hosted copy' : 'Connection to the runner'), h('span', { class: 'grow' }), h('button', { class: 'btn sm icon', type: 'button', onclick: () => d.close(), 'aria-label': 'Close' }, ico('close'))),
    h('div', { class: 'ch-card' }, statusEl, bar, h('div', { class: 'ch-acts' }, retryBtn, pauseBtn, h('button', { class: 'btn', type: 'button', title: 'Reload the whole page (F5)', onclick: () => location.reload() }, 'Reload page'))),
    diagEl,
    h('div', null, h('h3', { class: 'ch-t' }, hst ? ['Start autobots on ', where, ' again'] : 'Start autobots again'),
      hst ? h('div', { class: 'muted sm', style: 'margin-bottom:6px' }, 'This copy only updates while autobots runs and publishes from that computer.') : null,
      cmdBox,
      l?.dir ? h('div', { class: 'muted sm', style: 'margin-top:4px' }, 'Autobots runs from ', h('span', { class: 'mono' }, l.dir), l.name ? [' on ', h('b', null, l.name)] : null, '.') : null),
    hst ? null : h('div', { class: 'sm' }, h('h3', { class: 'ch-t' }, 'Check the address'),
      h('div', { class: 'ch-cmd' }, h('code', { class: 'mono' }, location.origin + location.pathname), copyBtn(() => location.origin + location.pathname)),
      h('div', { class: 'muted sm' }, 'When autobots starts it prints its address. If that shows another port, open that address instead.')),
    h('details', { class: 'ch-log' }, h('summary', null, 'Recent tries'), triesEl),
    h('details', { class: 'ch-more' }, h('summary', null, 'Other causes and fixes'),
      h('ol', { style: 'margin:8px 0 0;padding-left:20px;display:grid;gap:6px' },
        li('The computer slept or hibernated.', 'The connection comes back a few seconds after it wakes. No action needed.'),
        li('Autobots just restarted.', 'After an update it is back within about 10 seconds; the countdown above will catch it.'),
        li('Another device, VPN or firewall.', 'From a phone or another PC, both must be on the same network, and a VPN, proxy or antivirus can block the port. Turn the VPN off or allow the port.'),
        li('Sign-in expired.', 'If a token is required, reload the page to sign in again.'),
        li('Still stuck?', 'Read the last lines in the autobots terminal window. The error there names the cause.')))));
  paintCmd();
  d.showModal();
  paint();
  retryBtn.focus();
}
