import type { ProviderStat } from './types.ts';
import { wilson } from './stats.ts';

/**
 * Per-provider history for the Providers tab overview. The request log keeps only the latest 500 calls
 * per provider, which for a busy provider is a few hours. So every call is also added to a small daily
 * roll-up that is kept for months. Pure functions: the Store owns the data, the server calls buildHistory.
 */

/** One provider on one UTC day. */
export interface DayRoll {
  n: number;
  ok: number;
  err: number;
  to: number;
  /** Sum of reply times of the calls that worked, and how many there were. */
  latSum: number;
  latN: number;
  tIn: number;
  tOut: number;
}
export type DailyRolls = Record<string, Record<string, DayRoll>>;

const DAY = 86_400_000;
/** Days of roll-up kept per provider. */
export const KEEP_DAYS = 120;
const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const blank = (): DayRoll => ({ n: 0, ok: 0, err: 0, to: 0, latSum: 0, latN: 0, tIn: 0, tOut: 0 });

/** Add one call to a bucket (a day of the roll-up, or a slice of the raw log). */
function addCall(d: DayRoll, s: ProviderStat): void {
  d.n++;
  if (s.outcome === 'success') {
    d.ok++;
    d.latSum += s.latencyMs;
    d.latN++;
  } else if (s.outcome === 'timeout') d.to++;
  else d.err++;
  d.tIn += s.tokensIn ?? 0;
  d.tOut += s.tokensOut ?? 0;
}

/** Add one call to the roll-up, and drop days older than KEEP_DAYS. */
export function rollStat(all: DailyRolls, provider: string, s: ProviderStat): void {
  const days = (all[provider] ??= {});
  addCall((days[dayKey(s.t)] ??= blank()), s);
  const old = dayKey(s.t - KEEP_DAYS * DAY);
  for (const k of Object.keys(days)) if (k < old) delete days[k];
}

/** Build the roll-up from an existing request log (first start after this feature arrived). */
export function backfill(logs: Record<string, ProviderStat[]> | undefined): DailyRolls {
  const all: DailyRolls = {};
  for (const [id, log] of Object.entries(logs ?? {})) for (const s of log) rollStat(all, id, s);
  return all;
}

export interface ProviderHistoryRow {
  id: string;
  calls: number;
  ok: number;
  errors: number;
  timeouts: number;
  /** ok / calls, null with no calls. */
  rate: number | null;
  /** Lower bound of the 95% interval on the success rate, so 2 of 2 does not beat 190 of 200. */
  score: number;
  /** Average reply time of the calls that worked. */
  avgMs: number | null;
  tokens: number;
  /** Per bucket (a day, or less when zoomed in), oldest first, parallel to `starts`. `rate7` trails 7 buckets. */
  perDay: { n: number[]; ok: number[]; tokens: number[]; rate7: (number | null)[] };
}
export interface ProviderHistory {
  /** Start of each bucket as an ISO string (a UTC day, YYYY-MM-DD, when `stepMs` is a day), oldest first. */
  days: string[];
  /** Start of each bucket in epoch ms, parallel to `days`. */
  starts: number[];
  /** Bucket length: a day, or 1 s to 12 h when there is not much history yet and the chart zooms in. */
  stepMs: number;
  /** Providers with at least one call in the window, best first. */
  providers: ProviderHistoryRow[];
}

/** Bucket lengths the chart may zoom to, finest first. */
export const ZOOM_STEPS = [1, 5, 15, 30, 60, 300, 900, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600].map((s) => s * 1000);
const MAX_BUCKETS = 48;
const MIN_BUCKETS = 12;
/** The day view never shows fewer days than this. */
const MIN_DAYS = 7;

/**
 * When all of the history is still in the raw request log (the daily roll-up holds no more calls than the log),
 * zoom the charts to just that span, in the finest bucket that fits in 48 columns. Null means use days.
 */
