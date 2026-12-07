// Bringing a clone up to date: get onto the default branch and level with the remote, or sync the branch it is on.
// Nothing here forces a push or throws work away: uncommitted changes go into a named stash, and local commits
// that conflict with the remote's are first saved on their own branch.

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { gitRaw } from './git.ts';
import { scanDiff } from './attempt.ts';
import { isSecretPath } from './codeindex.ts';
import { run, tail, which } from './util.ts';
import type { Repo } from './types.ts';
import type { OpOptions, OpResult } from './projectstatus.ts';

const stamp = () => new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);
const count = async (cwd: string, range: string) => Number((await gitRaw(cwd, ['rev-list', '--count', range], 15_000)).stdout.trim()) || 0;
const unmerged = async (cwd: string) => (await gitRaw(cwd, ['diff', '--name-only', '--diff-filter=U'], 15_000)).stdout.split('\n').filter(Boolean);
const mk = (name: string) => (ok: boolean, detail: string, extra: Partial<OpResult> = {}): OpResult => ({ name, ok, detail, ...extra });

/** A rebase or merge that was started and never finished. */
export async function midway(cwd: string): Promise<'rebase' | 'merge' | null> {
  const has = async (p: string) => {
    const r = await gitRaw(cwd, ['rev-parse', '--git-path', p], 15_000);
    return r.code === 0 && existsSync(join(cwd, r.stdout.trim()));
  };
  if ((await has('rebase-merge')) || (await has('rebase-apply'))) return 'rebase';
  if (await has('MERGE_HEAD')) return 'merge';
  return null;
}

/**
 * Put `base` under the commits that are on the current branch and not on it. Fast-forward when nothing local is in
 * the way, otherwise a rebase. A conflict aborts the rebase, so the branch is exactly as it was.
 */
async function integrate(cwd: string, base: string): Promise<{ ok: true; how: 'current' | 'fast-forwarded' | 'rebased' } | { ok: false; conflicts: string[]; out: string }> {
  const behind = await count(cwd, `HEAD..${base}`);
  if (!behind) return { ok: true, how: 'current' };
  const ahead = await count(cwd, `${base}..HEAD`);
  if (!ahead) {
    const ff = await gitRaw(cwd, ['merge', '--ff-only', base], 120_000);
    return ff.code === 0 ? { ok: true, how: 'fast-forwarded' } : { ok: false, conflicts: [], out: tail(ff.out.trim(), 300) };
  }
  const rb = await gitRaw(cwd, ['rebase', base], 180_000);
  if (rb.code === 0) return { ok: true, how: 'rebased' };
  const conflicts = await unmerged(cwd);
  await gitRaw(cwd, ['rebase', '--abort'], 60_000);
  return { ok: false, conflicts, out: tail(rb.out.trim(), 300) };
}

/** Is it safe to try a branch switch or rebase here? Returns why not, or null. */
async function notReady(repo: Repo): Promise<string | null> {
  const m = await midway(repo.path);
  if (m) return `a ${m} is half done here; finish or abort it first`;
  const u = await unmerged(repo.path);
  if (u.length) return `unresolved conflicts in ${u.slice(0, 3).join(', ')}${u.length > 3 ? '…' : ''}`;
  return null;
}

/** Local commits that conflict with the remote's: with `fix`, keep them on a branch and make the branch match the remote. */
async function saveLocal(repo: Repo, branch: string, base: string, conflicts: string[], out: string, fix: boolean): Promise<OpResult> {
  const res = mk(repo.name);
  const commits = await count(repo.path, `${base}..HEAD`);
  const files = conflicts.length ? ` (${conflicts.slice(0, 3).join(', ')}${conflicts.length > 3 ? '…' : ''})` : '';
  // Nothing local to save means the fast-forward itself was refused (changes in the way): never reset in that case.
  if (!commits) return res(false, `cannot fast-forward ${branch} to ${base}: ${out || 'local changes are in the way'}`);
  const what = `${commits} local commit${commits === 1 ? '' : 's'} on ${branch}`;
  if (!fix) return res(false, `${what} conflict with ${base}${files}${out && !conflicts.length ? ': ' + out : ''}. Nothing was changed`, { conflicts });
  const saved = `autobots/saved-${branch.replace(/[^\w.-]/g, '_')}-${stamp()}`;
  const b = await gitRaw(repo.path, ['branch', saved, 'HEAD'], 15_000);
  if (b.code !== 0) return res(false, `could not save the local commits: ${tail(b.out.trim(), 200)}`, { conflicts });
  const rs = await gitRaw(repo.path, ['reset', '--hard', base], 60_000);
  if (rs.code !== 0) return res(false, `saved the commits on ${saved} but could not reset ${branch}: ${tail(rs.out.trim(), 200)}`, { conflicts });
  return res(true, `${branch} now matches ${base}. ${commits === 1 ? 'The conflicting commit is' : `The ${commits} conflicting commits are`} saved on ${saved}${files}`, { conflicts, saved: { branch: saved, base, commits } });
}

