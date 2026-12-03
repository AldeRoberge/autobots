import { existsSync, readFileSync } from 'node:fs';
import { dayOf } from './requests.ts';
import type { RequestEntry } from './requests.ts';

// Cost, summary and audit reports over the request journal. Ported from vvd-ai-proxy's app/main.py routes
// /api/costs, /api/summary, /api/apps/{app}/usage and /api/audit. /api/savings and its human-minutes estimator are
// not ported. Everything here is a pure function of plain data: the only disk access is readJournalEntries.
//
// Field mapping from the proxy (which kept its own store) to the autobots journal (RequestEntry in requests.ts):
//   proxy t_done          -> endedAt ?? startedAt (milliseconds since epoch, not seconds)
//   proxy provider        -> provider; "(none)" when no provider answered (the journal leaves it unset)
//   proxy model           -> usedModel ?? model (the model that answered, else the one asked for)
//   proxy cost_usd        -> costUsd ?? 0
//   proxy tokens_in/out   -> tokensIn/tokensOut ?? 0
//   proxy duration_s      -> durationMs
//   proxy state           -> status (the journal has no separate state field)
//   proxy error kind      -> error?.kind
// The proxy's `method`, `path` and `t_received` have no journal equivalent (the journal only records the
// /v1/chat/completions calls); they are omitted from the audit's recent samples and `startedAt` is used instead.
// The proxy's local-model query (`_models_info`) and budgets/credits live outside the journal, so they come in
// as arguments. The proxy's all-time totals were spread flat from its store; here they are nested under `all_time`.

const NO_PROVIDER = '(none)';

/** One app's budget status, as produced by the budgets module: `{ [app]: BudgetState }`. */
export interface BudgetState {
  state: string;
  monthly_usd: number | null;
  daily_usd: number | null;
  spent_day: number;
  spent_month: number;
  ratio: number | null;
}

/** One provider's credit status: `{ [provider]: CreditState }`. */
export interface CreditState {
  state: string;
  remaining_usd: number | null;
  warn_usd: number | null;
}

/** Read `requests.jsonl` as written by RequestJournal. Bad lines are skipped. Entries older than `sinceMs` are dropped. */
export function readJournalEntries(path: string, sinceMs?: number): RequestEntry[] {
  if (!existsSync(path)) return [];
  const out: RequestEntry[] = [];
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    let e: unknown;
    try {
      e = JSON.parse(line);
    } catch {
      continue;
    }
    if (!e || typeof e !== 'object' || typeof (e as RequestEntry).startedAt !== 'number') continue;
    const entry = e as RequestEntry;
    if (sinceMs !== undefined && entry.startedAt < sinceMs) continue;
    out.push(entry);
  }
  return out;
}

const DAY_MS = 86_400_000;

const clampDays = (days: number): number => Math.max(1, Math.min(Math.trunc(days) || 1, 365));

/** `days` clamped to 1..365 and the first day of the window: 1 = today only, 7 = today and the 6 days before. */
function window(days: number, now: number): { days: number; since: string; until: string } {
  const d = clampDays(days);
  return { days: d, since: dayOf(now - (d - 1) * DAY_MS), until: dayOf(now) };
}

