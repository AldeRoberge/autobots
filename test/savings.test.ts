import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { estimateMinutes, parseMinutes, readSavings, summarizeSavings } from '../src/savings.ts';

const DAY1 = Date.UTC(2026, 0, 1, 12);
const DAY2 = Date.UTC(2026, 0, 2, 9);

describe('parseMinutes', () => {
  it('reads plain numbers, words, decimal commas and hours', () => {
    assert.equal(parseMinutes('12'), 12);
    assert.equal(parseMinutes('about 12 minutes'), 12);
    assert.equal(parseMinutes('1,5 heure'), 90);
    assert.equal(parseMinutes('1.5 hours'), 90);
  });

  it('returns null without a number, and caps at ten hours', () => {
    assert.equal(parseMinutes('no idea'), null);
    assert.equal(parseMinutes('5000'), 600);
  });
});

describe('summarizeSavings', () => {
  it('totals the window per app and per day, and leaves out older records', () => {
    const records = [
      { atMs: DAY1, app: 'a', minutes: 60 },
      { atMs: DAY2, app: 'b', minutes: 30 },
      { atMs: Date.UTC(2025, 0, 1), app: 'a', minutes: 999 },
    ];
    const s = summarizeSavings(records, DAY1 - 1, 40);
    assert.equal(s.estimated_requests, 2);
    assert.equal(s.human_minutes, 90);
    assert.equal(s.human_cost_usd, 60);
    assert.deepEqual(s.by_app.map((x) => [x.app, x.human_minutes]), [['a', 60], ['b', 30]]);
    assert.deepEqual(s.by_day, [{ day: '2026-01-01', human_minutes: 60 }, { day: '2026-01-02', human_minutes: 30 }]);
  });
});

describe('estimateMinutes', () => {
  it('asks a model and reads the number it gives back', async () => {
    const minutes = await estimateMinutes(async (messages) => {
      assert.equal(messages[0]!.role, 'system');
      return { message: { content: '15 minutes' } };
    }, 'write a test', 'here it is');
    assert.equal(minutes, 15);
  });
});

describe('readSavings', () => {
  it('reads the good lines and skips the rest', () => {
    const file = join(tmpdir(), `savings-${process.pid}-${Date.now()}.jsonl`);
    writeFileSync(file, `${JSON.stringify({ atMs: DAY1, app: 'a', minutes: 5 })}\nnot json\n\n${JSON.stringify({ atMs: DAY2, app: 'b', minutes: 7 })}\n`);
    assert.deepEqual(readSavings(file).map((r) => r.minutes), [5, 7]);
    assert.deepEqual(readSavings(join(tmpdir(), 'no-such-file-for-savings.jsonl')), []);
  });
});
