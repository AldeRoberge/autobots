// @ts-check
// The Subscriptions tab: every Claude, Codex, Cursor and Antigravity subscription, how much is left, how fast it goes and when
// it runs out, and the usage emails.
// Built from S.subscriptions (src/subscriptions.ts). Rates and run-out times are projections and are labelled as such;
// an account you listed that is not signed in is shown as a gap, never as 0%.
import { api } from '../lib/api.js';
import { toast } from '../lib/dialog.js';
import { $, h, ico, relabel, sv } from '../lib/dom.js';
import { when } from '../lib/format.js';
import { S } from '../state.js';
import { ACCOUNT_ICONS, addAccount } from './accounts.js';

const HOUR = 3600e3;
const LEVELS = {
  'no-data': { label: 'No data yet', cls: 'nodata', icon: 'inbox' },
  ok: { label: 'On track', cls: 'ok', icon: 'done' },
  watch: { label: 'Watch one account', cls: 'watch', icon: 'attention' },
  'slow-down': { label: 'Slow down', cls: 'slow', icon: 'attention' },
  out: { label: 'Used up', cls: 'out', icon: 'blocked' },
};
const SOURCE = { cli: 'CLI', api: 'signed in here', scraped: 'from CURSOR_COOKIE', local: 'read from the app', manual: 'entered by hand' };
const PROVIDERS = ['claude', 'codex', 'cursor', 'antigravity'];
const NAME = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', antigravity: 'Antigravity' };
/** A view from an older runner has no provider on its rows: those were all Claude. */
const prov = (s) => s.provider || 'claude';
const periodOf = (s) => s.period || 'week';
/** Whole phrases per period, so each reads naturally once translated. */
const LEFT = { week: 'left this week', month: 'left this month', day: 'left today', session: 'left in this 5-hour window', cycle: 'left this cycle' };
const AVERAGE = { week: 'week average, est.', month: 'month average, est.', day: 'day average, est.', session: 'window average, est.', cycle: 'cycle average, est.' };

