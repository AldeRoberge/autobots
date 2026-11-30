import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { cleanMessage, draftCommitMessage } from '../src/commitmsg.ts';
import type { Repo } from '../src/types.ts';

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore', env: ENV });

/** A registry that records what it was asked and answers with `reply`. */
function fakeRegistry(reply: string) {
  const seen: { content: string | null }[][] = [];
  const reg = {
    usable: () => [{ id: 'fake' }],
    unavailable: () => null,
    chat: async (messages: { content: string | null }[]) => {
      seen.push(messages);
      return { message: { role: 'assistant', content: reply }, provider: 'fake' };
    },
  };
  return { reg: reg as never, seen };
}

describe('cleanMessage', () => {
  it('strips fences, quotes and a leading label', () => {
    assert.equal(cleanMessage('```\nAdd login page\n```'), 'Add login page');
    assert.equal(cleanMessage('"Fix the crash"'), 'Fix the crash');
    assert.equal(cleanMessage('Commit message: Add tests'), 'Add tests');
  });
  it('keeps the result under the server limit', () => {
    const long = Array.from({ length: 40 }, (_, i) => `- bullet number ${i} that is fairly long`).join('\n');
    assert.ok(cleanMessage(long).length <= 480);
  });
});

describe('draftCommitMessage', () => {
  it('shows the model the changes, new files included, and returns its message', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ab-cm-'));
    try {
      git(dir, 'init', '-b', 'main');
      writeFileSync(join(dir, 'a.txt'), 'one\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-m', 'Start the project');
      writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n');
      writeFileSync(join(dir, 'fresh.txt'), 'new\n');
      const { reg, seen } = fakeRegistry('Add a second line\n\n- touch a.txt');
      const out = await draftCommitMessage(reg, [{ name: 'p', path: dir } as Repo], AbortSignal.timeout(5000));
      assert.equal(out.message, 'Add a second line\n\n- touch a.txt');
      const prompt = String(seen[0]!.at(-1)!.content);
      assert.match(prompt, /PROJECT p/);
      assert.match(prompt, /a\.txt/);
      assert.match(prompt, /\+two/);
      assert.match(prompt, /fresh\.txt/);
      assert.match(prompt, /Start the project/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses when nothing changed, without asking a model', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ab-cm-'));
    try {
      git(dir, 'init', '-b', 'main');
      writeFileSync(join(dir, 'a.txt'), 'one\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-m', 'init');
      const { reg, seen } = fakeRegistry('x');
      await assert.rejects(draftCommitMessage(reg, [{ name: 'p', path: dir } as Repo], AbortSignal.timeout(5000)), /nothing has changed/);
      assert.equal(seen.length, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
