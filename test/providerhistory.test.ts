import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STATS_CAP, Store } from '../src/store.ts';
import { backfill, buildHistory, rollStat, type DailyRolls } from '../src/providerhistory.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 30, 12);

describe('provider history', () => {
  test('rollStat counts each outcome and the reply time of the calls that worked', () => {
    const all: DailyRolls = {};
    rollStat(all, 'a', { t: NOW, outcome: 'success', latencyMs: 100, tokensIn: 10, tokensOut: 5 });
    rollStat(all, 'a', { t: NOW, outcome: 'success', latencyMs: 300 });
    rollStat(all, 'a', { t: NOW, outcome: 'error', latencyMs: 9999 });
    rollStat(all, 'a', { t: NOW, outcome: 'timeout', latencyMs: 9999 });
    assert.deepEqual(all['a']!['2026-11-30'], { n: 4, ok: 2, err: 1, to: 1, latSum: 400, latN: 2, tIn: 10, tOut: 5 });
  });

  test('roll-up keeps history the 500-call log has already dropped', () => {
    const home = mkdtempSync(join(tmpdir(), 'ab-hist-'));
    try {
      const store = new Store(home);
      for (let i = 0; i < STATS_CAP + 40; i++) store.recordStat('a', { t: NOW, outcome: 'success', latencyMs: 10 });
      assert.equal(store.state.providerStats!['a']!.length, STATS_CAP);
      assert.equal(store.state.providerDaily!['a']!['2026-11-30']!.n, STATS_CAP + 40);
      store.flush();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('state saved before the roll-up existed is backfilled from the log', () => {
    const home = mkdtempSync(join(tmpdir(), 'ab-hist-'));
    try {
      writeFileSync(join(home, 'state.json'), JSON.stringify({ v: 1, providerStats: { a: [{ t: NOW, outcome: 'success', latencyMs: 5 }, { t: NOW - DAY, outcome: 'error', latencyMs: 5 }] } }));
      const store = new Store(home);
      assert.equal(store.state.providerDaily!['a']!['2026-11-30']!.ok, 1);
      assert.equal(store.state.providerDaily!['a']!['2026-11-29']!.err, 1);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test('buildHistory ranks by the low end of the interval and keeps a day-by-day series', () => {
    const all = backfill({
      few: [{ t: NOW, outcome: 'success', latencyMs: 50 }, { t: NOW, outcome: 'success', latencyMs: 50 }],
      many: [...Array.from({ length: 90 }, () => ({ t: NOW, outcome: 'success' as const, latencyMs: 200, tokensIn: 3, tokensOut: 1 })), ...Array.from({ length: 10 }, () => ({ t: NOW - 2 * DAY, outcome: 'error' as const, latencyMs: 1 }))],
      idle: [{ t: NOW - 60 * DAY, outcome: 'success', latencyMs: 1 }],
    });
    const h = buildHistory(all, NOW);
    assert.equal(h.days.length, 30);
    assert.equal(h.days.at(-1), '2026-11-30');
    assert.deepEqual(h.providers.map((p) => p.id), ['many', 'few'], 'idle provider is left out, 90 of 100 beats 2 of 2');
    const many = h.providers[0]!;
    assert.equal(many.calls, 100);
    assert.equal(many.rate, 0.9);
    assert.equal(many.avgMs, 200);
    assert.equal(many.tokens, 360);
    assert.equal(many.perDay.n.at(-1), 90);
    assert.equal(many.perDay.rate7.at(-3), 0, 'the day of the 10 errors');
    assert.equal(many.perDay.rate7.at(-1), 0.9, '7-day window: 90 ok of 100');
    assert.equal(many.perDay.rate7[0], null, 'no calls yet that early');
  });

  test('buildHistory with no data is empty, not an error', () => {
    assert.deepEqual(buildHistory(undefined, NOW).providers, []);
  });
});
