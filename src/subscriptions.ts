import { readFileSync, renameSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { AccountSnapshot, WindowUsage } from './accounts.ts';
import type { Sample } from './history.ts';

/**
 * The Subscriptions dashboard: every Claude, Codex (ChatGPT), Cursor and Antigravity subscription you expect to have, how
 * much of each is left, how fast it is being used and when it would run out at that pace.
 *
 * The numbers are the ones the Accounts watcher already reads: Anthropic's 5-hour and 7-day windows, ChatGPT's 5-hour and
 * weekly windows for Codex, Cursor's billing cycle, and Antigravity's quotas read from the running app (or typed into
 * data/manual.json). Each subscription is judged by its main window (the week, or Cursor's month). Nothing here is measured that the provider did
 * not report: the rate and the run-out time are projections, and say so. An account that is expected but not signed in yet
 * is listed as a gap, never as 0% used.
 *
 * data/subscriptions.json, edited from the dashboard (a bare address is a Claude account):
 *   { "expected": ["you@example.com", { "provider": "cursor", "email": "you@example.com" }, ...],
 *     "email": { "to": "you@example.com", "enabled": true, "thresholds": [50, 75, 90], "digest": "daily", "digestHour": 8, "perAccount": true },
 *     "smtp": { "host": "smtp.gmail.com", "port": 465, "security": "tls", "user": "you@example.com", "pass": "app password", "from": "you@example.com" } }
 * The SMTP password stays in that file (owner-only) and is never sent to a browser. AUTOBOTS_SMTP_URL
 * (smtps://user:pass@host:465 or smtp://user:pass@host:587) wins over the file.
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** How long the fixed windows providers report last, to know where a cycle started. Monthly ones are worked out on the calendar. */
export const WINDOW_MS: Record<string, number> = { '5-hour': 5 * HOUR, '7-day': 7 * DAY, '7-day Opus': 7 * DAY, Weekly: 7 * DAY, Daily: DAY };
/** Claude's weekly window. The 5-hour one refills within the session. */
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

// ───────────────────────── providers ─────────────────────────

/** The subscriptions this tab follows. Codex is the ChatGPT plan; Antigravity has no public usage API and is read from the running app. */
export type SubProvider = 'claude' | 'codex' | 'cursor' | 'antigravity';
export const SUB_PROVIDERS: SubProvider[] = ['claude', 'codex', 'cursor', 'antigravity'];
export const PROVIDER_NAME: Record<SubProvider, string> = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', antigravity: 'Antigravity' };
/** The window each provider's subscription is judged by, in order of preference. Other providers fall back on the label. */
const MAIN_WINDOW: Record<SubProvider, string[]> = { claude: ['7-day'], codex: ['Weekly'], cursor: ['Billing cycle'], antigravity: [] };
/** The OpenAI API accounts are a spend, not a subscription: they stay on the Providers tab. */
export const subProvider = (p: string): SubProvider | null => (SUB_PROVIDERS.includes(p as SubProvider) ? (p as SubProvider) : null);

export type Period = 'week' | 'month' | 'day' | 'session' | 'cycle';
/** What a window's label says about its length. */
export function windowPeriod(label: string): Period {
  if (/^5-hour$|hour/i.test(label)) return 'session';
  if (/7-day|week/i.test(label)) return 'week';
  if (/month|billing/i.test(label)) return 'month';
  if (/^daily$|^day$|24-hour/i.test(label)) return 'day';
  return 'cycle';
}
/** When the cycle that ends at `resetsAt` began: the window length back, or one calendar month back. null when unknown. */
export function windowStart(label: string, resetsAt: number | null): number | null {
  if (resetsAt == null) return null;
  const len = WINDOW_MS[label];
  if (len) return resetsAt - len;
  const p = windowPeriod(label);
  if (p === 'week') return resetsAt - 7 * DAY;
  if (p === 'day') return resetsAt - DAY;
  if (p === 'month') {
    const d = new Date(resetsAt);
    d.setMonth(d.getMonth() - 1);
    return d.getTime();
  }
  return null;
}
/** The window a subscription is judged by: the provider's own, else the weekly-looking one, else a monthly one, else the first with a number. */
export function mainWindow(provider: SubProvider, windows: readonly WindowUsage[]): WindowUsage | undefined {
  for (const label of MAIN_WINDOW[provider]) {
    const w = windows.find((x) => x.label === label);
    if (w) return w;
  }
  const known = windows.filter((w) => w.usedPercent != null && windowPeriod(w.label) !== 'session');
  // Antigravity reports one weekly quota per model family: the most used one is the one that runs out first.
  const most = (p: Period) => known.filter((w) => windowPeriod(w.label) === p).sort((a, b) => b.usedPercent! - a.usedPercent!)[0];
  return most('week') ?? most('month') ?? known[0];
}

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
/** One account you pay for, by the address it signs in with. */
export interface Expected {
  provider: SubProvider;
  email: string;
}
export interface SubscriptionsFile {
  expected: Expected[];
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
  // A bare address is a Claude account (the file's first format); { provider, email } names another provider.
  const expected = (Array.isArray(r.expected) ? r.expected : []).flatMap((e): Expected[] => {
    const s = str(typeof e === 'string' ? e : rec(e).email).toLowerCase();
    const provider = typeof e === 'string' ? 'claude' : subProvider(str(rec(e).provider).toLowerCase() || 'claude');
    if (!provider || !isEmail(s) || seen.has(`${provider}|${s}`)) return [];
    seen.add(`${provider}|${s}`);
    return [{ provider, email: s }];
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
  provider: SubProvider;
  /** The email you listed, or the account's own label for one you did not list. */
  email: string;
  /** The watcher's id ("claude:cli", "claude:0", "codex:cli", "cursor:0", or a manual entry's), null when not linked. */
  accountId: string | null;
  expected: boolean;
  state: SubState;
  plan: string | null;
  error: string | null;
  fetchedAt: number | null;
  source: string | null;
  /** The main window: the week for Claude, Codex and most Antigravity entries, the billing cycle (a month) for Cursor. */
  weekly: WindowStat | null;
  /** How long that main window is, for the wording ("left this week", "left this month"). */
  period: Period | null;
  session: WindowStat | null;
  opus: WindowStat | null;
  /** Use of the main window over the current cycle: [time, percent used], oldest first, for the chart. */
  series: [number, number][];
}

export type Level = 'no-data' | 'ok' | 'watch' | 'slow-down' | 'out';
/** One provider's subscriptions together, for the hero's breakdown. */
export interface ProviderFleet extends Fleet {
  provider: SubProvider;
  name: string;
  /** Every subscription of this provider on the page, counted or not. */
  total: number;
}

export interface Fleet {
  /** Subscriptions with numbers, counted in the totals. */
  counted: number;
  expected: number;
  /** Average percent used of each counted subscription's main window: "you've used 52% of all your subscriptions". */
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
  provider?: SubProvider;
}

export interface SubscriptionsView {
  now: number;
  subscriptions: Subscription[];
  /** Every subscription together. */
  fleet: Fleet;
  /** Each provider with at least one subscription on the page, in SUB_PROVIDERS order. */
  providers: ProviderFleet[];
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
  const fresh = w.resetsAt != null && w.resetsAt <= now;
  const used = fresh ? 0 : clampPct(w.usedPercent);
  const startsAt = fresh ? null : windowStart(w.label, w.resetsAt);
  const len = startsAt != null && w.resetsAt != null ? w.resetsAt - startsAt : null;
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
  const st = subs.map(({ email, w }) => ({ email, used: w.usedPercent, rate: w.ratePerHour ?? 0, reset: w.resetsAt, len: w.resetsAt != null && w.startsAt != null ? w.resetsAt - w.startsAt : 7 * DAY }));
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

const PERIOD_WORD: Record<Period, string> = { week: 'week', month: 'month', day: 'day', session: 'session', cycle: 'cycle' };

/** The totals, projection, level and headline of a set of subscriptions. `noun` is "subscription" or "Cursor subscription". */
function summarize(subs: readonly Subscription[], expected: number, now: number, noun: string): Fleet {
  // Totals count subscriptions with a main-window number; an account with an error keeps its last good numbers, which still count.
  const counted = subs.filter((s) => s.weekly && s.state !== 'not-linked');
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
  // On the all-providers headline, the provider says which of the same address's subscriptions is meant.
  const mixed = noun === 'subscription' && new Set(subs.map((s) => s.provider)).size > 1;
  const who = (s: Subscription) => (mixed ? `${s.email} (${PROVIDER_NAME[s.provider]})` : s.email);

  let level: Level = 'no-data';
  let headline = `No ${noun} has reported usage yet.`;
  if (counted.length && usedPercent != null) {
    const allOut = counted.every((s) => s.weekly!.usedPercent >= 100);
    const ahead = pacePercent != null && usedPercent - pacePercent >= 10;
    const someBeforeReset = counted.some((s) => s.weekly!.outBeforeReset);
    if (allOut) {
      level = 'out';
      headline = `Every ${noun} is used up.${nextResetAt ? ` The first one refills ${fmtDay(nextResetAt, now)}.` : ''}`;
    } else if (proj.allOutAt != null || ahead) {
      level = 'slow-down';
      headline = proj.allOutAt != null
        ? `Slow down: at this pace every ${noun} is used up ${fmtDay(proj.allOutAt, now)}.`
        : `Slow down: ${Math.round(usedPercent)}% used, ${Math.round(usedPercent - pacePercent!)} points ahead of an even pace.`;
    } else if (someBeforeReset) {
      level = 'watch';
      const first = counted.filter((s) => s.weekly!.outBeforeReset).sort((a, b) => a.weekly!.runsOutAt! - b.weekly!.runsOutAt!)[0]!;
      headline = `On track overall, but ${who(first)} runs out ${fmtDay(first.weekly!.runsOutAt!, now)}, before it resets.`;
    } else {
      level = 'ok';
      headline = `On track: ${Math.round(100 - usedPercent)}% left across ${counted.length} ${noun}${counted.length === 1 ? '' : 's'}, and none runs out before it resets.`;
    }
  }
  return { counted: counted.length, expected, usedPercent, leftPercent: usedPercent == null ? null : round1(100 - usedPercent), pacePercent, ratePerHour, ...proj, nextResetAt, level, headline };
}

export function buildSubscriptions(accounts: readonly AccountSnapshot[], samples: readonly Sample[], file: SubscriptionsFile, now: number, env: NodeJS.ProcessEnv = process.env, mail: MailLogEntry[] = []): SubscriptionsView {
  const key = (provider: string, email: string) => `${provider}|${email.toLowerCase()}`;
  const tracked = accounts.flatMap((a) => {
    const provider = subProvider(a.provider);
    return provider ? [{ provider, a }] : [];
  });
  const byKey = new Map(tracked.filter(({ a }) => a.label.includes('@')).map(({ provider, a }) => [key(provider, a.label), a]));
  const listed = new Set(file.expected.map((e) => key(e.provider, e.email)));
  const rows: { provider: SubProvider; email: string; expected: boolean; a: AccountSnapshot | undefined }[] = file.expected.map((e) => ({ provider: e.provider, email: e.email, expected: true, a: byKey.get(key(e.provider, e.email)) }));
  // An account that did not say who it is (Antigravity when the app reports no address, a CLI without a profile) is paired
  // with the first listed account of its provider that found no match, rather than showing a gap and a stranger side by side.
  const paired = new Set<AccountSnapshot>();
  for (const r of rows) {
    if (r.a) continue;
    const anon = tracked.find(({ provider, a }) => provider === r.provider && !a.label.includes('@') && !paired.has(a));
    if (anon) {
      r.a = anon.a;
      paired.add(anon.a);
    }
  }
  // A signed-in account you did not list still counts: it is a subscription autobots can use.
  rows.push(...tracked.filter(({ provider, a }) => !paired.has(a) && !listed.has(key(provider, a.label))).map(({ provider, a }) => ({ provider, email: a.label, expected: false, a })));

  const subscriptions: Subscription[] = rows.map(({ provider, email, expected, a }) => {
    if (!a) return { provider, email, accountId: null, expected, state: 'not-linked', plan: null, error: null, fetchedAt: null, source: null, weekly: null, period: null, session: null, opus: null, series: [] };
    const stat = (w: WindowUsage | undefined) => (w ? windowStat(w, cycleSeries(samples, a.id, w.label, windowStart(w.label, w.resetsAt)), now) : null);
    const main = mainWindow(provider, a.windows);
    const weekly = stat(main);
    const series = weekly && main && !weekly.fresh ? cycleSeries(samples, a.id, main.label, weekly.startsAt) : [];
    // The live reading is the newest point, even when history has not caught up with it yet.
    if (weekly && !weekly.fresh && a.fetchedAt != null && main?.usedPercent != null && (!series.length || series.at(-1)![0] < a.fetchedAt)) series.push([a.fetchedAt, main.usedPercent]);
    const state: SubState = a.status === 'ok' ? 'live' : a.status === 'auth-required' ? 'needs-signin' : 'error';
    const session = a.windows.find((w) => w !== main && windowPeriod(w.label) === 'session');
    const opus = a.windows.find((w) => w !== main && w.label === '7-day Opus');
    return { provider, email, accountId: a.id, expected, state, plan: a.plan, error: a.error, fetchedAt: a.fetchedAt, source: a.source, weekly, period: main ? windowPeriod(main.label) : null, session: stat(session), opus: stat(opus), series };
  });

  const fleet = summarize(subscriptions, file.expected.length, now, 'subscription');
  const providers: ProviderFleet[] = SUB_PROVIDERS.flatMap((p) => {
    const mine = subscriptions.filter((s) => s.provider === p);
    if (!mine.length) return [];
    return [{ ...summarize(mine, file.expected.filter((e) => e.provider === p).length, now, `${PROVIDER_NAME[p]} subscription`), provider: p, name: PROVIDER_NAME[p], total: mine.length }];
  });

  const { smtp, source } = activeSmtp(file, env);
  const gaps: Gap[] = [];
  if (!file.expected.length) gaps.push({ kind: 'no-expected', text: 'List the accounts you pay for (Claude, Codex, Cursor, Antigravity), so a missing one shows up here instead of silently not counting.' });
  for (const s of subscriptions) {
    const name = `${s.email} (${PROVIDER_NAME[s.provider]})`;
    const unlinked = s.provider === 'antigravity' ? 'has not been seen in the Antigravity app on this computer' : s.provider === 'cursor' ? 'is not added to autobots' : 'is not signed in to autobots';
    if (s.state === 'not-linked') gaps.push({ kind: 'not-linked', email: s.email, provider: s.provider, text: `${name} ${unlinked}, so its usage is unknown and not in the totals.` });
    else if (s.state === 'needs-signin') gaps.push({ kind: 'needs-signin', email: s.email, provider: s.provider, text: `${name} is signed out, so these are its last numbers. Sign in again to update them.` });
    else if (s.state === 'error') gaps.push({ kind: 'error', email: s.email, provider: s.provider, text: `${name} could not be read (${(s.error ?? 'unknown error').replace(/\.\s*$/, '')}). Its last good numbers are shown.` });
  }
  const counted = subscriptions.filter((s) => s.weekly && s.state !== 'not-linked');
  if (counted.length && counted.every((s) => s.weekly!.rateBasis !== 'recent')) gaps.push({ kind: 'little-history', text: 'Rates are the average since each cycle started. After a few hours of readings they follow the last 24 hours instead.' });
  if (!file.email.to) gaps.push({ kind: 'no-email-to', text: 'No address to email usage updates to.' });
  if (!smtp) gaps.push({ kind: 'no-smtp', text: 'No mail server set, so usage emails cannot be sent.' });

  return {
    now,
    subscriptions,
    fleet,
    providers,
    gaps,
    email: {
      ...file.email,
      smtp: { configured: !!smtp && !!smtp.from, source, host: smtp?.host ?? '', port: smtp?.port ?? null, security: smtp?.security ?? null, user: smtp?.user ?? '', from: smtp?.from ?? '', hasPassword: !!smtp?.pass },
    },
    mail: mail.slice(-20),
  };
}

/** "left this week", "left this month": how a subscription's main window reads. */
export const periodWord = (p: Period | null) => PERIOD_WORD[p ?? 'week'];

/** What the hosted read-only copy may show: no email addresses, no mail settings. */
export function sanitizeSubscriptions(v: SubscriptionsView): SubscriptionsView {
  // Numbered per provider ("Cursor subscription 2"). The same address can be on two providers: free text uses its first alias.
  const n: Partial<Record<SubProvider, number>> = {};
  const rowAlias = v.subscriptions.map((s) => `${PROVIDER_NAME[s.provider]} subscription ${(n[s.provider] = (n[s.provider] ?? 0) + 1)}`);
  const alias = new Map<string, string>();
  v.subscriptions.forEach((s, i) => alias.has(s.email) || alias.set(s.email, rowAlias[i]!));
  const hide = (t: string) => [...alias].reduce((acc, [e, a]) => acc.split(e).join(a), t);
  return {
    ...v,
    subscriptions: v.subscriptions.map((s, i) => ({ ...s, email: rowAlias[i]! })),
    fleet: { ...v.fleet, firstOutEmail: v.fleet.firstOutEmail ? alias.get(v.fleet.firstOutEmail) ?? null : null, headline: hide(v.fleet.headline) },
    providers: v.providers.map((p) => ({ ...p, firstOutEmail: p.firstOutEmail ? alias.get(p.firstOutEmail) ?? null : null, headline: hide(p.headline) })),
    gaps: v.gaps.map((g) => ({ ...g, text: hide(g.text), email: g.email ? alias.get(g.email) : undefined })),
    email: { ...v.email, to: v.email.to ? 'hidden' : '', smtp: { ...v.email.smtp, host: '', user: '', from: '' } },
    mail: v.mail.map((m) => ({ ...m, subject: hide(m.subject), error: m.error ? hide(m.error) : undefined })),
  };
}
