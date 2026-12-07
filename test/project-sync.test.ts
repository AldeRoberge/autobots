import './identity.ts';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { projectOp, projectStatus } from '../src/projectstatus.ts';
import type { Repo } from '../src/types.ts';
import { git } from './kit.ts';

const txt = (f: string) => readFileSync(f, 'utf8').split('\r\n').join('\n');
let base: string;
let n = 0;

/** A bare remote with one commit on main, a clone of it ("mine") and a second clone ("other") used to push newer work. */
function fixture() {
  const dir = join(base, `case${n++}`);
  const remote = join(dir, 'remote.git');
  const mine = join(dir, 'mine');
  const other = join(dir, 'other');
  git(dir.replace(/[^\\/]+$/, ''), 'init', '--bare', '-b', 'main', remote.replace(/^/, ''));
  git(base, 'clone', remote, other);
  writeFileSync(join(other, 'a.txt'), 'one\n');
  writeFileSync(join(other, 'package.json'), '{"name":"x","version":"1.2.3"}\n');
  git(other, 'add', '-A');
  git(other, 'commit', '-m', 'init');
  git(other, 'push', 'origin', 'main');
  git(base, 'clone', remote, mine);
  const repo: Repo = { name: 'mine', path: mine, defaultBranch: 'main', hasOrigin: true, github: false, deliver: 'merge', ci: false };
  const pushFromOther = (file: string, text: string, msg: string) => {
    git(other, 'pull', '--ff-only');
    writeFileSync(join(other, file), text);
    git(other, 'add', '-A');
    git(other, 'commit', '-m', msg);
    git(other, 'push', 'origin', 'main');
  };
  return { repo, mine, other, pushFromOther };
}

before(() => void (base = mkdtempSync(join(tmpdir(), 'autobots-sync-'))));
after(() => rmSync(base, { recursive: true, force: true, maxRetries: 3 }));

describe('project status: versions', () => {
  it('reports the commit and the version in package.json', async () => {
    const { repo } = fixture();
    const s = await projectStatus(repo);
    assert.equal(s.version, '1.2.3');
    assert.match(s.head ?? '', /^[0-9a-f]{7,}$/);
    assert.equal(s.onDefault, true);
    assert.equal(s.midway, null);
  });
});

describe('update to the default branch', () => {
  it('fast-forwards when the remote moved', async () => {
    const { repo, mine, pushFromOther } = fixture();
    pushFromOther('b.txt', 'two\n', 'add b');
    const r = await projectOp(repo, 'update', {});
    assert.equal(r.ok, true, r.detail);
    assert.match(r.detail, /fast-forwarded/);
    assert.equal(txt(join(mine, 'b.txt')), 'two\n');
  });

  it('moves a project off a feature branch, stashing uncommitted changes', async () => {
    const { repo, mine, pushFromOther } = fixture();
    git(mine, 'checkout', '-b', 'feature');
    writeFileSync(join(mine, 'wip.txt'), 'work in progress\n');
    pushFromOther('b.txt', 'two\n', 'add b');
    const r = await projectOp(repo, 'update', { dirty: 'stash' });
    assert.equal(r.ok, true, r.detail);
    assert.equal(git(mine, 'branch', '--show-current'), 'main');
    assert.equal(txt(join(mine, 'b.txt')), 'two\n');
    assert.match(git(mine, 'stash', 'list'), /autobots update/);
    assert.ok(r.stashed);
    git(mine, 'stash', 'pop');
    assert.equal(txt(join(mine, 'wip.txt')), 'work in progress\n');
  });

  it('leaves a dirty project alone when told to skip', async () => {
    const { repo, mine, pushFromOther } = fixture();
    writeFileSync(join(mine, 'wip.txt'), 'x\n');
    pushFromOther('b.txt', 'two\n', 'add b');
    const r = await projectOp(repo, 'update', { dirty: 'skip' });
    assert.equal(r.ok, false);
    assert.match(r.detail, /uncommitted/);
    assert.equal(git(mine, 'stash', 'list'), '');
  });

  it('keeps uncommitted changes on main and puts them back after the update', async () => {
    const { repo, mine, pushFromOther } = fixture();
    writeFileSync(join(mine, 'wip.txt'), 'x\n');
    pushFromOther('b.txt', 'two\n', 'add b');
    const r = await projectOp(repo, 'update', {});
    assert.equal(r.ok, true, r.detail);
    assert.equal(txt(join(mine, 'wip.txt')), 'x\n');
    assert.equal(txt(join(mine, 'b.txt')), 'two\n');
    assert.equal(git(mine, 'stash', 'list'), '');
  });

  it('rebases local commits that do not conflict', async () => {
    const { repo, mine, pushFromOther } = fixture();
    writeFileSync(join(mine, 'mine.txt'), 'local\n');
    git(mine, 'add', '-A');
    git(mine, 'commit', '-m', 'local work');
    pushFromOther('b.txt', 'two\n', 'add b');
    const r = await projectOp(repo, 'update', {});
    assert.equal(r.ok, true, r.detail);
    assert.match(r.detail, /rebased/);
    assert.equal(git(mine, 'log', '-1', '--format=%s'), 'local work');
  });

  it('on a conflict leaves everything as it was, and says which files', async () => {
    const { repo, mine, pushFromOther } = fixture();
    writeFileSync(join(mine, 'a.txt'), 'local change\n');
    git(mine, 'commit', '-am', 'local edit');
    const before = git(mine, 'rev-parse', 'HEAD');
    pushFromOther('a.txt', 'remote change\n', 'remote edit');
    const r = await projectOp(repo, 'update', { fix: false });
    assert.equal(r.ok, false);
    assert.deepEqual(r.conflicts, ['a.txt']);
    assert.equal(git(mine, 'rev-parse', 'HEAD'), before);
    assert.equal(git(mine, 'status', '--porcelain'), '');
    assert.equal((await projectStatus(repo)).midway, null);
  });

  it('with fix, saves the conflicting commits on a branch and matches the remote', async () => {
    const { repo, mine, pushFromOther } = fixture();
    writeFileSync(join(mine, 'a.txt'), 'local change\n');
    git(mine, 'commit', '-am', 'local edit');
    const local = git(mine, 'rev-parse', 'HEAD');
    pushFromOther('a.txt', 'remote change\n', 'remote edit');
    const r = await projectOp(repo, 'update', { fix: true });
    assert.equal(r.ok, true, r.detail);
    assert.ok(r.saved);
    assert.equal(git(mine, 'rev-parse', r.saved.branch), local);
    assert.equal(git(mine, 'rev-parse', 'HEAD'), git(mine, 'rev-parse', 'origin/main'));
    assert.equal(txt(join(mine, 'a.txt')), 'remote change\n');
  });

  it('refuses a clone with a rebase left half done', async () => {
    const { repo, mine } = fixture();
    writeFileSync(join(mine, 'a.txt'), 'x\n');
    git(mine, 'commit', '-am', 'edit');
    writeFileSync(join(mine, 'b.txt'), 'y\n');
    git(mine, 'add', '-A');
    git(mine, 'commit', '-m', 'second');
    // Pretend a rebase was started: git's own marker directory.
    git(mine, 'checkout', '--detach', 'HEAD~1');
    git(mine, 'checkout', 'main');
    const m = join(mine, '.git', 'MERGE_HEAD');
    writeFileSync(m, git(mine, 'rev-parse', 'HEAD') + '\n');
    const r = await projectOp(repo, 'update', {});
    assert.equal(r.ok, false);
    assert.match(r.detail, /half done/);
  });
});

