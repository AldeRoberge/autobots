import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { cleanup, DEMO_FILES, fileAt, git, harness, headOf, makeRepo, sandbox, subjectsOf, tryGit, withoutGh, worktreeOf, type Harness } from './kit.ts';

const T = { timeout: 120_000 };

test('happy path: a verified change is merged to origin main and local state is cleaned up', T, async () => {
  const sb = sandbox();
  let hx: Harness | undefined;
  try {
    const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
    hx = await harness(sb, [demo.origin]);
    const before = headOf(demo.origin);

    const task = hx.runner.add({ repo: 'demo', prompt: 'Add the change file. FILE=change.txt' })!;
    await hx.runner.drain();

    const t = hx.taskOf(task.id);
    assert.equal(t.status, 'delivered');
    assert.equal(t.attempts.length, 1);
    assert.equal(t.attempts[0]!.outcome, 'delivered');
    assert.equal(t.attempts[0]!.delivered, 'merge');
    assert.equal(t.attempts[0]!.verified, true);

    // The change landed on origin main; the checks file is still there.
    assert.notEqual(headOf(demo.origin), before);
    assert.equal(subjectsOf(demo.origin)[0], 'Add the change file. FILE=change.txt');
    assert.equal(fileAt(demo.origin, 'main', 'change.txt'), 'written by the fake engine');
    assert.equal(fileAt(demo.origin, 'main', 'ok.txt'), 'ok');

    // The user's own clone is untouched.
    assert.equal(existsSync(join(demo.path, 'change.txt')), false);
    assert.equal(git(demo.path, 'status', '--porcelain'), '');
    assert.equal(headOf(demo.path), before);

    // Worktree and task branch are gone.
    assert.equal(existsSync(worktreeOf(sb, 'demo', task.id)), false);
    assert.equal(git(demo.path, 'branch', '--list', `autobots/${task.id}`), '');
    const worktrees = git(demo.path, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree '));
    assert.equal(worktrees.length, 1);
  } finally {
    await hx?.close();
    cleanup(sb);
  }
});

test('no-change twice: the task ends blocked and origin main is unchanged', T, async () => {
  const sb = sandbox();
  let hx: Harness | undefined;
  try {
    const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
    hx = await harness(sb, [demo.origin]);
    const before = headOf(demo.origin);

    const task = hx.runner.add({ repo: 'demo', prompt: 'Do nothing useful. NOCHANGE' })!;
    await hx.runner.drain();

    const t = hx.taskOf(task.id);
    assert.equal(t.status, 'blocked');
    assert.deepEqual(
      t.attempts.map((a) => a.outcome),
      ['no-change', 'no-change'],
    );
    assert.equal(headOf(demo.origin), before);
    assert.equal(existsSync(worktreeOf(sb, 'demo', task.id)), false);
    assert.equal(git(demo.path, 'branch', '--list', `autobots/${task.id}`), '');
  } finally {
    await hx?.close();
    cleanup(sb);
  }
});

test('failing checks: verify-failed twice, then blocked, nothing reaches origin main', T, async () => {
  const sb = sandbox();
  let hx: Harness | undefined;
  try {
    const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
    hx = await harness(sb, [demo.origin]);
    const before = headOf(demo.origin);

    const task = hx.runner.add({ repo: 'demo', prompt: 'Break the checks. BREAK FILE=change.txt' })!;
    await hx.runner.drain();

    const t = hx.taskOf(task.id);
    assert.equal(t.status, 'blocked');
    assert.deepEqual(
      t.attempts.map((a) => a.outcome),
      ['verify-failed', 'verify-failed'],
    );
    assert.match(t.attempts[0]!.detail ?? '', /npm run test/);

    assert.equal(headOf(demo.origin), before);
    assert.equal(fileAt(demo.origin, 'main', 'change.txt'), null);
    assert.equal(fileAt(demo.origin, 'main', 'ok.txt'), 'ok');
    assert.equal(existsSync(join(demo.path, 'change.txt')), false);
  } finally {
    await hx?.close();
    cleanup(sb);
  }
});

test('no checks and no gh: delivered to a kept local branch, main is not touched', T, async () => {
  const sb = sandbox();
  const restorePath = withoutGh();
  let hx: Harness | undefined;
  try {
    const plain = makeRepo(sb, 'plain', { 'README.md': 'plain repo, no package.json\n' });
    hx = await harness(sb, [plain.origin]);
    const before = headOf(plain.origin);

    const task = hx.runner.add({ repo: 'plain', prompt: 'Add a note. FILE=note.txt' })!;
    await hx.runner.drain();

    const t = hx.taskOf(task.id);
    assert.equal(t.status, 'delivered');
    assert.equal(t.attempts[0]!.delivered, 'branch');
    assert.equal(t.attempts[0]!.verified, null);

    // Kept as autobots/<id> in the user's clone, carrying the change.
    assert.match(git(plain.path, 'branch', '--list', `autobots/${task.id}`), new RegExp(`autobots/${task.id}`));
    assert.equal(git(plain.path, 'show', `autobots/${task.id}:note.txt`), 'written by the fake engine');

    // Not merged: origin main and the user's main are unchanged.
    assert.equal(headOf(plain.origin), before);
    assert.equal(fileAt(plain.origin, 'main', 'note.txt'), null);
    assert.equal(headOf(plain.path), before);
    assert.equal(existsSync(worktreeOf(sb, 'plain', task.id)), false);
  } finally {
    restorePath();
    await hx?.close();
    cleanup(sb);
  }
});

test('TASKS.md on main becomes a queued priority-1 task, and refresh does not duplicate it', T, async () => {
  const sb = sandbox();
  let hx: Harness | undefined;
  try {
    const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
    hx = await harness(sb, [demo.origin]);

    writeFileSync(join(demo.path, 'TASKS.md'), '# Tasks\n\n- [ ] add a file (p1)\n- [x] already done\n');
    git(demo.path, 'add', 'TASKS.md');
    git(demo.path, 'commit', '-q', '-m', 'add tasks');
    git(demo.path, 'push', '-q', 'origin', 'main');

    await hx.runner.refresh();
    const fromFile = hx.store.state.tasks.filter((t) => t.source === 'file');
    assert.equal(fromFile.length, 1);
    assert.equal(fromFile[0]!.title, 'add a file');
    assert.equal(fromFile[0]!.priority, 1);
    assert.equal(fromFile[0]!.status, 'queued');
    assert.equal(fromFile[0]!.repo, 'demo');

    await hx.runner.refresh();
    assert.equal(hx.store.state.tasks.filter((t) => t.source === 'file').length, 1);
  } finally {
    await hx?.close();
    cleanup(sb);
  }
});

test('concurrent tasks: the second rebases cleanly onto the newer origin main', T, async () => {
  const sb = sandbox();
  let hx: Harness | undefined;
  try {
    const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
    hx = await harness(sb, [demo.origin]);

    // B starts from the old main, then its fake engine waits until A's file is on origin main.
    const a = hx.runner.add({ repo: 'demo', prompt: 'Add file a. FILE=a.txt' })!;
    const b = hx.runner.add({ repo: 'demo', prompt: 'Add file b. FILE=b.txt WAITFOR=a.txt' })!;
    await hx.runner.drain();

    const ta = hx.taskOf(a.id);
    const tb = hx.taskOf(b.id);
    assert.equal(ta.status, 'delivered');
    assert.equal(tb.status, 'delivered');
    assert.equal(tb.attempts.length, 1);
    assert.equal(tb.attempts[0]!.delivered, 'merge');

    assert.equal(fileAt(demo.origin, 'main', 'a.txt'), 'written by the fake engine');
    assert.equal(fileAt(demo.origin, 'main', 'b.txt'), 'written by the fake engine');
    assert.equal(fileAt(demo.origin, 'main', 'ok.txt'), 'ok');
    const subjects = subjectsOf(demo.origin);
    assert.ok(subjects.includes('Add file a. FILE=a.txt'));
    assert.ok(subjects.includes('Add file b. FILE=b.txt WAITFOR=a.txt'));
    // Linear history: the rebase replayed B on top of A instead of creating a merge commit.
    assert.equal(tryGit(demo.origin, 'rev-parse', '--verify', '-q', 'main^2'), null);
  } finally {
    await hx?.close();
    cleanup(sb);
  }
});
