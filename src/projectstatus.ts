// Live state of each project's clone and GitHub repo, for the Projects table: branch, what is waiting to
// be pushed or pulled, local changes, open pull requests, CI and running workflows. Read-only except for
// the three bulk operations at the bottom, which never force, never rewrite history and never touch a
// dirty tree they cannot fast-forward.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitRaw } from './git.ts';
import { midway, syncBranch, updateToDefault } from './projectsync.ts';
import { run, tail, which } from './util.ts';
import type { Repo } from './types.ts';

export interface ProjectStatus {
  name: string;
  branch: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
  /** Files with uncommitted changes (staged, unstaged or untracked). */
  changed: number;
  /** The project's default branch, and whether the clone is on it. */
  defaultBranch: string;
  onDefault: boolean;
  /** Short commit id of HEAD, what `git describe` says (a tag, else the id), and the version in package.json. */
  head: string | null;
  describe: string | null;
  version: string | null;
  /** Files with unresolved merge conflicts, and a rebase or merge left half done. */
  conflicted: number;
  midway: 'rebase' | 'merge' | null;
  /** Unix ms of the newest commit on HEAD. */
  lastCommitAt: number | null;
  lastCommit: string | null;
  /** null when gh is missing, the repo is not on GitHub, or GitHub did not answer. */
  github: null | {
    prs: number;
    ci: 'success' | 'failure' | 'running' | 'none';
    ciUrl: string | null;
    running: number;
    fetchedAt: number;
  };
  error?: string;
}

const GH_TTL = 90_000;
const ghCache = new Map<string, NonNullable<ProjectStatus['github']>>();

const BAD = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);

async function githubState(repo: Repo): Promise<ProjectStatus['github']> {
  if (!repo.github || !which('gh')) return null;
  const hit = ghCache.get(repo.path);
  if (hit && Date.now() - hit.fetchedAt < GH_TTL) return hit;
  const [prs, runs] = await Promise.all([
    run('gh', ['pr', 'list', '--state', 'open', '--limit', '100', '--json', 'number'], { cwd: repo.path, timeoutMs: 30_000 }),
    run('gh', ['run', 'list', '--limit', '30', '--json', 'status,conclusion,workflowName,headBranch,url'], { cwd: repo.path, timeoutMs: 30_000 }),
  ]);
  if (prs.code !== 0 && runs.code !== 0) return hit ?? null;
  let prCount = 0;
  let ci: NonNullable<ProjectStatus['github']>['ci'] = 'none';
  let ciUrl: string | null = null;
  let running = 0;
  try {
    if (prs.code === 0) prCount = (JSON.parse(prs.stdout) as unknown[]).length;
    if (runs.code === 0) {
      const all = JSON.parse(runs.stdout) as { status: string; conclusion: string; workflowName: string; headBranch: string; url: string }[];
      running = all.filter((x) => x.status !== 'completed').length;
      // Newest finished run per workflow on the default branch; any failing one makes the project red.
      const seen = new Set<string>();
      for (const x of all) {
        if (x.headBranch !== repo.defaultBranch || x.status !== 'completed' || seen.has(x.workflowName)) continue;
        seen.add(x.workflowName);
        if (BAD.has(x.conclusion)) {
          ci = 'failure';
          ciUrl ??= x.url;
        } else if (x.conclusion === 'success' && ci === 'none') {
          ci = 'success';
          ciUrl = x.url;
        }
      }
      if (ci !== 'failure' && running) ci = 'running';
    }
  } catch {
    return hit ?? null;
  }
  const g = { prs: prCount, ci, ciUrl, running, fetchedAt: Date.now() };
  ghCache.set(repo.path, g);
  return g;
}

/** The version in package.json, if there is one. */
function pkgVersion(dir: string): string | null {
  try {
    const f = join(dir, 'package.json');
    if (!existsSync(f)) return null;
    const v = (JSON.parse(readFileSync(f, 'utf8')) as { version?: unknown }).version;
    return typeof v === 'string' && v ? v.slice(0, 40) : null;
  } catch {
    return null;
  }
}