describe('sync', () => {
  it('pushes local commits', async () => {
    const { repo, mine, other } = fixture();
    writeFileSync(join(mine, 'c.txt'), 'c\n');
    git(mine, 'add', '-A');
    git(mine, 'commit', '-m', 'add c');
    const r = await projectOp(repo, 'sync', {});
    assert.equal(r.ok, true, r.detail);
    assert.match(r.detail, /pushed 1 commit/);
    git(other, 'pull', '--ff-only');
    assert.equal(txt(join(other, 'c.txt')), 'c\n');
  });

  it('rebases when both sides moved, then pushes', async () => {
    const { repo, mine, other, pushFromOther } = fixture();
    writeFileSync(join(mine, 'c.txt'), 'c\n');
    git(mine, 'add', '-A');
    git(mine, 'commit', '-m', 'add c');
    pushFromOther('b.txt', 'two\n', 'add b');
    const r = await projectOp(repo, 'sync', {});
    assert.equal(r.ok, true, r.detail);
    assert.match(r.detail, /rebased; pushed 1 commit/);
    git(other, 'pull', '--ff-only');
    assert.equal(txt(join(other, 'c.txt')), 'c\n');
  });

  it('does not push when a conflict stops the rebase', async () => {
    const { repo, mine, other, pushFromOther } = fixture();
    writeFileSync(join(mine, 'a.txt'), 'local change\n');
    git(mine, 'commit', '-am', 'local edit');
    pushFromOther('a.txt', 'remote change\n', 'remote edit');
    const r = await projectOp(repo, 'sync', {});
    assert.equal(r.ok, false);
    git(other, 'pull', '--ff-only');
    assert.equal(txt(join(other, 'a.txt')), 'remote change\n');
  });
});

