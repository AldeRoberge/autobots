import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildStats, wilson } from '../src/stats.ts';
import type { Attempt, Task } from '../src/types.ts';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 29, 12);
const task = (attempts: Partial<Attempt>[]): Task =>
  ({ id: 'x', key: 'x', repo: 'r', title: 'x', prompt: 'x', priority: 2, source: 'manual', status: 'delivered', created: 0, updated: 0, blockedCount: 0, attempts: attempts.map((a, i) => ({ n: i + 1, engine: 'claude', startedAt: NOW, endedAt: NOW + 60_000, ...a })) }) as Task;

test('wilson ranks a large record above a tiny perfect one', () => {
  assert.ok(wilson(90, 100) > wilson(2, 2));
  assert.equal(wilson(0, 0), 0);
});

test('quality over 7-day windows, tokens per day, engines ranked; cancelled attempts do not count', () => {
  const s = buildStats(
    [
      task([{ outcome: 'delivered', verified: true }, { outcome: 'verify-failed', startedAt: NOW - 3 * DAY, endedAt: NOW - 3 * DAY }]),
      task([{ engine: 'codex', outcome: 'delivered', verified: false, startedAt: NOW - 10 * DAY, endedAt: NOW - 10 * DAY }, { outcome: 'cancelled' }, { outcome: 'interrupted' }]),
      task([{ outcome: undefined }]),
    ],
    { groq: [{ t: NOW, outcome: 'success', latencyMs: 1, tokensIn: 100, tokensOut: 20 }, { t: NOW - DAY, outcome: 'success', latencyMs: 1, tokensIn: 50, tokensEst: true }] },
    NOW,
  );
  assert.equal(s.totals.runs, 3);
  assert.equal(s.totals.delivered, 2);
  assert.equal(s.totals.verified, 1);
  assert.equal(s.days.length, 30);
  const today = s.days.at(-1)!;
  assert.equal(today.day, '2026-11-29');
  // Today's window covers today and the 6 days before it: the delivered attempt today and the failure 3 days ago.
  assert.equal(today.rate7, 0.5);
  assert.equal(today.quality7, 0.5);
  assert.equal(today.tokensIn, 100);
  assert.equal(today.tokensOut, 20);
  assert.equal(s.days.at(-2)!.tokensEst, true);
  assert.equal(s.days.at(-11)!.rate7, 1, 'the codex delivery 10 days ago');
  assert.equal(s.days[0]!.rate7, null);
  assert.deepEqual(s.engines.map((e) => e.engine), ['codex', 'claude'], '1 of 1 ranks above 1 of 2');
  assert.equal(s.totals.tokensIn, 150);
});
