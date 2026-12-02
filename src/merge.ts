import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitRaw } from './git.ts';
import type { RunnerHost } from './runner.ts';
import type { Repo, Task } from './types.ts';
import { appendLog, now, run, tail, which } from './util.ts';
import { detectChecks, install, linkModules, unlinkModules, usesNode, verifyChange } from './verify.ts';

export interface MergeCtx {
  home: string;
  repo: Repo;
  task: Task;
  verifyTimeoutMs: number;
  signal: AbortSignal;
  phase: (p: string) => void;
  log: (s: string) => void;
}

export type MergeResult = { ok: true; commit: string; how: string } | { ok: false; reason: string; detail?: string };

/** The attempt whose result is still waiting on a branch or pull request, if any. */
export function pendingDelivery(t: Task) {
  const a = t.attempts.at(-1);
  return t.status === 'delivered' && a && (a.delivered === 'branch' || a.delivered === 'pr') && !t.deploy ? a : undefined;
}

/**
 * Merge a task that was delivered to a branch or pull request into the default branch.
 * A pull request is merged on GitHub. A branch is rebased onto the newest default branch, checked again and pushed.
 * The caller holds the repo's delivery lock.
 */
export async function mergeDelivered(c: MergeCtx): Promise<MergeResult> {
  const { repo, task } = c;
  const a = pendingDelivery(task);
  if (!a) return { ok: false, reason: 'this task has no branch or pull request waiting to be merged' };
  if (!repo.hasOrigin) return { ok: false, reason: `${repo.name} has no origin remote to merge into` };
  const branch = a.branch ?? `autobots/${task.id}`;

  if (a.delivered === 'pr' && a.prUrl && which('gh')) {
    c.phase('merging the pull request');
    const r = await run('gh', ['pr', 'merge', a.prUrl, '--squash', '--delete-branch'], { cwd: repo.path, timeoutMs: 120_000, signal: c.signal });
    c.log(r.out);
    if (r.code !== 0) return { ok: false, reason: 'GitHub refused to merge the pull request', detail: tail(r.out, 1500) };
    const v = await run('gh', ['pr', 'view', a.prUrl, '--json', 'mergeCommit', '-q', '.mergeCommit.oid'], { cwd: repo.path, timeoutMs: 60_000 });
    await gitRaw(repo.path, ['fetch', 'origin', repo.defaultBranch]);
    const commit = v.stdout.trim() || (await git(repo.path, ['rev-parse', `origin/${repo.defaultBranch}`]));
    await gitRaw(repo.path, ['branch', '-D', branch]);
    return { ok: true, commit, how: 'merged the pull request' };
  }

  // A local branch (or a pushed one with no gh): rebase, check, push.
  const wt = join(c.home, 'wt', `merge-${repo.name.replace(/[^\w.-]/g, '_')}-${task.id}`);
  c.phase('preparing the merge');
  await gitRaw(repo.path, ['fetch', '--prune', 'origin']);
  const local = (await gitRaw(repo.path, ['rev-parse', '--verify', '-q', `refs/heads/${branch}`])).code === 0;
  const remote = (await gitRaw(repo.path, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${branch}`])).code === 0;
  if (!local && !remote) return { ok: false, reason: `the branch ${branch} no longer exists` };
  unlinkModules(wt);
  if (existsSync(wt)) {
    await gitRaw(repo.path, ['worktree', 'remove', '--force', wt]);
    rmSync(wt, { recursive: true, force: true });
  }
  try {
    await git(repo.path, ['worktree', 'add', '--force', '--detach', wt, local ? branch : `origin/${branch}`]);
    const rb = await gitRaw(wt, ['rebase', `origin/${repo.defaultBranch}`]);
    if (rb.code !== 0) {
      await gitRaw(wt, ['rebase', '--abort']);
      return { ok: false, reason: `the change conflicts with newer work on ${repo.defaultBranch}`, detail: tail(rb.out, 1200) };
    }
    const checks = repo.verify ?? detectChecks(wt);
    let known: string[] = [];
    if (checks.length) {
      linkModules(repo.path, wt);
      if (usesNode(checks) && !existsSync(join(wt, 'node_modules'))) {
        c.phase('installing dependencies');
        const err = await install(wt, c.verifyTimeoutMs, c.signal);
        if (err) return { ok: false, reason: 'installing dependencies failed', detail: err };
      }
      c.phase('verifying');
      // You asked for this merge: failures the newest default branch already has without the change do not stop it.
      const base = await git(wt, ['rev-parse', `origin/${repo.defaultBranch}`]);
      const v = await verifyChange(wt, checks, base, c.verifyTimeoutMs, c.signal, c.log);
      known = v.known;
      if (!v.ok) return { ok: false, reason: `the repo's checks failed on top of the newest ${repo.defaultBranch}`, detail: v.failure };
    }
    c.phase(`merging to ${repo.defaultBranch}`);
    const push = await gitRaw(wt, ['push', '--no-verify', 'origin', `HEAD:${repo.defaultBranch}`]);
    c.log(push.out);
    if (push.code !== 0) {
      const prot = /protected|GH006|GH013|rule violations|not allowed/i.test(push.out);
      return { ok: false, reason: prot ? `${repo.defaultBranch} is protected; merge the pull request on GitHub instead` : `could not push to ${repo.defaultBranch}`, detail: tail(push.out, 1200) };
    }
    const commit = await git(wt, ['rev-parse', 'HEAD']);
    await gitRaw(repo.path, ['branch', '-D', branch]);
    if (remote) await gitRaw(repo.path, ['push', '--no-verify', 'origin', '--delete', branch]);
    const how = !checks.length ? '' : known.length ? ` (the change adds no new failures; these already fail on ${repo.defaultBranch}: ${known.join('; ')})` : ' after the checks passed';
    return { ok: true, commit, how: `merged to ${repo.defaultBranch}${how}` };
  } finally {
    unlinkModules(wt);
    await gitRaw(repo.path, ['worktree', 'remove', '--force', wt]);
    try {
      rmSync(wt, { recursive: true, force: true });
    } catch {
      /* next boot clears wt/ */
    }
  }
}