export const emptyStatus = (repo: Repo): ProjectStatus => ({ name: repo.name, branch: null, upstream: null, ahead: 0, behind: 0, changed: 0, defaultBranch: repo.defaultBranch, onDefault: false, head: null, describe: null, version: null, conflicted: 0, midway: null, lastCommitAt: null, lastCommit: null, github: null });

export async function projectStatus(repo: Repo): Promise<ProjectStatus> {
  const s = emptyStatus(repo);
  try {
    const [br, up, st, lg, hd, ds, un, mid] = await Promise.all([
      gitRaw(repo.path, ['branch', '--show-current'], 15_000),
      gitRaw(repo.path, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], 15_000),
      gitRaw(repo.path, ['status', '--porcelain'], 30_000),
      gitRaw(repo.path, ['log', '-1', '--format=%ct%x09%s'], 15_000),
      gitRaw(repo.path, ['rev-parse', '--short', 'HEAD'], 15_000),
      gitRaw(repo.path, ['describe', '--tags', '--always'], 15_000),
      gitRaw(repo.path, ['diff', '--name-only', '--diff-filter=U'], 15_000),
      midway(repo.path),
    ]);
    s.branch = br.stdout.trim() || '(detached)';
    s.onDefault = s.branch === repo.defaultBranch;
    if (hd.code === 0) s.head = hd.stdout.trim() || null;
    if (ds.code === 0) s.describe = ds.stdout.trim() || null;
    s.version = pkgVersion(repo.path);
    s.conflicted = un.code === 0 ? un.stdout.split('\n').filter(Boolean).length : 0;
    s.midway = mid;
    if (up.code === 0) {
      s.upstream = up.stdout.trim();
      const cnt = await gitRaw(repo.path, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'], 15_000);
      const [a, b] = cnt.stdout.trim().split(/\s+/).map(Number);
      s.ahead = a || 0;
      s.behind = b || 0;
    }
    if (st.code === 0) s.changed = st.stdout.split('\n').filter(Boolean).length;
    if (lg.code === 0 && lg.stdout.trim()) {
      const [t, ...rest] = lg.stdout.trim().split('\t');
      s.lastCommitAt = Number(t) * 1000 || null;
      s.lastCommit = rest.join('\t').slice(0, 120) || null;
    }
  } catch (e) {
    s.error = (e as Error).message;
  }
  s.github = await githubState(repo).catch(() => null);
  return s;
}

export type GitOp = 'fetch' | 'pull' | 'push' | 'commit' | 'sync' | 'update';
export const GIT_OPS: GitOp[] = ['fetch', 'pull', 'push', 'commit', 'sync', 'update'];
export interface OpResult {
  name: string;
  ok: boolean;
  /** What happened, or why nothing did. */
  detail: string;
  /** Files that conflicted when local work could not be put on top of the remote's. */
  conflicts?: string[];
  /** Set when local commits were saved on a branch so a task can reapply them on top of the remote's. */
  saved?: { branch: string; base: string; commits: number };
  /** Set when uncommitted changes were put in a stash to make room. */
  stashed?: string;
}

export interface OpOptions {
  message?: string;
  /** update: what to do with uncommitted changes. 'stash' saves them in a stash (never lost); 'skip' leaves the project alone. */
  dirty?: 'stash' | 'skip';
  /** update and sync: when local commits conflict with the remote's, save them on a branch and make the branch match the remote, so a task can reapply them. */
  fix?: boolean;
  /** update: when on another branch, first save its work, push it, merge it into the default branch and push that, then stay on the default branch. */
  merge?: boolean;
  /** Called with a short sentence each time the operation moves on to its next step, for the progress view. */
  step?: (text: string) => void;
}

