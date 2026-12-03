// Budgets par outil (USD, jour et mois). Avertissement seulement : le proxy ne bloque jamais une demande.
//
// `data/budgets.json` : {"photo-metadata": {"monthly_usd": 20, "daily_usd": 2}, "*": {"monthly_usd": 50}}
// La clé "*" s'applique aux outils qui n'ont pas de budget propre.
// Port of vvd-ai-proxy app/budgets.py.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const WARN_AT = 0.8;

export interface BudgetLimits {
  monthly_usd?: number;
  daily_usd?: number;
}

export interface BudgetStatus {
  state: 'none' | 'ok' | 'warn' | 'over';
  monthly_usd: number | null;
  daily_usd: number | null;
  spent_day: number;
  spent_month: number;
  ratio: number;
  inherited: boolean;
}

const LIMIT_KEYS = ['monthly_usd', 'daily_usd'] as const;

function round(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function isNil(v: unknown): v is null | undefined {
  return v === null || v === undefined;
}

function isDict(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export class Budgets {
  path: string;
  private data = new Map<string, BudgetLimits>();

  constructor(path: string) {
    this.path = path;
    this.load();
  }

  /** Reads the file; a missing or unreadable file gives an empty set of budgets. */
  load(): void {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.path, 'utf8'));
    } catch {
      raw = {};
    }
    const next = new Map<string, BudgetLimits>();
    if (isDict(raw)) {
      for (const [app, cfg] of Object.entries(raw)) {
        if (!isDict(cfg)) continue;
        const limits: BudgetLimits = {};
        for (const k of LIMIT_KEYS) {
          const v = cfg[k];
          if (!isNil(v)) limits[k] = Number(v);
        }
        next.set(app, limits);
      }
    }
    this.data = next;
  }

  all(): Record<string, BudgetLimits> {
    return Object.fromEntries([...this.data].map(([app, cfg]) => [app, { ...cfg }]));
  }

  /** The app's own budget, else the "*" fallback, else {}. */
  get(app: string): BudgetLimits {
    const own = this.data.get(app);
    if (own && Object.keys(own).length) return own;
    const fallback = this.data.get('*');
    if (fallback && Object.keys(fallback).length) return fallback;
    return {};
  }

  /** Sets both limits (a null or non-positive value drops that limit); both empty removes the app's budget. */
  set(app: string, monthly_usd: number | null | undefined, daily_usd: number | null | undefined): void {
    const cfg: BudgetLimits = {};
    if (!isNil(monthly_usd) && monthly_usd > 0) cfg.monthly_usd = Number(monthly_usd);
    if (!isNil(daily_usd) && daily_usd > 0) cfg.daily_usd = Number(daily_usd);
    if (Object.keys(cfg).length) this.data.set(app, cfg);
    else this.data.delete(app);
    this.save();
  }

  status(app: string, spentDay: number, spentMonth: number): BudgetStatus {
    const cfg = this.get(app);
    const ratios: number[] = [];
    if (cfg.monthly_usd) ratios.push(spentMonth / cfg.monthly_usd);
    if (cfg.daily_usd) ratios.push(spentDay / cfg.daily_usd);
    const ratio = ratios.length ? Math.max(...ratios) : 0;
    const state = ratios.length === 0 ? 'none' : ratio >= 1 ? 'over' : ratio >= WARN_AT ? 'warn' : 'ok';
    return {
      state,
      monthly_usd: cfg.monthly_usd ?? null,
      daily_usd: cfg.daily_usd ?? null,
      spent_day: round(spentDay, 4),
      spent_month: round(spentMonth, 4),
      ratio: round(ratio, 3),
      inherited: !this.data.has(app) && this.data.has('*'),
    };
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(Object.fromEntries(this.data), null, 2), 'utf8');
  }
}
