import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { branchesView, layoutGraph, parseGitLog } from '../src/branches.ts';
import type { Repo, Task } from '../src/types.ts';
import { cleanup, git, makeRepo, sandbox } from './kit.ts';

test('git log records parse; HEAD and remote HEAD refs are dropped', () => {
  const text = ['a'.repeat(40), 'b'.repeat(40), 'dev', '1800000000', 'HEAD -> main, origin/main, origin/HEAD, tag: v1', 'Subject with \x1f inside'].join('\x1f') + '\x1e\nnot a record\x1e';
  const [c] = parseGitLog(text);
  assert.deepEqual(c!.refs, ['main', 'origin/main', 'v1']);
  assert.equal(c!.at, 1_800_000_000_000);
  assert.equal(c!.subject, 'Subject with \x1f inside');
  assert.equal(parseGitLog(text).length, 1);
});

test('the default branch is the straight left lane; a merged branch bends back into it', () => {
  // m3 merges b2 (b1 <- b2) into m2; m1 is the root.
  const c = (sha: string, parents: string[]) => ({ sha, parents, subject: sha, author: 'a', at: 0, refs: [] });
  const g = layoutGraph([c('m3', ['m2', 'b2']), c('b2', ['b1']), c('m2', ['m1']), c('b1', ['m1']), c('m1', [])], 'm3');
  const lane = Object.fromEntries(g.nodes.map((n) => [n.sha, n.lane]));
  assert.deepEqual(lane, { m3: 0, b2: 1, m2: 0, b1: 1, m1: 0 });
  assert.equal(g.lanes, 2);
  assert.ok(g.nodes[0]!.merge);
  assert.equal(g.edges.filter((e) => e.second).length, 1);
});

const sb = sandbox();
after(() => cleanup(sb));
test('branches on real git: merging now and conflict, with their tasks and activity', async () => {
  const demo = makeRepo(sb, 'demo', { 'a.txt': 'a\n' });
  const p = demo.path;
  git(p, 'checkout', '-q', '-b', 'autobots/t2');
  git(p, 'commit', '-q', '--allow-empty', '-m', 'waiting');
  git(p, 'checkout', '-q', '-b', 'autobots/t3');
  git(p, 'commit', '-q', '--allow-empty', '-m', 'conflicted');
  git(p, 'checkout', '-q', 'main');
  const repo: Repo = { name: 'demo', path: p, defaultBranch: 'main', hasOrigin: true, github: false, deliver: 'merge', ci: false };
  const t = (id: string, o: Partial<Task>): Task => ({ id, key: id, repo: 'demo', title: `task ${id}`, prompt: 'x', priority: 2, source: 'manual', status: 'queued', attempts: [], created: 0, updated: 0, blockedCount: 0, ...o });
  const tasks = [t('t2', { status: 'running', phase: 'merging to main' }), t('t3', { status: 'blocked', attempts: [{ n: 1, engine: 'x', startedAt: 0, outcome: 'conflict', reason: 'rebase conflict in a.txt' }] })];
  const v = await branchesView(repo, tasks, [{ t: 1, level: 'info', msg: 'hello', task: 't2' }, { t: 2, level: 'info', msg: 'other repo', task: 'zz' }]);
  const by = Object.fromEntries(v.branches.map((b) => [b.name, b]));
  assert.equal(by['origin/main']!.state, 'default');
  assert.equal(by['main'], undefined, 'the local copy of the default branch is not listed twice');
  assert.equal(by['autobots/t2']!.state, 'merging');
  assert.equal(by['autobots/t2']!.subject, 'task t2');
  assert.equal(by['autobots/t3']!.state, 'conflict');
  assert.equal(by['autobots/t3']!.detail, 'rebase conflict in a.txt');
  assert.deepEqual(v.merging, { branch: 'autobots/t2', taskId: 't2', phase: 'merging to main' });
  assert.deepEqual(v.events.map((e) => e.msg), ['hello']);
  assert.equal(v.graph.nodes.length, 3);
  const again = await branchesView(repo, tasks, []);
  assert.notEqual(again.sig, v.sig, 'activity is part of the signature');
  assert.equal((await branchesView(repo, tasks, [])).sig, again.sig);
});

test('a rebased copy of a branch counts as merged', async () => {
  const demo = makeRepo(sb, 'rebased', { 'a.txt': 'a\n' });
  const p = demo.path;
  git(p, 'checkout', '-q', '-b', 'autobots/r1');
  writeFileSync(join(p, 'b.txt'), 'b\n');
  git(p, 'add', 'b.txt');
  git(p, 'commit', '-q', '-m', 'add b');
  git(p, 'checkout', '-q', 'main');
  git(p, 'commit', '-q', '--allow-empty', '-m', 'newer work on main');
  git(p, 'cherry-pick', 'autobots/r1'); // the same patch as a new commit, as a rebase-and-merge leaves it
  git(p, 'push', '-q', 'origin', 'main');
  const repo: Repo = { name: 'rebased', path: p, defaultBranch: 'main', hasOrigin: true, github: false, deliver: 'merge', ci: false };
  const v = await branchesView(repo, [], []);
  const b = v.branches.find((x) => x.name === 'autobots/r1')!;
  assert.equal(b.state, 'merged');
  assert.equal(b.ahead, 0);
});