export function zoomWindow(all: DailyRolls | undefined, logs: Record<string, ProviderStat[]> | undefined, now: number): { stepMs: number; start: number } | null {
  if (!all || !logs) return null;
  let first = Infinity;
  for (const [id, byDay] of Object.entries(all)) {
    const days = Object.keys(byDay).filter((k) => byDay[k]!.n > 0).sort();
    if (!days.length) continue;
    const log = logs[id] ?? [];
    const rolled = days.reduce((n, k) => n + byDay[k]!.n, 0);
    // The log must reach back to the first day the roll-up has, and hold nearly every call (a call or two may have scrolled out since).
    if (!log.length || dayKey(Math.min(...log.map((s) => s.t))) > days[0]! || rolled - log.length > Math.max(2, rolled / 100)) return null;
    for (const s of log) first = Math.min(first, s.t);
  }
  if (!Number.isFinite(first)) return null;
  const stepMs = ZOOM_STEPS.find((st) => (now - first) / st <= MAX_BUCKETS - 1);
  if (!stepMs) return null;
  const end = Math.floor(now / stepMs) * stepMs;
  return { stepMs, start: Math.min(Math.floor(first / stepMs) * stepMs, end - (MIN_BUCKETS - 1) * stepMs) };
}

export function buildHistory(all: DailyRolls | undefined, now = Date.now(), span = 30, logs?: Record<string, ProviderStat[]>): ProviderHistory {
  const zoom = zoomWindow(all, logs, now);
  const stepMs = zoom?.stepMs ?? DAY;
  // Few days of history: show a week or so, not 30 days that are mostly empty.
  const firstDay = Object.values(all ?? {}).flatMap((byDay) => Object.keys(byDay).filter((k) => byDay[k]!.n > 0)).sort()[0];
  const shown = firstDay ? Math.min(span, Math.max(MIN_DAYS, Math.floor((now - Date.parse(firstDay + 'T00:00:00Z')) / DAY) + 1)) : span;
  const start = zoom?.start ?? Math.floor(now / DAY) * DAY - (shown - 1) * DAY;
  const count = zoom ? Math.floor((Math.floor(now / stepMs) * stepMs - start) / stepMs) + 1 : shown;
  const starts = Array.from({ length: count }, (_, i) => start + i * stepMs);
  const days = starts.map((t) => (zoom ? new Date(t).toISOString() : dayKey(t)));
  const rows: ProviderHistoryRow[] = [];
  for (const [id, byDay] of Object.entries(all ?? {})) {
    let roll: DayRoll[];
    if (zoom) {
      roll = starts.map(blank);
      for (const s of logs![id] ?? []) {
        const b = roll[Math.floor((s.t - start) / stepMs)];
        if (b) addCall(b, s);
      }
    } else roll = days.map((d) => byDay[d] ?? blank());
    const calls = roll.reduce((s, d) => s + d.n, 0);
    if (!calls) continue;
    const ok = roll.reduce((s, d) => s + d.ok, 0);
    const latN = roll.reduce((s, d) => s + d.latN, 0);
    rows.push({
      id,
      calls,
      ok,
      errors: roll.reduce((s, d) => s + d.err, 0),
      timeouts: roll.reduce((s, d) => s + d.to, 0),
      rate: ok / calls,
      score: wilson(ok, calls),
      avgMs: latN ? Math.round(roll.reduce((s, d) => s + d.latSum, 0) / latN) : null,
      tokens: roll.reduce((s, d) => s + d.tIn + d.tOut, 0),
      perDay: {
        n: roll.map((d) => d.n),
        ok: roll.map((d) => d.ok),
        tokens: roll.map((d) => d.tIn + d.tOut),
        // Over this bucket and the 6 before it, so one with a single call does not swing the line.
        rate7: roll.map((_, i) => {
          const w = roll.slice(Math.max(0, i - 6), i + 1);
          const n = w.reduce((s, d) => s + d.n, 0);
          return n ? w.reduce((s, d) => s + d.ok, 0) / n : null;
        }),
      },
    });
  }
  rows.sort((a, b) => b.score - a.score || b.calls - a.calls || a.id.localeCompare(b.id));
  return { days, starts, stepMs, providers: rows };
}
