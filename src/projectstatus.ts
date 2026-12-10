// Live state of each project's clone and GitHub repo, for the Projects table: branch, what is waiting to
// be pushed or pulled, local changes, open pull requests, CI and running workflows. Read-only except for
// the three bulk operations at the bottom, which never force, never rewrite history and never touch a
// dirty tree they cannot fast-forward.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitRaw } from './git.ts';
import { remoteSlug } from './discover.ts';
import { midway, syncBranch, updateAll, updateToDefault } from './projectsync.ts';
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
    /** The repository is archived on GitHub (read-only there). */
    archived: boolean;
    /** The "owner/name" GitHub now answers to when the repository was moved or renamed, else null. The local origin still points at the old address. */
    movedTo: string | null;
    fetchedAt: number;
  };
  error?: string;
}

const GH_TTL = 15 * 60_000; // 3 gh calls per project: keep well inside the 5,000/hour API limit
const ghCache = new Map<string, NonNullable<ProjectStatus['github']>>();

const BAD = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);

export interface GhRun { status: string; conclusion: string; workflowName: string; headBranch: string; url: string }

/** Newest finished run per workflow on the default branch; any failing one makes the project red and links to the first failing run. */
export function ciVerdict(all: GhRun[], branch: string): { ci: 'none' | 'success' | 'failure'; ciUrl: string | null } {
  let ci: 'none' | 'success' | 'failure' = 'none';
  let ciUrl: string | null = null;
  const seen = new Set<string>();
  for (const x of all) {
    if (x.headBranch !== branch || x.status !== 'completed' || seen.has(x.workflowName)) continue;
    seen.add(x.workflowName);
    if (BAD.has(x.conclusion)) {
      // A passing workflow listed earlier may already have set the link; the first failure replaces it.
      if (ci !== 'failure') ciUrl = x.url;
      ci = 'failure';
    } else if (x.conclusion === 'success' && ci === 'none') {
      ci = 'success';
      ciUrl = x.url;
    }
  }
  return { ci, ciUrl };
}

