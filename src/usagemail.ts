import { readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { sendMail, type Mail } from './smtp.ts';
import type { AccountSnapshot } from './accounts.ts';
import { readHistory } from './history.ts';
import { activeSmtp, buildSubscriptions, periodWord, PROVIDER_NAME, readSubscriptions, type MailLogEntry, type Subscription, type SubscriptionsFile, type SubscriptionsView } from './subscriptions.ts';

/**
 * Usage emails for the Subscriptions dashboard, to the one address in data/subscriptions.json (email.to) and nowhere else.
 *
 * - A warning each time the average use of all subscriptions (Claude, Codex, Cursor, Antigravity) crosses a threshold
 *   (50%, 75%, 90% by default): "Slow down: you've used 52% of all your subscriptions". It re-arms once use drops 10 points below it (after resets).
 * - Once per cycle per account (when `perAccount`): it ran out, or it is on pace to run out within 2 days, before it resets.
 * - When every subscription is used up.
 * - A digest, daily or weekly (Mondays), at `digestHour` local time.
 *
 * What was sent is remembered in data/usage-mail.json, so a restart sends nothing twice. A failed send is retried after 30 minutes.
 */

export interface MailState {
  /** Keys of the warnings already sent, with when. */
  fired: Record<string, number>;
  /** Local date (YYYY-MM-DD) of the last digest. */
  digestDay: string;
  failedAt: number;
  log: MailLogEntry[];
}

export interface Planned extends Mail {
  kind: 'threshold' | 'account-out' | 'account-pace' | 'all-out' | 'digest' | 'test';
  /** Keys to mark sent when it goes out. */
  keys: string[];
}

const HOUR = 3_600_000;
const REARM = 10;
const RETRY_MS = 30 * 60_000;
const PACE_WARN_MS = 48 * HOUR;
const LOG_MAX = 50;

export const emptyState = (): MailState => ({ fired: {}, digestDay: '', failedAt: 0, log: [] });
const stateFile = (home: string) => join(home, 'usage-mail.json');
export function readMailState(home: string): MailState {
  try {
    const o = JSON.parse(readFileSync(stateFile(home), 'utf8')) as Partial<MailState>;
    return { fired: o.fired && typeof o.fired === 'object' ? o.fired : {}, digestDay: typeof o.digestDay === 'string' ? o.digestDay : '', failedAt: Number(o.failedAt) || 0, log: Array.isArray(o.log) ? o.log.slice(-LOG_MAX) : [] };
  } catch {
    return emptyState();
  }
}
function writeMailState(home: string, s: MailState) {
  mkdirSync(home, { recursive: true });
  const f = stateFile(home);
  writeFileSync(`${f}.tmp`, JSON.stringify(s, null, 2) + '\n');
  renameSync(`${f}.tmp`, f);
}

export const localDay = (t: number) => {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

// ───────────────────────── wording ─────────────────────────

const pct = (n: number | null | undefined) => (n == null ? '–' : `${Math.round(n)}%`);
const at = (t: number) => new Date(t).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const rateText = (r: number | null | undefined) => (r == null ? 'not known yet' : `${(r * 24).toFixed(r * 24 >= 10 ? 0 : 1)}% a day`);
/** "a@x.com" for Claude, "a@x.com (Cursor)" for the others, so the same address on two providers reads apart. */
const who = (s: Subscription) => (s.provider === 'claude' ? s.email : `${s.email} (${PROVIDER_NAME[s.provider]})`);
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function outlook(s: Subscription): string {
  const w = s.weekly;
  if (s.state === 'not-linked') return 'not signed in to autobots';
  if (!w) return 'no usage number reported';
  if (w.usedPercent >= 100) return w.resetsAt ? `used up, refills ${at(w.resetsAt)}` : 'used up';
  if (w.runsOutAt && w.outBeforeReset) return `runs out ${at(w.runsOutAt)}, before it resets`;
  return w.resetsAt ? `lasts until it resets ${at(w.resetsAt)}` : 'lasts';
}

/** Plain text and HTML for one email: a lead sentence, then the table of every subscription. */
export function compose(v: SubscriptionsView, lead: string, dashboardUrl: string): { text: string; html: string } {
  const f = v.fleet;
  const total = f.usedPercent == null ? 'No subscription has reported usage yet.' : `All subscriptions together: ${pct(f.usedPercent)} used, ${pct(f.leftPercent)} left${f.pacePercent != null ? ` (an even pace would be ${pct(f.pacePercent)} by now)` : ''}.`;
  const rows = v.subscriptions.map((s) => ({ s, left: s.weekly ? pct(s.weekly.leftPercent) : '–', rate: rateText(s.weekly?.ratePerHour), out: outlook(s) }));
  const text = [
    lead, '', total, f.headline, '',
    ...rows.map((r) => `• ${who(r.s)}: ${r.left} left this ${periodWord(r.s.period)}, using ${r.rate}; ${r.out}.`),
    '', `Rates and run-out times are projections from the readings so far. Dashboard: ${dashboardUrl}`,
    'You get this because your address is set for usage emails in autobots (Subscriptions tab).',
  ].join('\n');
  const color = (s: Subscription) => (!s.weekly ? '#8d96a0' : s.weekly.usedPercent >= 90 || s.weekly.outBeforeReset ? '#d1242f' : s.weekly.usedPercent >= 75 ? '#9a6700' : '#1a7f37');
  const bar = (s: Subscription) => {
    const u = s.weekly?.usedPercent ?? 0;
    return `<div style="height:6px;background:#eaeef2;border-radius:3px;overflow:hidden;width:120px"><div style="height:6px;width:${Math.min(100, u)}%;background:${color(s)}"></div></div>`;
  };
  const td = 'padding:8px 10px;border-top:1px solid #d8dee4;vertical-align:middle;font-size:13px';
  const html = `<!doctype html><html><body style="margin:0;padding:24px;background:#f6f8fa;font-family:-apple-system,'Segoe UI',system-ui,Helvetica,Arial,sans-serif;color:#1f2328">
<div style="max-width:640px;margin:0 auto;background:#fff;border:1px solid #d0d7de;border-radius:8px;overflow:hidden">
<div style="padding:18px 20px 6px"><div style="font-size:12px;color:#59636e;letter-spacing:.04em;text-transform:uppercase">Autobots · Subscriptions</div>
<h1 style="font-size:20px;line-height:1.3;margin:6px 0 8px">${esc(lead)}</h1>
<p style="margin:0 0 4px;font-size:14px">${esc(total)}</p><p style="margin:0 0 12px;font-size:14px;color:#59636e">${esc(f.headline)}</p></div>
<table style="border-collapse:collapse;width:100%">
<tr><th style="${td};text-align:left;color:#59636e;font-weight:600">Account</th><th style="${td};text-align:left;color:#59636e;font-weight:600">Left</th><th style="${td};text-align:left;color:#59636e;font-weight:600">Using</th><th style="${td};text-align:left;color:#59636e;font-weight:600">Outlook</th></tr>
${rows.map((r) => `<tr><td style="${td};word-break:break-all">${esc(r.s.email)} <span style="color:#59636e">· ${esc(PROVIDER_NAME[r.s.provider])}${r.s.plan ? ` ${esc(r.s.plan)}` : ''}</span></td><td style="${td}"><b>${esc(r.left)}</b>${r.s.weekly ? bar(r.s) : ''}</td><td style="${td}">${esc(r.rate)}</td><td style="${td};color:${color(r.s)}">${esc(r.out)}</td></tr>`).join('\n')}
</table>
<div style="padding:14px 20px 18px;font-size:12px;color:#59636e">Rates and run-out times are projections from the readings so far. <a href="${esc(dashboardUrl)}" style="color:#0969da">Open the dashboard</a>.<br>You get this because your address is set for usage emails in autobots (Subscriptions tab).</div>
</div></body></html>`;
  return { text, html };
}

// ───────────────────────── what to send (pure) ─────────────────────────

/**
 * The emails this view calls for, given what was sent before. Returns the mails and the new `fired` map, with re-armed
 * thresholds removed. Nothing is marked sent here: the caller marks each key once its mail went out.
 */
export function planMails(v: SubscriptionsView, st: MailState, now: number, dashboardUrl: string): { mails: Planned[]; fired: Record<string, number> } {
  const fired = { ...st.fired };
  const mails: Planned[] = [];
  const to = v.email.to;
  const f = v.fleet;
  const mk = (kind: Planned['kind'], keys: string[], subject: string, lead: string): Planned => ({ kind, keys, to, subject, ...compose(v, lead, dashboardUrl) });

  if (f.counted && f.usedPercent != null) {
    // Re-arm thresholds use has dropped well below (subscriptions reset).
    for (const k of Object.keys(fired)) {
      const m = /^threshold:(\d+)$/.exec(k);
      if (m && f.usedPercent < Number(m[1]) - REARM) delete fired[k];
      if (k.startsWith('all-out') && f.level !== 'out') delete fired[k];
    }
    if (f.level === 'out') {
      if (!fired['all-out']) mails.push(mk('all-out', ['all-out', ...v.email.thresholds.map((t) => `threshold:${t}`)], 'Every subscription is used up', `Every subscription is used up.`));
    } else {
      const crossed = v.email.thresholds.filter((t) => f.usedPercent! >= t);
      const top = crossed.at(-1);
      if (top != null && !fired[`threshold:${top}`]) {
        const used = Math.round(f.usedPercent);
        mails.push(mk('threshold', crossed.map((t) => `threshold:${t}`), `Slow down: you've used ${used}% of all your subscriptions`, `Slow down: you've used ${used}% of all your subscriptions.`));
      }
    }
  }

  if (v.email.perAccount) {
    for (const s of v.subscriptions) {
      const w = s.weekly;
      if (!w || s.state === 'not-linked') continue;
      const cycle = w.resetsAt ?? 'none';
      // Claude keeps its first keys (bare address) so nothing already sent goes out again.
      const id = s.provider === 'claude' ? s.email : `${s.provider}:${s.email}`;
      const name = PROVIDER_NAME[s.provider];
      const per = periodWord(s.period);
      if (w.usedPercent >= 100) {
        const key = `out:${id}:${cycle}`;
        if (!fired[key] && f.level !== 'out') mails.push(mk('account-out', [key], `${who(s)} has used its whole ${name} ${per}`, `${who(s)} has used 100% of its ${name} allowance for the ${per}${w.resetsAt ? `. It refills ${at(w.resetsAt)}` : ''}.`));
      } else if (w.outBeforeReset && w.runsOutAt != null && w.runsOutAt - now <= PACE_WARN_MS && w.usedPercent >= 20) {
        const key = `pace:${id}:${cycle}`;
        if (!fired[key]) mails.push(mk('account-pace', [key], `${who(s)} runs out ${at(w.runsOutAt)} at this pace`, `At this pace ${who(s)} runs out ${at(w.runsOutAt)}, before it resets${w.resetsAt ? ` ${at(w.resetsAt)}` : ''}. Slow down or move work to another account.`));
      }
    }
  }

  const d = new Date(now);
  const day = localDay(now);
  const due = v.email.digest === 'daily' || (v.email.digest === 'weekly' && d.getDay() === 1);
  if (due && d.getHours() >= v.email.digestHour && st.digestDay !== day) {
    const used = v.fleet.usedPercent;
    const subj = used == null ? 'Subscriptions: no usage reported yet' : `Subscriptions: ${pct(v.fleet.leftPercent)} left across ${v.fleet.counted}`;
    mails.push(mk('digest', [`digest:${day}`], subj, v.email.digest === 'weekly' ? 'Your weekly subscriptions usage update.' : 'Your daily subscriptions usage update.'));
  }
  return { mails, fired };
}

// ───────────────────────── the sender ─────────────────────────

export interface UsageMailOptions {
  home: string;
  /** The current accounts, history and settings, as the dashboard shows them. */
  view: () => SubscriptionsView;
  dashboardUrl: string;
  log: (level: 'info' | 'warn', msg: string) => void;
  send?: typeof sendMail;
  readFile?: () => SubscriptionsFile;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

export class UsageMail {
  private busy: Promise<void> | null = null;
  private timer?: NodeJS.Timeout;
  private readonly o: UsageMailOptions;
  constructor(o: UsageMailOptions) {
    this.o = o;
  }
  start(everyMs = 10 * 60_000) {
    this.timer ??= setInterval(() => void this.check(), everyMs);
    this.timer.unref();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
  }
  log(): MailLogEntry[] {
    return readMailState(this.o.home).log;
  }

  /** Sends what is due. Called after every usage poll and every 10 minutes (for the digest). Never throws. */
  check(): Promise<void> {
    this.busy ??= this.run().catch((e) => this.o.log('warn', `usage email: ${(e as Error).message}`)).finally(() => (this.busy = null));
    return this.busy;
  }

  /** Sends the digest now, whatever the schedule, and says what happened. */
  async test(): Promise<MailLogEntry> {
    const v = this.o.view();
    if (!v.email.to) throw new Error('set the address to send to first');
    const { mails } = planMails({ ...v, email: { ...v.email, digest: 'daily', digestHour: 0, perAccount: false, thresholds: [] } }, emptyState(), this.now(), this.o.dashboardUrl);
    const digest = mails.find((m) => m.kind === 'digest')!;
    const entry = await this.deliver({ ...digest, kind: 'test', keys: [], subject: `Test: ${digest.subject}` });
    if (!entry.ok) throw new Error(entry.error);
    return entry;
  }

  private now() {
    return (this.o.now ?? Date.now)();
  }

  private async run() {
    const v = this.o.view();
    if (!v.email.enabled || !v.email.to || !v.email.smtp.configured) return;
    const st = readMailState(this.o.home);
    const now = this.now();
    if (st.failedAt && now - st.failedAt < RETRY_MS) return;
    const { mails, fired } = planMails(v, st, now, this.o.dashboardUrl);
    st.fired = fired;
    for (const m of mails) {
      const e = await this.deliver(m, st);
      if (!e.ok) break;
    }
    writeMailState(this.o.home, st);
  }

  /** Sends one mail, records it in the log (and its keys as sent), and returns the log entry. */
  private async deliver(m: Planned, st?: MailState): Promise<MailLogEntry> {
    const file = (this.o.readFile ?? (() => { throw new Error('no settings'); }))();
    const { smtp } = activeSmtp(file, this.o.env);
    const state = st ?? readMailState(this.o.home);
    const now = this.now();
    let entry: MailLogEntry;
    try {
      if (!smtp) throw new Error('no mail server set');
      // The one configured address, checked again here: usage mail never goes anywhere else.
      if (m.to !== file.email.to) throw new Error('recipient does not match the configured address');
      await (this.o.send ?? sendMail)(smtp, m);
      entry = { at: now, kind: m.kind, subject: m.subject, ok: true };
      for (const k of m.keys) state.fired[k] = now;
      if (m.kind === 'digest') state.digestDay = localDay(now);
      state.failedAt = 0;
      this.o.log('info', `usage email sent: ${m.subject}`);
    } catch (e) {
      entry = { at: now, kind: m.kind, subject: m.subject, ok: false, error: (e as Error).message };
      if (m.kind !== 'test') state.failedAt = now;
      this.o.log('warn', `usage email failed: ${(e as Error).message}`);
    }
    state.log = [...state.log, entry].slice(-LOG_MAX);
    if (!st) writeMailState(this.o.home, state);
    return entry;
  }
}

/** The view the dashboard and the mailer share: accounts, history, settings and what was mailed. */
export function subscriptionsView(home: string, accounts: readonly AccountSnapshot[], now = Date.now(), env: NodeJS.ProcessEnv = process.env): SubscriptionsView {
  return buildSubscriptions(accounts, readHistory(home), readSubscriptions(home), now, env, readMailState(home).log);
}
