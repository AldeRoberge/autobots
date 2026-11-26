import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { cleanup, fileAt, git, harness, headOf, makeRepo, sandbox, withoutGh, worktreeOf, type Harness } from './kit.ts';

const T = { timeout: 120_000 };

// Own file: withoutGh() edits process.env.PATH, so it must not share a process with concurrent tests.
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