async function githubState(repo: Repo): Promise<ProjectStatus['github']> {
  if (!repo.github || !which('gh')) return null;
  const hit = ghCache.get(repo.path);
  if (hit && Date.now() - hit.fetchedAt < GH_TTL) return hit;
  const [prs, runs, meta] = await Promise.all([
    run('gh', ['pr', 'list', '--state', 'open', '--limit', '100', '--json', 'number'], { cwd: repo.path, timeoutMs: 30_000 }),
    run('gh', ['run', 'list', '--limit', '30', '--json', 'status,conclusion,workflowName,headBranch,url'], { cwd: repo.path, timeoutMs: 30_000 }),
    run('gh', ['repo', 'view', ...(repo.remote ? [repo.remote] : []), '--json', 'isArchived,nameWithOwner'], { cwd: repo.path, timeoutMs: 30_000 }),
  ]);
  if (prs.code !== 0 && runs.code !== 0) return hit ?? null;
  let prCount = 0;
  let ci: NonNullable<ProjectStatus['github']>['ci'] = 'none';
  let ciUrl: string | null = null;
  let running = 0;
  let archived = hit?.archived ?? false;
  let movedTo = hit?.movedTo ?? null;
  try {
    if (meta.code === 0) {
      const m = JSON.parse(meta.stdout) as { isArchived?: boolean; nameWithOwner?: string };
      archived = m.isArchived === true;
      // GitHub follows a moved or renamed repository from its old address, so the name it reports is the current one.
      movedTo = repo.remote && m.nameWithOwner && m.nameWithOwner.toLowerCase() !== repo.remote.toLowerCase() ? m.nameWithOwner : null;
    }
    if (prs.code === 0) prCount = (JSON.parse(prs.stdout) as unknown[]).length;
    if (runs.code === 0) {
      const all = JSON.parse(runs.stdout) as GhRun[];
      running = all.filter((x) => x.status !== 'completed').length;
      ({ ci, ciUrl } = ciVerdict(all, repo.defaultBranch));
      if (ci !== 'failure' && running) ci = 'running';
    }
  } catch {
    return hit ?? null;
  }
  const g = { prs: prCount, ci, ciUrl, running, archived, movedTo, fetchedAt: Date.now() };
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

export type GitOp = 'fetch' | 'pull' | 'push' | 'commit' | 'sync' | 'update' | 'all';
export const GIT_OPS: GitOp[] = ['fetch', 'pull', 'push', 'commit', 'sync', 'update', 'all'];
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

/** Tells the caller what a running operation is doing: a short step, and how far through the step it is (0 to 1). */
export type Report = (step: string, pct?: number | null) => void;

export interface OpOptions {
  message?: string;
  /** update: what to do with uncommitted changes. 'stash' saves them in a stash (never lost); 'skip' leaves the project alone. */
  dirty?: 'stash' | 'skip';
  /** update and sync: when local commits conflict with the remote's, save them on a branch and make the branch match the remote, so a task can reapply them. */
  fix?: boolean;
  /** update: when on another branch, first save its work, push it, merge it into the default branch and push that, then stay on the default branch. */
  merge?: boolean;
  /** Called with a short sentence each time the operation moves on to its next step, for the progress view. */
  step?: Report;
}

/** git writes "Receiving objects:  45% (45/100)" with carriage returns while it works. Read the newest of them. */
function gitProgress(report: Report, prefix: string) {
  return (chunk: string) => {
    let last: RegExpExecArray | null = null;
    for (const m of chunk.matchAll(/([A-Za-z][A-Za-z ]*?(?:objects|deltas|changes|files)):\s+(\d{1,3})%/g)) last = m as unknown as RegExpExecArray;
    if (last) report(`${prefix}${last[1]!.replace(/^remote: /i, '')} ${last[2]}%`, Math.min(100, Number(last[2])) / 100);
  };
}

/**
 * Run one operation in one clone. Never forces. A refusal is a result, not an error.
 * `opts` is the commit message, or the options for sync and update; `report` (or `opts.step`) hears each step.
 */
export async function projectOp(repo: Repo, op: GitOp, opts: OpOptions | string = {}, report0?: Report): Promise<OpResult> {
  const given: OpOptions = typeof opts === 'string' ? { message: opts } : opts;
  const message = given.message ?? '';
  const report: Report = (text, pct) => {
    given.step?.(text, pct);
    report0?.(text, pct);
  };
  const o: OpOptions = { ...given, step: report };
  const res = (ok: boolean, detail: string): OpResult => ({ name: repo.name, ok, detail });
  if (op === 'commit') {
    report('Looking for changes');
    const st = await gitRaw(repo.path, ['status', '--porcelain'], 30_000);
    if (!st.stdout.trim()) return res(true, 'nothing to commit');
    if (!message.trim()) return res(false, 'a commit message is required');
    const files = st.stdout.split('\n').filter(Boolean).length;
    report(`Staging ${files} file${files === 1 ? '' : 's'}`);
    const add = await gitRaw(repo.path, ['add', '-A'], 60_000);
    if (add.code !== 0) return res(false, tail(add.out.trim(), 300));
    report(`Committing ${files} file${files === 1 ? '' : 's'}`);
    const c = await gitRaw(repo.path, ['commit', '-m', message.trim().slice(0, 500)], 60_000);
    return c.code === 0 ? res(true, 'committed') : res(false, tail(c.out.trim(), 300));
  }
  if (!repo.hasOrigin) return res(false, 'no remote');
  if (op === 'fetch') {
    report('Asking the remote for news');
    const r = await gitRaw(repo.path, ['fetch', '--all', '--prune', '--progress'], 120_000, undefined, gitProgress(report, ''));
    return r.code === 0 ? res(true, 'fetched') : res(false, tail(r.out.trim(), 300));
  }
  if (op === 'update') return updateToDefault(repo, o);
  if (op === 'sync') return syncBranch(repo, o);
  if (op === 'all') return updateAll(repo, o);
  report('Checking the branch');
  const cur = (await gitRaw(repo.path, ['branch', '--show-current'], 15_000)).stdout.trim();
  if (!cur) return res(false, 'detached HEAD');
  report(`Checking what ${cur} tracks`);
  if ((await gitRaw(repo.path, ['rev-parse', '--abbrev-ref', '@{u}'], 15_000)).code !== 0) return res(false, `${cur} has no upstream`);
  if (op === 'pull') {
    report('Pulling: asking the remote');
    const r = await gitRaw(repo.path, ['pull', '--ff-only', '--progress'], 180_000, undefined, gitProgress(report, 'Pulling: '));
    if (r.code !== 0) return res(false, tail(r.out.trim(), 300) || 'cannot fast-forward');
    return res(true, /already up to date/i.test(r.out) ? 'already up to date' : 'fast-forwarded');
  }
  report('Counting unpushed commits');
  const [a] = (await gitRaw(repo.path, ['rev-list', '--left-right', '--count', 'HEAD...@{u}'], 15_000)).stdout.trim().split(/\s+/).map(Number);
  if (!a) return res(true, 'nothing to push');
  const n = `${a} commit${a === 1 ? '' : 's'}`;
  report(`Pushing ${n}`);
  const r = await gitRaw(repo.path, ['push', '--progress'], 180_000, undefined, gitProgress(report, `Pushing ${n}: `));
  return r.code === 0 ? res(true, `pushed ${n}`) : res(false, tail(r.out.trim(), 300));
}

// ───────── bulk jobs: what each project is doing right now ─────────
// A bulk fetch, pull, push, commit, sync or update runs in the background. The table polls the job to show, per project,
// the step it is on, how far through it is and roughly how long is left. Only one job runs at a time.

export type JobState = 'queued' | 'running' | 'done' | 'failed';
export interface JobRow {
  name: string;
  state: JobState;
  /** What it is doing now, or the outcome once finished. */
  step: string;
  /** How far through the current step, 0 to 1, or null when git gives no numbers. */
  pct: number | null;
  startedAt: number | null;
  endedAt: number | null;
  ok?: boolean;
  /** The steps it finished before the current one, newest last (a few at most). */
  trail?: string[];
  /** Milliseconds left, from git's own progress or from how long this project took before. null = no idea yet. */
  etaMs?: number | null;
}
export interface GitJob {
  id: string;
  op: GitOp;
  startedAt: number;
  endedAt: number | null;
  /** How many projects run at the same time. */
  parallel: number;
  /** Milliseconds left for the whole job, or null while some project has no estimate. */
  etaMs?: number | null;
  rows: JobRow[];
}

const PARALLEL = 4;
const HISTORY = 5;
/** Recent durations per operation and project, kept in memory, so the next run can say how long it will take. */
const took = new Map<string, number[]>();
const avg = (xs: number[] | undefined) => (xs?.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const typical = (op: GitOp, name: string): number | null => {
  const own = avg(took.get(`${op}:${name}`));
  if (own != null) return own;
  const all: number[] = [];
  for (const [k, v] of took) if (k.startsWith(`${op}:`)) all.push(...v);
  return avg(all);
};

let job: GitJob | null = null;
let seq = 0;

/** The row's own estimate: git's percentage when it gives one, else how long this project took last time. */
function rowEta(op: GitOp, row: JobRow, now: number): number | null {
  if (row.state === 'done' || row.state === 'failed') return 0;
  const usual = typical(op, row.name);
  if (row.state === 'queued') return usual;
  const spent = now - (row.startedAt ?? now);
  if (row.pct != null && row.pct >= 0.1 && row.pct < 1 && spent > 1500) return Math.round((spent * (1 - row.pct)) / row.pct);
  return usual == null ? null : Math.max(0, usual - spent);
}

/** The job as the table should see it right now, estimates included. */
export function gitJobView(): GitJob | null {
  if (!job) return null;
  const now = Date.now();
  const rows = job.rows.map((r) => ({ ...r, etaMs: rowEta(job!.op, r, now) }));
  let etaMs: number | null = null;
  if (!job.endedAt) {
    const left = rows.filter((r) => r.state === 'queued' || r.state === 'running');
    if (left.every((r) => r.etaMs != null)) {
      const work = left.reduce((a, r) => a + (r.etaMs ?? 0), 0);
      const longestRunning = Math.max(0, ...left.filter((r) => r.state === 'running').map((r) => r.etaMs ?? 0));
      etaMs = Math.round(Math.max(longestRunning, work / Math.min(job.parallel, left.length || 1)));
    }
  }
  return { ...job, rows, etaMs };
}

export const gitJobBusy = () => !!job && !job.endedAt;

export interface JobOptions {
  /** update: what to do with uncommitted changes (default: put them in a stash). */
  dirty?: 'stash' | 'skip';
  /** update and sync: save conflicting local commits on a branch so a task can reapply them. */
  fix?: boolean;
  /** update: land a project's other branch on its default branch first. */
  merge?: boolean;
  /** Hears each project's result as it finishes, before the row says so (to queue a follow-up task, say). May change `detail`. */
  onResult?: (repo: Repo, out: OpResult) => void;
}

/** Start a bulk operation and return at once. Throws when one is already running.
 *  For a commit, `message` is one message for every project, or a map from project name to its own message. */
export function startGitJob(repos: Repo[], op: GitOp, message: string | Record<string, string> = '', opts: JobOptions = {}): GitJob {
  if (gitJobBusy()) throw new Error('a bulk operation is already running');
  const mine: GitJob = { id: `g${++seq}`, op, startedAt: Date.now(), endedAt: null, parallel: Math.min(PARALLEL, repos.length), rows: repos.map((r) => ({ name: r.name, state: 'queued', step: 'Waiting for a free slot', pct: null, startedAt: null, endedAt: null })) };
  job = mine;
  let next = 0;
  const work = async () => {
    while (next < repos.length) {
      const i = next++;
      const repo = repos[i]!;
      const row = mine.rows[i]!;
      row.state = 'running';
      row.step = 'Starting';
      row.startedAt = Date.now();
      let out: OpResult;
      try {
        const msg = typeof message === 'string' ? message : message[repo.name] ?? '';
        out = await projectOp(repo, op, { message: msg, dirty: opts.dirty, fix: opts.fix, merge: opts.merge }, (step, pct) => {
          // A new step (not just a new percentage of the same one): keep the one it leaves in the trail.
          if (pct == null && row.step !== step && row.step !== 'Starting') row.trail = [...(row.trail ?? []), row.step].slice(-4);
          row.step = step;
          row.pct = pct ?? null;
        });
      } catch (e) {
        out = { name: repo.name, ok: false, detail: (e as Error).message };
      }
      try {
        opts.onResult?.(repo, out);
      } catch {
        /* a follow-up that fails must not lose the result */
      }
      row.endedAt = Date.now();
      row.state = out.ok ? 'done' : 'failed';
      row.ok = out.ok;
      row.step = out.detail;
      row.pct = null;
      if (out.ok) {
        const key = `${op}:${repo.name}`;
        took.set(key, [...(took.get(key) ?? []), row.endedAt - row.startedAt].slice(-HISTORY));
      }
    }
  };
  void Promise.all(Array.from({ length: mine.parallel }, work)).finally(() => (mine.endedAt = Date.now()));
  return gitJobView()!;
}

// ───────── status cache: read every project a few at a time, keep the answer, serve it while it is read again ─────────

export interface StatusRead {
  /** When the answer was read (0 before the first read finished). */
  at: number;
  /** A new read is under way; ask again shortly for newer numbers. */
  refreshing: boolean;
  repos: ProjectStatus[];
}

/** Keeps the Projects table instant: answers from the last read, and reads git again behind it. */
export class StatusCache {
  private readonly repos: () => Repo[];
  private readonly ttl: number;
  private last: { at: number; repos: ProjectStatus[] } | null = null;
  private job: Promise<void> | null = null;
  private asked = 0;
  private warm: NodeJS.Timeout | undefined;
  private timer: NodeJS.Timeout | undefined;

  constructor(repos: () => Repo[], ttl = 20_000) {
    this.repos = repos;
    this.ttl = ttl;
  }

  /** Warm it shortly after start so the first visit to Projects is instant, then keep it fresh while someone looks. */
  start(warmMs = 8000) {
    this.warm = setTimeout(() => void this.refresh(), warmMs);
    this.timer = setInterval(() => (Date.now() - this.asked < 300_000 ? void this.refresh() : 0), 60_000);
    this.warm.unref?.();
    this.timer.unref?.();
  }

  stop() {
    clearTimeout(this.warm);
    clearInterval(this.timer);
  }

  /** Read every project again, six at a time. A read already running is joined. */
  refresh(): Promise<void> {
    this.job ??= (async () => {
      const repos = [...this.repos()];
      const out: ProjectStatus[] = new Array(repos.length);
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(6, repos.length) }, async () => {
        while (next < repos.length) {
          const i = next++;
          out[i] = await projectStatus(repos[i]!).catch((e) => ({ ...emptyStatus(repos[i]!), error: String((e as Error).message) }));
        }
      }));
      this.last = { at: Date.now(), repos: out };
    })().finally(() => void (this.job = null));
    return this.job;
  }

  /** The cached answer, read again behind it when older than the TTL. `fresh` waits for a new read (after an action, or Refresh). */
  async read(fresh = false): Promise<StatusRead> {
    this.asked = Date.now();
    if (fresh) await this.refresh();
    else if (!this.last || Date.now() - this.last.at > this.ttl) void this.refresh();
    const c = this.last ?? { at: 0, repos: [] };
    const names = new Set(this.repos().map((x) => x.name));
    return { at: c.at, refreshing: !!this.job, repos: c.repos.filter((x) => names.has(x.name)) };
  }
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