describe('update with merge: land the branch, then end on main', () => {
  it('commits the work, pushes the branch, merges it into main, pushes main and stays on main', async () => {
    const { repo, mine, other } = fixture();
    git(mine, 'checkout', '-b', 'feature');
    writeFileSync(join(mine, 'f.txt'), 'feature\n');
    git(mine, 'add', '-A');
    git(mine, 'commit', '-m', 'feature work');
    writeFileSync(join(mine, 'wip.txt'), 'uncommitted\n');
    const r = await projectOp(repo, 'update', { merge: true });
    assert.equal(r.ok, true, r.detail);
    assert.equal(git(mine, 'branch', '--show-current'), 'main');
    assert.equal(git(mine, 'status', '--porcelain'), '');
    assert.equal(git(mine, 'rev-parse', 'HEAD'), git(mine, 'rev-parse', 'origin/main'));
    git(other, 'pull', '--ff-only');
    assert.equal(txt(join(other, 'f.txt')), 'feature\n');
    assert.equal(txt(join(other, 'wip.txt')), 'uncommitted\n');
    assert.match(git(other, 'branch', '-r'), /origin\/feature/);
  });

  it('just switches when the branch has nothing to land', async () => {
    const { repo, mine } = fixture();
    git(mine, 'checkout', '-b', 'empty');
    const r = await projectOp(repo, 'update', { merge: true });
    assert.equal(r.ok, true, r.detail);
    assert.equal(git(mine, 'branch', '--show-current'), 'main');
  });

  it('refuses to commit a secrets file, and changes nothing', async () => {
    const { repo, mine } = fixture();
    git(mine, 'checkout', '-b', 'feature');
    writeFileSync(join(mine, '.env'), 'TOKEN=abc\n');
    const r = await projectOp(repo, 'update', { merge: true });
    assert.equal(r.ok, false);
    assert.match(r.detail, /secrets file/);
    assert.equal(git(mine, 'branch', '--show-current'), 'feature');
    assert.equal(git(mine, 'status', '--porcelain'), '?? .env');
  });

  it('on a conflict ends on an unchanged main, with the branch pushed, and offers a task', async () => {
    const { repo, mine, pushFromOther } = fixture();
    git(mine, 'checkout', '-b', 'feature');
    writeFileSync(join(mine, 'a.txt'), 'feature edit\n');
    git(mine, 'commit', '-am', 'edit a');
    pushFromOther('a.txt', 'main edit\n', 'edit a on main');
    const r = await projectOp(repo, 'update', { merge: true, fix: true });
    assert.equal(r.ok, false);
    assert.deepEqual(r.conflicts, ['a.txt']);
    assert.equal(r.saved?.branch, 'feature');
    assert.equal(git(mine, 'branch', '--show-current'), 'main');
    assert.equal(git(mine, 'status', '--porcelain'), '');
    assert.equal(git(mine, 'rev-parse', 'HEAD'), git(mine, 'rev-parse', 'origin/main'));
    assert.match(git(mine, 'branch', '-r'), /origin\/feature/);
  });

  it('when main refuses the push, undoes the local merge and keeps the branch on the remote', async () => {
    const { repo, mine } = fixture();
    const hook = join(mine, '..', 'remote.git', 'hooks', 'pre-receive');
    writeFileSync(hook, '#!/bin/sh\nwhile read old new ref; do [ "$ref" = "refs/heads/main" ] && { echo "protected branch" >&2; exit 1; }; done\nexit 0\n', { mode: 0o755 });
    git(mine, 'checkout', '-b', 'feature');
    writeFileSync(join(mine, 'f.txt'), 'feature\n');
    git(mine, 'add', '-A');
    git(mine, 'commit', '-m', 'feature work');
    const r = await projectOp(repo, 'update', { merge: true });
    assert.equal(r.ok, false);
    assert.match(r.detail, /would not accept/);
    assert.equal(git(mine, 'branch', '--show-current'), 'main');
    assert.equal(git(mine, 'rev-parse', 'HEAD'), git(mine, 'rev-parse', 'origin/main'));
    assert.match(git(mine, 'branch', '-r'), /origin\/feature/);
  });
});

describe('update all: commit, fetch, pull, fix conflicts, push', () => {
  it('commits local work, rebases on what the remote gained, and pushes', async () => {
    const { repo, mine, pushFromOther } = fixture();
    pushFromOther('b.txt', 'two\n', 'add b');
    writeFileSync(join(mine, 'c.txt'), 'mine\n');
    const r = await projectOp(repo, 'all', {});
    assert.equal(r.ok, true, r.detail);
    assert.match(r.detail, /committed 1 file.*rebased.*pushed/);
    assert.equal(git(mine, 'status', '--porcelain'), '');
    assert.equal(git(mine, 'rev-parse', 'HEAD'), git(mine, 'rev-parse', 'origin/main'));
    assert.equal(txt(join(mine, 'b.txt')), 'two\n');
  });

  it('is a no-op when everything is already level', async () => {
    const { repo } = fixture();
    const r = await projectOp(repo, 'all', {});
    assert.equal(r.ok, true, r.detail);
    assert.match(r.detail, /already up to date/);
  });

  it('on a conflict saves the local commit on a branch, matches the remote, and reports it for a task', async () => {
    const { repo, mine, pushFromOther } = fixture();
    writeFileSync(join(mine, 'a.txt'), 'mine\n');
    pushFromOther('a.txt', 'theirs\n', 'edit a on remote');
    const r = await projectOp(repo, 'all', {});
    assert.equal(r.ok, true, r.detail);
    assert.deepEqual(r.conflicts, ['a.txt']);
    assert.match(r.saved?.branch ?? '', /^autobots\/saved-main-/);
    assert.equal(git(mine, 'rev-parse', 'HEAD'), git(mine, 'rev-parse', 'origin/main'));
    assert.equal(txt(join(mine, 'a.txt')), 'theirs\n');
  });
});
