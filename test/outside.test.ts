import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { idsIn } from '../src/outside.ts';
import { OUTSIDE } from '../src/runner.ts';
import { startServer } from '../src/server.ts';
import { cleanup, DEMO_FILES, fileAt, git, harness, makeRepo, sandbox, type Harness, type Sandbox, type TestRepo } from './kit.ts';

const T = { timeout: 120_000 };

/**
 * Stand-in for an outside AI fixing the task from a copied prompt: clone origin, change files, commit with `message`,
 * push to `branch`. Returns the commit.
 */
function outsideFix(sb: Sandbox, repo: TestRepo, o: { message: string; branch?: string; write?: Record<string, string>; remove?: string[] }): string {
  const dir = mkdtempSync(join(sb.root, 'outside-'));
  git(dir, 'clone', '-q', repo.origin, '.');
  if (o.branch) git(dir, 'checkout', '-q', '-b', o.branch);
  for (const [f, c] of Object.entries(o.write ?? {})) writeFileSync(join(dir, f), c);
  for (const f of o.remove ?? []) unlinkSync(join(dir, f));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', o.message);
  git(dir, 'push', '-q', 'origin', `HEAD:${o.branch ?? 'main'}`);
  const sha = git(dir, 'rev-parse', 'HEAD');
  rmSync(dir, { recursive: true, force: true });
  return sha;
}

describe('the Autobots-Task marker', () => {
  test('finds task ids in commit messages and pull request text', () => {
    assert.deepEqual(idsIn('Fix the toast\n\nAutobots-Task: f5b6a9bc\n'), ['f5b6a9bc']);
    assert.deepEqual(idsIn('autobots-task:`AB12cd34` and Autobots-Task:  0011aabb'), ['ab12cd34', '0011aabb']);
    assert.deepEqual(idsIn('Autobots task f5b6a9bc'), []);
  });
});