// ───────── formatting ─────────
/** "3:12 PM" today, "Thu 3:12 PM" this week, "Dec 9, 3:12 PM" further out. */
function at(t) {
  const d = new Date(t), now = new Date();
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return time;
  if (Math.abs(t - Date.now()) < 6 * 24 * HOUR) return `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}
const capital = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const pct = (n) => (n == null ? '–' : `${Math.round(n)}%`);
const perDay = (r) => (r == null ? '–' : `${(r * 24).toFixed(r * 24 >= 10 ? 0 : 1)}%`);
/** Status class for a share used: the same steps as the Providers tab bars (amber from 75%, red from 90% or when it runs out early). */
const tone = (w) => (!w ? '' : w.usedPercent >= 90 || w.outBeforeReset ? 'bad' : w.usedPercent >= 75 ? 'mid' : 'good');

// ───────── the hero: all subscriptions together ─────────
function ring(f) {
  const R = 52, C = 2 * Math.PI * R;
  const left = f.leftPercent ?? 0;
  const lv = LEVELS[f.level] || LEVELS['no-data'];
  const paceLeft = f.pacePercent == null ? null : 100 - f.pacePercent;
  // The arc is what is left, clockwise from the top. The tick is where an even pace would leave you now.
  const tick = paceLeft == null ? null : (() => {
    const a = (paceLeft / 100) * 2 * Math.PI - Math.PI / 2;
    return sv('line', { x1: 60 + (R - 9) * Math.cos(a), y1: 60 + (R - 9) * Math.sin(a), x2: 60 + (R + 9) * Math.cos(a), y2: 60 + (R + 9) * Math.sin(a), class: 'sub-ring-tick' });
  })();
  return h('div', { class: 'sub-ring', role: 'img', 'aria-label': f.leftPercent == null ? 'No usage reported yet' : `${pct(left)} left across all subscriptions${paceLeft == null ? '' : `; an even pace would leave ${pct(paceLeft)}`}` },
    sv('svg', { viewBox: '0 0 120 120', 'aria-hidden': 'true' },
      sv('circle', { cx: 60, cy: 60, r: R, class: 'sub-ring-track' }),
      f.leftPercent == null ? null : sv('circle', { cx: 60, cy: 60, r: R, class: `sub-ring-arc ${lv.cls}`, 'stroke-dasharray': `${(left / 100) * C} ${C}`, transform: 'rotate(-90 60 60)' }),
      tick),
    h('div', { class: 'sub-ring-c' }, h('b', null, f.leftPercent == null ? '–' : pct(left)), h('span', null, 'left')));
}
function stat(label, value, sub, cls = '', title = '') {
  return h('div', { class: 'sub-stat', title: title || null }, h('span', { class: 'sub-stat-l' }, label), h('b', { class: cls }, value), sub ? h('span', { class: 'sub-stat-s' }, sub) : null);
}
/** One chip per provider when there is more than one: what is left of it, coloured by its own level. */
function providerChips(v) {
  const ps = v.providers || [];
  if (ps.length < 2) return null;
  return h('div', { class: 'sub-provs', role: 'list', 'aria-label': 'By provider' }, ps.map((p) => {
    const lv = LEVELS[p.level] || LEVELS['no-data'];
    return h('a', { class: `sub-prov ${lv.cls}`, role: 'listitem', href: `#usage`, title: p.headline, onclick: (e) => { e.preventDefault(); document.getElementById(`sub-${p.provider}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } },
      h('span', { 'aria-hidden': 'true' }, ACCOUNT_ICONS[p.provider] || ''),
      h('b', null, p.name),
      h('span', null, p.leftPercent == null ? 'no data' : `${pct(p.leftPercent)} left`),
      h('span', { class: 'muted' }, `${p.counted}/${Math.max(p.total, p.expected)}`));
  }));
}
function hero(v) {
  const f = v.fleet;
  const lv = LEVELS[f.level] || LEVELS['no-data'];
  const n = f.counted;
  return h('section', { class: `box sub-hero lv-${lv.cls}` },
    ring(f),
    h('div', { class: 'sub-hero-b' },
      h('div', { class: 'sub-hero-top' },
        h('span', { class: `sub-level ${lv.cls}` }, ico(lv.icon, '', 14), lv.label),
        h('span', { class: 'muted sm' }, n ? (Math.max(n, f.expected || n) === 1 ? '1 subscription counted · this cycle' : `${n} of ${Math.max(n, f.expected || n)} subscriptions counted · this cycle`) : 'this cycle')),
      h('p', { class: 'sub-headline' }, f.headline),
      providerChips(v),
      h('div', { class: 'sub-stats' },
        stat('Used', pct(f.usedPercent), f.pacePercent == null ? null : `even pace: ${pct(f.pacePercent)}`, f.pacePercent != null && f.usedPercent - f.pacePercent >= 10 ? 's-failed' : '', 'Average use of every subscription that reports a number, each over its own cycle (the week, or Cursor\'s month)'),
        stat('Using', f.ratePerHour == null ? '–' : `${perDay(f.ratePerHour)}/day`, 'of the total, est.', '', 'Combined rate: how much of all subscriptions together goes per day, at the current pace (an estimate)'),
        stat('First runs out', f.firstOutAt ? at(f.firstOutAt) : 'not soon', f.firstOutAt && f.firstOutEmail ? f.firstOutEmail : 'at this pace', f.firstOutAt ? 's-failed' : 's-ok', 'Projection: each subscription at its own rate, refilling at its reset'),
        stat('All run out', f.allOutAt ? at(f.allOutAt) : 'not soon', f.allOutAt ? 'unless you slow down' : 'resets come first', f.allOutAt ? 's-failed' : 's-ok', 'Projection: the first moment every subscription is empty at the same time'),
        stat('Next reset', f.nextResetAt ? when(f.nextResetAt, 'in') : '–', f.nextResetAt ? at(f.nextResetAt) : null))));
}

