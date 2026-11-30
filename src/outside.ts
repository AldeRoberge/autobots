import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { git, gitRaw } from './git.ts';
import type { OutsideFix, Repo } from './types.ts';
import { run, tail, which } from './util.ts';
import { detectChecks, install, linkModules, unlinkModules, usesNode, verifyChange, type Checked } from './verify.ts';

/**
 * Fixes made outside autobots.
 *
 * When a task is blocked you can copy its prompt and paste it into any AI. The prompt asks that AI to end its commit
 * message (and pull request description) with `Autobots-Task: <id>`. autobots then looks for that line on GitHub
 * (pull requests) and in git (the default branch and every other branch, local or pushed), checks the commit with the
 * repo's checks, and closes the task. Nothing has to call back: it works whichever AI or computer made the fix.
 */
export const MARKER = 'Autobots-Task';
export const markerLine = (id: string) => `${MARKER}: ${id}`;

/** Every task id named by an `Autobots-Task: <id>` line in `text`. */
export function idsIn(text: string): string[] {
  return [...text.matchAll(/Autobots-Task:\s*`?([A-Za-z0-9_-]{4,64})`?/gi)].map((m) => m[1]!.toLowerCase());
}

/** merged beats an open pull request, which beats a bare branch; within a kind the first one found (newest) wins. */
const RANK: Record<OutsideFix['kind'], number> = { merged: 3, pr: 2, branch: 1 };
function keep(found: Map<string, OutsideFix>, id: string, f: OutsideFix) {
  const old = found.get(id);
  if (!old || RANK[f.kind] > RANK[old.kind]) found.set(id, f);
  else if (old.kind === f.kind && !old.prUrl && f.prUrl && old.commit === f.commit) found.set(id, { ...old, prUrl: f.prUrl, prNumber: f.prNumber });
}

const SEP = '\x1e';
const FS = '\x1f';
interface LogEntry {
  sha: string;
  parent?: string;
  body: string;
  ref?: string;
}
async function logWithMarker(dir: string, args: string[], since: number): Promise<LogEntry[]> {
  const r = await gitRaw(dir, ['log', ...args, `--since=${new Date(since).toISOString()}`, '-i', `--grep=${MARKER}:`, `--format=%H${FS}%P${FS}%S${FS}%B${SEP}`, '-n', '300'], 60_000);
  if (r.code !== 0) return [];
  return r.stdout
    .split(SEP)
    .map((x) => x.replace(/^\s+/, ''))
    .filter(Boolean)
    .map((x) => {
      const [sha, parents, ref, ...body] = x.split(FS);
      return { sha: sha!, parent: parents?.split(' ')[0] || undefined, ref: ref || undefined, body: body.join(FS) };
    });
}

