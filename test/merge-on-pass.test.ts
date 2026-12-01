import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { cleanup, DEMO_FILES, fileAt, git, harness, headOf, makeRepo, sandbox, tryGit, type Harness } from './kit.ts';

const T = { timeout: 120_000 };

/** The task's kept branch in the user's clone, or null when it was deleted. */
const keptBranch = (path: string, id: string) => tryGit(path, 'rev-parse', '--verify', '-q', `refs/heads/autobots/${id}`);

// Merging to main is the last step of a task, and only when its checks pass. Every other case keeps the change on a branch.
describe('merge to main when checks pass', { concurrency: true }, () => {
  test('checks pass: merged into origin main as the last step, and the branch is gone', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin]);
      assert.equal(hx.runner.projectOn('demo', 'merge'), true, 'on by default');

      const task = hx.runner.add({ repo: 'demo', prompt: 'Add the change file. FILE=change.txt' })!;
      await hx.runner.drain();

      const t = hx.taskOf(task.id);
      const a = t.attempts.at(-1)!;
      assert.equal(a.delivered, 'merge', a.reason);
      assert.equal(a.verified, true);
      assert.match(a.reason ?? '', /merged to main after the checks passed/);
      assert.equal(t.merged?.by, 'autobots');
      assert.equal(fileAt(demo.origin, 'main', 'change.txt'), 'written by the fake engine');
      assert.equal(keptBranch(demo.path, task.id), null);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('the switch off: kept on a branch, origin main untouched', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin]);
      hx.runner.setProjectSwitch('demo', 'merge', false);
      const before = headOf(demo.origin);

      const task = hx.runner.add({ repo: 'demo', prompt: 'Add the change file. FILE=change.txt' })!;
      await hx.runner.drain();

      const a = hx.taskOf(task.id).attempts.at(-1)!;
      assert.equal(a.delivered, 'branch', a.reason);
      assert.equal(a.verified, true);
      assert.match(a.reason ?? '', /delivery is set to branch/);
      assert.equal(headOf(demo.origin), before);
      assert.equal(git(demo.path, 'show', `autobots/${task.id}:change.txt`), 'written by the fake engine');
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('failing checks: never merged and never kept as delivered', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin], { maxAttempts: 1 });
      const before = headOf(demo.origin);

      const task = hx.runner.add({ repo: 'demo', prompt: 'Break the checks. BREAK FILE=change.txt' })!;
      await hx.runner.drain();

      const t = hx.taskOf(task.id);
      assert.notEqual(t.status, 'delivered');
      assert.ok(t.attempts.every((x) => x.outcome === 'verify-failed' && x.delivered === undefined));
      assert.equal(headOf(demo.origin), before);
      assert.equal(fileAt(demo.origin, 'main', 'change.txt'), null);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('conflict with newer work on main: kept on a branch at the commit that passed, main keeps the newer work', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin]);

      const task = hx.runner.add({ repo: 'demo', prompt: 'Add the change file. RACE=change.txt FILE=change.txt' })!;
      await hx.runner.drain();

      const t = hx.taskOf(task.id);
      const a = t.attempts.at(-1)!;
      assert.equal(t.attempts.length, 1, 'a conflict does not rerun the engine');
      assert.equal(a.delivered, 'branch', a.reason);
      assert.equal(a.verified, true);
      assert.match(a.reason ?? '', /conflicts with newer work on main/);
      assert.equal(t.merged, undefined);
      assert.equal(fileAt(demo.origin, 'main', 'change.txt'), 'newer work on main');
      // The kept branch is the verified commit, not a half-done rebase.
      assert.equal(keptBranch(demo.path, task.id), a.commit);
      assert.equal(git(demo.path, 'show', `autobots/${task.id}:change.txt`), 'written by the fake engine');
      assert.equal(git(demo.path, 'status', '--porcelain'), '');
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('no main left on origin: kept on a branch', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin]);

      const task = hx.runner.add({ repo: 'demo', prompt: 'Add the change file. DROPMAIN FILE=change.txt' })!;
      await hx.runner.drain();

      const a = hx.taskOf(task.id).attempts.at(-1)!;
      assert.equal(a.delivered, 'branch', a.reason);
      assert.match(a.reason ?? '', /origin has no main branch/);
      assert.equal(tryGit(demo.origin, 'rev-parse', '--verify', '-q', 'refs/heads/main'), null, 'nothing recreated main');
      assert.equal(keptBranch(demo.path, task.id), a.commit);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('a repo with no checks is not merged, even with the switch on', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const plain = makeRepo(sb, 'plain', { 'README.md': 'no checks here\n' });
      hx = await harness(sb, [plain.origin]);
      const before = headOf(plain.origin);

      const task = hx.runner.add({ repo: 'plain', prompt: 'Add a note. FILE=note.txt' })!;
      await hx.runner.drain();

      const a = hx.taskOf(task.id).attempts.at(-1)!;
      assert.equal(a.delivered, 'branch', a.reason);
      assert.equal(a.verified, null);
      assert.match(a.reason ?? '', /no checks/);
      assert.equal(headOf(plain.origin), before);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });
});

describe('the Merge switch follows the config file until flipped', () => {
  test('deliver "branch" starts it off; turning it on merges; turning it back stores nothing', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin], { deliver: 'branch' });
      const r = hx.runner;
      const repo = r.repos.find((x) => x.name === 'demo')!;
      assert.equal(r.projectOn('demo', 'merge'), false);
      assert.equal(r.deliverFor(repo), 'branch');

      r.setProjectSwitch('demo', 'merge', true);
      assert.deepEqual(hx.store.state.projects, { demo: { merge: true } });
      assert.equal(r.deliverFor(repo), 'merge');

      const task = r.add({ repo: 'demo', prompt: 'Add the change file. FILE=change.txt' })!;
      await r.drain();
      assert.equal(hx.taskOf(task.id).attempts.at(-1)!.delivered, 'merge');
      assert.equal(fileAt(demo.origin, 'main', 'change.txt'), 'written by the fake engine');

      r.setProjectSwitch('demo', 'merge', false);
      assert.equal(hx.store.state.projects, undefined, 'back to the config default leaves no trace');
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('deliver "pr" with the switch off keeps opening pull requests', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin], { deliver: 'pr' });
      const repo = hx.runner.repos.find((x) => x.name === 'demo')!;
      assert.equal(hx.runner.projectOn('demo', 'merge'), false);
      assert.equal(hx.runner.deliverFor(repo), 'pr');
      hx.runner.setProjectSwitch('demo', 'merge', true);
      assert.equal(hx.runner.deliverFor(repo), 'merge');
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });
});