/**
 * Land the current branch on the default branch, then stay on the default branch:
 * commit uncommitted work on the branch, push the branch, merge it into the default branch, push that.
 * Returns null when the branch has nothing to land (clean, and already part of the default branch).
 * Nothing is forced. A conflict aborts the merge; a refused push of the default branch is undone locally
 * (the work stays on the pushed branch) and, on GitHub, turned into a pull request.
 */
async function mergeIntoDefault(repo: Repo, cur: string, base: string, dirty: boolean, o: OpOptions): Promise<OpResult | null> {
  const res = mk(repo.name);
  const cwd = repo.path;
  const def = repo.defaultBranch;
  if (!dirty && !(await count(cwd, `${base}..HEAD`))) return null;
  const notes: string[] = [];

  if (dirty) {
    o.step?.(`Committing the work on ${cur}`);
    await gitRaw(cwd, ['add', '-A'], 60_000);
    const names = (await gitRaw(cwd, ['diff', '--cached', '--name-only'], 30_000)).stdout.split('\n').filter(Boolean);
    const risky = names.find(isSecretPath);
    const why = risky ? `${risky} looks like a secrets file` : scanDiff((await gitRaw(cwd, ['diff', '--cached', '-U0'], 60_000)).stdout);
    if (why) {
      await gitRaw(cwd, ['reset', '-q'], 30_000);
      return res(false, `not saving the uncommitted work on ${cur}: ${why}. Nothing was changed`);
    }
    const c = await gitRaw(cwd, ['commit', '-m', `Save work in progress before updating to ${def} (autobots)`], 60_000);
    if (c.code !== 0) return res(false, `could not commit the work on ${cur}: ${tail(c.out.trim(), 200)}`);
    notes.push(`saved ${names.length} changed file${names.length === 1 ? '' : 's'} on ${cur}`);
  }

  // Push the branch (never forced). If it has a remote branch that moved, put ours on top first.
  const upstream = await gitRaw(cwd, ['rev-parse', '--abbrev-ref', `${cur}@{u}`], 15_000);
  if (upstream.code === 0) {
    o.step?.(`Bringing ${cur} level with its remote copy`);
    const it = await integrate(cwd, upstream.stdout.trim());
    if (!it.ok) return res(false, `${notes.join('; ')}${notes.length ? '; ' : ''}${cur} conflicts with its remote copy${it.conflicts.length ? ` (${it.conflicts.slice(0, 3).join(', ')})` : ''}. Nothing was merged`, { conflicts: it.conflicts });
  }
  o.step?.(`Pushing ${cur}`);
  const push = await gitRaw(cwd, upstream.code === 0 ? ['push'] : ['push', '-u', 'origin', cur], 180_000);
  if (push.code !== 0) return res(false, `${notes.join('; ')}${notes.length ? '; ' : ''}could not push ${cur}: ${tail(push.out.trim(), 240)}`);
  notes.push(`pushed ${cur}`);

  // Switch to the default branch, level with the remote, and merge.
  const local = (await gitRaw(cwd, ['rev-parse', '--verify', '-q', `refs/heads/${def}`], 15_000)).code === 0;
  o.step?.(`Switching to ${def}`);
  const co = local ? await gitRaw(cwd, ['checkout', def], 60_000) : await gitRaw(cwd, ['checkout', '-b', def, '--track', base], 60_000);
  if (co.code !== 0) return res(false, `${notes.join('; ')}; could not switch to ${def}: ${tail(co.out.trim(), 200)}`);
  o.step?.(`Bringing ${def} level with ${base}`);
  const it = await integrate(cwd, base);
  if (!it.ok) return res(false, `${notes.join('; ')}; on ${def}, but local ${def} has commits that conflict with ${base}${it.conflicts.length ? ` (${it.conflicts.slice(0, 3).join(', ')})` : ''}. ${cur} was not merged`, { conflicts: it.conflicts });
  o.step?.(`Merging ${cur} into ${def}`);
  const mg = await gitRaw(cwd, ['merge', '--no-ff', '-m', `Merge branch '${cur}' into ${def}`, cur], 180_000);
  if (mg.code !== 0) {
    const conflicts = await unmerged(cwd);
    await gitRaw(cwd, ['merge', '--abort'], 60_000);
    const commits = await count(cwd, `${base}..${cur}`);
    const files = conflicts.length ? ` (${conflicts.slice(0, 3).join(', ')}${conflicts.length > 3 ? '…' : ''})` : '';
    return res(false, `${notes.join('; ')}; ${cur} conflicts with ${def}${files}, so it was not merged. Now on ${def}, unchanged${o.fix ? '; a task will do the merge' : ''}`, { conflicts, ...(o.fix ? { saved: { branch: cur, base, commits } } : {}) });
  }
  const ahead = await count(cwd, `${base}..HEAD`);
  o.step?.(`Pushing ${def}`);
  const pushed = await gitRaw(cwd, ['push'], 180_000);
  if (pushed.code !== 0) {
    // Typically a protected branch. Undo the local merge (the work is safe on the pushed branch) and ask for a pull request.
    await gitRaw(cwd, ['reset', '--hard', base], 60_000);
    let pr = '';
    if (repo.github && which('gh')) {
      const r = await run('gh', ['pr', 'create', '--base', def, '--head', cur, '--fill'], { cwd, timeoutMs: 60_000 });
      pr = (r.out.match(/https:\/\/\S+/) ?? [])[0] ?? '';
    }
    return res(false, `${notes.join('; ')}; ${def} would not accept the push (${tail(pushed.out.trim(), 120)}). ${cur} is on the remote and ${def} is unchanged${pr ? `; pull request: ${pr}` : ''}`);
  }
  return res(true, `${notes.join('; ')}; merged ${cur} into ${def} and pushed ${ahead} commit${ahead === 1 ? '' : 's'}. Now on ${def}.`);
}