/** Local time without offset, like the proxy's _iso. */
function isoLocal(t: number): string {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

const costOf = (e: RequestEntry): number => e.costUsd ?? 0;
const dayOfEntry = (e: RequestEntry): string => dayOf(e.startedAt);
const providerOf = (e: RequestEntry): string => e.provider ?? NO_PROVIDER;
const modelOf = (e: RequestEntry): string => e.usedModel ?? e.model;
const endOf = (e: RequestEntry): number => e.endedAt ?? e.startedAt;
const round = (n: number, digits: number): number => {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
};

interface ModelRow {
  provider: string;
  model: string;
  requests: number;
  cost_usd: number;
  tokens_in: number;
  tokens_out: number;
}

/** Groups entries by provider and answering model, most expensive first. */
function modelRows(entries: RequestEntry[]): ModelRow[] {
  const by = new Map<string, ModelRow>();
  for (const e of entries) {
    const provider = providerOf(e);
    const model = modelOf(e);
    const key = `${provider}\u0000${model}`;
    const r = by.get(key) ?? { provider, model, requests: 0, cost_usd: 0, tokens_in: 0, tokens_out: 0 };
    r.requests += 1;
    r.cost_usd += costOf(e);
    r.tokens_in += e.tokensIn ?? 0;
    r.tokens_out += e.tokensOut ?? 0;
    by.set(key, r);
  }
  return [...by.values()]
    .map((r) => ({ ...r, cost_usd: round(r.cost_usd, 6) }))
    .sort((a, b) => b.cost_usd - a.cost_usd || b.requests - a.requests || a.model.localeCompare(b.model));
}

/**
 * Per-day cost series (proxy /api/costs). `days` is clamped to 1..365. Days with no traffic are omitted, as in the
 * proxy. `top_models` covers the month of `now`, ten at most. `totals.today` and `totals.month` are rounded to 4
 * decimals, as in the proxy.
 */
export function costsReport(entries: RequestEntry[], days: number, now: number) {
  const w = window(days, now);
  const series = new Map<string, { date: string; total: number; requests: number; by_provider: Record<string, number>; by_app: Record<string, number> }>();
  for (const e of entries) {
    const day = dayOfEntry(e);
    if (day < w.since || day > w.until) continue;
    const d = series.get(day) ?? { date: day, total: 0, requests: 0, by_provider: {}, by_app: {} };
    const c = costOf(e);
    d.total = round(d.total + c, 6);
    d.requests += 1;
    const p = providerOf(e);
    d.by_provider[p] = round((d.by_provider[p] ?? 0) + c, 6);
    d.by_app[e.app] = round((d.by_app[e.app] ?? 0) + c, 6);
    series.set(day, d);
  }

  const today = dayOf(now);
  const month = today.slice(0, 7);
  let todayCost = 0;
  let monthCost = 0;
  const allTime = { requests: 0, errors: 0, tokens_in: 0, tokens_out: 0, cost_usd: 0 };
  const monthEntries: RequestEntry[] = [];
  for (const e of entries) {
    const day = dayOfEntry(e);
    allTime.requests += 1;
    allTime.errors += e.status === 'error' ? 1 : 0;
    allTime.tokens_in += e.tokensIn ?? 0;
    allTime.tokens_out += e.tokensOut ?? 0;
    allTime.cost_usd += costOf(e);
    if (day.startsWith(month)) {
      monthCost += costOf(e);
      monthEntries.push(e);
    }
    if (day === today) todayCost += costOf(e);
  }

  return {
    days: [...series.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0)),
    top_models: modelRows(monthEntries).slice(0, 10),
    totals: {
      today: round(todayCost, 4),
      month: round(monthCost, 4),
      all_time: { ...allTime, cost_usd: round(allTime.cost_usd, 6) },
    },
    pricing_note: 'Estimations d\'après les jetons rapportés ; corrigez data/pricing.json au besoin.',
  };
}

export interface SummaryInput {
  entries: RequestEntry[];
  days: number;
  now: number;
  /** Budget status per app, shape `{ [app]: BudgetState }` from the budgets module. */
  budgets: Record<string, BudgetState>;
  /** Credit status per provider, shape `{ [provider]: CreditState }`. */
  credits: Record<string, CreditState>;
  /**
   * Local models currently loaded. The proxy asked its local server for this at request time; the journal cannot
   * know it, so the caller supplies it. Omitted gives null, as the proxy does when the query fails.
   */
  knownModels?: string[];
}

/**
 * Compact per-app summary for an assistant (proxy /api/summary). Apps with budgets but no traffic in the window
 * are listed too. `budget` is null for an app the budgets map does not mention. `over_80_percent` is true for
 * states `warn` and `over`; `exceeded` for `over`.
 */
export function summaryReport({ entries, days, now, budgets, credits, knownModels }: SummaryInput) {
  const w = window(days, now);
  const inWindow = entries.filter((e) => dayOfEntry(e) >= w.since && dayOfEntry(e) <= w.until);

  const totals = { cost_usd: 0, requests: 0, tokens_in: 0, tokens_out: 0 };
  const byApp = new Map<string, { cost_usd: number; requests: number; tokens_in: number; tokens_out: number }>();
  for (const e of inWindow) {
    const c = costOf(e);
    totals.cost_usd += c;
    totals.requests += 1;
    totals.tokens_in += e.tokensIn ?? 0;
    totals.tokens_out += e.tokensOut ?? 0;
    const a = byApp.get(e.app) ?? { cost_usd: 0, requests: 0, tokens_in: 0, tokens_out: 0 };
    a.cost_usd += c;
    a.requests += 1;
    a.tokens_in += e.tokensIn ?? 0;
    a.tokens_out += e.tokensOut ?? 0;
    byApp.set(e.app, a);
  }

  const names = new Set<string>([...byApp.keys(), ...Object.keys(budgets)]);
  const apps = [...names]
    .map((app) => {
      const r = byApp.get(app) ?? { cost_usd: 0, requests: 0, tokens_in: 0, tokens_out: 0 };
      const b = budgets[app];
      return {
        app,
        cost_usd: round(r.cost_usd, 4),
        requests: r.requests,
        tokens_in: r.tokens_in,
        tokens_out: r.tokens_out,
        budget: b
          ? {
              state: b.state,
              monthly_usd: b.monthly_usd,
              daily_usd: b.daily_usd,
              spent_day_usd: b.spent_day,
              spent_month_usd: b.spent_month,
              ratio: b.ratio,
              over_80_percent: b.state === 'warn' || b.state === 'over',
              exceeded: b.state === 'over',
            }
          : null,
      };
    })
    .sort((a, b) => b.cost_usd - a.cost_usd || a.app.localeCompare(b.app));

  const errors = inWindow.filter((e) => e.status === 'error');
  let last: { at: string; app: string; provider: string; model: string; status: string; kind: string | null } | null = null;
  if (errors.length) {
    const e = errors.reduce((best, x) => (endOf(x) >= endOf(best) ? x : best));
    last = {
      at: isoLocal(endOf(e)),
      app: e.app,
      provider: providerOf(e),
      model: e.model,
      status: e.status,
      kind: e.error?.kind ?? null,
    };
  }

  const credit = Object.fromEntries(
    Object.entries(credits).map(([p, v]) => [p, { state: v.state, remaining_usd: v.remaining_usd, warn_usd: v.warn_usd }]),
  );

  return {
    period: { days: w.days, since: w.since, until: w.until },
    totals: { cost_usd: round(totals.cost_usd, 4), requests: totals.requests, tokens_in: totals.tokens_in, tokens_out: totals.tokens_out },
    apps,
    apps_budget_alerts: apps.filter((a) => a.budget?.over_80_percent).map((a) => a.app),
    credits: credit,
    errors: { count: errors.length, last },
    models_used: modelRows(inWindow).map((m) => ({ provider: m.provider, model: m.model, requests: m.requests, cost_usd: round(m.cost_usd, 4) })),
    local_models_loaded: knownModels ?? null,
    note: 'Coûts estimés d\'après les jetons rapportés. Aucun texte de demande ni clé n\'est exposé.',
  };
}