export interface MoveResult {
  name: string;
  from: string;
  to: string;
  url: string;
}

/**
 * Point origin at the address GitHub now uses for a repository that was moved to an organization or renamed.
 * Asks GitHub for the current name itself (never trusts the caller), keeps the protocol the clone already uses (https or ssh),
 * and puts the old address back if the new one cannot be reached. Branch tracking is untouched: the remote keeps its name.
 */
export async function moveOrigin(repo: Repo): Promise<MoveResult> {
  if (!repo.github || !repo.remote) throw new Error('this project has no GitHub origin');
  if (!which('gh')) throw new Error('gh is not installed, so autobots cannot ask GitHub where this repository lives now');
  const view = await run('gh', ['repo', 'view', repo.remote, '--json', 'nameWithOwner'], { cwd: repo.path, timeoutMs: 30_000 });
  if (view.code !== 0) throw new Error('GitHub did not answer: ' + tail(view.out.trim(), 200));
  const to = (JSON.parse(view.stdout) as { nameWithOwner?: string }).nameWithOwner ?? '';
  if (!to) throw new Error('GitHub did not say where the repository lives now');
  if (to.toLowerCase() === repo.remote.toLowerCase()) throw new Error('this repository has not moved');
  const cur = (await gitRaw(repo.path, ['remote', 'get-url', 'origin'])).stdout.trim();
  const at = cur.toLowerCase().lastIndexOf(remoteSlug(cur).toLowerCase());
  if (!remoteSlug(cur) || at < 0) throw new Error('cannot read the current origin address: ' + cur);
  const url = cur.slice(0, at) + to + cur.slice(at + remoteSlug(cur).length);
  const set = await gitRaw(repo.path, ['remote', 'set-url', 'origin', url]);
  if (set.code !== 0) throw new Error(tail(set.out.trim(), 300));
  const probe = await gitRaw(repo.path, ['ls-remote', '--exit-code', '--heads', 'origin'], 45_000);
  if (probe.code !== 0) {
    await gitRaw(repo.path, ['remote', 'set-url', 'origin', cur]);
    throw new Error(`${url} could not be reached, so origin was left as it was: ${tail(probe.out.trim(), 200)}`);
  }
  ghCache.delete(repo.path);
  return { name: repo.name, from: repo.remote, to, url };
}