/** Get a project onto its default branch and level with the remote. */
export async function updateToDefault(repo: Repo, o: OpOptions): Promise<OpResult> {
  const res = mk(repo.name);
  const def = repo.defaultBranch;
  const cwd = repo.path;
  o.step?.('Checking the clone is safe to change');
  const bad = await notReady(repo);
  if (bad) return res(false, bad);
  o.step?.('Fetching from origin');
  const f = await gitRaw(cwd, ['fetch', '--all', '--prune'], 120_000);
  if (f.code !== 0) return res(false, `fetch failed: ${tail(f.out.trim(), 240)}`);
  const base = `origin/${def}`;
  if ((await gitRaw(cwd, ['rev-parse', '--verify', '-q', `refs/remotes/${base}`], 15_000)).code !== 0) return res(false, `the remote has no ${def} branch`);

  const cur = (await gitRaw(cwd, ['branch', '--show-current'], 15_000)).stdout.trim();
  const dirty = (await gitRaw(cwd, ['status', '--porcelain'], 30_000)).stdout.trim().length > 0;

  // On the default branch with nothing incoming: nothing to do, and no reason to touch local changes.
  if (cur === def && !(await count(cwd, `HEAD..${base}`))) return res(true, 'already on ' + def + ' and up to date' + (dirty ? ' (uncommitted changes left as they are)' : ''));

  // Not on the default branch and asked to merge: save the work, push the branch, merge it into main, push main, end on main.
  if (o.merge && cur && cur !== def) {
    const m = await mergeIntoDefault(repo, cur, base, dirty, o);
    if (m) return m;
  }

  let stashed = '';
  if (dirty) {
    if (o.dirty === 'skip') return res(false, 'has uncommitted changes; commit or stash them first');
    const tag = `autobots update ${new Date().toISOString().slice(0, 16)}`;
    o.step?.('Saving uncommitted changes in a stash');
    const st = await gitRaw(cwd, ['stash', 'push', '--include-untracked', '-m', tag], 60_000);
    if (st.code !== 0) {
      // Git can save the stash and still fail to delete an untracked file it cannot remove (on Windows, a log that a
      // running program holds open). Then the changes are safe in the stash, but the folder is not clean: stop here.
      const saved = (await gitRaw(cwd, ['stash', 'list', '--format=%gs'], 15_000)).stdout.includes(tag);
      const why = tail(st.out.trim(), 200);
      if (!saved) return res(false, `could not stash the uncommitted changes: ${why}`);
      const hint = /failed to remove|Invalid argument|Permission denied|busy/i.test(st.out) ? ' A running program may have one of these files open; close it and try again.' : '';
      return { ...res(false, `saved your uncommitted changes in the stash "${tag}", but could not clean up the folder, so nothing else was changed: ${why}.${hint} Get them back with git stash pop.`), stashed: tag };
    }
    stashed = tag;
  }
  /** Put the stash back on the branch it came from. If it does not fit, keep it in the stash. */
  const restore = async () => {
    if (!stashed) return '';
    const pop = await gitRaw(cwd, ['stash', 'pop'], 60_000);
    if (pop.code === 0) return ' Your uncommitted changes are back.';
    await gitRaw(cwd, ['reset', '--hard', 'HEAD'], 60_000);
    return ` Your uncommitted changes did not fit on the new code, so they are kept in the stash "${stashed}" (git stash pop).`;
  };
  const kept = ` Your uncommitted changes are saved in the stash "${stashed}" (git stash pop).`;

  const notes: string[] = [];
  if (cur !== def) {
    const local = (await gitRaw(cwd, ['rev-parse', '--verify', '-q', `refs/heads/${def}`], 15_000)).code === 0;
    o.step?.(`Switching to ${def}`);
    const co = local ? await gitRaw(cwd, ['checkout', def], 60_000) : await gitRaw(cwd, ['checkout', '-b', def, '--track', base], 60_000);
    if (co.code !== 0) {
      const back = stashed ? await restore() : '';
      return res(false, `could not switch to ${def}: ${tail(co.out.trim(), 200)}.${back}`);
    }
    const left = cur ? await count(cwd, `${cur}@{u}..${cur}`) : 0;
    notes.push(`switched from ${cur || 'a detached HEAD'}${left ? ` (its ${left} unpushed commit${left === 1 ? '' : 's'} stay on it)` : ''}`);
  }

  o.step?.(`Bringing ${def} level with ${base}`);
  const it = await integrate(cwd, base);
  if (!it.ok) {
    const out = await saveLocal(repo, def, base, it.conflicts, it.out, !!o.fix);
    const tailNote = !stashed ? '' : cur === def && !out.ok ? await restore() : kept;
    return { ...out, detail: [...notes, out.detail].join('; ') + (out.detail.endsWith('.') ? '' : '.') + tailNote, ...(stashed && (cur !== def || out.ok) ? { stashed } : {}) };
  }
  notes.push(it.how === 'current' ? `on ${def}, already up to date` : it.how === 'rebased' ? `rebased your local commits on ${base}` : `fast-forwarded ${def}`);
  const tailNote = !stashed ? '' : cur === def ? await restore() : kept;
  return res(true, notes.join('; ') + '.' + tailNote, stashed && cur !== def ? { stashed } : {});
}