/** Run one operation in one clone. Never forces. A refusal is a result, not an error. */
export async function projectOp(repo: Repo, op: GitOp, opts: OpOptions | string = {}): Promise<OpResult> {
  const o: OpOptions = typeof opts === 'string' ? { message: opts } : opts;
  const message = o.message ?? '';
  if (op !== 'update' && op !== 'sync') o.step?.({ fetch: 'Fetching from origin', pull: 'Pulling (fast-forward only)', push: 'Pushing', commit: 'Committing all changes' }[op]);
  const res = (ok: boolean, detail: string): OpResult => ({ name: repo.name, ok, detail });
  if (op === 'commit') {
    if (!message.trim()) return res(false, 'a commit message is required');
    const st = await gitRaw(repo.path, ['status', '--porcelain'], 30_000);
    if (!st.stdout.trim()) return res(true, 'nothing to commit');
    const add = await gitRaw(repo.path, ['add', '-A'], 60_000);
    if (add.code !== 0) return res(false, tail(add.out.trim(), 300));
    const c = await gitRaw(repo.path, ['commit', '-m', message.trim().slice(0, 500)], 60_000);
    return c.code === 0 ? res(true, 'committed') : res(false, tail(c.out.trim(), 300));
  }
  if (!repo.hasOrigin) return res(false, 'no remote');
  if (op === 'fetch') {
    const r = await gitRaw(repo.path, ['fetch', '--all', '--prune'], 120_000);
    return r.code === 0 ? res(true, 'fetched') : res(false, tail(r.out.trim(), 300));
  }
  if (op === 'update') return updateToDefault(repo, o);
  if (op === 'sync') return syncBranch(repo, o);
  const cur = (await gitRaw(repo.path, ['branch', '--show-current'], 15_000)).stdout.trim();
  if (!cur) return res(false, 'detached HEAD');
  if ((await gitRaw(repo.path, ['rev-parse', '--abbrev-ref', '@{u}'], 15_000)).code !== 0) return res(false, `${cur} has no upstream`);
  if (op === 'pull') {
    const r = await gitRaw(repo.path, ['pull', '--ff-only'], 180_000);
    if (r.code !== 0) return res(false, tail(r.out.trim(), 300) || 'cannot fast-forward');
    return res(true, /already up to date/i.test(r.out) ? 'already up to date' : 'fast-forwarded');
  }
  const [a] = (await gitRaw(repo.path, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'], 15_000)).stdout.trim().split(/\s+/).map(Number);
  if (!a) return res(true, 'nothing to push');
  const r = await gitRaw(repo.path, ['push'], 180_000);
  return r.code === 0 ? res(true, `pushed ${a} commit${a === 1 ? '' : 's'}`) : res(false, tail(r.out.trim(), 300));
}

export interface ProjectDetail {
  name: string;
  files: { code: string; path: string }[];
  filesMore: number;
  recent: { sha: string; at: number; subject: string }[];
  incoming: { sha: string; subject: string }[];
  outgoing: { sha: string; subject: string }[];
}

const commits = (out: string) => out.split('\n').filter(Boolean).map((l) => { const [sha = '', ...r] = l.split('\t'); return { sha, subject: r.join('\t').slice(0, 140) }; });

/** What sits behind one row: the changed files, the latest commits, and what a pull or push would move. */
export async function projectDetail(repo: Repo): Promise<ProjectDetail> {
  const [st, rec, inc, out] = await Promise.all([
    gitRaw(repo.path, ['status', '--porcelain'], 30_000),
    gitRaw(repo.path, ['log', '-8', '--format=%h%x09%ct%x09%s'], 15_000),
    gitRaw(repo.path, ['log', 'HEAD..@{u}', '-15', '--format=%h%x09%s'], 15_000),
    gitRaw(repo.path, ['log', '@{u}..HEAD', '-15', '--format=%h%x09%s'], 15_000),
  ]);
  const lines = st.code === 0 ? st.stdout.split('\n').filter(Boolean) : [];
  return {
    name: repo.name,
    files: lines.slice(0, 40).map((l) => ({ code: l.slice(0, 2).trim() || '?', path: l.slice(3) })),
    filesMore: Math.max(0, lines.length - 40),
    recent: rec.code === 0 ? rec.stdout.split('\n').filter(Boolean).map((l) => { const [sha = '', t = '0', ...r] = l.split('\t'); return { sha, at: Number(t) * 1000, subject: r.join('\t').slice(0, 140) }; }) : [],
    incoming: inc.code === 0 ? commits(inc.stdout) : [],
    outgoing: out.code === 0 ? commits(out.stdout) : [],
  };
}
