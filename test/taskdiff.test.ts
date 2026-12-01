import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { parseUnifiedDiff, taskDiff } from '../src/taskdiff.ts';
import type { Repo, Task } from '../src/types.ts';

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore', env: ENV });

const SAMPLE = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,4 @@
 one
-two
+two two
+three
 four
diff --git a/new.txt b/new.txt
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+hello
+world
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 4444444..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-bye
diff --git a/logo.png b/logo.png
index 5555555..6666666 100644
Binary files a/logo.png and b/logo.png differ
`;

describe('parseUnifiedDiff', () => {
  it('reads path, status and counts for each file', () => {
    const files = parseUnifiedDiff(SAMPLE);
    assert.deepEqual(
      files.map(({ path, status, additions, deletions }) => ({ path, status, additions, deletions })),
      [
        { path: 'src/a.ts', status: 'modified', additions: 2, deletions: 1 },
        { path: 'new.txt', status: 'added', additions: 2, deletions: 0 },
        { path: 'gone.txt', status: 'deleted', additions: 0, deletions: 1 },
        { path: 'logo.png', status: 'binary', additions: 0, deletions: 0 },
      ],
    );
  });

  it('keeps the hunks as the patch, without the file headers', () => {
    const [a] = parseUnifiedDiff(SAMPLE);
    assert.ok(a!.patch.startsWith('@@ -1,3 +1,4 @@'));
    assert.ok(a!.patch.includes('+two two'));
    assert.ok(!a!.patch.includes('diff --git'));
    assert.equal(a!.truncated, false);
  });

  it('does not count header lines that start with + or -', () => {
    const [a] = parseUnifiedDiff(SAMPLE);
    assert.equal(a!.additions, 2);
    assert.equal(a!.deletions, 1);
  });

  it('cuts a long patch to the per-file cap and says so', () => {
    const body = Array.from({ length: 500 }, (_, i) => `+line ${i}`).join('\n');
    const text = `diff --git a/big.txt b/big.txt\n--- /dev/null\n+++ b/big.txt\n@@ -0,0 +1,500 @@\n${body}\n`;
    const [f] = parseUnifiedDiff(text, 300);
    assert.equal(f!.truncated, true);
    assert.ok(f!.patch.length <= 300);
    assert.equal(f!.additions, 500, 'the counts still cover the whole file');
  });

  it('returns nothing for empty output', () => {
    assert.deepEqual(parseUnifiedDiff(''), []);
  });
});

describe('taskDiff', () => {
  it('returns an empty result with a reason when the task has no branch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ab-td-'));
    try {
      git(dir, 'init', '-b', 'main');
      writeFileSync(join(dir, 'a.txt'), 'one\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-m', 'init');
      const repo = { name: 'p', path: dir, defaultBranch: 'main', hasOrigin: false } as Repo;
      const task = { id: 't1', repo: 'p', attempts: [] } as unknown as Task;
      const out = await taskDiff(repo, task);
      assert.deepEqual(out.files, []);
      assert.equal(out.branch, null);
      assert.match(out.reason!, /autobots\/t1 is gone/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns an empty result when the project is no longer on disk', async () => {
    const task = { id: 't2', repo: 'gone', attempts: [] } as unknown as Task;
    const out = await taskDiff(undefined, task);
    assert.deepEqual(out.files, []);
    assert.match(out.reason!, /no longer on disk/);
  });

  it('diffs the task branch against the default branch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ab-td-'));
    try {
      git(dir, 'init', '-b', 'main');
      writeFileSync(join(dir, 'a.txt'), 'one\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-m', 'init');
      git(dir, 'checkout', '-b', 'autobots/t3');
      writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n');
      writeFileSync(join(dir, 'fresh.txt'), 'new\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-m', 'work');
      git(dir, 'checkout', 'main');
      const repo = { name: 'p', path: dir, defaultBranch: 'main', hasOrigin: false } as Repo;
      const task = { id: 't3', repo: 'p', attempts: [{ n: 1 }] } as unknown as Task;
      const out = await taskDiff(repo, task);
      assert.equal(out.branch, 'autobots/t3');
      assert.equal(out.base, 'main');
      assert.deepEqual(out.files.map((f) => [f.path, f.status, f.additions, f.deletions]), [
        ['a.txt', 'modified', 1, 0],
        ['fresh.txt', 'added', 1, 0],
      ]);
      assert.equal(out.additions, 2);
      assert.match(out.files[0]!.patch, /\+two/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
