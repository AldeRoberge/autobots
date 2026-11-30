import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { git } from './kit.ts';
import { moveOrigin, projectDetail, projectOp, projectStatus } from '../src/projectstatus.ts';
import type { Repo } from '../src/types.ts';
import { canFakeGh, fakeGhOnPath } from './fakegh.ts';

const root = mkdtempSync(join(tmpdir(), 'autobots-pstatus-'));
after(() => rmSync(root, { recursive: true, force: true }));

let seq = 0;
/** A bare origin with one commit, and a clone of it tracking main. */
function clone(): { repo: Repo; origin: string; other: string } {
  const n = ++seq;
  const origin = join(root, `origin${n}.git`);
  const path = join(root, `clone${n}`);
  const other = join(root, `other${n}`);
  git(root, 'init', '-q', '--bare', '-b', 'main', origin);
  git(root, 'clone', '-q', origin, other);
  git(other, 'checkout', '-q', '-b', 'main');
  writeFileSync(join(other, 'a.txt'), 'a\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-q', '-m', 'first');
  git(other, 'push', '-q', 'origin', 'main');
  git(root, 'clone', '-q', origin, path);
  return { repo: { name: `p${n}`, path, defaultBranch: 'main', hasOrigin: true, github: false, deliver: 'pr', ci: false }, origin, other };
}

function commit(dir: string, file: string, msg: string) {
  writeFileSync(join(dir, file), msg + '\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', msg);
}

describe('projectStatus', () => {
  test('a clean clone in step with its upstream', async () => {
    const { repo } = clone();
    const s = await projectStatus(repo);
    assert.equal(s.name, repo.name);
    assert.equal(s.branch, 'main');
    assert.equal(s.upstream, 'origin/main');
    assert.deepEqual([s.ahead, s.behind, s.changed], [0, 0, 0]);
    assert.equal(s.lastCommit, 'first');
    assert.ok(s.lastCommitAt && Math.abs(s.lastCommitAt - Date.now()) < 120_000);
    assert.equal(s.github, null);
    assert.equal(s.error, undefined);
  });

  test('counts commits to push and pull, and local changes', async () => {
    const { repo, other } = clone();
    commit(other, 'b.txt', 'theirs');
    git(other, 'push', '-q', 'origin', 'main');
    git(repo.path, 'fetch', '-q');
    commit(repo.path, 'c.txt', 'mine one');
    commit(repo.path, 'd.txt', 'mine two');
    writeFileSync(join(repo.path, 'dirty.txt'), 'x');
    writeFileSync(join(repo.path, 'a.txt'), 'changed');
    const s = await projectStatus(repo);
    assert.deepEqual([s.ahead, s.behind, s.changed], [2, 1, 2]);
    assert.equal(s.lastCommit, 'mine two');
  });

  test('a branch without upstream and a detached HEAD', async () => {
    const { repo } = clone();
    git(repo.path, 'checkout', '-q', '-b', 'local');
    let s = await projectStatus(repo);
    assert.equal(s.branch, 'local');
    assert.equal(s.upstream, null);
    git(repo.path, 'checkout', '-q', '--detach');
    s = await projectStatus(repo);
    assert.equal(s.branch, '(detached)');
  });

  test('reads pull requests, CI and running workflows from gh', { skip: !canFakeGh && 'fake gh needs a POSIX shell' }, async () => {
    const { repo } = clone();
    const gh = fakeGhOnPath({
      'pr list': { stdout: JSON.stringify([{ number: 1 }, { number: 2 }]) },
      'run list': {
        stdout: JSON.stringify([
          { status: 'in_progress', conclusion: '', workflowName: 'CI', headBranch: 'main', url: 'r0' },
          { status: 'completed', conclusion: 'timed_out', workflowName: 'Deploy', headBranch: 'main', url: 'r2' },
          { status: 'completed', conclusion: 'success', workflowName: 'CI', headBranch: 'main', url: 'r1' },
          { status: 'completed', conclusion: 'failure', workflowName: 'Lint', headBranch: 'feature', url: 'r3' },
        ]),
      },
      'repo view o/new': { stdout: JSON.stringify({ isArchived: true, nameWithOwner: 'org/new' }) },
    });
    try {
      const s = await projectStatus({ ...repo, github: true, remote: 'o/new' });
      assert.ok(s.github);
      const { fetchedAt, ...g } = s.github;
      assert.ok(fetchedAt > 0);
      assert.deepEqual(g, { prs: 2, ci: 'failure', ciUrl: 'r2', running: 1, archived: true, movedTo: 'org/new' });
      // A second look within the cache window does not ask GitHub again.
      const before = gh.calls().length;
      await projectStatus({ ...repo, github: true, remote: 'o/new' });
      assert.equal(gh.calls().length, before);
    } finally {
      gh.restore();
    }
  });

  test('green CI, and running when nothing failed', { skip: !canFakeGh && 'fake gh needs a POSIX shell' }, async () => {
    const one = clone().repo;
    const two = clone().repo;
    const gh = fakeGhOnPath({
      'pr list': { stdout: '[]' },
      'run list': { stdout: JSON.stringify([{ status: 'completed', conclusion: 'success', workflowName: 'CI', headBranch: 'main', url: 'ok' }]) },
      'repo view': { stdout: JSON.stringify({ isArchived: false, nameWithOwner: 'o/r' }) },
    });
    try {
      const s = await projectStatus({ ...one, github: true, remote: 'o/r' });
      assert.equal(s.github?.ci, 'success');
      assert.equal(s.github?.ciUrl, 'ok');
      assert.equal(s.github?.movedTo, null);
    } finally {
      gh.restore();
    }
    const gh2 = fakeGhOnPath({
      'pr list': { stdout: '[]' },
      'run list': { stdout: JSON.stringify([{ status: 'queued', conclusion: '', workflowName: 'CI', headBranch: 'main', url: 'q' }]) },
      'repo view': { code: 1 },
    });
    try {
      const s = await projectStatus({ ...two, github: true });
      assert.equal(s.github?.ci, 'running');
      assert.equal(s.github?.running, 1);
    } finally {
      gh2.restore();
    }
  });
});

