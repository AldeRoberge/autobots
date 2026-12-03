// @ts-check
// Providers tab: AI subscription accounts and spend caps.
import { api } from '../lib/api.js';
import { copyBtn } from '../lib/clipboard.js';
import { askDialog, toast } from '../lib/dialog.js';
import { $, h, ico, relabel } from '../lib/dom.js';
import { cap, when } from '../lib/format.js';
import { S } from '../state.js';

// ───────── AI accounts and spend caps ─────────
export const ACCOUNT_ICONS = { claude: '✳️', codex: '🌀', openai: '🌀', cursor: '🖱️', antigravity: '🪐' };
const SOURCE_NOTE = {
  cli: 'Read from the token the CLI saved on this computer (never refreshed by autobots).',
  api: 'Added from this page (Add account). Its sign-in is kept in data/tokens.json and can be removed here.',
  scraped: 'Read from cursor.com with the cookie in CURSOR_COOKIE.',
  local: 'Read from the Antigravity app while it is open on this computer.',
  manual: 'Entered by hand in data/manual.json.',
};
// One usage window ("5-hour", "7-day"…) as a bar of what is used: green, amber from 75%, red from 90%.
function windowBar(w) {
  const used = w.usedPercent;
  const fresh = w.resetsAt && w.resetsAt <= Date.now();
  const cls = used == null ? '' : used >= 90 ? 'low' : used >= 75 ? 'mid' : '';
  return h('div', { class: 'spend', style: 'padding-left:0' },
    h('span', { class: 'muted sm', style: 'min-width:86px' }, w.label),
    h('div', { class: `bar${used == null ? ' unk' : ''}` }, h('i', { class: cls, style: `width:${used ?? 0}%` })),
    h('span', { class: 'muted sm spend-t' }, used == null ? 'not reported' : `${Math.round(used)}% used`, w.resetsAt ? [' · ', fresh ? 'reset since' : ['resets ', when(w.resetsAt, 'in')]] : null));
}
function accountCard(a) {
  const st = a.status === 'ok' ? (a.stale ? 'unchecked' : 'ok') : a.status === 'auth-required' ? 'no-key' : 'error';
  return h('div', { class: 'box', style: 'padding:10px 12px' },
    h('div', { class: 'row', style: 'border:0;padding:0 0 6px;gap:8px' },
      h('span', { class: `dot ${st}`, style: 'margin:0' }),
      h('span', { 'aria-hidden': 'true' }, ACCOUNT_ICONS[a.provider] || '🔑'),
      h('b', { class: 'grow' }, a.label),
      a.plan ? h('span', { class: 'label' }, a.plan) : null,
      h('span', { class: 'label', title: SOURCE_NOTE[a.source] || '' }, a.source),
      !S.hosted && a.source === 'api' && /^(claude|codex|cursor):\d+$/.test(a.id)
        ? h('button', { class: 'btn sm icon', type: 'button', title: `Remove ${a.label} from this list`, 'aria-label': `Remove ${a.label}`, onclick: () => removeAccount(a) }, ico('close')) : null),
    a.error ? h('div', { class: 'meta s-failed' }, a.error) : null,
    a.stale ? h('div', { class: 'meta' }, 'Out of date: a window has reset since this was entered.') : null,
    a.windows.length ? a.windows.map(windowBar) : h('div', { class: 'meta' }, 'No usage numbers yet.'),
    h('div', { class: 'meta' }, a.fetchedAt ? ['Updated ', when(a.fetchedAt)] : 'Not read yet', a.spendUsd != null ? ` · $${a.spendUsd.toFixed(2)} spent this month` : ''));
}
export function accountsSection() {
  const accts = S.accounts || [];
  const wrap = h('div', null,
    h('h2', null, 'AI accounts', h('span', { class: 'muted sm' }, 'subscription usage; an engine pauses when its account is at 100%'),
      S.hosted ? null : h('span', { style: 'margin-left:auto;display:flex;gap:6px' },
        h('button', { class: 'btn sm', type: 'button', onclick: () => addAccount() }, 'Add account'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => api('/api/accounts/refresh', {}).then(() => toast('Usage refreshed')).catch((e) => toast(e.message, true)) }, 'Refresh'))));
  wrap.append(accts.length
    ? h('div', { class: 'grid2' }, accts.map(accountCard))
    : h('div', { class: 'box meta', style: 'padding:12px;display:block' },
      'No accounts found. Autobots reads the token the claude and codex CLIs save after you sign in to them. Use ', h('b', null, 'Add account'), ' to watch more: Claude, ChatGPT or Cursor logins. Antigravity is read from its app while it is open. Anything else without a usage API goes in ', h('code', null, 'data/manual.json'), '.'));
  wrap.append(spendSection());
  return wrap;
}
async function removeAccount(a) {
  if (!(await askDialog({ title: `Stop tracking ${a.label}?`, icon: 'trash', tone: 'danger', confirmLabel: 'Remove', message: 'Its saved sign-in is deleted from data/tokens.json. You can add it again later.', note: 'This does not sign you out anywhere else.' }))) return;
  try {
    await api('/api/accounts/remove', { id: a.id });
    toast(`${a.label} removed`);
  } catch (e) {
    toast(e.message, true);
  }
}
// One dialog for every provider: Claude and ChatGPT sign in through the browser, Cursor takes the cookie of a signed-in session.
const ADD_KINDS = {
  claude: { name: 'Claude', note: 'Your Claude subscription (Pro, Max, Team). Sign in as the account you want to add.' },
  codex: { name: 'ChatGPT (Codex)', note: 'Your ChatGPT subscription (Plus, Pro, Team), the one Codex uses.' },
  cursor: { name: 'Cursor', note: 'Cursor has no sign-in button for this: paste the Cookie header of a signed-in cursor.com request.' },
  antigravity: { name: 'Antigravity', note: 'Antigravity has no public usage API. While the Antigravity app is open on this computer, autobots reads the quota of the account signed in to it, every 5 minutes. Nothing to paste.' },
};
export function addAccount(kind = 'claude') {
  let d = $('#acctdlg');
  if (!d) document.body.append((d = h('dialog', { id: 'acctdlg', 'aria-label': 'Add an AI account' })));
  const draw = (k, waiting) => {
    const info = ADD_KINDS[k];
    const err = h('div', { class: 'meta s-failed', role: 'alert' });
    const busy = (b, on, text) => { b.disabled = on; relabel(b, text); };
    const kinds = h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' }, Object.entries(ADD_KINDS).map(([id, x]) =>
      h('button', { type: 'button', class: `btn sm${id === k ? ' primary' : ''}`, 'aria-pressed': String(id === k), onclick: () => draw(id) }, x.name)));
    const close = h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, waiting ? 'Close' : 'Cancel');
    let body;
    if (waiting) {
      const url = waiting;
      body = [
        h('div', { class: 'meta' }, 'The sign-in page was opened in your browser. Finish signing in there and this account appears here within a few seconds. You can close this box.'),
        h('div', { class: 'meta' }, 'Wrong account, or it signed straight into the one you already have? Copy the link and open it in a private window, or a browser profile where the account you want is signed in.'),
        h('div', { style: 'display:flex;gap:8px' }, h('input', { readonly: true, value: url, style: 'flex:1;min-width:0', 'aria-label': 'Sign-in link', onfocus: (e) => e.target.select() }), copyBtn(() => url)),
        h('div', { style: 'display:flex;justify-content:flex-end' }, close),
      ];
    } else if (k === 'antigravity') {
      const go = h('button', { class: 'btn primary', type: 'submit' }, 'Check now');
      body = [
        h('div', { class: 'meta' }, 'Open Antigravity on this computer and sign in to the account you want. To follow another Antigravity account, sign in to it in the app: autobots keeps the last numbers it read.'),
        err,
        h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' }, close, go),
      ];
      d.onsubmit = async (e) => {
        e.preventDefault();
        err.textContent = '';
        busy(go, true, 'Checking…');
        try {
          const r = await api('/api/accounts/refresh', {});
          const found = (r.accounts || []).find((a) => a.provider === 'antigravity' && a.source === 'local');
          if (!found) throw new Error('Antigravity was not found running on this computer. Open it, sign in, then press Check now again.');
          if (found.status !== 'ok') throw new Error(found.error || 'Antigravity answered with an error.');
          toast(`Found ${found.label}`);
          d.close();
        } catch (x) {
          err.textContent = x.message;
          busy(go, false, 'Check now');
        }
      };
    } else if (k === 'cursor') {
      const cookie = h('textarea', { 'data-nodraft': '', rows: '4', placeholder: 'WorkosCursorSessionToken=…; …', style: 'font-family:monospace;font-size:12px' });
      const go = h('button', { class: 'btn primary', type: 'submit' }, 'Add Cursor account');
      body = [
        h('div', { class: 'meta' }, 'In a browser signed in to the Cursor account: open cursor.com/dashboard, press F12, Network, reload, click a request to cursor.com, and copy the "Cookie" request header. Autobots checks it before saving, and stores it only in data/tokens.json on this computer.'),
        h('label', null, 'Cookie header', cookie), err,
        h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' }, close, go),
      ];
      d.onsubmit = async (e) => {
        e.preventDefault();
        err.textContent = '';
        busy(go, true, 'Checking…');
        try {
          const r = await api('/api/accounts/cursor', { cookie: cookie.value });
          toast(`Added ${r.label}`);
          d.close();
        } catch (x) {
          err.textContent = x.message;
          busy(go, false, 'Add Cursor account');
        }
      };
    } else {
      const go = h('button', { class: 'btn primary', type: 'submit' }, 'Sign in…');
      body = [
        h('div', { class: 'meta' }, `A browser page opens on this computer. Sign in there; ${info.name} then shares only its usage numbers, and autobots keeps a refresh token in data/tokens.json. Add one account at a time.`),
        err,
        h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' }, close, go),
      ];
      d.onsubmit = async (e) => {
        e.preventDefault();
        err.textContent = '';
        busy(go, true, 'Opening…');
        try {
          const r = await api('/api/accounts/signin', { provider: k });
          draw(k, r.url);
        } catch (x) {
          err.textContent = x.message;
          busy(go, false, 'Sign in…');
        }
      };
    }
    d.replaceChildren(h('form', { method: 'dialog' },
      h('b', { style: 'font-size:16px' }, 'Add an AI account'),
      waiting ? null : [kinds, h('div', { class: 'meta' }, info.note)],
      body));
  };
  draw(kind);
  if (!d.open) d.showModal();
}
function spendSection() {
  const sp = S.spend;
  if (!sp) return null;
  const month = new Date(sp.periodStart).toLocaleDateString([], { month: 'long', timeZone: 'UTC' });
  const box = h('div', { class: 'box', style: 'padding:10px 12px;margin-top:8px' },
    h('div', { class: 'row', style: 'border:0;padding:0 0 6px' }, h('b', { class: 'grow' }, `Monthly spend caps · ${month}`),
      S.hosted ? null : h('button', { class: 'btn sm', onclick: editCaps }, sp.budgets.length ? 'Edit caps' : 'Set a cap')),
    sp.budgets.length
      ? sp.budgets.map((b) => h('div', { class: 'spend', style: 'padding-left:0', title: b.note || '' },
        h('span', { class: 'muted sm', style: 'min-width:86px' }, b.key === 'total' ? 'All' : cap(b.key)),
        h('div', { class: `bar${b.percent == null ? ' unk' : ''}` }, h('i', { class: b.state === 'over' ? 'low' : b.state === 'warn' ? 'mid' : '', style: `width:${Math.min(100, b.percent ?? 0)}%` })),
        h('span', { class: `sm spend-t ${b.state === 'over' ? 's-failed' : 'muted'}` },
          b.spentUsd == null ? `cap $${b.limitUsd} · spend unknown` : `$${b.spentUsd.toFixed(2)} of $${b.limitUsd}`, b.state === 'over' ? ' · reached: engines paused until next month' : b.state === 'warn' ? ' · close to the cap' : '', b.note ? ` · ${b.note}` : '')))
      : h('div', { class: 'meta' }, 'No cap set. A cap pauses the Claude, Codex or Antigravity engine once that month\'s spend reaches it. Spend comes from spendUsd in data/manual.json.'));
  return box;
}
function editCaps() {
  let d = $('#capsdlg');
  if (!d) document.body.append((d = h('dialog', { id: 'capsdlg', 'aria-label': 'Monthly spend caps' })));
  const cur = S.spend.limits;
  const keys = [...new Set(['total', 'claude', 'codex', 'antigravity', ...Object.keys(cur.monthlyUsd)])];
  const inputs = keys.map((k) => [k, h('input', { type: 'number', min: '0', step: '1', value: cur.monthlyUsd[k] ?? '', placeholder: 'no cap', style: 'width:110px' })]);
  const warn = h('input', { type: 'number', min: '1', max: '100', value: cur.warnPercent, style: 'width:110px' });
  const save = async (e) => {
    e.preventDefault();
    const monthlyUsd = {};
    for (const [k, i] of inputs) if (i.value !== '') monthlyUsd[k] = Number(i.value);
    try {
      await api('/api/limits', { monthlyUsd, warnPercent: Number(warn.value) });
      d.close();
      toast('Spend caps saved');
    } catch (x) {
      toast(x.message, true);
    }
  };
  d.replaceChildren(h('form', { onsubmit: save },
    h('b', { style: 'font-size:16px' }, 'Monthly spend caps (USD)'),
    h('div', { class: 'meta' }, 'Leave a box empty for no cap. When a cap is reached, the engines that use it pause until the month ends.'),
    inputs.map(([k, i]) => h('label', null, k === 'total' ? 'All providers together' : cap(k), i)),
    h('label', null, 'Warn at (% of a cap)', warn),
    h('div', { style: 'display:flex;gap:8px;justify-content:flex-end' }, h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Save'))));
  d.showModal();
}
