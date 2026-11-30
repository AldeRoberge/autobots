import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { fixPrompt } from '../src/deploy.ts';
import { findBrowser } from '../src/evidence.ts';
import { pendingDelivery } from '../src/merge.ts';
import type { Attempt, Repo, Task } from '../src/types.ts';

const repo: Repo = { name: 'site', path: '.', defaultBranch: 'main', hasOrigin: true, github: true, deliver: 'pr', ci: true };
const task = (over: Partial<Task>, attempts: Partial<Attempt>[] = []): Task => ({
  id: 't', key: 'k', repo: 'site', title: 'x', prompt: 'x', priority: 2, source: 'manual', status: 'delivered', created: 0, updated: 0, blockedCount: 0,
  attempts: attempts.map((a, i) => ({ n: i + 1, engine: 'claude', startedAt: 0, ...a })),
  ...over,
});

describe('pendingDelivery', () => {
  test('is the last attempt when it went to a branch or pull request and is not deploying', () => {
    const t = task({}, [{ delivered: 'merge' }, { delivered: 'pr', prUrl: 'u' }]);
    assert.equal(pendingDelivery(t), t.attempts[1]);
    assert.equal(pendingDelivery(task({}, [{ delivered: 'branch' }]))?.delivered, 'branch');
  });

  test('is nothing for a merge, an unfinished task, a task with no attempts, or one already deploying', () => {
    assert.equal(pendingDelivery(task({}, [{ delivered: 'pr' }, { delivered: 'merge' }])), undefined);
    assert.equal(pendingDelivery(task({ status: 'blocked' }, [{ delivered: 'pr' }])), undefined);
    assert.equal(pendingDelivery(task({})), undefined);
    assert.equal(pendingDelivery(task({ deploy: {} as Task['deploy'] }, [{ delivered: 'pr' }])), undefined);
  });
});

describe('fixPrompt', () => {
  test('names the repo, short commit, failure, run and log tail', () => {
    const p = fixPrompt(repo, 'abcdef1234567', 'Add footer', { ok: false, reason: 'health check failed', detail: 'boom' }, 'https://run/1');
    const lines = p.split('\n');
    assert.equal(lines[0], 'The deploy of site failed after "Add footer" was merged to main (commit abcdef1).');
    assert.match(p, /do not turn off or skip the deploy/);
    assert.ok(lines.includes('Failure: health check failed'));
    assert.ok(lines.includes('Run: https://run/1'));
    assert.deepEqual(lines.slice(-3), ['', 'Log (tail):', 'boom']);
  });

  test('leaves out the run and log when there are none', () => {
    const p = fixPrompt(repo, 'abc', 'T', { ok: false, reason: 'r' });
    assert.doesNotMatch(p, /Run:|Log \(tail\)/);
    assert.equal(p.split('\n').at(-1), 'Failure: r');
  });
});

describe('findBrowser', () => {
  test('CHROME_PATH wins when it points at a file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'autobots-browser-'));
    const fake = join(dir, 'my-chrome');
    writeFileSync(fake, '');
    const saved = process.env.CHROME_PATH;
    try {
      process.env.CHROME_PATH = fake;
      assert.equal(findBrowser(), fake);
      // A CHROME_PATH that does not exist is ignored, not returned.
      process.env.CHROME_PATH = join(dir, 'missing');
      assert.notEqual(findBrowser(), join(dir, 'missing'));
    } finally {
      if (saved === undefined) delete process.env.CHROME_PATH;
      else process.env.CHROME_PATH = saved;
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
