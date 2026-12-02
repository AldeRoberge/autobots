import { readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AccountSnapshot, WindowUsage } from './accounts.ts';
import type { Sample } from './history.ts';

/**
 * The Subscriptions dashboard: every Claude subscription you expect to have, how much of each is left, how fast it is
 * being used and when it would run out at that pace.
 *
 * The numbers are the ones the Accounts watcher already reads from Anthropic (the 5-hour and 7-day windows, as a percent
 * used and a reset time). Nothing here is measured that the provider did not report: the rate and the run-out time are
 * projections, and say so. An account that is expected but not signed in yet is listed as a gap, never as 0% used.
 *
 * data/subscriptions.json, edited from the dashboard:
 *   { "expected": ["you@example.com", ...],
 *     "email": { "to": "you@example.com", "enabled": true, "thresholds": [50, 75, 90], "digest": "daily", "digestHour": 8, "perAccount": true },
 *     "smtp": { "host": "smtp.gmail.com", "port": 465, "security": "tls", "user": "you@example.com", "pass": "app password", "from": "you@example.com" } }
 * The SMTP password stays in that file (owner-only) and is never sent to a browser. AUTOBOTS_SMTP_URL
 * (smtps://user:pass@host:465 or smtp://user:pass@host:587) wins over the file.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How long each window Anthropic reports lasts, to know where its cycle started. */
export const WINDOW_MS: Record<string, number> = { '5-hour': 5 * HOUR, '7-day': 7 * DAY, '7-day Opus': 7 * DAY };
/** The window a subscription is judged by: the weekly one. The 5-hour one refills within the session. */
export const WEEKLY = '7-day';
export const SESSION = '5-hour';
/** How far back the "recent" rate looks. */
const RECENT_MS = 24 * HOUR;
/** The fewest samples and the shortest span a recent rate is computed from; below that the cycle average is used. */
const RECENT_MIN_SAMPLES = 3;
const RECENT_MIN_SPAN = HOUR;
/** The cycle average needs this much of the window behind it, so a fresh window does not project 2% in 5 minutes as a burn. */
const CYCLE_MIN_ELAPSED = 2 * HOUR;
/** How far ahead the fleet projection looks, in steps. */
const SIM_HORIZON = 8 * DAY;
const SIM_STEP = 15 * 60_000;

// ───────────────────────── settings file ─────────────────────────

export type Digest = 'off' | 'daily' | 'weekly';
export interface EmailPrefs {
  /** The one address usage emails go to. Empty: no email is sent. */
  to: string;
  enabled: boolean;
  /** Percent of all subscriptions together that sends a warning when crossed, ascending. */
  thresholds: number[];
  digest: Digest;
  /** Local hour (0–23) the digest goes out at. */
  digestHour: number;
  /** Also tell when one account runs out, or is on pace to run out before it resets. */
  perAccount: boolean;
}
export type SmtpSecurity = 'tls' | 'starttls' | 'none';
export interface SmtpSettings {
  host: string;
  port: number;
  security: SmtpSecurity;
  user: string;
  pass: string;
  from: string;
}
export interface SubscriptionsFile {
  expected: string[];
  email: EmailPrefs;
  smtp: SmtpSettings | null;
}

export const DEFAULT_THRESHOLDS = [50, 75, 90];
export const DEFAULT_EMAIL: EmailPrefs = { to: '', enabled: true, thresholds: DEFAULT_THRESHOLDS, digest: 'daily', digestHour: 8, perAccount: true };

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** A plain address check: one @, no spaces or angle brackets or commas, a dot in the domain. Enough to refuse a typo or a list. */
export const isEmail = (s: string) => /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/.test(s) && s.length <= 254;

