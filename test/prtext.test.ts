import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { cleanPrText, draftPrText } from '../src/prtext.ts';
import type { Repo, Task } from '../src/types.ts';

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

describe('cleanPrText', () => {
  it('reads the first line as the title and the rest as the body', () => {
    assert.deepEqual(cleanPrText('Add login page\n\nAdds the form.\n\n- route\n- tests'), { title: 'Add login page', body: 'Adds the form.\n\n- route\n- tests' });
  });
  it('strips fences, quotes, labels and markdown heading marks', () => {
    assert.deepEqual(cleanPrText('```\nTitle: "Fix the crash"\n\nDescription: Guards the null.\n```'), { title: 'Fix the crash', body: 'Guards the null.' });
    assert.deepEqual(cleanPrText('# Rename the module\n\nBody here'), { title: 'Rename the module', body: 'Body here' });
  });
  it('accepts a JSON answer with title and body', () => {
    assert.deepEqual(cleanPrText('{"title":"Add tests","body":"Covers the parser."}'), { title: 'Add tests', body: 'Covers the parser.' });
  });
  it('gives an empty title for an empty answer', () => {
    assert.deepEqual(cleanPrText('   \n  '), { title: '', body: '' });
  });
  it('keeps the title one line and within 200 characters, and the body within 6000', () => {
    const t = cleanPrText(`${'x'.repeat(300)}\nmore\n\n${'- bullet line that goes on\n'.repeat(400)}`);
    assert.ok(t.title.length <= 200);
    assert.ok(!t.title.includes('\n'));
    assert.ok(t.body.length <= 6000);
  });
});

describe('draftPrText', () => {
  it('asks the model with the request and the diff, and returns its title and body', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ab-pr-'));
    try {
      git(dir, 'init', '-b', 'main');
      writeFileSync(join(dir, 'a.txt'), 'one\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-m', 'init');
      git(dir, 'checkout', '-b', 'autobots/t9');
      writeFileSync(join(dir, 'a.txt'), 'one\nsecond-line\n');
      git(dir, 'commit', '-am', 'work');
      git(dir, 'checkout', 'main');
      const repo = { name: 'p', path: dir, defaultBranch: 'main', hasOrigin: false } as Repo;
      const task = { id: 't9', repo: 'p', title: 'Add a second line', prompt: 'Put a second line in a.txt', attempts: [{ n: 1, branch: 'autobots/t9' }] } as unknown as Task;
      const { reg, seen } = fakeRegistry('Add a second line to a.txt\n\nWrites the extra line.\n- a.txt');
      const out = await draftPrText(reg, repo, task, AbortSignal.timeout(5000));
      assert.equal(out.title, 'Add a second line to a.txt');
      assert.match(out.body, /Writes the extra line/);
      assert.ok(out.body.endsWith('Autobots-Task: t9'), 'the autobots marker is kept on the pull request');
      assert.equal(out.provider, 'fake');
      const prompt = String(seen[0]!.at(-1)!.content);
      assert.match(prompt, /Put a second line in a\.txt/);
      assert.match(prompt, /a\.txt \| \+1 -0/);
      assert.match(prompt, /\+second-line/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('returns an empty result without asking a model when the task has no branch', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ab-pr-'));
    try {
      git(dir, 'init', '-b', 'main');
      writeFileSync(join(dir, 'a.txt'), 'one\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-m', 'init');
      const repo = { name: 'p', path: dir, defaultBranch: 'main', hasOrigin: false } as Repo;
      const task = { id: 'none', repo: 'p', title: 'x', prompt: 'x', attempts: [] } as unknown as Task;
      const { reg, seen } = fakeRegistry('Should not be used');
      const out = await draftPrText(reg, repo, task, AbortSignal.timeout(5000));
      assert.equal(out.title, '');
      assert.equal(out.body, '');
      assert.match(out.reason!, /is gone/);
      assert.equal(seen.length, 0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('throws when the model answers with no title', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ab-pr-'));
    try {
      git(dir, 'init', '-b', 'main');
      writeFileSync(join(dir, 'a.txt'), 'one\n');
      git(dir, 'add', '.');
      git(dir, 'commit', '-m', 'init');
      git(dir, 'checkout', '-b', 'autobots/t10');
      writeFileSync(join(dir, 'a.txt'), 'two\n');
      git(dir, 'commit', '-am', 'work');
      git(dir, 'checkout', 'main');
      const repo = { name: 'p', path: dir, defaultBranch: 'main', hasOrigin: false } as Repo;
      const task = { id: 't10', repo: 'p', title: 'x', prompt: 'x', attempts: [{ n: 1, branch: 'autobots/t10' }] } as unknown as Task;
      const { reg } = fakeRegistry('   ');
      // An empty answer is refused by raceChat itself; a whitespace-only answer that gets past it is refused here.
      await assert.rejects(draftPrText(reg, repo, task, AbortSignal.timeout(5000)), /empty answer|no title came back/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