// ───────── what is missing ─────────
function gaps(v) {
  const list = v.gaps.filter((g) => g.kind !== 'little-history');
  const info = v.gaps.find((g) => g.kind === 'little-history');
  if (!list.length && !info) return null;
  const fix = (g) => {
    if (S.hosted) return null;
    if (g.kind === 'not-linked' || g.kind === 'needs-signin') return h('button', { class: 'btn sm', type: 'button', onclick: () => signInFor(g.provider || 'claude', g.email) }, g.kind === 'needs-signin' ? 'Sign in again' : g.provider === 'antigravity' ? 'How to connect' : g.provider === 'cursor' ? 'Add' : 'Sign in');
    if (g.kind === 'no-expected') return h('button', { class: 'btn sm', type: 'button', onclick: editList }, 'Edit list');
    if (g.kind === 'no-email-to' || g.kind === 'no-smtp') return h('button', { class: 'btn sm', type: 'button', onclick: editEmail }, 'Set up email');
    return null;
  };
  // The two email gaps read as one line with one button.
  const mail = list.filter((g) => g.kind === 'no-email-to' || g.kind === 'no-smtp');
  const rows = list.filter((g) => !mail.includes(g));
  if (mail.length) rows.push({ kind: 'no-smtp', text: mail.length === 2 ? 'Usage emails are not set up: no address to send to and no mail server.' : mail[0].text });
  return h('section', { class: 'box sub-gaps', 'aria-label': 'What is missing' },
    h('div', { class: 'box-h' }, ico('info', '', 14), rows.length ? (rows.length === 1 ? '1 thing to finish' : `${rows.length} things to finish`) : 'Good to know'),
    rows.map((g) => h('div', { class: 'sub-gap' }, h('span', { class: `dot ${g.kind === 'error' ? 'error' : 'unchecked'}`, style: 'margin:0' }), h('span', { class: 'grow' }, g.text), fix(g))),
    info ? h('div', { class: 'sub-gap muted' }, h('span', { class: 'dot', style: 'margin:0' }), h('span', { class: 'grow' }, info.text)) : null);
}