export function parseSubscriptions(raw: unknown): SubscriptionsFile {
  const r = rec(raw);
  const seen = new Set<string>();
  const expected = (Array.isArray(r.expected) ? r.expected : []).flatMap((e) => {
    const s = str(typeof e === 'string' ? e : rec(e).email).toLowerCase();
    if (!isEmail(s) || seen.has(s)) return [];
    seen.add(s);
    return [s];
  });
  const e = rec(r.email);
  const to = str(e.to).toLowerCase();
  const th = (Array.isArray(e.thresholds) ? e.thresholds : DEFAULT_THRESHOLDS).filter((n): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= 100);
  const hour = typeof e.digestHour === 'number' && Number.isInteger(e.digestHour) && e.digestHour >= 0 && e.digestHour <= 23 ? e.digestHour : DEFAULT_EMAIL.digestHour;
  const email: EmailPrefs = {
    to: isEmail(to) ? to : '',
    enabled: e.enabled !== false,
    thresholds: [...new Set(th.map((n) => Math.round(n)))].sort((a, b) => a - b),
    digest: e.digest === 'off' || e.digest === 'weekly' || e.digest === 'daily' ? e.digest : DEFAULT_EMAIL.digest,
    digestHour: hour,
    perAccount: e.perAccount !== false,
  };
  return { expected, email, smtp: parseSmtp(r.smtp) };
}

export function parseSmtp(raw: unknown): SmtpSettings | null {
  const s = rec(raw);
  const host = str(s.host);
  if (!host || /[\s/]/.test(host)) return null;
  const security: SmtpSecurity = s.security === 'starttls' || s.security === 'none' ? s.security : 'tls';
  const port = typeof s.port === 'number' && Number.isInteger(s.port) && s.port > 0 && s.port < 65536 ? s.port : security === 'tls' ? 465 : 587;
  const user = str(s.user);
  const from = str(s.from) || (isEmail(user) ? user : '');
  return { host, port, security, user, pass: typeof s.pass === 'string' ? s.pass : '', from };
}

/** smtps://user:pass@host:465 (TLS from the start) or smtp://user:pass@host:587 (STARTTLS). `?from=` sets the sender. */
export function smtpFromUrl(url: string | undefined): SmtpSettings | null {
  if (!url?.trim()) return null;
  try {
    const u = new URL(url.trim());
    if (u.protocol !== 'smtps:' && u.protocol !== 'smtp:') return null;
    const user = decodeURIComponent(u.username);
    return parseSmtp({ host: u.hostname, port: u.port ? Number(u.port) : undefined, security: u.protocol === 'smtps:' ? 'tls' : 'starttls', user, pass: decodeURIComponent(u.password), from: u.searchParams.get('from') ?? user });
  } catch {
    return null;
  }
}

