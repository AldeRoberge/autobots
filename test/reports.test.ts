// @ts-nocheck: assertions read fields of results the test just built; the code under test is typed.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import type { RequestEntry } from '../src/requests.ts';
import { appUsageReport, auditReport, costsReport, readJournalEntries, summaryReport, type BudgetState } from '../src/reports.ts';

// Local-time timestamps, so the day grouping does not depend on the machine's timezone.
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
const NOW = at(2026, 12, 3, 15); // "today" is 2026-12-03

function entry(over: Partial<RequestEntry> & { startedAt: number; app: string }): RequestEntry {
  return {
    id: `req_${Math.random().toString(36).slice(2)}`,
    model: 'gpt-4o',
    stream: false,
    tools: false,
    status: 'ok',
    attempts: [],
    ...over,
  } as RequestEntry;
}

const ENTRIES: RequestEntry[] = [
  entry({ app: 'mail', startedAt: at(2026, 12, 2), endedAt: at(2026, 12, 2) + 1000, provider: 'openai', usedModel: 'gpt-4o', costUsd: 0.5, tokensIn: 100, tokensOut: 50 }),
  entry({ app: 'mail', startedAt: at(2026, 12, 2, 18), endedAt: at(2026, 12, 2, 18) + 1000, provider: 'openai', usedModel: 'gpt-4o', costUsd: 0.25, tokensIn: 10, tokensOut: 5 }),
  entry({ app: 'chat', startedAt: at(2026, 12, 3, 9), endedAt: at(2026, 12, 3, 9) + 2000, provider: 'anthropic', model: 'claude-sonnet', usedModel: 'claude-sonnet-4', costUsd: 1, tokensIn: 1000, tokensOut: 500 }),
  entry({ app: 'chat', startedAt: at(2026, 12, 3, 10), endedAt: at(2026, 12, 3, 10) + 500, status: 'error', error: { kind: 'rate_limit', message: 'slow down' } }),
  entry({ app: '?', startedAt: at(2026, 11, 20), endedAt: at(2026, 11, 20) + 1000, provider: 'local', model: 'llama', costUsd: 0 }),
];