/** Fetch, bring the current branch level with its remote (rebase when both have moved) and push what is ahead. */
export async function syncBranch(repo: Repo, o: OpOptions): Promise<OpResult> {
  const res = mk(repo.name);
  const cwd = repo.path;
  o.step?.('Checking the clone is safe to change');
  const bad = await notReady(repo);
  if (bad) return res(false, bad);
  const cur = (await gitRaw(cwd, ['branch', '--show-current'], 15_000)).stdout.trim();
  if (!cur) return res(false, 'detached HEAD');
  o.step?.('Fetching from origin');
  const f = await gitRaw(cwd, ['fetch', '--all', '--prune'], 120_000);
  if (f.code !== 0) return res(false, `fetch failed: ${tail(f.out.trim(), 240)}`);
  const up = await gitRaw(cwd, ['rev-parse', '--abbrev-ref', '@{u}'], 15_000);
  if (up.code !== 0) return res(false, `${cur} has no upstream`);
  const base = up.stdout.trim();
  const diverged = (await count(cwd, `HEAD..${base}`)) > 0 && (await count(cwd, `${base}..HEAD`)) > 0;
  if (diverged && (await gitRaw(cwd, ['status', '--porcelain', '--untracked-files=no'], 30_000)).stdout.trim()) return res(false, 'has uncommitted changes and both sides moved; commit them first');
  o.step?.('Bringing the branch level with its remote');
  const it = await integrate(cwd, base);
  if (!it.ok) return saveLocal(repo, cur, base, it.conflicts, it.out, !!o.fix);
  const ahead = await count(cwd, `${base}..HEAD`);
  const was = it.how === 'current' ? '' : it.how === 'rebased' ? 'rebased; ' : 'fast-forwarded; ';
  if (!ahead) return res(true, it.how === 'current' ? 'already in sync' : was + 'nothing to push');
  o.step?.('Pushing');
  const p = await gitRaw(cwd, ['push'], 180_000);
  if (p.code !== 0) return res(false, `${was}push failed: ${tail(p.out.trim(), 240)}`);
  return res(true, `${was}pushed ${ahead} commit${ahead === 1 ? '' : 's'}`);
}

