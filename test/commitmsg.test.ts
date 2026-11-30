import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { cleanMessage, draftCommitMessage, draftCommitMessages } from '../src/commitmsg.ts';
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

describe('draftCommitMessages', () => {
  it('writes one message per project from that project alone, and skips clean ones', async () => {
    const dirs = ['a', 'b', 'c'].map(() => mkdtempSync(join(tmpdir(), 'ab-cm-')));
    try {
      for (const [i, dir] of dirs.entries()) {
        git(dir, 'init', '-b', 'main');
        writeFileSync(join(dir, 'f.txt'), 'one\n');
        git(dir, 'add', '.');
        git(dir, 'commit', '-m', 'init');
        if (i < 2) writeFileSync(join(dir, 'f.txt'), `one\nchange-${i}\n`); // the third stays clean
      }
      const seen: string[] = [];
      const reg = {
        usable: () => [{ id: 'fake' }],
        unavailable: () => null,
        chat: async (messages: { content: string | null }[]) => {
          const prompt = String(messages.at(-1)!.content);
          seen.push(prompt);
          return { message: { role: 'assistant', content: `Update ${/change-(\d)/.exec(prompt)![1]}` }, provider: 'fake' };
        },
      } as never;
      const repos = dirs.map((path, i) => ({ name: `p${i}`, path }) as Repo);
      const out = await draftCommitMessages(reg, repos, AbortSignal.timeout(5000));
      assert.deepEqual(out.messages, { p0: 'Update 0', p1: 'Update 1' });
      assert.deepEqual(out.clean, ['p2']);
      assert.deepEqual(out.failed, {});
      assert.equal(seen.length, 2);
      assert.ok(seen.every((p) => !/change-0/.test(p) || !/change-1/.test(p)), 'each prompt covers one project');
    } finally {
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    }
  });

  it('reports a clean project as clean, without asking a model or failing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ab-cm-'));
    try {
      git(dir, 'init', '-b', 'main');
      writeFileSync(join(dir, 'a.txt'), 'one\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-m', 'init');
      const { reg, seen } = fakeRegistry('x');
      const out = await draftCommitMessages(reg, [{ name: 'p', path: dir } as Repo], AbortSignal.timeout(5000));
      assert.deepEqual(out.clean, ['p']);
      assert.deepEqual(out.messages, {});
      assert.equal(seen.length, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps going when one project cannot be drafted', async () => {
    const dirs = ['a', 'b'].map(() => mkdtempSync(join(tmpdir(), 'ab-cm-')));
    try {
      for (const [i, dir] of dirs.entries()) {
        git(dir, 'init', '-b', 'main');
        writeFileSync(join(dir, 'f.txt'), `new-${i}\n`);
      }
      const reg = {
        usable: () => [{ id: 'fake' }],
        unavailable: () => null,
        chat: async (messages: { content: string | null }[]) => {
          if (/PROJECT bad/.test(String(messages.at(-1)!.content))) throw new Error('model down');
          return { message: { role: 'assistant', content: 'Add file' }, provider: 'fake' };
        },
      } as never;
      const out = await draftCommitMessages(reg, [{ name: 'good', path: dirs[0]! } as Repo, { name: 'bad', path: dirs[1]! } as Repo], AbortSignal.timeout(5000));
      assert.deepEqual(out.messages, { good: 'Add file' });
      assert.ok(out.failed.bad);
    } finally {
      for (const d of dirs) rmSync(d, { recursive: true, force: true });
    }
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
