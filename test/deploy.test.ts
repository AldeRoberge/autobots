import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { choreIdea, humanIdea, judge, riskyIdea } from '../src/brain.ts';
import { deployConfig } from '../src/config.ts';
import { cleanup, DEMO_FILES, fileAt, harness, headOf, makeRepo, sandbox, type Harness } from './kit.ts';

const T = { timeout: 120_000 };
/** Deploy command that succeeds only once the merged tree holds `file`. */
const needs = (file: string) => `node -e "process.exit(require('fs').existsSync('${file}')?0:(console.error('deploy needs ${file}'),1))"`;

describe('merge, deploy and fix', { concurrency: true }, () => {
  test('a merged change is deployed and marked merged', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin], { repos: { demo: { deploy: { command: needs('ok.txt') } } } });
      const task = hx.runner.add({ repo: 'demo', prompt: 'Add the change file. FILE=change.txt' })!;
      await hx.runner.drain();
      const t = hx.taskOf(task.id);
      assert.equal(t.status, 'delivered');
      assert.equal(t.merged?.by, 'autobots');
      assert.equal(t.merged?.commit, headOf(demo.origin));
      assert.equal(t.deploy?.state, 'succeeded', t.deploy?.reason);
      assert.equal(t.deploy?.commit, headOf(demo.origin));
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('a failed deploy queues a fix that merges and deploys again', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin], { repos: { demo: { deploy: { command: needs('fixed.txt'), maxFixes: 2 } } } });
      const task = hx.runner.add({ repo: 'demo', prompt: 'Add the change file. FILE=change.txt DEPLOYFIX=fixed.txt' })!;
      await hx.runner.drain();
      const t = hx.taskOf(task.id);
      assert.equal(t.deploy?.state, 'failed');
      assert.match(t.deploy?.detail ?? '', /deploy needs fixed\.txt/);
      const fix = hx.taskOf(t.deploy!.fixTask!);
      assert.equal(fix.source, 'deploy');
      assert.equal(fix.parent, t.id);
      assert.equal(fix.fixDepth, 1);
      assert.match(fix.prompt, /The deploy of demo failed/);
      assert.equal(fix.status, 'delivered');
      assert.equal(fix.merged?.by, 'autobots');
      assert.equal(fix.deploy?.state, 'succeeded', fix.deploy?.reason);
      assert.equal(fileAt(demo.origin, 'main', 'fixed.txt'), 'fixed');
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('the fix limit stops the chain and says it needs you', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin], { repos: { demo: { deploy: { command: needs('never.txt'), maxFixes: 1 } } } });
      const task = hx.runner.add({ repo: 'demo', prompt: 'Add the change file. FILE=change.txt DEPLOYFIX=fixed.txt' })!;
      await hx.runner.drain();
      const t = hx.taskOf(task.id);
      const fix = hx.taskOf(t.deploy!.fixTask!);
      assert.equal(fix.deploy?.state, 'failed');
      assert.equal(fix.deploy?.fixTask, undefined);
      assert.match(fix.deploy?.reason ?? '', /gave up after 1 fix in a row/);
      assert.equal(hx.store.state.tasks.filter((x) => x.source === 'deploy').length, 1);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('a task kept on a branch can be merged by hand, then deploys', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin], { deliver: 'branch', repos: { demo: { deploy: { command: needs('change.txt') } } } });
      const before = headOf(demo.origin);
      const task = hx.runner.add({ repo: 'demo', prompt: 'Add the change file. FILE=change.txt' })!;
      await hx.runner.drain();
      assert.equal(hx.taskOf(task.id).attempts.at(-1)!.delivered, 'branch');
      assert.equal(headOf(demo.origin), before);
      assert.equal(hx.runner.mergeable(hx.taskOf(task.id)), true);

      const r = await hx.runner.merge(hx.taskOf(task.id));
      assert.equal(r.ok, true, r.reason);
      await hx.runner.drain();
      const t = hx.taskOf(task.id);
      assert.equal(t.merged?.by, 'you');
      assert.equal(fileAt(demo.origin, 'main', 'change.txt'), 'written by the fake engine');
      assert.equal(t.deploy?.state, 'succeeded', t.deploy?.reason);
      assert.equal(hx.runner.mergeable(t), false);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('tasks of a repo that disappeared are cancelled, not left queued', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
      makeRepo(sb, 'other', DEMO_FILES, { nodeModules: true });
      hx = await harness(sb, [demo.origin]);
      hx.store.mutate((s) => void (s.paused = true));
      const task = hx.runner.add({ repo: 'demo', prompt: 'Add the change file. FILE=change.txt' })!;
      rmSync(demo.path, { recursive: true, force: true });
      await hx.runner.refresh();
      const t = hx.taskOf(task.id);
      assert.equal(t.status, 'cancelled');
      assert.match(t.note ?? '', /no longer on disk/);
      assert.equal(hx.runner.retryable(t), false);
      assert.equal(existsSync(join(demo.path)), false);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });
});

describe('deploy config', () => {
  test('needs something to run or watch, and caps fixes', () => {
    assert.equal(deployConfig(undefined), null);
    assert.equal(deployConfig({}), null);
    assert.equal(deployConfig({ healthUrl: 'not a url' }), null);
    assert.deepEqual(deployConfig({ workflow: 'Deploy' }), { workflow: 'Deploy', dispatch: false, timeoutMs: 30 * 60_000, maxFixes: 2 });
    assert.equal(deployConfig({ command: 'x', maxFixes: 99 })!.maxFixes, 5);
    assert.equal(deployConfig({ command: 'x', maxFixes: 0 })!.maxFixes, 0);
  });
});

describe('scout idea filters', () => {
  test('renames and moves of files or folders are refused', () => {
    assert.ok(riskyIdea('Rename folder with spaces to ASCII safe name\nRename the directory "Alien Garden" to "Alien_Garden"'));
    assert.ok(riskyIdea('Move the utils module into src/lib'));
    assert.equal(riskyIdea('Let players rename their saved games from the load screen'), null);
  });
  test('housekeeping is refused', () => {
    assert.ok(choreIdea('Add build output to .gitignore'));
    assert.ok(choreIdea('Add unit tests for the parser'));
    assert.ok(choreIdea('Bump outdated dependencies'));
    assert.equal(choreIdea('Remember the last opened project between sessions'), null);
  });
  test('work that needs a person is refused', () => {
    assert.ok(humanIdea('Review translations with native speakers, visually verify layouts, and localize'));
    assert.ok(humanIdea('Run user testing on the onboarding flow'));
    assert.equal(humanIdea('Show a progress bar while files upload'), null);
  });
  test('risk weighs heavily and any risky review vetoes', () => {
    // The scores the "Alien Garden" rename got: value 6, risk 4.
    assert.equal(judge([{ value: 6, risk: 4, effort: 2 }, { value: 6, risk: 4, effort: 4 }]).ok, false);
    assert.equal(judge([{ value: 8, risk: 2, effort: 3 }, { value: 8, risk: 6, effort: 3 }]).ok, false);
    assert.equal(judge([{ value: 8, risk: 2, effort: 3 }, { value: 7, risk: 1, effort: 2 }]).ok, true);
    assert.equal(judge([{ value: 8, risk: 1, effort: 1 }]).ok, false);
  });
});