/** Merge a task delivered to a branch or pull request, then deploy it if the repo deploys. Resolves when done. */
export async function mergeTask(h: Pick<RunnerHost, 'cfg' | 'log' | 'repo' | 'mergeable' | 'merging' | 'lock' | 'set' | 'tick'> & Partial<Pick<RunnerHost, 'ops'>>, t: Task): Promise<{ ok: boolean; reason: string }> {
  const repo = h.repo(t.repo);
  if (!repo) return { ok: false, reason: `${t.repo} is no longer on disk` };
  if (!h.mergeable(t)) return { ok: false, reason: 'this task has nothing waiting to be merged' };
  h.merging.add(t.id);
  const ac = new AbortController();
  const logFile = join(h.cfg.home, 'runs', `${t.id}-merge.log`);
  const op = h.ops?.start({ kind: 'merge', title: `Merge "${t.title}"`, project: repo.name, task: t.id, step: `waiting for other work on ${repo.name}`, detail: `into ${repo.defaultBranch}`, root: true });
  let ended: [boolean, string] = [false, ''];
  try {
    h.log.add('info', `merging "${t.title}" into ${repo.defaultBranch}`, t.id);
    const r = await h.lock(repo.name)(() =>
      mergeDelivered({
        home: h.cfg.home,
        repo,
        task: t,
        verifyTimeoutMs: h.cfg.verifyTimeoutMs,
        signal: ac.signal,
        phase: (p) => {
          op?.step(p);
          h.set(t, (x) => void (x.phase = p));
        },
        log: (s) => appendLog(logFile, s),
      }),
    );
    ended = [r.ok, r.ok ? r.how : r.reason];
    h.set(t, (x) => {
      delete x.phase;
      if (!r.ok) return void (x.note = `Merge failed: ${r.reason}`);
      x.note = r.how;
      x.merged = { commit: r.commit, at: now(), branch: repo.defaultBranch, by: 'you', how: r.how };
      if (repo.deploy) x.deploy = { state: 'pending', commit: r.commit, queuedAt: now() };
    });
    h.log.add(r.ok ? 'ok' : 'warn', r.ok ? `${r.how}: ${t.title}` : `could not merge "${t.title}": ${r.reason}`, t.id);
    h.tick();
    return r.ok ? { ok: true, reason: r.how } : r;
  } finally {
    op?.end(ended[0] ? 'ok' : 'failed', ended[1] || undefined);
    h.merging.delete(t.id);
  }
}
