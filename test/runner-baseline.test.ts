import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { cleanup, fileAt, harness, headOf, makeRepo, sandbox, type Harness } from './kit.ts';

const T = { timeout: 120_000 };

// The test script prints a TAP line per missing file, so runs can be compared test by test.
// On main, a.txt is missing: `needs a.txt` already fails before any task runs.
const pkg = (test: string) => JSON.stringify({ name: 'demo', version: '0.1.0', private: true, scripts: { test } }, null, 2) + '\n';
const NEEDS = `node -e "let f=0;for(const x of ['a.txt','ok.txt'])if(!require('fs').existsSync(x)){console.log('not ok 1 - needs '+x);f=1}process.exit(f)"`;
const BROKEN_MAIN = { '.gitignore': 'node_modules/\n', 'package.json': pkg(NEEDS), 'ok.txt': 'ok\n' };
// Fails the first time it runs in a checkout, then passes: a flaky test.
const FLAKY = `node -e "const fs=require('fs');if(!fs.existsSync('.ran')){fs.writeFileSync('.ran','');console.log('not ok 1 - timing');process.exit(1)}"`;

describe('checks that already fail, or flake', { concurrency: true }, () => {
  test('a failure main already has is not blamed on the change: delivered on a branch, never merged, no retry, and a fix is queued', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', BROKEN_MAIN, { nodeModules: true });
      hx = await harness(sb, [demo.origin], { deliver: 'merge' });
      const before = headOf(demo.origin);

      const task = hx.runner.add({ repo: 'demo', prompt: 'Bump the version. FILE=change.txt' })!;
      await hx.runner.drain();

      const t = hx.taskOf(task.id);
      assert.equal(t.status, 'delivered');
      assert.equal(t.attempts.length, 1);
      const a = t.attempts[0]!;
      assert.equal(a.delivered, 'branch');
      assert.equal(a.verified, false);
      assert.match(a.reason ?? '', /already fail on main without this change/);
      assert.match(a.reason ?? '', /needs a\.txt/);
      // main is untouched: a change is only merged straight to main when the checks really passed.
      assert.equal(headOf(demo.origin), before);
      assert.equal(fileAt(demo.origin, 'main', 'change.txt'), null);
      assert.deepEqual(a.known, ['`npm run test`: needs a.txt']);
      // autobots queues one task to make main's checks pass again; it may not excuse the failure it was made to fix.
      const fixes = hx.store.state.tasks.filter((x) => x.source === 'checks');
      assert.equal(fixes.length, 1);
      assert.match(fixes[0]!.prompt, /^Fix the checks that already fail on main\n/);
      assert.match(fixes[0]!.prompt, /- `npm run test`: needs a\.txt/);
      assert.equal(fixes[0]!.status, 'blocked');
      assert.equal(fixes[0]!.attempts.at(-1)!.preexisting, true);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('a new failure on top of an old one is still the change\'s fault, and the retry is told which one is new', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', BROKEN_MAIN, { nodeModules: true });
      hx = await harness(sb, [demo.origin], { deliver: 'merge' });

      const task = hx.runner.add({ repo: 'demo', prompt: 'Break more. BREAK FILE=change.txt' })!;
      await hx.runner.drain();

      const t = hx.taskOf(task.id);
      assert.equal(t.status, 'blocked');
      // Two attempts, then the one recovery attempt, then blocked.
      assert.deepEqual(
        t.attempts.map((a) => a.outcome),
        ['verify-failed', 'verify-failed', 'verify-failed'],
      );
      assert.match(t.attempts[0]!.detail ?? '', /new with this change.*needs ok\.txt/);
      assert.equal(t.attempts[0]!.preexisting, false);
      assert.match(t.attempts[0]!.reason ?? '', /this change broke `npm run test`/);
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });

  test('a check that fails once and passes again counts as passed, and says it was flaky', T, async () => {
    const sb = sandbox();
    let hx: Harness | undefined;
    try {
      const demo = makeRepo(sb, 'demo', { '.gitignore': 'node_modules/\n.ran\n', 'package.json': pkg(FLAKY) }, { nodeModules: true });
      hx = await harness(sb, [demo.origin], { deliver: 'merge' });

      const task = hx.runner.add({ repo: 'demo', prompt: 'Add a file. FILE=change.txt' })!;
      await hx.runner.drain();

      const t = hx.taskOf(task.id);
      assert.equal(t.status, 'delivered');
      assert.equal(t.attempts.length, 1);
      assert.equal(t.attempts[0]!.delivered, 'merge');
      assert.equal(t.attempts[0]!.verified, true);
      assert.match(t.attempts[0]!.reason ?? '', /Flaky: `npm run test`: timing/);
      assert.equal(fileAt(demo.origin, 'main', 'change.txt'), 'written by the fake engine');
    } finally {
      await hx?.close();
      cleanup(sb);
    }
  });
});
