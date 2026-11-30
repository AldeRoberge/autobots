import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { askFor } from '../src/needs.ts';
import type { Attempt, Task } from '../src/types.ts';

const at = (x: Partial<Attempt>): Attempt => ({ n: 1, engine: 'claude', startedAt: 0, ...x });
const blocked = (attempts: Attempt[], note?: string): Task =>
  ({ id: 't1', key: 'k', repo: 'Hexalt', title: 'x', prompt: 'p', priority: 2, source: 'manual', status: 'blocked', blockedCount: 1, created: 0, updated: 0, attempts, ...(note ? { note } : {}) }) as Task;

describe('what a blocked task needs from you', () => {
  it('asks to retry or drop when the engine changed nothing', () => {
    const a = at({ outcome: 'no-change', reason: 'the engine finished without changing any code' });
    const ask = askFor(blocked([a, { ...a, n: 2 }, { ...a, n: 3 }], a.reason))!;
    assert.equal(ask.to, 'decide whether to retry or drop this task');
    assert.match(ask.why, /^Claude finished after 3 attempts without changing any code/);
  });

  it('names the check and the failing tests when the change broke them', () => {
    const a = at({ outcome: 'verify-failed', reason: 'the repo\'s checks failed: this change broke `npm test`', failedCheck: 'npm test', preexisting: false, detail: '`npm test` exited 1:\nnot ok 1 - joins a room\nnot ok 2 - shows a toast' });
    const ask = askFor(blocked([a], a.reason))!;
    assert.equal(ask.to, 'look at why this change breaks `npm test`');
    assert.match(ask.why, /Failing: joins a room, shows a toast\./);
  });

  it('asks to fix the main branch when the check already fails there', () => {
    const a = at({ outcome: 'verify-failed', reason: 'x', failedCheck: 'npm run lint', preexisting: true });
    assert.equal(askFor(blocked([a], 'the repo\'s checks failed: `npm run lint` already fails on main without this change'))!.to, 'fix `npm run lint` on the main branch of Hexalt');
  });

  it('finds the check in the detail of older attempts', () => {
    const a = at({ outcome: 'verify-failed', reason: 'the repo\'s checks failed', detail: '`dotnet test` timed out:\n...' });
    assert.equal(askFor(blocked([a], a.reason))!.to, 'look at why `dotnet test` times out');
    const b = at({ outcome: 'verify-failed', reason: 'the repo\'s checks failed', detail: '`dotnet build` exited 1:\nerror CS0103' });
    assert.equal(askFor(blocked([b], b.reason))!.to, 'look at the failing check `dotnet build`');
  });

  it('covers engine failures and falls back to the reason', () => {
    assert.equal(askFor(blocked([at({ outcome: 'engine-error', reason: 'claude timed out' })], 'claude timed out'))!.to, 'split this task or give it more time');
    assert.equal(askFor(blocked([at({ outcome: 'engine-error', reason: 'codex failed', engine: 'codex' })], 'codex failed'))!.to, 'check that codex works on this computer');
    assert.deepEqual(askFor(blocked([], 'something odd')), { to: 'look at what went wrong', why: 'Something odd.' });
  });

  it('names the real cause when an engine keeps stopping, and says what to do', () => {
    const reason = 'bionic could not answer: timed out after 120s, and it has stopped 7 times in a row';
    const ask = askFor(blocked([at({ outcome: 'engine-error', engine: 'bionic', reason })], reason))!;
    assert.equal(ask.to, 'retry on another engine, or fix bionic');
    assert.match(ask.why, /^Bionic could not answer|^bionic could not answer: timed out after 120s/i);
    assert.match(ask.why, /Retry with/);
  });

  it('asks nothing of a task that is not blocked', () => {
    assert.equal(askFor({ ...blocked([]), status: 'queued' }), null);
  });
});