/** A short branch name from a ref git printed (refs/remotes/origin/fix-x → fix-x). */
const shortRef = (ref: string) => ref.replace(/^refs\/heads\//, '').replace(/^refs\/remotes\/[^/]+\//, '').replace(/^origin\//, '');

interface GhPr {
  number: number;
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  body: string;
  title: string;
  headRefName: string;
  headRefOid: string;
  mergeCommit?: { oid: string } | null;
}

/**
 * Look for outside fixes of the given tasks in one repo. Returns task id → where its fix is.
 * Fetches origin first (when there is one), so pushed branches and merges made on GitHub are seen.
 * `since` bounds the git search: commits older than the oldest task cannot be its fix.
 */
export async function findOutsideFixes(repo: Repo, ids: Iterable<string>, since: number): Promise<Map<string, OutsideFix>> {
  const want = new Set([...ids].map((x) => x.toLowerCase()));
  const found = new Map<string, OutsideFix>();
  if (!want.size) return found;
  const main = repo.hasOrigin ? `origin/${repo.defaultBranch}` : repo.defaultBranch;
  if (repo.hasOrigin) await gitRaw(repo.path, ['fetch', '--prune', '--quiet', 'origin'], 120_000);

  // 1. On the default branch: the fix is in.
  for (const e of await logWithMarker(repo.path, [main], since)) {
    for (const id of idsIn(e.body)) if (want.has(id)) keep(found, id, { kind: 'merged', commit: e.sha, ...(e.parent ? { base: e.parent } : {}) });
  }

  // 2. Pull requests on GitHub, open or merged. Their description may carry the marker even when no commit does.
  if (repo.github && which('gh')) {
    const r = await run('gh', ['pr', 'list', '--state', 'all', '--limit', '50', '--search', `"${MARKER}" in:body,title`, '--json', 'number,url,state,body,title,headRefName,headRefOid,mergeCommit'], { cwd: repo.path, timeoutMs: 45_000 });
    let prs: GhPr[] = [];
    try {
      if (r.code === 0) prs = JSON.parse(r.stdout) as GhPr[];
    } catch {
      /* gh printed something else; the git search below still runs */
    }
    for (const pr of prs) {
      const pid = { prUrl: pr.url, prNumber: pr.number };
      for (const id of idsIn(`${pr.title}\n${pr.body}`)) {
        if (!want.has(id)) continue;
        if (pr.state === 'MERGED' && pr.mergeCommit?.oid) keep(found, id, { kind: 'merged', commit: pr.mergeCommit.oid, ...pid });
        else if (pr.state === 'OPEN') keep(found, id, { kind: 'pr', commit: pr.headRefOid, branch: pr.headRefName, ...pid });
      }
    }
  }

  // 3. Any other branch, local or pushed, that is not merged yet.
  const others = await logWithMarker(repo.path, ['--source', '--branches', '--remotes', '--not', main], since);
  for (const e of others) {
    const branch = e.ref ? shortRef(e.ref) : undefined;
    // autobots' own attempts are never an outside fix. Unpushed commits on your own default branch are left alone:
    // they are your checkout, and they count once you push them.
    if (branch?.startsWith('autobots/') || branch === repo.defaultBranch || branch === 'HEAD') continue;
    for (const id of idsIn(e.body)) if (want.has(id)) keep(found, id, { kind: 'branch', commit: e.sha, ...(e.parent ? { base: e.parent } : {}), ...(branch ? { branch } : {}) });
  }

  // A branch that has a pull request on GitHub is that pull request.
  if (repo.github && which('gh')) {
    for (const [id, f] of found) {
      if (f.kind !== 'branch' || !f.branch) continue;
      const r = await run('gh', ['pr', 'list', '--state', 'open', '--head', f.branch, '--json', 'number,url', '--limit', '1'], { cwd: repo.path, timeoutMs: 30_000 });
      try {
        const pr = (JSON.parse(r.stdout) as { number: number; url: string }[])[0];
        if (pr) found.set(id, { ...f, kind: 'pr', prUrl: pr.url, prNumber: pr.number });
      } catch {
        /* keep it as a branch */
      }
    }
  }

  // Make sure every commit is here to check out, and know what each sits on.
  for (const [id, f] of found) {
    if (!(await hasCommit(repo.path, f.commit)) && f.prNumber && repo.hasOrigin) await gitRaw(repo.path, ['fetch', '--quiet', 'origin', `pull/${f.prNumber}/head`], 120_000);
    if (!(await hasCommit(repo.path, f.commit))) {
      found.delete(id);
      continue;
    }
    if (!f.base) {
      // An open pull request: compare with where it leaves the default branch. A merge commit: with its first parent.
      const b = f.kind === 'merged' ? await gitRaw(repo.path, ['rev-parse', `${f.commit}^1`]) : await gitRaw(repo.path, ['merge-base', main, f.commit]);
      if (b.code === 0 && b.stdout.trim()) f.base = b.stdout.trim();
    }
  }
  return found;
}

const hasCommit = async (dir: string, sha: string) => (await gitRaw(dir, ['cat-file', '-e', `${sha}^{commit}`])).code === 0;

/** Whether `sha` is already on the default branch. */
export async function onDefault(repo: Repo, sha: string): Promise<boolean> {
  const main = repo.hasOrigin ? `origin/${repo.defaultBranch}` : repo.defaultBranch;
  return (await gitRaw(repo.path, ['merge-base', '--is-ancestor', sha, main])).code === 0;
}

/** A commit someone named by hand (POST /api/tasks/:id/done with a commit), as an outside fix, or null when it is not here. */
export async function fixFromCommit(repo: Repo, ref: string): Promise<OutsideFix | null> {
  if (repo.hasOrigin) await gitRaw(repo.path, ['fetch', '--quiet', 'origin'], 120_000);
  const r = await gitRaw(repo.path, ['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
  if (r.code !== 0 || !r.stdout.trim()) return null;
  const commit = r.stdout.trim();
  const parent = (await gitRaw(repo.path, ['rev-parse', `${commit}^1`])).stdout.trim();
  return { kind: (await onDefault(repo, commit)) ? 'merged' : 'branch', commit, ...(parent ? { base: parent } : {}) };
}

export interface OutsideCheck {
  /** null = the repo has no checks, so nothing could be verified. */
  verified: boolean | null;
  checked: Checked | null;
  /** Why the check could not run at all (installing dependencies failed, the commit is gone). */
  error?: string;
}

/** Run the repo's checks on an outside fix, in a throwaway worktree. Failures its base already has do not count. */
export async function checkOutsideFix(c: { home: string; repo: Repo; id: string; fix: OutsideFix; timeoutMs: number; signal: AbortSignal; phase: (p: string) => void; log: (s: string) => void }): Promise<OutsideCheck> {
  const { repo, fix } = c;
  const wt = join(c.home, 'wt', `outside-${repo.name.replace(/[^\w.-]/g, '_')}-${c.id}`);
  unlinkModules(wt);
  if (existsSync(wt)) {
    await gitRaw(repo.path, ['worktree', 'remove', '--force', wt]);
    rmSync(wt, { recursive: true, force: true });
  }
  try {
    c.phase('checking the fix made outside autobots');
    await git(repo.path, ['worktree', 'add', '--force', '--detach', wt, fix.commit]);
    const checks = repo.verify ?? detectChecks(wt);
    if (!checks.length) return { verified: null, checked: null };
    linkModules(repo.path, wt);
    if (usesNode(checks) && !existsSync(join(wt, 'node_modules'))) {
      c.phase('installing dependencies');
      const err = await install(wt, c.timeoutMs, c.signal);
      if (err) return { verified: false, checked: null, error: `installing dependencies failed:\n${tail(err, 1500)}` };
    }
    c.phase('running the repo checks on the outside fix');
    const v = await verifyChange(wt, checks, fix.base ?? null, c.timeoutMs, c.signal, c.log);
    return { verified: v.ok, checked: v };
  } catch (e) {
    return { verified: false, checked: null, error: tail(String((e as Error)?.message ?? e), 1500) };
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

/** "pull request #12", "branch fix-x", "commit abc1234 on main": where a fix was found, in plain words. */
export function describeFix(f: OutsideFix, defaultBranch: string): string {
  const pr = f.prNumber ? `pull request #${f.prNumber}` : f.prUrl ? 'its pull request' : '';
  if (f.kind === 'merged') return pr ? `${pr}, merged to ${defaultBranch}` : `commit ${f.commit.slice(0, 7)} on ${defaultBranch}`;
  if (f.kind === 'pr') return `${pr || 'a pull request'}, not merged yet`;
  return `branch ${f.branch ?? f.commit.slice(0, 7)}, not merged yet`;
}
