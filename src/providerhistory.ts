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

/** Add one call to the roll-up, and drop days older than KEEP_DAYS. */
export function rollStat(all: DailyRolls, provider: string, s: ProviderStat): void {
  const days = (all[provider] ??= {});
  const d = (days[dayKey(s.t)] ??= blank());
  d.n++;
  if (s.outcome === 'success') {
    d.ok++;
    d.latSum += s.latencyMs;
    d.latN++;
  } else if (s.outcome === 'timeout') d.to++;
  else d.err++;
  d.tIn += s.tokensIn ?? 0;
  d.tOut += s.tokensOut ?? 0;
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
  /** Per day, oldest first, parallel to `days`. */
  perDay: { n: number[]; ok: number[]; tokens: number[]; rate7: (number | null)[] };
}
export interface ProviderHistory {
  /** UTC days, YYYY-MM-DD, oldest first. */
  days: string[];
  /** Providers with at least one call in the window, best first. */
  providers: ProviderHistoryRow[];
}

export function buildHistory(all: DailyRolls | undefined, now = Date.now(), span = 30): ProviderHistory {
  const start = Math.floor(now / DAY) * DAY - (span - 1) * DAY;
  const days = Array.from({ length: span }, (_, i) => dayKey(start + i * DAY));
  const rows: ProviderHistoryRow[] = [];
  for (const [id, byDay] of Object.entries(all ?? {})) {
    const roll = days.map((d) => byDay[d] ?? blank());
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
        // Over this day and the 6 before it, so a day with one call does not swing the line.
        rate7: roll.map((_, i) => {
          const w = roll.slice(Math.max(0, i - 6), i + 1);
          const n = w.reduce((s, d) => s + d.n, 0);
          return n ? w.reduce((s, d) => s + d.ok, 0) / n : null;
        }),
      },
    });
  }
  rows.sort((a, b) => b.score - a.score || b.calls - a.calls || a.id.localeCompare(b.id));
  return { days, providers: rows };
}
