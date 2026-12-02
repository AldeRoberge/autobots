import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { changedPaths, stageChanges } from '../src/attempt.ts';
import { recoveryNote } from '../src/runner.ts';
import { sameDeps } from '../src/verify.ts';
import { cleanup, DEMO_FILES, fileAt, git, harness, headOf, makeRepo, sandbox, type Harness } from './kit.ts';

const T = { timeout: 120_000 };

describe('staging', () => {
  test('stages only what the engine changed: never ignored paths, the node_modules link or task files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'autobots-stage-'));
    const outside = mkdtempSync(join(tmpdir(), 'autobots-mods-'));
    try {
      git(dir, 'init', '-q', '-b', 'main');
      writeFileSync(join(dir, '.gitignore'), 'node_modules/\ndist/\n*.log\n');
      writeFileSync(join(dir, 'keep.txt'), 'keep\n');
      writeFileSync(join(dir, 'gone.txt'), 'gone\n');
      writeFileSync(join(dir, 'TASKS.md'), '- [ ] something\n');
      git(dir, 'add', '-A');
      git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');

      // The worktree's dependency link (a symlink, which a `node_modules/` rule does not match) and other ignored output.
      mkdirSync(join(outside, 'dep'));
      symlinkSync(outside, join(dir, 'node_modules'), 'junction');
      mkdirSync(join(dir, 'dist'));
      writeFileSync(join(dir, 'dist', 'out.js'), 'built\n');
      writeFileSync(join(dir, 'debug.log'), 'noise\n');
      // The engine's real work, including a name with glob characters (valid on Windows too).
      writeFileSync(join(dir, 'keep.txt'), 'changed\n');
      rmSync(join(dir, 'gone.txt'));
      writeFileSync(join(dir, 'new [x].txt'), 'new\n');
      mkdirSync(join(dir, 'src'));
      writeFileSync(join(dir, 'src', 'new.ts'), 'export {};\n');
      writeFileSync(join(dir, 'TASKS.md'), '- [x] something\n');

      assert.deepEqual((await changedPaths(dir)).sort(), ['gone.txt', 'keep.txt', 'new [x].txt', 'src/new.ts']);
      assert.equal(await stageChanges(dir), 4);
      const staged = git(dir, 'diff', '--cached', '--name-status').split('\n').sort();
      assert.deepEqual(staged, ['A\tnew [x].txt', 'A\tsrc/new.ts', 'D\tgone.txt', 'M\tkeep.txt']);
    } finally {
      rmSync(join(dir, 'node_modules'), { force: true });
      rmSync(dir, { recursive: true, force: true });
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test('nothing to stage is not an error', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'autobots-stage-'));
    try {
      git(dir, 'init', '-q', '-b', 'main');
      writeFileSync(join(dir, '.gitignore'), 'node_modules\n');
      mkdirSync(join(dir, 'node_modules'));
      writeFileSync(join(dir, 'node_modules', 'x.js'), '1\n');
      assert.equal(await stageChanges(dir), 1); // only .gitignore itself
      assert.equal(git(dir, 'diff', '--cached', '--name-only'), '.gitignore');
      git(dir, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'init');
      assert.equal(await stageChanges(dir), 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('dependency changes', () => {
  const pkg = (o: Record<string, unknown>) => JSON.stringify({ name: 'x', version: '0.1.0', scripts: { test: 'vitest' }, ...o }, null, 2);
  test('a version bump, a new script or a reformat installs the same thing', () => {
    assert.equal(sameDeps('package.json', pkg({ dependencies: { a: '^1' } }), pkg({ version: '1.0.0', dependencies: { a: '^1' } })), true);
    assert.equal(sameDeps('package.json', pkg({}), pkg({ scripts: { test: 'vitest', e2e: 'x' } })), true);
    assert.equal(sameDeps('sub/package.json', pkg({ dependencies: { a: '1', b: '2' } }), JSON.stringify({ dependencies: { b: '2', a: '1' }, name: 'x', version: '0.1.0', scripts: { test: 'vitest' } })), true);
    const lock = (v: string) => JSON.stringify({ name: 'x', version: v, lockfileVersion: 3, packages: { '': { name: 'x', version: v, dependencies: { a: '^1' } }, 'node_modules/a': { version: '1.2.3' } } });
    assert.equal(sameDeps('package-lock.json', lock('0.1.0'), lock('1.0.0')), true);
  });
  test('a dependency change, an unreadable file or another lockfile format needs an install', () => {
    assert.equal(sameDeps('package.json', pkg({ dependencies: { a: '^1' } }), pkg({ dependencies: { a: '^2' } })), false);
    assert.equal(sameDeps('package.json', pkg({}), pkg({ overrides: { a: '1' } })), false);
    assert.equal(sameDeps('package.json', pkg({}), '{ not json'), false);
    assert.equal(sameDeps('package.json', null, pkg({})), false);
    const lock = (dep: string) => JSON.stringify({ version: '1.0.0', packages: { '': { version: '1.0.0' }, 'node_modules/a': { version: dep } } });
    assert.equal(sameDeps('package-lock.json', lock('1.2.3'), lock('1.2.4')), false);
    assert.equal(sameDeps('yarn.lock', 'a@1:\n  version 1\n', 'a@1:\n  version 2\n'), false);
  });
});

test('the recovery prompt names the check, says where the failure comes from and forbids weakening tests', () => {
  const pre = recoveryNote({ failedCheck: 'npm run test', preexisting: true, detail: 'FAIL src/e2e.test.ts' }, { defaultBranch: 'main' });
  assert.match(pre, /^RECOVERY:/);
  assert.match(pre, /`npm run test` was already failing on the untouched main/);
  assert.match(pre, /Do not delete, skip or loosen tests/);
  assert.match(pre, /FAIL src\/e2e\.test\.ts/);
  assert.match(recoveryNote({ failedCheck: 'npm run test', preexisting: false }, { defaultBranch: 'main' }), /failed because of the earlier attempts' change/);
  assert.doesNotMatch(recoveryNote({ failedCheck: 'npm run test' }, { defaultBranch: 'main' }), /untouched/);
});

describe('recovering from failed checks', { concurrency: true }, () => {
  const withRunner = async (files: Record<string, string>, fn: (hx: Harness, demo: ReturnType<typeof makeRepo>) => Promise<void>, over: Record<string, unknown> = {}) => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', files, { nodeModules: true });
      hx = await harness(sb, [demo.origin], over);
      await fn(hx, demo);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  };

  test('a change that breaks the checks is told so, gets one recovery attempt with the check output, and is delivered when that fixes it', T, () =>
    withRunner(DEMO_FILES, async (hx, demo) => {
      const task = hx.runner.add({ repo: 'demo', prompt: 'Break, then heal. BREAK HEAL FILE=change.txt' })!;
      await hx.runner.drain();
      const t = hx.taskOf(task.id);
      assert.deepEqual(t.attempts.map((a) => a.outcome), ['verify-failed', 'verify-failed', 'delivered']);
      assert.equal(t.attempts[0]!.failedCheck, 'npm run test');
      assert.equal(t.attempts[0]!.preexisting, false);
      assert.match(t.attempts[0]!.reason ?? '', /this change broke `npm run test`/);
      assert.equal(t.status, 'delivered');
      assert.equal(t.recovery, true);
      // The recovery attempt was the one told to fix the check.
      const log = readFileSync(join(hx.cfg.home, 'runs', `${task.id}-3.log`), 'utf8');
      assert.match(log, /\$ npm run test/);
      assert.equal(fileAt(demo.origin, 'main', 'change.txt'), 'written by the fake engine');
      assert.equal(fileAt(demo.origin, 'main', 'ok.txt'), 'ok');
    }),
  );

  // Run the fixture's check directly so six attempts don't repeatedly pay for npm startup.
  test('when recovery also fails the task is blocked after exactly one extra attempt, and a manual retry gets a fresh recovery', T, () =>
    withRunner(DEMO_FILES, async (hx, demo) => {
      const before = headOf(demo.origin);
      const task = hx.runner.add({ repo: 'demo', prompt: 'Keep breaking. BREAK FILE=change.txt' })!;
      await hx.runner.drain();
      let t = hx.taskOf(task.id);
      assert.equal(t.status, 'blocked');
      assert.deepEqual(t.attempts.map((a) => a.outcome), ['verify-failed', 'verify-failed', 'verify-failed']);
      assert.equal(headOf(demo.origin), before);

      hx.runner.retry(t);
      await hx.runner.drain();
      t = hx.taskOf(task.id);
      assert.equal(t.status, 'blocked');
      assert.equal(t.attempts.length, 6);
    }, { repos: { demo: { verify: [JSON.parse(DEMO_FILES['package.json']!).scripts.test] } } }),
  );

  test('a check already failing on main does not hold the task back, and autobots queues and finishes a fix for main', T, () => {
    const { ['ok.txt']: _ok, ...broken } = DEMO_FILES;
    return withRunner(broken, async (hx, demo) => {
      const task = hx.runner.add({ repo: 'demo', prompt: 'Bump something. HEAL FILE=change.txt' })!;
      await hx.runner.drain();
      // The task itself ships on its first attempt, on a branch: never merged while main's checks are red.
      const t = hx.taskOf(task.id);
      assert.equal(t.status, 'delivered');
      assert.equal(t.attempts.length, 1);
      assert.equal(t.attempts[0]!.delivered, 'branch');
      assert.deepEqual(t.attempts[0]!.known, ['`npm run test`']);
      assert.match(t.note ?? '', /checks already fail on main without this change/);

      // The fix task may not excuse the failure it exists to fix: it is retried, then its recovery attempt heals main.
      const fix = hx.store.state.tasks.find((x) => x.source === 'checks')!;
      assert.equal(fix.priority, 1);
      assert.deepEqual(fix.attempts.map((a) => a.outcome), ['verify-failed', 'verify-failed', 'delivered']);
      assert.equal(fix.attempts[0]!.preexisting, true);
      assert.match(fix.attempts[0]!.reason ?? '', /`npm run test` already fails on main without this change/);
      assert.equal(fix.attempts[2]!.delivered, 'merge');
      assert.equal(fileAt(demo.origin, 'main', 'ok.txt'), 'ok');
      assert.equal(hx.store.state.tasks.filter((x) => x.source === 'checks').length, 1);
    });
  });

  test('a version-only bump of package.json and the lockfile reuses the installed dependencies instead of reinstalling', T, () => {
    const lock = JSON.stringify({ name: 'demo', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'demo', version: '1.0.0' } } }, null, 2) + '\n';
    return withRunner({ ...DEMO_FILES, 'package-lock.json': lock }, async (hx, demo) => {
      const task = hx.runner.add({ repo: 'demo', prompt: 'Bump the version. BUMP' })!;
      await hx.runner.drain();
      const t = hx.taskOf(task.id);
      assert.equal(t.status, 'delivered', t.note);
      assert.match(fileAt(demo.origin, 'main', 'package.json') ?? '', /"version": "2.0.0"/);
      const log = readFileSync(join(hx.cfg.home, 'runs', `${task.id}-1.log`), 'utf8');
      assert.doesNotMatch(log, /npm (ci|install)/);
      assert.equal(t.attempts[0]!.steps?.some((s) => s.key === 'install'), false);
    });
  });
});

describe('queue status', () => {
  test('says every engine is paused, and when the first is back, instead of "Starting the next task"', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, ['unused']);
      assert.equal(hx.runner.queueStatus(), null);

      const inbox = hx.runner.add({ repo: 'demo', prompt: 'Wait for approval. NOCHANGE', status: 'inbox' })!;
      assert.match(hx.runner.queueStatus()?.text ?? '', /1 task waits in the inbox/);

      const until = Date.now() + 12 * 60_000;
      hx.store.mutate((s) => void (s.engineHold.fake = { until, reason: 'fake is at its limit' }));
      hx.runner.approve(inbox);
      const w = hx.runner.queueStatus();
      assert.match(w?.text ?? '', /^1 task is waiting for an engine\. Every engine is paused \(.*fake: fake is at its limit/);
      assert.equal(w?.until, until);

      // Once the hold ends the next task can start, so there is nothing to explain.
      hx.store.mutate((s) => void (s.engineHold.fake = { until: Date.now() - 1, reason: 'over' }));
      assert.equal(hx.runner.queueStatus(), null);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });
});