// ───────── one subscription ─────────
/** This week's line: readings so far, then a dashed projection to the reset; the faint diagonal is an even pace. */
function weekChart(s) {
  const w = s.weekly;
  if (!w || w.startsAt == null || w.resetsAt == null) return null;
  const W = 300, H = 84, x0 = w.startsAt, x1 = w.resetsAt;
  const X = (t) => ((Math.min(x1, Math.max(x0, t)) - x0) / (x1 - x0)) * W;
  const Y = (p) => H - (Math.min(100, Math.max(0, p)) / 100) * H;
  const now = S.subscriptions.now;
  const pts = s.series.length ? s.series : [[now, w.usedPercent]];
  const line = pts.map(([t, p], i) => `${i ? 'L' : 'M'}${X(t).toFixed(1)},${Y(p).toFixed(1)}`).join('');
  const last = pts[pts.length - 1];
  const area = `${line}L${X(last[0]).toFixed(1)},${H}L${X(pts[0][0]).toFixed(1)},${H}Z`;
  let proj = '';
  if (w.ratePerHour != null && w.usedPercent < 100) {
    const end = w.runsOutAt && w.runsOutAt < x1 ? w.runsOutAt : x1;
    const endP = w.usedPercent + w.ratePerHour * ((end - last[0]) / HOUR);
    proj = `M${X(last[0]).toFixed(1)},${Y(last[1]).toFixed(1)}L${X(end).toFixed(1)},${Y(endP).toFixed(1)}`;
    if (end < x1) proj += `L${W},${Y(100)}`;
  }
  const cls = tone(w);
  const tip = h('div', { class: 'pov-tip sub-tip', role: 'tooltip', hidden: true });
  const rule = h('i', { class: 'sub-rule', hidden: true });
  const dot = h('i', { class: `sub-dot ${cls}`, hidden: true });
  const wrap = h('div', { class: 'sub-chart' },
    sv('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' },
      sv('line', { x1: 0, x2: W, y1: Y(50), y2: Y(50), class: 'ch-grid' }),
      sv('line', { x1: 0, x2: W, y1: Y(100) + 0.5, y2: Y(100) + 0.5, class: 'ch-grid' }),
      sv('line', { x1: 0, y1: H, x2: W, y2: 0, class: 'sub-pace' }),
      sv('line', { x1: X(now), x2: X(now), y1: 0, y2: H, class: 'sub-now' }),
      sv('path', { d: area, class: `sub-area ${cls}` }),
      proj ? sv('path', { d: proj, class: `sub-proj ${cls}` }) : null,
      sv('path', { d: line, class: `sub-line ${cls}` })),
    rule, dot,
    h('div', { class: 'sub-axis' }, h('span', null, at(x0).replace(/,.*/, '')), h('span', null, 'now'), h('span', null, `resets ${at(x1).replace(/,.*/, '')}`)));
  const nowLab = wrap.querySelector('.sub-axis span:nth-child(2)');
  nowLab.style.left = `${(X(now) / W) * 100}%`;
  // Near either end the "now" label would sit on the dates: the vertical line says it already.
  if (X(now) / W < 0.3 || X(now) / W > 0.6) nowLab.hidden = true;
  // Hover or touch: the reading at that moment, or the projection past now.
  const show = (e) => {
    const r = wrap.querySelector('svg').getBoundingClientRect();
    const fx = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const t = x0 + fx * (x1 - x0);
    let p, head, kind, tx = t;
    if (t <= last[0]) {
      const near = pts.reduce((a, b) => (Math.abs(b[0] - t) < Math.abs(a[0] - t) ? b : a));
      [p, head, kind, tx] = [near[1], at(near[0]), 'used', near[0]];
    } else if (w.ratePerHour != null) {
      p = Math.min(100, w.usedPercent + w.ratePerHour * ((t - last[0]) / HOUR));
      [head, kind] = [at(t), 'projected'];
    } else return hide();
    const px = X(tx) / W;
    rule.style.left = dot.style.left = `${px * 100}%`;
    dot.style.top = `${(Y(p) / H) * 100}%`;
    rule.hidden = dot.hidden = false;
    const even = Math.min(100, Math.max(0, ((tx - x0) / (x1 - x0)) * 100));
    tip.replaceChildren(h('div', null, h('div', { class: 'pt-h' }, head),
      h('div', { class: 'pt-r' }, h('span', { class: 'nm' }, kind === 'used' ? 'Used' : 'Projected (est.)'), h('b', null, pct(p))),
      h('div', { class: 'pt-r' }, h('span', { class: 'nm' }, 'Even pace'), h('b', null, pct(even)))));
    if (!tip.isConnected) document.body.append(tip);
    tip.hidden = false;
    const tr = tip.getBoundingClientRect();
    let x = e.clientX + 14, y = e.clientY + 14;
    if (x + tr.width > innerWidth - 8) x = e.clientX - tr.width - 14;
    if (y + tr.height > innerHeight - 8) y = e.clientY - tr.height - 14;
    tip.style.transform = `translate(${Math.max(8, x)}px, ${Math.max(8, y)}px)`;
  };
  const hide = () => { tip.hidden = true; rule.hidden = dot.hidden = true; };
  wrap.addEventListener('pointermove', show);
  wrap.addEventListener('pointerdown', show);
  wrap.addEventListener('pointerleave', hide);
  return wrap;
}
function bar(w, label) {
  const fresh = w.fresh;
  return h('div', { class: 'sub-win' },
    h('span', { class: 'sub-win-l' }, label),
    h('div', { class: 'bar sub-bar' }, h('i', { class: tone(w), style: `width:${Math.min(100, w.usedPercent)}%` }), w.pacePercent != null && label !== '5-hour' ? h('b', { class: 'sub-pace-mark', style: `left:${w.pacePercent}%`, title: `Even pace: ${pct(w.pacePercent)}` }) : null),
    h('span', { class: 'sub-win-t' }, fresh ? 'reset, fresh' : `${pct(w.usedPercent)} used`, w.resetsAt ? [' · ', when(w.resetsAt, 'in')] : null));
}
function card(s) {
  const w = s.weekly;
  const p = prov(s);
  const per = periodOf(s);
  const lead = s.state === 'not-linked' ? 'unknown' : !w ? 'no number' : null;
  const head = h('div', { class: 'sub-card-h' },
    h('span', { class: `sub-av p-${p}`, 'aria-hidden': 'true', title: NAME[p] }, ACCOUNT_ICONS[p] || (s.email[0] || '?').toUpperCase()),
    h('div', { class: 'sub-who' }, h('b', { title: s.email }, s.email),
      h('span', { class: 'muted sm' }, s.plan ? `${NAME[p]} ${s.plan}` : NAME[p], s.source && SOURCE[s.source] ? [' · ', SOURCE[s.source]] : null, s.expected ? null : ' · not in your list')),
    s.state === 'live' ? h('span', { class: 'dot ok', title: s.fetchedAt ? `Read ${new Date(s.fetchedAt).toLocaleTimeString()}` : '' }) : h('span', { class: `dot ${s.state === 'error' ? 'error' : s.state === 'needs-signin' ? 'unchecked' : 'no-key'}` }));

  if (s.state === 'not-linked') {
    return h('article', { class: 'box sub-card missing' }, head,
      h('div', { class: 'sub-missing' },
        h('div', { class: 'sub-big muted' }, h('b', null, '?'), h('span', null, p === 'antigravity' ? 'not seen yet' : 'not connected')),
        h('p', { class: 'muted sm' }, p === 'antigravity'
          ? 'Antigravity has no public usage API. Autobots reads the quota from the Antigravity app while it is open on this computer and signed in as this account. Until then it is left out of the totals.'
          : 'Autobots has no sign-in for this account, so its usage is unknown and left out of the totals.'),
        S.hosted ? null : h('button', { class: 'btn sm primary', type: 'button', onclick: () => signInFor(p, s.email) }, p === 'antigravity' ? 'How to connect' : p === 'cursor' ? 'Add this account' : 'Sign in as this account')));
  }
  const left = w ? w.leftPercent : null;
  const out = w && w.usedPercent >= 100;
  const runs = !w ? stat('Runs out', '–', null)
    : out ? stat('Runs out', 'now', w.resetsAt ? `refills ${at(w.resetsAt)}` : null, 's-failed')
      : w.runsOutAt && w.outBeforeReset ? stat('Runs out', at(w.runsOutAt), 'before it resets', 's-failed', 'Projection at the current rate')
        : stat('Runs out', w.ratePerHour == null ? '–' : 'after reset', w.projectedAtReset != null ? `~${pct(w.projectedAtReset)} used by then` : null, w.ratePerHour == null ? '' : 's-ok', 'Projection at the current rate: it lasts until it resets');
  return h('article', { class: `box sub-card${out ? ' empty' : ''}` }, head,
    s.state !== 'live' ? h('div', { class: `sub-warn ${s.state === 'error' ? 'err' : ''}` }, ico(s.state === 'error' ? 'error' : 'login', '', 14),
      h('span', { class: 'grow' }, s.state === 'needs-signin' ? 'Signed out: these are the last numbers read.' : `Could not read: ${s.error || 'unknown error'}. Last numbers shown.`),
      s.state === 'needs-signin' && !S.hosted ? h('button', { class: 'btn sm', type: 'button', onclick: () => signInFor(p, s.email) }, 'Sign in again') : null) : null,
    h('div', { class: 'sub-big' }, h('b', { class: out ? 's-failed' : '' }, lead ? '–' : pct(left)), h('span', null, lead ? lead : LEFT[per] || LEFT.cycle),
      w && w.pacePercent != null ? h('span', { class: `sub-vs ${w.usedPercent - w.pacePercent >= 10 ? 's-failed' : w.usedPercent <= w.pacePercent ? 's-ok' : 'muted'}` },
        Math.abs(w.usedPercent - w.pacePercent) < 1 ? 'on an even pace' : w.usedPercent > w.pacePercent ? `${Math.round(w.usedPercent - w.pacePercent)} pts ahead of an even pace` : `${Math.round(w.pacePercent - w.usedPercent)} pts behind an even pace`) : null),
    w || s.session || s.opus ? h('div', { class: 'sub-wins' }, w ? bar(w, capital(per)) : null, s.session ? bar(s.session, '5-hour') : null, s.opus ? bar(s.opus, 'Opus week') : null) : null,
    weekChart(s),
    h('div', { class: 'sub-facts' },
      stat('Using', w?.ratePerHour == null ? '–' : `${perDay(w.ratePerHour)}/day`, w?.rateBasis === 'recent' ? 'last 24 h, est.' : w?.rateBasis === 'cycle' ? AVERAGE[per] || AVERAGE.cycle : 'not enough readings'),
      runs,
      stat('Resets', w?.resetsAt ? when(w.resetsAt, 'in') : '–', w?.resetsAt ? at(w.resetsAt) : null)));
}