describe('readJournalEntries', () => {
  it('skips bad lines and honours sinceMs', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ab-reports-'));
    try {
      const file = join(dir, 'requests.jsonl');
      const lines = [JSON.stringify(ENTRIES[0]), '{torn', '', JSON.stringify(ENTRIES[4]), JSON.stringify({ no: 'start' })];
      writeFileSync(file, lines.join('\n') + '\n');
      assert.equal(readJournalEntries(file).length, 2);
      assert.equal(readJournalEntries(file, at(2026, 12, 1)).length, 1);
      assert.deepEqual(readJournalEntries(join(dir, 'missing.jsonl')), []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('costsReport', () => {
  it('builds the per-day series with provider and app splits', () => {
    const r = costsReport(ENTRIES, 7, NOW);
    assert.deepEqual(
      r.days.map((d) => d.date),
      ['2026-12-02', '2026-12-03'],
    );
    const dec2 = r.days[0];
    assert.equal(dec2.total, 0.75);
    assert.equal(dec2.requests, 2);
    assert.deepEqual(dec2.by_provider, { openai: 0.75 });
    assert.deepEqual(dec2.by_app, { mail: 0.75 });
    assert.equal(r.days[1].total, 1);
    // the failed call has no provider, so it appears under "(none)" at cost 0
    assert.deepEqual(r.days[1].by_provider, { anthropic: 1, '(none)': 0 });
  });

  it('counts today, month and all time, and ranks models of the month', () => {
    const r = costsReport(ENTRIES, 30, NOW);
    assert.equal(r.totals.today, 1);
    assert.equal(r.totals.month, 1.75);
    assert.deepEqual(r.totals.all_time, { requests: 5, errors: 1, tokens_in: 1110, tokens_out: 555, cost_usd: 1.75 });
    assert.deepEqual(
      r.top_models.map((m) => [m.provider, m.model, m.requests]),
      [
        ['anthropic', 'claude-sonnet-4', 1],
        ['openai', 'gpt-4o', 2],
        ['(none)', 'gpt-4o', 1],
      ],
    );
    assert.match(r.pricing_note, /data\/pricing\.json/);
  });

  it('clamps the window and leaves out days before it', () => {
    assert.deepEqual(
      costsReport(ENTRIES, 1, NOW).days.map((d) => d.date),
      ['2026-12-03'],
    );
  });
});

describe('summaryReport', () => {
  const budgets: Record<string, BudgetState> = {
    mail: { state: 'warn', monthly_usd: 1, daily_usd: null, spent_day: 0, spent_month: 0.75, ratio: 0.75 },
    chat: { state: 'over', monthly_usd: 5, daily_usd: 0.5, spent_day: 1, spent_month: 1, ratio: 1.2 },
    idle: { state: 'ok', monthly_usd: 10, daily_usd: null, spent_day: 0, spent_month: 0, ratio: 0 },
  };

  it('flags budgets, lists apps with budgets but no traffic, and reports the last error', () => {
    const r = summaryReport({ entries: ENTRIES, days: 1, now: NOW, budgets, credits: { openai: { state: 'ok', remaining_usd: 12, warn_usd: 5 } } });
    assert.deepEqual(r.period, { days: 1, since: '2026-12-03', until: '2026-12-03' });
    assert.deepEqual(r.totals, { cost_usd: 1, requests: 2, tokens_in: 1000, tokens_out: 500 });
    const chat = r.apps.find((a) => a.app === 'chat');
    assert.ok(chat);
    assert.equal(chat.budget?.exceeded, true);
    assert.equal(chat.budget?.over_80_percent, true);
    const idle = r.apps.find((a) => a.app === 'idle');
    assert.equal(idle?.requests, 0);
    assert.equal(idle?.budget?.over_80_percent, false);
    // mail has a warn budget even with no traffic in the window, so it is an alert too
    assert.deepEqual(r.apps_budget_alerts, ['chat', 'mail']);
    assert.equal(r.errors.count, 1);
    assert.equal(r.errors.last?.kind, 'rate_limit');
    assert.equal(r.errors.last?.app, 'chat');
    assert.equal(r.errors.last?.provider, '(none)');
    assert.deepEqual(r.credits, { openai: { state: 'ok', remaining_usd: 12, warn_usd: 5 } });
    assert.deepEqual(r.models_used.map((m) => m.model), ['claude-sonnet-4', 'gpt-4o']);
    assert.equal(r.local_models_loaded, null);
  });

  it('marks an app with a warn state as an alert and passes knownModels through', () => {
    const r = summaryReport({ entries: ENTRIES, days: 30, now: NOW, budgets, credits: {}, knownModels: ['llama'] });
    assert.deepEqual(r.apps_budget_alerts.sort(), ['chat', 'mail']);
    assert.deepEqual(r.local_models_loaded, ['llama']);
    // 30 days reaches back to 2026-11-04, so the 2026-11-20 unlabelled entry is counted too
    assert.equal(r.totals.requests, 5);
  });

  it('gives a null budget for an app the budgets map does not mention', () => {
    const r = summaryReport({ entries: ENTRIES, days: 1, now: NOW, budgets: {}, credits: {} });
    assert.equal(r.apps.find((a) => a.app === 'chat')?.budget, null);
    assert.deepEqual(r.apps_budget_alerts, []);
  });
});

describe('appUsageReport', () => {
  it('lists one app by day, by model and by cost', () => {
    const r = appUsageReport(ENTRIES, 'mail', 7, NOW);
    assert.equal(r.totals.requests, 2);
    assert.equal(r.totals.cost_usd, 0.75);
    assert.deepEqual(r.by_day.map((d) => d.date), ['2026-12-02']);
    assert.equal(r.top_requests[0].cost_usd, 0.5);
  });
});

describe('auditReport', () => {
  it('lists apps seen and reports known apps never seen', () => {
    const r = auditReport(ENTRIES, ['mail', 'chat', 'calendar']);
    assert.deepEqual(r.never_seen, ['calendar']);
    assert.deepEqual(
      r.apps.map((a) => [a.app, a.count]),
      [
        ['chat', 2],
        ['mail', 2],
        ['?', 1],
      ],
    );
    assert.equal(r.apps[0].last, at(2026, 12, 3, 10) + 500);
    assert.equal(r.unlabeled.count, 1);
    assert.equal(r.unlabeled.recent[0].provider, 'local');
  });
});