describe('fixes made outside autobots', { concurrency: true }, () => {
  test('a commit on main with the marker: checked and the task is delivered as merged by you', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin]);
      const task = hx.runner.add({ repo: 'demo', prompt: 'Show a clear error toast', status: 'inbox' })!;
      hx.store.mutate(() => void (hx!.taskOf(task.id).status = 'blocked'));
      const sha = outsideFix(sb, demo, { message: `Show a clear error toast\n\nAutobots-Task: ${task.id}`, write: { 'toast.txt': 'toast\n' } });

      await hx.runner.scanOutside();

      const t = hx.taskOf(task.id);
      assert.equal(t.status, 'delivered', t.note);
      const a = t.attempts.at(-1)!;
      assert.equal(a.engine, OUTSIDE);
      assert.equal(a.outcome, 'delivered');
      assert.equal(a.verified, true, 'the repo checks ran on the fix');
      assert.equal(a.commit, sha);
      assert.equal(t.merged?.by, 'you');
      assert.equal(t.merged?.commit, sha);
      assert.match(t.note ?? '', /fixed outside autobots: commit \w{7} on main, and the checks pass/);

      // Seen once: a second scan changes nothing.
      const n = t.attempts.length;
      await hx.runner.scanOutside();
      assert.equal(hx.taskOf(task.id).attempts.length, n);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('a pushed branch: delivered as a branch, and Merge to main lands it', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin]);
      const task = hx.runner.add({ repo: 'demo', prompt: 'Add the retry button', status: 'inbox' })!;
      outsideFix(sb, demo, { branch: 'fix-retry', message: `Add the retry button\n\nAutobots-Task: ${task.id}`, write: { 'retry.txt': 'retry\n' } });

      await hx.runner.scanOutside();
      const t = hx.taskOf(task.id);
      assert.equal(t.status, 'delivered', t.note);
      assert.equal(t.attempts.at(-1)!.delivered, 'branch');
      assert.equal(t.attempts.at(-1)!.branch, 'fix-retry');
      assert.equal(t.merged, undefined);
      assert.equal(hx.runner.mergeable(t), true);

      const r = await hx.runner.merge(t);
      assert.equal(r.ok, true, r.reason);
      assert.equal(fileAt(demo.origin, 'main', 'retry.txt'), 'retry');
      assert.equal(hx.taskOf(task.id).merged?.by, 'you');
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('a branch that is merged later: the task is marked merged without checking again', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin]);
      const task = hx.runner.add({ repo: 'demo', prompt: 'Add the retry button', status: 'inbox' })!;
      const sha = outsideFix(sb, demo, { branch: 'fix-retry', message: `Retry\n\nAutobots-Task: ${task.id}`, write: { 'retry.txt': 'retry\n' } });
      await hx.runner.scanOutside();
      assert.equal(hx.taskOf(task.id).attempts.at(-1)!.delivered, 'branch');

      // Merged on GitHub (or by hand): main now holds the commit.
      git(demo.origin, 'update-ref', 'refs/heads/main', sha);
      await hx.runner.scanOutside();
      const t = hx.taskOf(task.id);
      assert.equal(t.merged?.commit, sha);
      assert.equal(t.attempts.length, 1, 'no second check');
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('a fix that breaks the checks: noted, the task stays open, and its own attempts are not used up', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin]);
      const task = hx.runner.add({ repo: 'demo', prompt: 'Tidy up', status: 'inbox' })!;
      outsideFix(sb, demo, { message: `Tidy up\n\nAutobots-Task: ${task.id}`, remove: ['ok.txt'] });

      await hx.runner.scanOutside();
      const t = hx.taskOf(task.id);
      assert.equal(t.status, 'inbox');
      const a = t.attempts.at(-1)!;
      assert.equal(a.engine, OUTSIDE);
      assert.equal(a.outcome, 'verify-failed');
      assert.equal(a.verified, false);
      assert.equal(a.preexisting, false, 'the base passes, so the fix caused it');
      assert.equal(t.merged, undefined);
      assert.equal(t.epoch, t.attempts.length);
      assert.match(t.note ?? '', /checks fail on it/);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('autobots’ own branches and tasks without the marker are left alone', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin]);
      const task = hx.runner.add({ repo: 'demo', prompt: 'Something', status: 'inbox' })!;
      const other = hx.runner.add({ repo: 'demo', prompt: 'Something else', status: 'inbox' })!;
      outsideFix(sb, demo, { branch: `autobots/${task.id}`, message: `x\n\nAutobots-Task: ${task.id}`, write: { 'a.txt': 'a\n' } });
      outsideFix(sb, demo, { message: 'unrelated work', write: { 'b.txt': 'b\n' } });

      await hx.runner.scanOutside();
      assert.equal(hx.taskOf(task.id).attempts.length, 0);
      assert.equal(hx.taskOf(other.id).attempts.length, 0);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('POST /api/tasks/:id/done with a commit that has no marker: checked and delivered', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    let srv: Awaited<ReturnType<typeof startServer>> | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin]);
      hx.cfg.port = 0;
      const task = hx.runner.add({ repo: 'demo', prompt: 'Fix it', status: 'inbox' })!;
      const sha = outsideFix(sb, demo, { message: 'fixed it, but forgot the marker', write: { 'fix.txt': 'fix\n' } });
      srv = await startServer(hx.runner);

      const res = await fetch(`http://127.0.0.1:${srv.port}/api/tasks/${task.id}/done?commit=${sha}`, { method: 'POST', headers: { 'x-autobots': '1' } });
      assert.equal(res.status, 202);
      const none = await fetch(`http://127.0.0.1:${srv.port}/api/tasks/nope/done`, { method: 'POST', headers: { 'x-autobots': '1' } });
      assert.equal(none.status, 404);

      // The check runs after the answer; wait for it.
      for (let i = 0; i < 200 && hx.taskOf(task.id).status !== 'delivered'; i++) await new Promise((r) => setTimeout(r, 100));
      const t = hx.taskOf(task.id);
      assert.equal(t.status, 'delivered', t.note);
      assert.equal(t.merged?.commit, sha);
      assert.ok(t.reportedAt);
    } finally {
      await srv?.close();
      await hx?.close();
      cleanup(sb);
    }
  });

  test('reported done with nothing to find: says so and keeps looking', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, ['unused']);
      const task = hx.runner.add({ repo: 'demo', prompt: 'Fix it', status: 'inbox' })!;
      assert.equal(await hx.runner.reportDone(hx.taskOf(task.id)), null);
      assert.match(hx.taskOf(task.id).note ?? '', /no commit or pull request with "Autobots-Task: \w+" was found yet/);
      assert.equal(hx.taskOf(task.id).status, 'inbox');
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });
});