/**
 * The whole cycle for one project, on the branch it is on: commit uncommitted work, fetch, bring the branch level with
 * its remote copy (rebase when both moved), push. Local commits that conflict are saved on a branch and the branch is
 * made to match the remote, so a task can reapply them. Nothing is forced and nothing is thrown away.
 */
export async function updateAll(repo: Repo, o: OpOptions): Promise<OpResult> {
  const res = mk(repo.name);
  const cwd = repo.path;
  o.step?.('Checking the clone is safe to change');
  const bad = await notReady(repo);
  if (bad) return res(false, bad);
  const cur = (await gitRaw(cwd, ['branch', '--show-current'], 15_000)).stdout.trim();
  if (!cur) return res(false, 'detached HEAD');
  const notes: string[] = [];

  o.step?.('Looking for changes to commit');
  if ((await gitRaw(cwd, ['status', '--porcelain'], 30_000)).stdout.trim()) {
    await gitRaw(cwd, ['add', '-A'], 60_000);
    const names = (await gitRaw(cwd, ['diff', '--cached', '--name-only'], 30_000)).stdout.split('\n').filter(Boolean);
    if (names.length) {
      const risky = names.find(isSecretPath);
      const why = risky ? `${risky} looks like a secrets file` : scanDiff((await gitRaw(cwd, ['diff', '--cached', '-U0'], 60_000)).stdout);
      if (why) {
        await gitRaw(cwd, ['reset', '-q'], 30_000);
        return res(false, `not committing: ${why}. Nothing was changed`);
      }
      o.step?.(`Committing ${names.length} file${names.length === 1 ? '' : 's'}`);
      const shown = names.slice(0, 3).map((n) => n.split('/').pop()).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
      const c = await gitRaw(cwd, ['commit', '-m', `Update ${shown} (autobots)`], 60_000);
      if (c.code !== 0) return res(false, `could not commit: ${tail(c.out.trim(), 200)}`);
      notes.push(`committed ${names.length} file${names.length === 1 ? '' : 's'}`);
    }
  }

  o.step?.('Fetching from origin');
  const f = await gitRaw(cwd, ['fetch', '--all', '--prune'], 120_000);
  if (f.code !== 0) return res(false, `${notes.join('; ')}${notes.length ? '; ' : ''}fetch failed: ${tail(f.out.trim(), 240)}`);

  const up = await gitRaw(cwd, ['rev-parse', '--abbrev-ref', '@{u}'], 15_000);
  let was = '';
  if (up.code === 0) {
    const base = up.stdout.trim();
    o.step?.('Pulling: bringing the branch level with its remote');
    const it = await integrate(cwd, base);
    if (!it.ok) {
      const out = await saveLocal(repo, cur, base, it.conflicts, it.out, true);
      return { ...out, detail: [...notes, out.detail].join('; ') };
    }
    if (it.how !== 'current') was = it.how === 'rebased' ? 'rebased on the remote' : 'pulled';
    if (was) notes.push(was);
    if (!(await count(cwd, `${base}..HEAD`))) return res(true, notes.length ? notes.join('; ') + '; nothing to push' : 'already up to date');
    o.step?.('Pushing');
    const p = await gitRaw(cwd, ['push'], 180_000);
    if (p.code !== 0) return res(false, `${notes.join('; ')}${notes.length ? '; ' : ''}push failed: ${tail(p.out.trim(), 240)}`);
    return res(true, [...notes, 'pushed'].join('; '));
  }
  // A branch with no remote copy yet: publish it.
  o.step?.(`Pushing ${cur} for the first time`);
  const p = await gitRaw(cwd, ['push', '-u', 'origin', cur], 180_000);
  if (p.code !== 0) return res(false, `${notes.join('; ')}${notes.length ? '; ' : ''}could not push ${cur}: ${tail(p.out.trim(), 240)}`);
  return res(true, [...notes, `pushed ${cur} as a new branch`].join('; '));
}
