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

  test('with only a few minutes of history the charts zoom to the finest bucket that fits, and go back to days once the log is truncated', () => {
    const logs = { a: [{ t: NOW - 100_000, outcome: 'success' as const, latencyMs: 5 }, { t: NOW - 2000, outcome: 'error' as const, latencyMs: 5 }] };
    const h = buildHistory(backfill(logs), NOW, 30, logs);
    assert.equal(h.stepMs, 5000, '100 s fits in 48 columns of 5 s, not of 1 s');
    assert.equal(h.starts.length, 21);
    assert.equal(h.starts.at(-1), Math.floor(NOW / 5000) * 5000);
    const a = h.providers[0]!;
    assert.equal(a.calls, 2);
    assert.equal(a.perDay.n[0], 1, 'the first call sits in the first column');
    assert.equal(a.perDay.n.at(-2), 1, 'the second call is 2 s old, so it is in the 5 s column just before now');

    const tiny = { a: [{ t: NOW - 1000, outcome: 'success' as const, latencyMs: 5 }] };
    assert.equal(buildHistory(backfill(tiny), NOW, 30, tiny).starts.length, 12, 'never fewer than 12 columns');

    const hours = { a: [{ t: NOW - 20 * 3600_000, outcome: 'success' as const, latencyMs: 5 }] };
    assert.equal(buildHistory(backfill(hours), NOW, 30, hours).stepMs, 30 * 60_000);

    // A busy provider's log has dropped older calls: the chart starts where the log does, the totals still count every call.
    const busy = Array.from({ length: 500 }, (_, i) => ({ t: NOW - 7200_000 + i * 14_000, outcome: 'success' as const, latencyMs: 5 }));
    const old = { t: NOW - 10 * 3600_000, outcome: 'success' as const, latencyMs: 5 };
    const trunc = { busy, quiet: [old] };
    const rolls = backfill(trunc);
    for (let i = 0; i < 100; i++) rollStat(rolls, 'busy', { t: NOW - 8 * 3600_000, outcome: 'success', latencyMs: 5 }); // 100 calls the log has forgotten
    const d = buildHistory(rolls, NOW, 30, trunc);
    assert.equal(d.stepMs, 300_000, 'about 2 h of complete log fits 5-minute columns');
    assert.equal(d.starts[0], Math.floor((NOW - 7200_000) / 300_000) * 300_000, 'starts where the busy log starts, not at the 10 h old call');
    const b = d.providers.find((p) => p.id === 'busy')!;
    assert.equal(b.calls, 600, 'totals include the forgotten calls');
    assert.equal(b.perDay.n.reduce((s, n) => s + n, 0), 500, 'columns only hold what the log still has');
    assert.equal(d.providers.find((p) => p.id === 'quiet')!.calls, 1);
    assert.equal(buildHistory(backfill(logs), NOW).stepMs, DAY, 'no log given, so days');
    assert.equal(buildHistory(backfill(logs), NOW).days.length, 7, 'a day of history shows a week, not 30 mostly empty days');

    const scrolled = { a: [...Array.from({ length: 500 }, () => ({ t: NOW - 3600_000, outcome: 'success' as const, latencyMs: 5 }))] };
    const rolled = backfill(scrolled);
    rollStat(rolled, 'a', { t: NOW, outcome: 'success', latencyMs: 5 });
    assert.equal(buildHistory(rolled, NOW, 30, scrolled).stepMs, 300_000, 'a call or two scrolled out of the log still zooms (1 h of data fits 5-minute columns)');
  });

  test('buildHistory with no data is empty, not an error', () => {
    assert.deepEqual(buildHistory(undefined, NOW).providers, []);
  });
});
