import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AccountSnapshot } from './accounts.ts';

/**
 * Monthly spend caps. Caps live in data/limits.json, which the dashboard edits:
 *   { "monthlyUsd": { "total": 100, "claude": 50, "codex": 30 }, "warnPercent": 80 }
 * Spend figures come from accounts that report one (today: `spendUsd` in data/manual.json). A cap with no figure
 * this month is "unknown", which never blocks work. A cap that is reached ("over") pauses the engines that draw on it
 * until the month ends or the cap is raised.
 */

export interface Limits {
  /** Cap in USD per provider ("claude", "codex", "antigravity", "openai", "cursor", ...) or "total" for everything together. */
  monthlyUsd: Record<string, number>;
  /** Percent of a cap at which it turns "warn". */
  warnPercent: number;
}
export type BudgetState = 'ok' | 'warn' | 'over' | 'unknown';
export interface Budget {
  key: string;
  limitUsd: number;
  spentUsd: number | null;
  percent: number | null;
  state: BudgetState;
  note: string | null;
}
export interface SpendReport {
  periodStart: number;
  periodEnd: number;
  lines: { provider: string; label: string; spentUsd: number; source: string; fetchedAt: number }[];
  budgets: Budget[];
  limits: Limits;
}

export const DEFAULT_WARN = 80;

export function monthStartUtc(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}
export function nextMonthUtc(now: number): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1);
}

/** Bad entries are dropped; keys are lower-cased. */
export function parseLimits(raw: unknown): Limits {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const caps = r.monthlyUsd && typeof r.monthlyUsd === 'object' ? (r.monthlyUsd as Record<string, unknown>) : {};
  const monthlyUsd: Record<string, number> = {};
  for (const [k, v] of Object.entries(caps)) if (typeof v === 'number' && Number.isFinite(v) && v >= 0 && k.trim()) monthlyUsd[k.trim().toLowerCase()] = v;
  const w = r.warnPercent;
  return { monthlyUsd, warnPercent: typeof w === 'number' && w > 0 && w <= 100 ? w : DEFAULT_WARN };
}

export const limitsFile = (home: string) => join(home, 'limits.json');
export function readLimits(home: string): Limits {
  try {
    return parseLimits(JSON.parse(readFileSync(limitsFile(home), 'utf8')));
  } catch {
    return parseLimits(null);
  }
}
export function writeLimits(home: string, l: Limits) {
  writeFileSync(limitsFile(home), JSON.stringify(parseLimits(l), null, 2) + '\n');
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function buildSpendReport(accounts: readonly AccountSnapshot[], limits: Limits, now = Date.now()): SpendReport {
  const start = monthStartUtc(now);
  // A figure fetched before this month began is last month's.
  const lines = accounts
    .filter((a) => a.status === 'ok' && a.spendUsd != null && Number.isFinite(a.spendUsd) && a.fetchedAt != null && a.fetchedAt >= start)
    .map((a) => ({ provider: a.provider as string, label: a.label, spentUsd: a.spendUsd!, source: a.source, fetchedAt: a.fetchedAt! }));
  const known = new Set(lines.map((l) => l.provider));
  const budgets: Budget[] = Object.entries(limits.monthlyUsd).map(([key, limitUsd]) => {
    const mine = key === 'total' ? lines : lines.filter((l) => l.provider === key);
    if (!mine.length) return { key, limitUsd, spentUsd: null, percent: null, state: 'unknown', note: 'no spend figure this month (add spendUsd to data/manual.json)' };
    const spentUsd = r2(mine.reduce((s, l) => s + l.spentUsd, 0));
    const percent = limitUsd > 0 ? Math.round((spentUsd / limitUsd) * 1000) / 10 : null;
    const state: BudgetState = spentUsd >= limitUsd ? 'over' : percent != null && percent >= limits.warnPercent ? 'warn' : 'ok';
    const missing = key === 'total' ? Object.keys(limits.monthlyUsd).filter((k) => k !== 'total' && !known.has(k)) : [];
    return { key, limitUsd, spentUsd, percent, state, note: missing.length ? `leaves out ${missing.join(', ')} (no figure)` : null };
  });
  return { periodStart: start, periodEnd: nextMonthUtc(now), lines, budgets, limits };
}

/** The worst cap that applies to these providers: their own caps and the total. "unknown" never blocks. */
export function budgetFor(report: SpendReport, providers: readonly string[]): Budget | null {
  let worst: Budget | null = null;
  const rank = { over: 3, warn: 2, ok: 1, unknown: 0 } as const;
  for (const b of report.budgets) {
    if (b.key !== 'total' && !providers.includes(b.key)) continue;
    if (!worst || rank[b.state] > rank[worst.state]) worst = b;
  }
  return worst;
}
