import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AccountSnapshot, AccountSource, WindowUsage } from './accounts.ts';

/**
 * Usage over time (data/history.json) and what follows from it. A trend is always an estimate and says so.
 * Samples keep where the number came from and when the provider was asked.
 */

export interface Sample {
  account: string;
  window: string;
  at: number;
  usedPercent: number;
  resetsAt: number | null;
  source: AccountSource;
  fetchedAt: number | null;
}

export interface Trend {
  account: string;
  window: string;
  latestPercent: number;
  source: AccountSource;
  fetchedAt: number | null;
  estimate: true;
  /** Percentage points per hour since the last reset. null with too few samples. */
  burnPerHour: number | null;
  /** When the window would reach 100% at that rate. */
  limitAt: number | null;
  limitBeforeReset: boolean | null;
}

const MAX_AGE = 14 * 86_400_000;
const MAX_PER_SERIES = 500;
const MIN_GAP = 5 * 60_000;
const MIN_SPAN = 10 * 60_000;
const RESET_DROP = 5;

const key = (s: { account: string; window: string }) => `${s.account}|${s.window}`;

export function addSamples(old: Sample[], accounts: AccountSnapshot[], now: number): Sample[] {
  const last = new Map<string, number>();
  for (const s of old) last.set(key(s), Math.max(last.get(key(s)) ?? 0, s.at));
  const added: Sample[] = [];
  for (const a of accounts) {
    if (a.status !== 'ok' || a.stale) continue;
    for (const w of a.windows) {
      if (w.usedPercent == null) continue;
      const s: Sample = { account: a.id, window: w.label, at: now, usedPercent: w.usedPercent, resetsAt: w.resetsAt, source: a.source, fetchedAt: a.fetchedAt };
      const prev = last.get(key(s));
      if (prev === undefined || now - prev >= MIN_GAP) added.push(s);
    }
  }
  const all = [...old, ...added].filter((s) => now - s.at <= MAX_AGE);
  const count = new Map<string, number>();
  return all
    .reverse()
    .filter((s) => {
      const n = (count.get(key(s)) ?? 0) + 1;
      count.set(key(s), n);
      return n <= MAX_PER_SERIES;
    })
    .reverse();
}

export function trends(samples: Sample[]): Trend[] {
  const groups = new Map<string, Sample[]>();
  for (const s of [...samples].sort((a, b) => a.at - b.at)) groups.set(key(s), [...(groups.get(key(s)) ?? []), s]);
  return [...groups.values()].map((series) => {
    let start = 0;
    for (let i = 1; i < series.length; i++) {
      const p = series[i - 1]!;
      if (p.usedPercent - series[i]!.usedPercent >= RESET_DROP || (p.resetsAt != null && series[i]!.at >= p.resetsAt)) start = i;
    }
    const pts = series.slice(start);
    const end = pts.at(-1)!;
    const out: Trend = { account: end.account, window: end.window, latestPercent: end.usedPercent, source: end.source, fetchedAt: end.fetchedAt, estimate: true, burnPerHour: null, limitAt: null, limitBeforeReset: null };
    if (pts.length < 3 || end.at - pts[0]!.at < MIN_SPAN) return out;
    // Least-squares slope in points per hour.
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const p of pts) {
      const x = (p.at - pts[0]!.at) / 3_600_000;
      sx += x;
      sy += p.usedPercent;
      sxx += x * x;
      sxy += x * p.usedPercent;
    }
    const den = pts.length * sxx - sx * sx;
    const burn = den === 0 ? 0 : (pts.length * sxy - sx * sy) / den;
    out.burnPerHour = Math.round(burn * 100) / 100;
    if (burn <= 0 || end.usedPercent >= 100) return out;
    // From the last sample, not from now, so a stale sample is not projected as fresh.
    out.limitAt = Math.round(end.at + ((100 - end.usedPercent) / burn) * 3_600_000);
    out.limitBeforeReset = end.resetsAt == null ? null : out.limitAt < end.resetsAt;
    return out;
  });
}

export function readHistory(home: string): Sample[] {
  try {
    const v = JSON.parse(readFileSync(join(home, 'history.json'), 'utf8')) as { samples?: Sample[] };
    return Array.isArray(v.samples) ? v.samples.filter((s) => typeof s?.account === 'string' && Number.isFinite(s.at) && Number.isFinite(s.usedPercent)) : [];
  } catch {
    return [];
  }
}

export function recordHistory(home: string, accounts: AccountSnapshot[], now = Date.now()): Sample[] {
  const next = addSamples(readHistory(home), accounts, now);
  const file = join(home, 'history.json');
  writeFileSync(`${file}.tmp`, JSON.stringify({ version: 1, samples: next }));
  renameSync(`${file}.tmp`, file);
  return next;
}

// ── transitions worth telling you about ──

export interface Alert {
  kind: 'warn' | 'limit' | 'reset';
  account: string;
  label: string;
  window: string;
  usedPercent: number | null;
  resetsAt: number | null;
}

/** What changed between two polls: crossing 90%, reaching 100%, or a window starting over. */
export function transitions(prev: AccountSnapshot[], next: AccountSnapshot[], now = Date.now(), warnAt = 90): Alert[] {
  const out: Alert[] = [];
  for (const a of next) {
    const before = prev.find((p) => p.id === a.id);
    if (!before || before.status !== 'ok' || a.status !== 'ok') continue;
    for (const w of a.windows) {
      const p: WindowUsage | undefined = before.windows.find((x) => x.label === w.label);
      if (!p) continue;
      const alert = (kind: Alert['kind']) => out.push({ kind, account: a.id, label: a.label, window: w.label, usedPercent: w.usedPercent, resetsAt: w.resetsAt });
      const movedOn = p.resetsAt != null && p.resetsAt <= now && (w.resetsAt == null || w.resetsAt > p.resetsAt);
      const dropped = p.usedPercent != null && w.usedPercent != null && p.usedPercent >= 90 && w.usedPercent < p.usedPercent - 25;
      if (movedOn || dropped) alert('reset');
      else if (p.usedPercent != null && w.usedPercent != null) {
        if (p.usedPercent < 100 && w.usedPercent >= 100) alert('limit');
        else if (p.usedPercent < warnAt && w.usedPercent >= warnAt) alert('warn');
      }
    }
  }
  return out;
}