// ───────── usage emails ─────────
function mailBox(v) {
  const e = v.email;
  const ready = e.enabled && e.to && e.smtp.configured;
  const state = !e.to || !e.smtp.configured ? ['Not set up', 'nodata'] : !e.enabled ? ['Off', 'nodata'] : ['On', 'ok'];
  const row = (k, val) => h('div', { class: 'sub-mail-r' }, h('span', { class: 'muted' }, k), h('span', null, val));
  const hour = new Date(2000, 0, 1, e.digestHour).toLocaleTimeString([], { hour: 'numeric' });
  return h('section', { class: 'box sub-mail' },
    h('div', { class: 'box-h' }, ico('send', '', 14), h('span', { class: 'grow' }, 'Usage emails'), h('span', { class: `sub-level ${state[1]}` }, state[0])),
    h('div', { class: 'sub-mail-b' },
      row('Send to', e.to || h('span', { class: 'muted' }, 'not set')),
      row('Warn at', e.thresholds.length ? h('span', { class: 'sub-chips' }, e.thresholds.map((t) => h('span', { class: `label${v.fleet.usedPercent != null && v.fleet.usedPercent >= t ? ' hit' : ''}` }, `${t}%`)), h('span', { class: 'muted sm' }, ' of all subscriptions')) : 'never'),
      row('Updates', e.digest === 'off' ? 'none' : `${e.digest === 'daily' ? 'Every day' : 'Mondays'} at ${hour}`),
      row('Per account', e.perAccount ? 'when one runs out, or will before it resets' : 'off'),
      row('Mail server', e.smtp.configured ? `${e.smtp.host}:${e.smtp.port} (${e.smtp.security === 'tls' ? 'TLS' : e.smtp.security === 'starttls' ? 'STARTTLS' : 'no TLS'})${e.smtp.source === 'env' ? ' · from AUTOBOTS_SMTP_URL' : ''}` : h('span', { class: 'muted' }, 'not set'))),
    v.mail.length ? h('div', { class: 'sub-mail-log' }, h('div', { class: 'muted sm' }, 'Recently sent'),
      [...v.mail].reverse().slice(0, 4).map((m) => h('div', { class: 'sub-mail-i', title: m.error || '' }, ico(m.ok ? 'done' : 'failed', m.ok ? 's-ok' : 's-failed', 14), h('span', { class: 'grow' }, m.subject, m.ok ? '' : ` · ${m.error}`), h('span', { class: 'muted sm' }, when(m.at))))) : null,
    S.hosted ? null : h('div', { class: 'sub-mail-a' },
      h('button', { class: 'btn sm', type: 'button', onclick: editEmail }, ico('edit', '', 13), ' Email settings'),
      h('button', { class: 'btn sm', type: 'button', disabled: !e.to || !e.smtp.configured || null, title: ready || (e.to && e.smtp.configured) ? 'Send the update email now' : 'Set an address and a mail server first', onclick: testEmail }, 'Send test email')));
}
async function testEmail(ev) {
  const b = ev.currentTarget;
  b.disabled = true;
  relabel(b, 'Sending…');
  try {
    await api('/api/subscriptions/test-email', {});
    toast(`Test email sent to ${S.subscriptions.email.to}`);
  } catch (e) {
    toast(e.message, true);
  } finally {
    b.disabled = false;
    relabel(b, 'Send test email');
  }
}