describe('projectDetail', () => {
  test('lists changed files, recent commits, and what a pull or push would move', async () => {
    const { repo, other } = clone();
    commit(other, 'b.txt', 'incoming one');
    git(other, 'push', '-q', 'origin', 'main');
    git(repo.path, 'fetch', '-q');
    commit(repo.path, 'c.txt', 'outgoing one');
    writeFileSync(join(repo.path, 'new.txt'), 'x');
    const d = await projectDetail(repo);
    assert.deepEqual(d.files, [{ code: '??', path: 'new.txt' }]);
    assert.equal(d.filesMore, 0);
    assert.deepEqual(d.recent.map((c) => c.subject), ['outgoing one', 'first']);
    assert.ok(d.recent[0]!.at > 0);
    assert.deepEqual(d.incoming.map((c) => c.subject), ['incoming one']);
    assert.deepEqual(d.outgoing.map((c) => c.subject), ['outgoing one']);
  });

  test('shows the first 40 changed files and counts the rest', async () => {
    const { repo } = clone();
    for (let i = 0; i < 45; i++) writeFileSync(join(repo.path, `f${i}.txt`), 'x');
    const d = await projectDetail(repo);
    assert.equal(d.files.length, 40);
    assert.equal(d.filesMore, 5);
  });
});

