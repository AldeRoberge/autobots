import type { ProviderStat, Task } from './types.ts';

/**
 * Numbers for the Statistics tab. Pure: finished attempts and the provider call log in, plain numbers out.
 * Everything is measured on this computer. The claude and codex CLIs report no tokens, so the token charts
 * cover the built-in agent's providers only (the tab says so).
 */

export interface EngineStat {
  engine: string;
  runs: number;
  delivered: number;
  /** Delivered with the repo's checks passing. */
  verified: number;
  rate: number;
  /** Lower bound of the 95% Wilson interval: 2 of 2 does not beat 90 of 100. */
  score: number;
  avgMs: number | null;
}
export interface DayStat {
  /** UTC day, YYYY-MM-DD. */
  day: string;
  runs: number;
  delivered: number;
  verified: number;
  /** Over this day and the 6 before it, so a day with one run does not swing the line. null without runs. */
  rate7: number | null;
  quality7: number | null;
  tokensIn: number;
  tokensOut: number;
  /** Some token counts that day were estimated (the provider did not report them). */
  tokensEst: boolean;
  calls: number;
}
export interface Stats {
  totals: { runs: number; delivered: number; verified: number; rate: number | null; quality: number | null; tokensIn: number; tokensOut: number; calls: number };
  engines: EngineStat[];
  days: DayStat[];
  /** The call log is capped per provider, so older days may be missing calls. */
  callsSince: number | null;
}

const DAY = 86_400_000;
/** Outcomes that say something about quality. Cancelled, interrupted and conflicts do not. */
const COUNTED = new Set(['delivered', 'no-change', 'verify-failed', 'engine-error']);
const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function wilson(ok: number, n: number): number {
  if (n <= 0) return 0;
  const z = 1.96;
  const p = ok / n;
  const d = 1 + (z * z) / n;
  const centre = p + (z * z) / (2 * n);
  const margin = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return Math.max(0, (centre - margin) / d);
}

export function buildStats(tasks: readonly Task[], calls: Record<string, ProviderStat[]> | undefined, now = Date.now(), days = 30): Stats {
  const runs = tasks.flatMap((t) => t.attempts).filter((a) => a.outcome && COUNTED.has(a.outcome));
  const ok = (a: (typeof runs)[number]) => a.outcome === 'delivered';
  const good = (a: (typeof runs)[number]) => ok(a) && a.verified === true;

  const byEngine = new Map<string, typeof runs>();
  for (const a of runs) byEngine.set(a.engine, [...(byEngine.get(a.engine) ?? []), a]);
  const engines = [...byEngine.entries()]
    .map(([engine, list]) => {
      const delivered = list.filter(ok).length;
      const timed = list.filter((a) => a.endedAt != null && a.endedAt >= a.startedAt);
      return {
        engine,
        runs: list.length,
        delivered,
        verified: list.filter(good).length,
        rate: delivered / list.length,
        score: wilson(delivered, list.length),
        avgMs: timed.length ? Math.round(timed.reduce((s, a) => s + (a.endedAt! - a.startedAt), 0) / timed.length) : null,
      };
    })
    .sort((a, b) => b.score - a.score || b.runs - a.runs || a.engine.localeCompare(b.engine));

  const start = Math.floor(now / DAY) * DAY - (days - 1) * DAY;
  const series: DayStat[] = Array.from({ length: days }, (_, i) => ({ day: dayKey(start + i * DAY), runs: 0, delivered: 0, verified: 0, rate7: null, quality7: null, tokensIn: 0, tokensOut: 0, tokensEst: false, calls: 0 }));
  const by = new Map(series.map((d) => [d.day, d]));
  for (const a of runs) {
    const d = by.get(dayKey(a.endedAt ?? a.startedAt));
    if (!d) continue;
    d.runs++;
    if (ok(a)) d.delivered++;
    if (good(a)) d.verified++;
  }
  const all = Object.values(calls ?? {}).flat();
  for (const c of all) {
    const d = by.get(dayKey(c.t));
    if (!d) continue;
    d.calls++;
    d.tokensIn += c.tokensIn ?? 0;
    d.tokensOut += c.tokensOut ?? 0;
    if (c.tokensEst) d.tokensEst = true;
  }
  series.forEach((d, i) => {
    const w = series.slice(Math.max(0, i - 6), i + 1);
    const n = w.reduce((s, x) => s + x.runs, 0);
    if (n) {
      d.rate7 = w.reduce((s, x) => s + x.delivered, 0) / n;
      d.quality7 = w.reduce((s, x) => s + x.verified, 0) / n;
    }
  });

  const delivered = runs.filter(ok).length;
  const verified = runs.filter(good).length;
  return {
    totals: {
      runs: runs.length,
      delivered,
      verified,
      rate: runs.length ? delivered / runs.length : null,
      quality: runs.length ? verified / runs.length : null,
      tokensIn: all.reduce((s, c) => s + (c.tokensIn ?? 0), 0),
      tokensOut: all.reduce((s, c) => s + (c.tokensOut ?? 0), 0),
      calls: all.length,
    },
    engines,
    days: series,
    callsSince: all.length ? Math.min(...all.map((c) => c.t)) : null,
  };
}
