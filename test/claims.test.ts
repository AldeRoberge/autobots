import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { missingClaims } from '../src/attempt.ts';
import { CLAUDE_ALLOWED_TOOLS, claudeArgs } from '../src/engines.ts';
import { cleanup, DEMO_FILES, fileAt, harness, headOf, makeRepo, sandbox, type Harness } from './kit.ts';

const T = { timeout: 120_000 };

test('missingClaims flags a created file that is not there, and the original bad report', () => {
  const report = 'I created `VERSION` at the repo root containing `V1.0.0`.\nCheck: matches `^V\\d+\\.\\d+\\.\\d+$`.';
  assert.deepEqual(missingClaims(report, () => false), ['VERSION']);
  assert.deepEqual(missingClaims(report, () => true), []);
});

test('missingClaims ignores versions, URLs, absolute and parent paths, deletions and negations', () => {
  const none = (r: string) => missingClaims(r, () => false);
  assert.deepEqual(none('Created `V1.0.0` and `1.2.3`.'), []);
  assert.deepEqual(none('Created `https://x.io/a.txt`, `/etc/passwd`, `../up.txt`.'), []);
  assert.deepEqual(none('I removed `old.txt` and created a new layout.'), []);
  assert.deepEqual(none("I couldn't create `x.txt` here."), []);
  assert.deepEqual(none('I edited `src/a.ts`.'), []); // only creations are checked
});

test('missingClaims finds nested paths and dedupes', () => {
  assert.deepEqual(missingClaims('Created `src/new/file.ts`. Wrote `src/new/file.ts` again; created `README`.', () => false), ['src/new/file.ts', 'README']);
});

test('claude engine gets an allowlist for checks (never git add/commit/push) via a settings file', () => {
  const home = mkdtempSync(join(tmpdir(), 'autobots-args-'));
  try {
    const args = claudeArgs({ home, codeIndex: false, mcpServers: {} } as never);
    assert.equal(args[0], '-p');
    const file = args[args.indexOf('--settings') + 1]!;
    assert.ok(existsSync(file));
    const allow = (JSON.parse(readFileSync(file, 'utf8')) as { permissions: { allow: string[] } }).permissions.allow;
    assert.deepEqual(allow, CLAUDE_ALLOWED_TOOLS);
    assert.ok(allow.includes('Bash(npm run:*)'));
    assert.ok(!allow.some((a) => /git (add|commit|push)|install|publish/.test(a)));
    assert.ok(args.every((a) => !/[()\s]/.test(a) || a === file), 'no argv entry may contain spaces or parentheses');
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test('an engine that reports a file it never wrote is rejected with a clear reason, and nothing ships', T, async () => {
  const sb = sandbox();
  let hx: Harness | undefined;
  try {
    const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
    hx = await harness(sb, [demo.origin]);
    const before = headOf(demo.origin);
    const task = hx.runner.add({ repo: 'demo', prompt: 'Add a version file. FILE=change.txt CLAIM=VERSION' })!;
    await hx.runner.drain();
    const t = hx.taskOf(task.id);
    assert.equal(t.status, 'blocked');
    assert.deepEqual(t.attempts.map((a) => a.outcome), ['verify-failed', 'verify-failed']);
    assert.match(t.attempts[0]!.reason ?? '', /said it created `VERSION`.*not in the change/);
    assert.equal(headOf(demo.origin), before);
    assert.equal(fileAt(demo.origin, 'main', 'change.txt'), null);
  } finally {
    await hx?.close();
    cleanup(sb);
  }
});

test('a truthful report still delivers', T, async () => {
  const sb = sandbox();
  let hx: Harness | undefined;
  try {
    const demo = makeRepo(sb, 'demo', DEMO_FILES, { nodeModules: true });
    hx = await harness(sb, [demo.origin]);
    const task = hx.runner.add({ repo: 'demo', prompt: 'Add it. FILE=change.txt CLAIM=change.txt' })!;
    await hx.runner.drain();
    assert.equal(hx.taskOf(task.id).status, 'delivered');
    assert.equal(fileAt(demo.origin, 'main', 'change.txt'), 'written by the fake engine');
  } finally {
    await hx?.close();
    cleanup(sb);
  }
});