describe('projectOp', () => {
  test('commit: nothing to commit, a message is required, then commits everything', async () => {
    const { repo } = clone();
    assert.deepEqual(await projectOp(repo, 'commit', 'msg'), { name: repo.name, ok: true, detail: 'nothing to commit' });
    writeFileSync(join(repo.path, 'n.txt'), 'x');
    assert.deepEqual(await projectOp(repo, 'commit', '  '), { name: repo.name, ok: false, detail: 'a commit message is required' });
    const steps: string[] = [];
    assert.deepEqual(await projectOp(repo, 'commit', ' save work ', (s) => steps.push(s)), { name: repo.name, ok: true, detail: 'committed' });
    assert.equal(git(repo.path, 'log', '-1', '--format=%s'), 'save work');
    assert.deepEqual(steps, ['Looking for changes', 'Staging 1 file', 'Committing 1 file']);
  });

  test('push, pull and fetch move commits fast-forward only', async () => {
    const { repo, other, origin } = clone();
    assert.deepEqual(await projectOp(repo, 'push'), { name: repo.name, ok: true, detail: 'nothing to push' });
    commit(repo.path, 'm.txt', 'mine');
    assert.deepEqual(await projectOp(repo, 'push'), { name: repo.name, ok: true, detail: 'pushed 1 commit' });
    assert.equal(git(origin, 'log', '-1', '--format=%s', 'main'), 'mine');
    git(other, 'pull', '-q', 'origin', 'main');
    commit(other, 't.txt', 'theirs');
    git(other, 'push', '-q', 'origin', 'main');
    assert.deepEqual(await projectOp(repo, 'fetch'), { name: repo.name, ok: true, detail: 'fetched' });
    assert.deepEqual(await projectOp(repo, 'pull'), { name: repo.name, ok: true, detail: 'fast-forwarded' });
    assert.deepEqual(await projectOp(repo, 'pull'), { name: repo.name, ok: true, detail: 'already up to date' });
  });

  test('refuses without a remote, an upstream or a branch', async () => {
    const { repo } = clone();
    assert.deepEqual(await projectOp({ ...repo, hasOrigin: false }, 'pull'), { name: repo.name, ok: false, detail: 'no remote' });
    git(repo.path, 'checkout', '-q', '-b', 'loose');
    assert.deepEqual(await projectOp(repo, 'push'), { name: repo.name, ok: false, detail: 'loose has no upstream' });
    git(repo.path, 'checkout', '-q', '--detach');
    assert.deepEqual(await projectOp(repo, 'pull'), { name: repo.name, ok: false, detail: 'detached HEAD' });
  });
});

describe('moveOrigin', () => {
  test('refuses a project with no GitHub origin', async () => {
    const { repo } = clone();
    await assert.rejects(moveOrigin(repo), /no GitHub origin/);
    await assert.rejects(moveOrigin({ ...repo, github: true }), /no GitHub origin/);
  });

  test('refuses when GitHub says the repository has not moved', { skip: !canFakeGh && 'fake gh needs a POSIX shell' }, async () => {
    const { repo } = clone();
    const gh = fakeGhOnPath({ 'repo view o/r': { stdout: JSON.stringify({ nameWithOwner: 'O/R' }) } });
    try {
      await assert.rejects(moveOrigin({ ...repo, github: true, remote: 'o/r' }), /has not moved/);
    } finally {
      gh.restore();
    }
  });

  test('puts the old origin back when the new address cannot be reached', { skip: !canFakeGh && 'fake gh needs a POSIX shell' }, async () => {
    const { repo, origin } = clone();
    // Origin is a local path ending in "<root>/origin<n>.git", which reads as slug "<dir>/origin<n>".
    git(repo.path, 'remote', 'set-url', 'origin', `file://${origin}`);
    const slug = origin.split(/[\\/]/).slice(-2).join('/').replace(/\.git$/, '');
    const gh = fakeGhOnPath({ [`repo view ${slug}`]: { stdout: JSON.stringify({ nameWithOwner: 'nowhere/gone' }) } });
    try {
      await assert.rejects(moveOrigin({ ...repo, github: true, remote: slug }), /could not be reached, so origin was left as it was/);
      assert.equal(git(repo.path, 'remote', 'get-url', 'origin'), `file://${origin}`);
    } finally {
      gh.restore();
    }
  });
});
