import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import type { AccountSnapshot } from '../src/accounts.ts';
import { matchAgents } from '../src/fleet.ts';
import { addSamples, readHistory, recordHistory, transitions, trends } from '../src/history.ts';
import { toastText } from '../src/notify.ts';
import { describeWhy, type CliState } from '../src/report.ts';

const NOW = Date.UTC(2026, 10, 15, 12);
const acct = (used: number, resetsAt: number | null = NOW + 86_400_000): AccountSnapshot => ({ id: 'claude:0', provider: 'claude', label: 'me', plan: null, status: 'ok', error: null, windows: [{ label: '5-hour', usedPercent: used, resetsAt }], fetchedAt: NOW, source: 'api' });

describe('usage history', () => {
  test('keeps one sample per five minutes and projects when the window fills, labelled an estimate', () => {
    let s = addSamples([], [acct(10)], NOW);
    s = addSamples(s, [acct(11)], NOW + 60_000);
    assert.equal(s.length, 1);
    s = addSamples(s, [acct(20)], NOW + 10 * 60_000);
    s = addSamples(s, [acct(30)], NOW + 20 * 60_000);
    const [t] = trends(s);
    assert.equal(t!.estimate, true);
    assert.equal(t!.burnPerHour, 60);
    assert.equal(t!.limitAt, NOW + 90 * 60_000);
    assert.equal(t!.limitBeforeReset, true);
  });
  test('survives a restart on disk', () => {
    const home = mkdtempSync(join(tmpdir(), 'ab-hist-'));
    recordHistory(home, [acct(10)], NOW);
    assert.deepEqual(readHistory(home).map((x) => [x.usedPercent, x.source]), [[10, 'api']]);
  });
  test('says when a window is near, full or reset', () => {
    assert.deepEqual(transitions([acct(80)], [acct(92)], NOW).map((a) => a.kind), ['warn']);
    assert.deepEqual(transitions([acct(92)], [acct(100)], NOW).map((a) => a.kind), ['limit']);
    assert.deepEqual(transitions([acct(100)], [acct(2)], NOW).map((a) => a.kind), ['reset']);
    assert.deepEqual(transitions([acct(92)], [acct(95)], NOW), []);
    assert.match(toastText(transitions([acct(80)], [acct(92)], NOW)[0]!).body, /is at 92%/);
  });
});

describe('local agents and why', () => {
  test('counts known agent processes by name', () => {
    assert.deepEqual(matchAgents('claude.exe\nclaude.exe\ncodex.exe\nexplorer.exe'), [{ name: 'Claude Code', processes: 2 }, { name: 'Codex', processes: 1 }]);
  });
  test('explains every attempt of a task found by prefix', () => {
    const s = { tasks: [{ id: 'abc123', title: 'Fix it', status: 'blocked', repo: 'app', attempts: [{ n: 1, engine: 'claude', startedAt: NOW, outcome: 'verify-failed', reason: 'tests failed', failedCheck: 'npm test' }] }] } as unknown as CliState;
    const out = describeWhy(s, 'abc').join('\n');
    assert.match(out, /attempt 1 with claude.*verify-failed - tests failed/);
    assert.match(out, /failed check: npm test/);
  });
});