// ───────── dialogs ─────────
function dlg(id, label) {
  let d = $(`#${id}`);
  if (!d) document.body.append((d = h('dialog', { id, 'aria-label': label, class: 'sub-dlg' })));
  return d;
}
function signInFor(provider, email) {
  if (provider === 'antigravity' || provider === 'cursor') {
    addAccount(provider);
    return;
  }
  addAccount(provider === 'codex' ? provider : 'claude');
  if (email) toast(`Sign in as ${email} in the page that opens. Use a private window if another ${NAME[provider] || 'Claude'} account is already signed in.`);
}
function editList() {
  const v = S.subscriptions;
  const d = dlg('subslistdlg', 'Your AI subscriptions');
  const boxes = Object.fromEntries(PROVIDERS.map((p) => {
    const mine = v.subscriptions.filter((s) => prov(s) === p);
    const cur = [...mine.filter((s) => s.expected).map((s) => s.email), ...mine.filter((s) => !s.expected && s.email.includes('@')).map((s) => s.email)];
    return [p, h('textarea', { rows: '3', 'data-nodraft': '', placeholder: 'you@example.com', spellcheck: 'false', 'aria-label': `${NAME[p]} accounts` }, cur.join('\n'))];
  }));
  const err = h('div', { class: 'meta s-failed', role: 'alert' });
  d.replaceChildren(h('form', { onsubmit: async (e) => {
    e.preventDefault();
    err.textContent = '';
    const expected = PROVIDERS.flatMap((p) => boxes[p].value.split(/[\s,;]+/).filter(Boolean).map((email) => ({ provider: p, email })));
    try {
      await api('/api/subscriptions/expected', { expected });
      d.close();
      toast('Subscription list saved');
    } catch (x) { err.textContent = x.message; }
  } },
  h('b', { style: 'font-size:16px' }, 'Your AI subscriptions'),
  h('div', { class: 'meta' }, 'List every account you pay for, one email address per line, under its service.'),
  h('div', { class: 'meta' }, 'An account you list but have not connected shows as missing, so it never silently drops out of the totals. Connected accounts you leave out are still shown.'),
  PROVIDERS.map((p) => h('label', null, h('span', null, ACCOUNT_ICONS[p] ? `${ACCOUNT_ICONS[p]} ` : '', NAME[p],
    h('span', { class: 'muted sm' }, p === 'codex' ? ' · the ChatGPT account Codex uses' : p === 'antigravity' ? ' · the Google account signed in to the Antigravity app' : '')), boxes[p])),
  err,
  h('div', { class: 'sub-dlg-a' }, h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Save'))));
  d.showModal();
}
function editEmail() {
  const e = S.subscriptions.email;
  const d = dlg('subsmaildlg', 'Usage email settings');
  const f = {
    enabled: h('input', { type: 'checkbox', checked: e.enabled || null }),
    to: h('input', { type: 'email', value: e.to, placeholder: 'you@example.com', autocomplete: 'email' }),
    thresholds: h('input', { type: 'text', value: e.thresholds.join(', '), placeholder: '50, 75, 90', inputmode: 'numeric' }),
    digest: h('select', null, [['daily', 'Every day'], ['weekly', 'Every Monday'], ['off', 'No regular update']].map(([k, l]) => h('option', { value: k, selected: e.digest === k || null }, l))),
    hour: h('select', null, Array.from({ length: 24 }, (_, i) => h('option', { value: String(i), selected: e.digestHour === i || null }, new Date(2000, 0, 1, i).toLocaleTimeString([], { hour: 'numeric' })))),
    perAccount: h('input', { type: 'checkbox', checked: e.perAccount || null }),
    host: h('input', { type: 'text', value: e.smtp.source === 'env' ? '' : e.smtp.host, placeholder: 'smtp.gmail.com', spellcheck: 'false' }),
    port: h('input', { type: 'number', value: e.smtp.source === 'env' ? '' : (e.smtp.port ?? ''), placeholder: '465', min: '1', max: '65535' }),
    security: h('select', null, [['tls', 'TLS (port 465)'], ['starttls', 'STARTTLS (port 587)'], ['none', 'None (this computer only)']].map(([k, l]) => h('option', { value: k, selected: (e.smtp.security || 'tls') === k || null }, l))),
    user: h('input', { type: 'text', value: e.smtp.source === 'env' ? '' : e.smtp.user, placeholder: 'you@gmail.com', autocomplete: 'off', spellcheck: 'false' }),
    pass: h('input', { type: 'password', value: '', placeholder: e.smtp.hasPassword && e.smtp.source !== 'env' ? 'saved (leave empty to keep it)' : 'app password', autocomplete: 'new-password' }),
    from: h('input', { type: 'email', value: e.smtp.source === 'env' ? '' : e.smtp.from, placeholder: 'you@gmail.com' }),
  };
  const gmail = () => { f.host.value = 'smtp.gmail.com'; f.port.value = '465'; f.security.value = 'tls'; if (!f.user.value && f.to.value) f.user.value = f.to.value; if (!f.from.value) f.from.value = f.user.value; };
  const err = h('div', { class: 'meta s-failed', role: 'alert' });
  const lab = (text, el, hint) => h('label', null, text, el, hint ? h('span', { class: 'muted sm' }, hint) : null);
  const check = (el, text) => h('label', { class: 'sub-check' }, el, h('span', null, text));
  d.replaceChildren(h('form', { onsubmit: async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    const thresholds = f.thresholds.value.split(/[\s,;%]+/).filter(Boolean).map(Number);
    if (thresholds.some((n) => !Number.isFinite(n) || n <= 0 || n > 100)) { err.textContent = 'Warn at: percentages between 1 and 100, separated by commas.'; return; }
    try {
      await api('/api/subscriptions/email', { to: f.to.value.trim(), enabled: f.enabled.checked, thresholds, digest: f.digest.value, digestHour: Number(f.hour.value), perAccount: f.perAccount.checked });
      if (e.smtp.source !== 'env' && f.host.value.trim()) await api('/api/subscriptions/smtp', { host: f.host.value.trim(), port: Number(f.port.value) || undefined, security: f.security.value, user: f.user.value.trim(), pass: f.pass.value, from: f.from.value.trim() || f.user.value.trim() });
      d.close();
      toast('Email settings saved');
    } catch (x) { err.textContent = x.message; }
  } },
  h('b', { style: 'font-size:16px' }, 'Usage emails'),
  check(f.enabled, 'Send usage emails'),
  lab('Send to', f.to, 'One address. Usage emails never go anywhere else.'),
  lab('Warn when all subscriptions together pass (%)', f.thresholds, 'Each one is sent once, and again only after use drops back below it.'),
  h('div', { class: 'sub-dlg-2' }, lab('Regular update', f.digest), lab('At', f.hour)),
  check(f.perAccount, 'Also tell me when one account runs out, or is on pace to run out before it resets'),
  h('div', { class: 'sub-dlg-sep' }, h('b', null, 'Mail server'), e.smtp.source === 'env' ? null : h('button', { type: 'button', class: 'btn sm', onclick: gmail }, 'Use Gmail')),
  e.smtp.source === 'env'
    ? h('div', { class: 'meta' }, `Set by AUTOBOTS_SMTP_URL (${e.smtp.host}:${e.smtp.port}). Change it there.`)
    : [
      h('div', { class: 'meta' }, 'For Gmail: turn on 2-Step Verification, then create an app password at myaccount.google.com/apppasswords and paste it below. Your normal password will not work. The password stays in data/subscriptions.json on this computer.'),
      h('div', { class: 'sub-dlg-2' }, lab('Server', f.host), lab('Port', f.port)),
      lab('Security', f.security),
      h('div', { class: 'sub-dlg-2' }, lab('User name', f.user), lab('Password', f.pass)),
      lab('From', f.from),
    ],
  err,
  h('div', { class: 'sub-dlg-a' }, h('button', { type: 'button', class: 'btn', onclick: () => d.close() }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Save'))));
  d.showModal();
}

// ───────── the tab ─────────
/** One provider's cards under a heading with its own summary. Without any account of a provider, it is not shown. */
function providerGroup(v, p, subs, many) {
  const f = (v.providers || []).find((x) => x.provider === p);
  return h('section', { class: 'sub-group', id: `sub-${p}`, 'aria-label': `${NAME[p]} subscriptions` },
    many ? h('h3', { class: 'sub-group-h' }, h('span', { 'aria-hidden': 'true' }, ACCOUNT_ICONS[p] || ''), NAME[p],
      f ? h('span', { class: 'muted sm' }, f.headline) : null) : null,
    h('div', { class: 'sub-grid' }, subs.map(card)));
}
export function usageView() {
  const v = S.subscriptions;
  if (!v) return h('div', { class: 'box meta', style: 'padding:16px;display:block' }, 'This runner is too old to report subscriptions. Update autobots on that computer.');
  const subs = [...v.subscriptions].sort((a, b) => Number(a.state === 'not-linked') - Number(b.state === 'not-linked') || (b.weekly?.usedPercent ?? -1) - (a.weekly?.usedPercent ?? -1));
  const groups = PROVIDERS.map((p) => [p, subs.filter((s) => prov(s) === p)]).filter(([, l]) => l.length);
  return h('div', { class: 'sub-view' },
    h('h2', null, 'Subscriptions',
      S.hosted ? null : h('span', { class: 'sub-h-a' },
        h('button', { class: 'btn sm', type: 'button', onclick: editList }, ico('edit', '', 13), ' Edit list'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => addAccount() }, 'Add account'),
        h('button', { class: 'btn sm', type: 'button', onclick: (e) => { const b = e.currentTarget; b.disabled = true; api('/api/accounts/refresh', {}).then(() => toast('Usage refreshed')).catch((x) => toast(x.message, true)).finally(() => (b.disabled = false)); } }, 'Refresh'))),
    hero(v),
    gaps(v),
    groups.length ? groups.map(([p, l]) => providerGroup(v, p, l, groups.length > 1)) : h('div', { class: 'box meta', style: 'padding:16px;display:block' }, 'No subscription yet. Use Edit list to name the Claude, Codex, Cursor and Antigravity accounts you pay for, then sign in to each with Add account.'),
    mailBox(v),
    h('p', { class: 'muted sm sub-foot' }, 'Numbers are read every 5 minutes for every connected account. Claude and Codex are measured by their week, Cursor by its billing month, and Antigravity by its weekly quota, read from the app while it is open. "Using" and "Runs out" are projections from those readings (est.): the last 24 hours once there are enough, otherwise the average since the cycle started.'));
}