export const subscriptionsFile = (home: string) => join(home, 'subscriptions.json');
export function readSubscriptions(home: string): SubscriptionsFile {
  try {
    return parseSubscriptions(JSON.parse(readFileSync(subscriptionsFile(home), 'utf8')));
  } catch {
    return parseSubscriptions(null);
  }
}
/** Written through a temp file, owner-only where the OS honours modes: it may hold the SMTP password. */
export function writeSubscriptions(home: string, f: SubscriptionsFile) {
  const file = subscriptionsFile(home);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, JSON.stringify(f, null, 2) + '\n', { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

/** The SMTP settings in force: AUTOBOTS_SMTP_URL first, then the file. */
export function activeSmtp(f: SubscriptionsFile, env: NodeJS.ProcessEnv = process.env): { smtp: SmtpSettings | null; source: 'env' | 'file' | null } {
  const fromEnv = smtpFromUrl(env.AUTOBOTS_SMTP_URL);
  if (fromEnv) return { smtp: fromEnv, source: 'env' };
  return f.smtp ? { smtp: f.smtp, source: 'file' } : { smtp: null, source: null };
}

// ───────────────────────── the view (pure) ─────────────────────────

export interface WindowStat {
  label: string;
  usedPercent: number;
  leftPercent: number;
  resetsAt: number | null;
  /** When this cycle began (reset minus the window length), when known. */
  startsAt: number | null;
  /** Where even use across the window would be now, 0–100. null without a reset time. */
  pacePercent: number | null;
  /** Percent points per hour, an estimate. null when there is nothing to go on yet. */
  ratePerHour: number | null;
  /** 'recent': the slope of the last 24 h of samples. 'cycle': the average since the window started. */
  rateBasis: 'recent' | 'cycle' | null;
  /** When it reaches 100% at that rate (only while it is going up), else null. */
  runsOutAt: number | null;
  /** true when that comes before the reset. */
  outBeforeReset: boolean | null;
  /** Percent used at the reset if the rate holds, capped at 100. */
  projectedAtReset: number | null;
  /** The window reset since the last poll: shown as fresh (0% used). */
  fresh: boolean;
}

export type SubState = 'live' | 'needs-signin' | 'error' | 'not-linked';
export interface Subscription {
  /** The email you listed, or the account's own label for one you did not list. */
  email: string;
  /** The watcher's id ("claude:cli", "claude:0"), null when not linked. */
  accountId: string | null;
  expected: boolean;
  state: SubState;
  plan: string | null;
  error: string | null;
  fetchedAt: number | null;
  source: string | null;
  weekly: WindowStat | null;
  session: WindowStat | null;
  opus: WindowStat | null;
  /** Weekly use over the current cycle: [time, percent used], oldest first, for the chart. */
  series: [number, number][];
}

export type Level = 'no-data' | 'ok' | 'watch' | 'slow-down' | 'out';
export interface Fleet {
  /** Subscriptions with numbers, counted in the totals. */
  counted: number;
  expected: number;
  /** Average weekly percent used across counted subscriptions: "you've used 52% of all your Claude subscriptions". */
  usedPercent: number | null;
  leftPercent: number | null;
  /** Where even use would put the fleet now (average of each one's pace). */
  pacePercent: number | null;
  /** Combined burn, in percent of the whole fleet per hour. */
  ratePerHour: number | null;
  /** First moment one subscription hits 100% at current rates (resets included), null when none does before the last current reset. */
  firstOutAt: number | null;
  firstOutEmail: string | null;
  /** First moment every counted subscription is at 100% together, null when that does not happen before the last current reset. */
  allOutAt: number | null;
  /** The next weekly reset of any subscription. */
  nextResetAt: number | null;
  level: Level;
  /** One sentence for the hero. */
  headline: string;
}

export interface Gap {
  kind: 'not-linked' | 'needs-signin' | 'error' | 'no-email-to' | 'no-smtp' | 'little-history' | 'no-expected';
  text: string;
  email?: string;
}

export interface SubscriptionsView {
  now: number;
  subscriptions: Subscription[];
  fleet: Fleet;
  gaps: Gap[];
  email: Omit<EmailPrefs, never> & { smtp: { configured: boolean; source: 'env' | 'file' | null; host: string; port: number | null; security: SmtpSecurity | null; user: string; from: string; hasPassword: boolean } };
  mail: MailLogEntry[];
}

export interface MailLogEntry {
  at: number;
  kind: string;
  subject: string;
  ok: boolean;
  error?: string;
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const clampPct = (n: number) => Math.max(0, Math.min(100, n));

/** Least-squares slope of percent over hours. */
function slope(pts: [number, number][]): number {
  const t0 = pts[0]![0];
  let sx = 0, sy = 0, sxx = 0, sxy = 0;
  for (const [t, y] of pts) {
    const x = (t - t0) / HOUR;
    sx += x;
    sy += y;
    sxx += x * x;
    sxy += x * y;
  }
  const n = pts.length;
  const den = n * sxx - sx * sx;
  return den === 0 ? 0 : (n * sxy - sx * sy) / den;
}

/** The samples of one account's window since its current cycle began (after the last reset or drop), oldest first. */
export function cycleSeries(samples: readonly Sample[], account: string, window: string, startsAt: number | null): [number, number][] {
  const s = samples.filter((x) => x.account === account && x.window === window).sort((a, b) => a.at - b.at);
  let start = 0;
  for (let i = 1; i < s.length; i++) {
    const p = s[i - 1]!;
    if (p.usedPercent - s[i]!.usedPercent >= 5 || (p.resetsAt != null && s[i]!.at >= p.resetsAt)) start = i;
  }
  return s.slice(start).filter((x) => startsAt == null || x.at >= startsAt).map((x) => [x.at, x.usedPercent]);
}

export function windowStat(w: WindowUsage, series: [number, number][], now: number): WindowStat | null {
  if (w.usedPercent == null) return null;
  const len = WINDOW_MS[w.label] ?? null;
  const fresh = w.resetsAt != null && w.resetsAt <= now;
  const used = fresh ? 0 : clampPct(w.usedPercent);
  const startsAt = !fresh && w.resetsAt != null && len ? w.resetsAt - len : null;
  const resetsAt = fresh ? null : w.resetsAt;
  const pacePercent = startsAt != null && len ? round1(clampPct((100 * (now - startsAt)) / len)) : null;

  let ratePerHour: number | null = null;
  let rateBasis: WindowStat['rateBasis'] = null;
  if (!fresh) {
    const recent = series.filter(([t]) => t >= now - RECENT_MS);
    if (recent.length >= RECENT_MIN_SAMPLES && recent.at(-1)![0] - recent[0]![0] >= RECENT_MIN_SPAN) {
      ratePerHour = Math.max(0, slope(recent));
      rateBasis = 'recent';
    } else if (startsAt != null && now - startsAt >= CYCLE_MIN_ELAPSED) {
      ratePerHour = used / ((now - startsAt) / HOUR);
      rateBasis = 'cycle';
    }
  }
  if (ratePerHour != null) ratePerHour = Math.round(ratePerHour * 1000) / 1000;
  const runsOutAt = ratePerHour && ratePerHour > 0 && used < 100 ? Math.round(now + ((100 - used) / ratePerHour) * HOUR) : used >= 100 ? now : null;
  const projectedAtReset = ratePerHour != null && resetsAt != null ? round1(clampPct(used + ratePerHour * ((resetsAt - now) / HOUR))) : null;
  return {
    label: w.label,
    usedPercent: round1(used),
    leftPercent: round1(100 - used),
    resetsAt,
    startsAt,
    pacePercent,
    ratePerHour,
    rateBasis,
    runsOutAt,
    outBeforeReset: runsOutAt == null || resetsAt == null ? null : runsOutAt < resetsAt,
    projectedAtReset,
    fresh,
  };
}

/** Steps every counted subscription forward at its own rate, refilling each at its reset, and finds when one, then all, hit 100%. */
export function projectFleet(subs: { email: string; w: WindowStat }[], now: number): { firstOutAt: number | null; firstOutEmail: string | null; allOutAt: number | null } {
  if (!subs.length) return { firstOutAt: null, firstOutEmail: null, allOutAt: null };
  const st = subs.map(({ email, w }) => ({ email, used: w.usedPercent, rate: w.ratePerHour ?? 0, reset: w.resetsAt, len: WINDOW_MS[w.label] ?? 7 * DAY }));
  let firstOutAt: number | null = null;
  let firstOutEmail: string | null = null;
  // Look as far as the last of the current resets: by then every subscription has refilled once, and further out the
  // "same rate next week" guess is not worth showing.
  const resets = st.map((s) => s.reset).filter((r): r is number => r != null);
  const horizon = Math.min(now + SIM_HORIZON, resets.length === st.length && resets.length ? Math.max(...resets) : now + SIM_HORIZON);
  for (let t = now; t <= horizon; t += SIM_STEP) {
    if (t > now) {
      for (const s of st) {
        if (s.reset != null && t >= s.reset) {
          s.used = 0;
          s.reset += s.len;
        } else s.used = Math.min(100, s.used + (s.rate * SIM_STEP) / HOUR);
      }
    }
    const out = st.filter((s) => s.used >= 100);
    if (out.length && firstOutAt == null) {
      firstOutAt = t;
      firstOutEmail = out[0]!.email;
    }
    if (out.length === st.length) return { firstOutAt, firstOutEmail, allOutAt: t };
  }
  return { firstOutAt, firstOutEmail, allOutAt: null };
}

const fmtDay = (t: number, now: number) => {
  const d = new Date(t);
  const sameDay = new Date(now).toDateString() === d.toDateString();
  const time = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  return sameDay ? `today at ${time}` : `${d.toLocaleDateString('en-US', { weekday: 'long' })} at ${time}`;
};

export function buildSubscriptions(accounts: readonly AccountSnapshot[], samples: readonly Sample[], file: SubscriptionsFile, now: number, env: NodeJS.ProcessEnv = process.env, mail: MailLogEntry[] = []): SubscriptionsView {
  const claude = accounts.filter((a) => a.provider === 'claude');
  const byEmail = new Map(claude.filter((a) => a.label.includes('@')).map((a) => [a.label.toLowerCase(), a]));
  const listed = new Set(file.expected);
  const rows: { email: string; expected: boolean; a: AccountSnapshot | undefined }[] = [
    ...file.expected.map((email) => ({ email, expected: true, a: byEmail.get(email) })),
    // A signed-in Claude account you did not list still counts: it is a subscription autobots can use.
    ...claude.filter((a) => !listed.has(a.label.toLowerCase())).map((a) => ({ email: a.label, expected: false, a })),
  ];

  const subscriptions: Subscription[] = rows.map(({ email, expected, a }) => {
    if (!a) return { email, accountId: null, expected, state: 'not-linked', plan: null, error: null, fetchedAt: null, source: null, weekly: null, session: null, opus: null, series: [] };
    const find = (label: string) => a.windows.find((w) => w.label === label);
    const stat = (label: string) => {
      const w = find(label);
      if (!w) return null;
      const len = WINDOW_MS[label];
      const startsAt = w.resetsAt != null && len ? w.resetsAt - len : null;
      return windowStat(w, cycleSeries(samples, a.id, label, startsAt), now);
    };
    const weekly = stat(WEEKLY);
    const wk = find(WEEKLY);
    const series = weekly && !weekly.fresh ? cycleSeries(samples, a.id, WEEKLY, weekly.startsAt) : [];
    // The live reading is the newest point, even when history has not caught up with it yet.
    if (weekly && !weekly.fresh && a.fetchedAt != null && wk?.usedPercent != null && (!series.length || series.at(-1)![0] < a.fetchedAt)) series.push([a.fetchedAt, wk.usedPercent]);
    const state: SubState = a.status === 'ok' ? 'live' : a.status === 'auth-required' ? 'needs-signin' : 'error';
    return { email, accountId: a.id, expected, state, plan: a.plan, error: a.error, fetchedAt: a.fetchedAt, source: a.source, weekly, session: stat(SESSION), opus: stat('7-day Opus'), series };
  });

  // Totals count subscriptions with a weekly number; an account with an error keeps its last good numbers, which still count.
  const counted = subscriptions.filter((s) => s.weekly && s.state !== 'not-linked');
  const avg = (xs: number[]) => (xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  const usedPercent = avg(counted.map((s) => s.weekly!.usedPercent));
  const paces = counted.map((s) => s.weekly!.pacePercent).filter((n): n is number => n != null);
  const pacePercent = paces.length === counted.length ? avg(paces) : null;
  const rates = counted.map((s) => s.weekly!.ratePerHour).filter((n): n is number => n != null);
  const ratePerHour = rates.length && counted.length ? Math.round((rates.reduce((a, b) => a + b, 0) / counted.length) * 1000) / 1000 : null;
  const proj = projectFleet(counted.map((s) => ({ email: s.email, w: s.weekly! })), now);
  // The simulation steps 15 minutes at a time; when the first to run out does so before its reset, its own exact time is better.
  const exact = counted.filter((s) => s.weekly!.outBeforeReset && s.weekly!.runsOutAt != null).sort((a, b) => a.weekly!.runsOutAt! - b.weekly!.runsOutAt!)[0];
  if (exact && proj.firstOutAt != null && Math.abs(exact.weekly!.runsOutAt! - proj.firstOutAt) <= 30 * 60_000) {
    proj.firstOutAt = exact.weekly!.runsOutAt!;
    proj.firstOutEmail = exact.email;
  }
  const resets = counted.map((s) => s.weekly!.resetsAt).filter((n): n is number => n != null);
  const nextResetAt = resets.length ? Math.min(...resets) : null;

  let level: Level = 'no-data';
  let headline = 'No Claude subscription has reported usage yet.';
  if (counted.length && usedPercent != null) {
    const allOut = counted.every((s) => s.weekly!.usedPercent >= 100);
    const ahead = pacePercent != null && usedPercent - pacePercent >= 10;
    const someBeforeReset = counted.some((s) => s.weekly!.outBeforeReset);
    if (allOut) {
      level = 'out';
      headline = `Every Claude subscription is used up.${nextResetAt ? ` The first one refills ${fmtDay(nextResetAt, now)}.` : ''}`;
    } else if (proj.allOutAt != null || ahead) {
      level = 'slow-down';
      headline = proj.allOutAt != null
        ? `Slow down: at this pace every subscription is used up ${fmtDay(proj.allOutAt, now)}.`
        : `Slow down: ${Math.round(usedPercent)}% used, ${Math.round(usedPercent - pacePercent!)} points ahead of an even pace.`;
    } else if (someBeforeReset) {
      level = 'watch';
      const first = counted.filter((s) => s.weekly!.outBeforeReset).sort((a, b) => a.weekly!.runsOutAt! - b.weekly!.runsOutAt!)[0]!;
      headline = `On track overall, but ${first.email} runs out ${fmtDay(first.weekly!.runsOutAt!, now)}, before it resets.`;
    } else {
      level = 'ok';
      headline = `On track: ${Math.round(100 - usedPercent)}% left across ${counted.length} subscription${counted.length === 1 ? '' : 's'}, and none runs out before it resets.`;
    }
  }

  const { smtp, source } = activeSmtp(file, env);
  const gaps: Gap[] = [];
  if (!file.expected.length) gaps.push({ kind: 'no-expected', text: 'List the Claude accounts you pay for, so a missing one shows up here instead of silently not counting.' });
  for (const s of subscriptions) {
    if (s.state === 'not-linked') gaps.push({ kind: 'not-linked', email: s.email, text: `${s.email} is not signed in to autobots, so its usage is unknown and not in the totals.` });
    else if (s.state === 'needs-signin') gaps.push({ kind: 'needs-signin', email: s.email, text: `${s.email} needs signing in again: ${s.error ?? 'its token expired'}.` });
    else if (s.state === 'error') gaps.push({ kind: 'error', email: s.email, text: `${s.email} could not be read: ${s.error ?? 'unknown error'}. The last good numbers are shown.` });
  }
  if (counted.length && counted.every((s) => s.weekly!.rateBasis !== 'recent')) gaps.push({ kind: 'little-history', text: 'Rates are the average since each week started. After a few hours of readings they follow the last 24 hours instead.' });
  if (!file.email.to) gaps.push({ kind: 'no-email-to', text: 'No address to email usage updates to.' });
  if (!smtp) gaps.push({ kind: 'no-smtp', text: 'No mail server set, so usage emails cannot be sent.' });

  return {
    now,
    subscriptions,
    fleet: { counted: counted.length, expected: file.expected.length, usedPercent, leftPercent: usedPercent == null ? null : round1(100 - usedPercent), pacePercent, ratePerHour, ...proj, nextResetAt, level, headline },
    gaps,
    email: {
      ...file.email,
      smtp: { configured: !!smtp && !!smtp.from, source, host: smtp?.host ?? '', port: smtp?.port ?? null, security: smtp?.security ?? null, user: smtp?.user ?? '', from: smtp?.from ?? '', hasPassword: !!smtp?.pass },
    },
    mail: mail.slice(-20),
  };
}

/** What the hosted read-only copy may show: no email addresses, no mail settings. */
export function sanitizeSubscriptions(v: SubscriptionsView): SubscriptionsView {
  const alias = new Map(v.subscriptions.map((s, i) => [s.email, `Claude subscription ${i + 1}`]));
  const hide = (t: string) => [...alias].reduce((acc, [e, a]) => acc.split(e).join(a), t);
  return {
    ...v,
    subscriptions: v.subscriptions.map((s) => ({ ...s, email: alias.get(s.email)! })),
    fleet: { ...v.fleet, firstOutEmail: v.fleet.firstOutEmail ? alias.get(v.fleet.firstOutEmail) ?? null : null, headline: hide(v.fleet.headline) },
    gaps: v.gaps.map((g) => ({ ...g, text: hide(g.text), email: g.email ? alias.get(g.email) : undefined })),
    email: { ...v.email, to: v.email.to ? 'hidden' : '', smtp: { ...v.email.smtp, host: '', user: '', from: '' } },
    mail: v.mail.map((m) => ({ ...m, subject: hide(m.subject), error: m.error ? hide(m.error) : undefined })),
  };
}