/**
 * Per-app usage (proxy /api/apps/{app}/usage): cost per day, per model, and the most expensive requests, without
 * content. `budget` is the budgets map entry for the app, or null. The window is `days` (1..365) ending today.
 */
export function appUsageReport(entries: RequestEntry[], app: string, days: number, now: number, budgets: Record<string, BudgetState> = {}) {
  const w = window(days, now);
  const mine = entries.filter((e) => e.app === app && dayOfEntry(e) >= w.since && dayOfEntry(e) <= w.until);

  const byDay = new Map<string, { date: string; cost_usd: number; requests: number; tokens_in: number; tokens_out: number; errors: number }>();
  for (const e of mine) {
    const day = dayOfEntry(e);
    const d = byDay.get(day) ?? { date: day, cost_usd: 0, requests: 0, tokens_in: 0, tokens_out: 0, errors: 0 };
    d.cost_usd += costOf(e);
    d.requests += 1;
    d.tokens_in += e.tokensIn ?? 0;
    d.tokens_out += e.tokensOut ?? 0;
    d.errors += e.status === 'error' ? 1 : 0;
    byDay.set(day, d);
  }
  const daily = [...byDay.values()].sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));

  const top = [...mine]
    .sort((a, b) => costOf(b) - costOf(a) || endOf(b) - endOf(a))
    .slice(0, 20)
    .map((e) => ({
      at: isoLocal(endOf(e)),
      provider: providerOf(e),
      model: modelOf(e),
      status: e.status,
      tokens_in: e.tokensIn ?? 0,
      tokens_out: e.tokensOut ?? 0,
      cost_usd: round(costOf(e), 6),
      duration_s: e.durationMs === undefined ? null : round(e.durationMs / 1000, 3),
    }));

  return {
    app,
    period: { days: w.days, since: w.since, until: w.until },
    totals: {
      cost_usd: round(daily.reduce((s, d) => s + d.cost_usd, 0), 4),
      requests: daily.reduce((s, d) => s + d.requests, 0),
      tokens_in: daily.reduce((s, d) => s + d.tokens_in, 0),
      tokens_out: daily.reduce((s, d) => s + d.tokens_out, 0),
      errors: daily.reduce((s, d) => s + d.errors, 0),
    },
    budget: budgets[app] ?? null,
    by_day: daily.map((d) => ({ ...d, cost_usd: round(d.cost_usd, 6) })),
    by_model: modelRows(mine),
    top_requests: top,
  };
}

/**
 * Who calls the gateway (proxy /api/audit). `apps` lists every app seen, newest first, with its request count and
 * last-seen time (`last`, milliseconds since epoch, the journal's unit). `never_seen` lists knownApps with no entry.
 * `unlabeled` counts entries whose app is "?" (no X-VVD-App or X-Autobots-App header) and samples the 20 newest.
 */
export function auditReport(entries: RequestEntry[], knownApps: string[]) {
  const seen = new Map<string, { app: string; count: number; last: number }>();
  for (const e of entries) {
    const r = seen.get(e.app) ?? { app: e.app, count: 0, last: 0 };
    r.count += 1;
    r.last = Math.max(r.last, endOf(e));
    seen.set(e.app, r);
  }
  const unlabeled = entries.filter((e) => e.app === '?').sort((a, b) => endOf(b) - endOf(a));
  return {
    apps: [...seen.values()].sort((a, b) => b.last - a.last),
    never_seen: knownApps.filter((a) => !seen.has(a)),
    unlabeled: {
      count: seen.get('?')?.count ?? 0,
      recent: unlabeled.slice(0, 20).map((e) => ({ provider: e.provider ?? NO_PROVIDER, model: e.model, t: e.startedAt })),
    },
  };
}
