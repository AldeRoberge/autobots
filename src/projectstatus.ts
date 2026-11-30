// Live state of each project's clone and GitHub repo, for the Projects table: branch, what is waiting to
// be pushed or pulled, local changes, open pull requests, CI and running workflows. Read-only except for
// the three bulk operations at the bottom, which never force, never rewrite history and never touch a
// dirty tree they cannot fast-forward.

import { gitRaw } from './git.ts';
import { remoteSlug } from './discover.ts';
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

const GH_TTL = 90_000;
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

export async function projectStatus(repo: Repo): Promise<ProjectStatus> {
  const s: ProjectStatus = { name: repo.name, branch: null, upstream: null, ahead: 0, behind: 0, changed: 0, lastCommitAt: null, lastCommit: null, github: null };
  try {
    const [br, up, st, lg] = await Promise.all([
      gitRaw(repo.path, ['branch', '--show-current'], 15_000),
      gitRaw(repo.path, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], 15_000),
      gitRaw(repo.path, ['status', '--porcelain'], 30_000),
      gitRaw(repo.path, ['log', '-1', '--format=%ct%x09%s'], 15_000),
    ]);
    s.branch = br.stdout.trim() || '(detached)';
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

export type GitOp = 'fetch' | 'pull' | 'push' | 'commit';
export interface OpResult {
  name: string;
  ok: boolean;
  /** What happened, or why nothing did. */
  detail: string;
}

/** Tells the caller what a running operation is doing: a short step, and how far through the step it is (0 to 1). */
export type Report = (step: string, pct?: number | null) => void;

/** git writes "Receiving objects:  45% (45/100)" with carriage returns while it works. Read the newest of them. */
function gitProgress(report: Report, prefix: string) {
  return (chunk: string) => {
    let last: RegExpExecArray | null = null;
    for (const m of chunk.matchAll(/([A-Za-z][A-Za-z ]*?(?:objects|deltas|changes|files)):\s+(\d{1,3})%/g)) last = m as unknown as RegExpExecArray;
    if (last) report(`${prefix}${last[1]!.replace(/^remote: /i, '')} ${last[2]}%`, Math.min(100, Number(last[2])) / 100);
  };
}

/** Run one operation in one clone. Fast-forward only, no force. A refusal is a result, not an error. */
export async function projectOp(repo: Repo, op: GitOp, message = '', report: Report = () => {}): Promise<OpResult> {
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
// A bulk fetch, pull, push or commit runs in the background. The table polls the job to show, per project,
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

/** Start a bulk operation and return at once. Throws when one is already running.
 *  For a commit, `message` is one message for every project, or a map from project name to its own message. */
export function startGitJob(repos: Repo[], op: GitOp, message: string | Record<string, string> = ''): GitJob {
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
        out = await projectOp(repo, op, typeof message === 'string' ? message : message[repo.name] ?? '', (step, pct) => {
          row.step = step;
          row.pct = pct ?? null;
        });
      } catch (e) {
        out = { name: repo.name, ok: false, detail: (e as Error).message };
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
