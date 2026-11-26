// The facts behind the Projects table: per project, its CI (with the latest error), its last deployment,
// its open pull requests, its version and when it was last pushed. Brought over from management's
// projects table. Everything GitHub says is read with `gh api`, the same tool the CI watcher uses.
//
// Two layers:
// - parse*/…From* turn the JSON GitHub returns into facts. Pure, and they never throw.
// - projectView() turns facts into what the table shows (a label, a tone, a detail line, a link, a tooltip).
//   Pure as well, so the whole mapping is covered by tests without a network.
// FactsCollector runs the `gh` calls, a few repos at a time, and keeps the latest facts in memory.
//
// A value is `undefined` when it could not be read (shown as "unknown" with the reason), and `null` when
// it was read and there is nothing (no CI, no deployment). Nothing is guessed.

import { EventEmitter } from 'node:events';
import { gitRaw } from './git.ts';
import type { Deploy, Repo, Task } from './types.ts';
import { now, oneLine, run, which } from './util.ts';

// ───────────── facts ─────────────

export interface Run {
  id: number;
  /** Workflow name, e.g. "CI". */
  name: string;
  /** Workflow file, e.g. ".github/workflows/ci.yml". */
  path: string;
  status: string;
  conclusion: string | null;
  url: string;
  /** When it finished (or last changed, while it runs). */
  at: number | null;
  startedAt: number | null;
  /** The commit title, for tooltips. */
  title: string;
}

export interface CiError {
  job?: string;
  step?: string;
  /** The first meaningful error line: an annotation, else a line picked from the failed log. */
  message?: string;
}

export interface CiFact {
  state: 'passing' | 'failing' | 'running' | 'none';
  /** Newest finished run of each workflow, newest first. */
  workflows: { name: string; conclusion: string; url: string; at: number | null }[];
  /** Runs queued or in progress right now. */
  running: number;
  /** The newest failing workflow run, when CI is failing. */
  failing?: { workflow: string; runId: number; url: string; at: number | null; title: string; error?: CiError };
}

export interface DeployFact {
  state: 'succeeded' | 'failed' | 'running';
  /** When it finished, or started while it runs. */
  at: number | null;
  /** The workflow or environment name. */
  name: string;
  source: 'workflow' | 'deployment' | 'autobots';
  url?: string;
  /** Why it failed, when known. */
  reason?: string;
}

export interface PullFact {
  number: number;
  title: string;
  url: string;
  draft: boolean;
  author: string | null;
  at: number | null;
}

export interface HealthFact {
  state: 'online' | 'offline';
  url: string;
  detail: string;
  at: number;
}

export interface ProjectFacts {
  /** When this pass read them. */
  fetchedAt: number;
  /** Why some GitHub facts could not be read this pass. The facts that were read are still set. */
  error?: string;
  /** "v2.1.0" plus where it came from. */
  version?: { value: string; from: 'release' | 'tag' | 'package.json' } | null;
  pushedAt?: number | null;
  /** The repo's page on GitHub. */
  htmlUrl?: string;
  ci?: CiFact | null;
  deploy?: DeployFact | null;
  pulls?: PullFact[];
  health?: HealthFact;
}

const rec = (v: unknown): Record<string, unknown> | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() !== '' ? v.trim() : null);
const ms = (v: unknown): number | null => {
  const t = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isNaN(t) ? null : t;
};
const https = (v: unknown): string | undefined => {
  const s = str(v);
  return s && s.startsWith('https://') ? s : undefined;
};

/** GET repos/{r}/actions/runs → runs, newest first. Anything malformed is skipped. */
export function parseRuns(raw: unknown): Run[] {
  const list = rec(raw)?.workflow_runs;
  if (!Array.isArray(list)) return [];
  const out: Run[] = [];
  for (const it of list) {
    const r = rec(it);
    const id = typeof r?.id === 'number' ? r.id : null;
    const status = str(r?.status);
    const url = https(r?.html_url);
    if (id == null || !status || !url) continue;
    out.push({
      id,
      name: str(r?.name) ?? str(r?.path) ?? `run ${id}`,
      path: str(r?.path) ?? '',
      status,
      conclusion: str(r?.conclusion),
      url,
      at: ms(r?.updated_at),
      startedAt: ms(r?.run_started_at) ?? ms(r?.created_at),
      title: str(r?.display_title) ?? '',
    });
  }
  return out.sort((a, b) => (b.startedAt ?? b.at ?? 0) - (a.startedAt ?? a.at ?? 0));
}

/** Workflow names that count as a deploy, as in management: deploy, release, publish, production (and Pages). */
export const DEPLOY_WORKFLOW = /deploy|release|publish|production|pages/i;

/** Whether a run is a deploy: the repo's configured deploy workflow (name or file), else a deploy-like name. */
export function isDeployRun(r: Pick<Run, 'name' | 'path'>, workflow?: string): boolean {
  if (workflow) {
    const w = workflow.toLowerCase();
    const file = r.path.split('/').pop()?.toLowerCase() ?? '';
    if (r.name.toLowerCase() === w || file === w) return true;
  }
  return DEPLOY_WORKFLOW.test(r.name) || DEPLOY_WORKFLOW.test(r.path.split('/').pop() ?? '');
}

const BAD = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);
const QUIET = new Set(['cancelled', 'skipped', 'neutral', 'stale']);
const isLive = (r: Run) => r.status !== 'completed';

/** CI on the default branch: the newest finished run of each non-deploy workflow. Failing when any of them failed. */
export function ciFromRuns(runs: Run[], deployWorkflow?: string): CiFact | null {
  const ci = runs.filter((r) => !isDeployRun(r, deployWorkflow));
  if (!ci.length) return null;
  const latest = new Map<string, Run>();
  for (const r of ci) {
    if (isLive(r) || !r.conclusion || QUIET.has(r.conclusion) || latest.has(r.name)) continue;
    latest.set(r.name, r);
  }
  const workflows = [...latest.values()].map((r) => ({ name: r.name, conclusion: r.conclusion!, url: r.url, at: r.at }));
  const running = ci.filter(isLive).length;
  const bad = [...latest.values()].find((r) => BAD.has(r.conclusion!));
  if (bad) return { state: 'failing', workflows, running, failing: { workflow: bad.name, runId: bad.id, url: bad.url, at: bad.at, title: bad.title } };
  if (running) return { state: 'running', workflows, running };
  if (!workflows.length) return null;
  return { state: 'passing', workflows, running };
}

/** The newest deploy-like run on the default branch: running, succeeded or failed. */
export function deployFromRuns(runs: Run[], deployWorkflow?: string): DeployFact | null {
  for (const r of runs) {
    if (!isDeployRun(r, deployWorkflow)) continue;
    if (isLive(r)) return { state: 'running', at: r.startedAt ?? r.at, name: r.name, source: 'workflow', url: r.url };
    if (r.conclusion === 'success') return { state: 'succeeded', at: r.at, name: r.name, source: 'workflow', url: r.url };
    if (r.conclusion && BAD.has(r.conclusion)) return { state: 'failed', at: r.at, name: r.name, source: 'workflow', url: r.url, reason: `ended ${r.conclusion.replace(/_/g, ' ')}` };
    // cancelled or skipped: look further back
  }
  return null;
}

/** GET repos/{r}/deployments (newest first) and the newest one's statuses → that deployment. */
export function deployFromDeployment(deployments: unknown, statuses: unknown): DeployFact | null {
  const d = Array.isArray(deployments) ? rec(deployments[0]) : null;
  if (!d) return null;
  const name = str(d.environment) ?? 'deployment';
  const s = Array.isArray(statuses) ? rec(statuses[0]) : null;
  const state = str(s?.state);
  const at = ms(s?.created_at) ?? ms(d.updated_at) ?? ms(d.created_at);
  const url = https(s?.target_url) ?? https(s?.log_url) ?? https(s?.environment_url);
  if (state === 'success') return { state: 'succeeded', at, name, source: 'deployment', ...(url ? { url } : {}) };
  if (state === 'failure' || state === 'error') return { state: 'failed', at, name, source: 'deployment', ...(url ? { url } : {}), ...(str(s?.description) ? { reason: oneLine(str(s?.description)!, 160) } : {}) };
  if (state === 'in_progress' || state === 'queued' || state === 'pending' || !s) return { state: 'running', at, name, source: 'deployment', ...(url ? { url } : {}) };
  return null; // inactive: replaced by a newer one we did not read
}

/** The newest deploy autobots itself ran for this project (repos.<name>.deploy in the config). */
export function deployFromTasks(tasks: readonly Pick<Task, 'repo' | 'deploy' | 'title'>[], repo: string): DeployFact | null {
  let best: { d: Deploy; at: number } | null = null;
  for (const t of tasks) {
    const d = t.repo === repo ? t.deploy : undefined;
    if (!d || d.state === 'superseded') continue;
    const at = d.endedAt ?? d.startedAt ?? d.queuedAt;
    if (!best || at > best.at) best = { d, at };
  }
  if (!best) return null;
  const { d, at } = best;
  const state = d.state === 'succeeded' ? 'succeeded' : d.state === 'failed' ? 'failed' : 'running';
  return { state, at, name: `autobots deploy of ${d.commit.slice(0, 7)}`, source: 'autobots', ...(d.url ? { url: d.url } : {}), ...(d.reason && state === 'failed' ? { reason: d.reason } : {}) };
}

/** The newest of several deploy facts. A running deploy wins over finished ones. */
export function newestDeploy(...xs: (DeployFact | null | undefined)[]): DeployFact | null {
  const all = xs.filter((x): x is DeployFact => !!x);
  if (!all.length) return null;
  const live = all.filter((x) => x.state === 'running');
  const pool = live.length ? live : all;
  return pool.reduce((a, b) => ((b.at ?? 0) > (a.at ?? 0) ? b : a));
}

/** GET repos/{r}/pulls?state=open → open pull requests, most recently updated first. */
export function parsePulls(raw: unknown): PullFact[] {
  if (!Array.isArray(raw)) return [];
  const out: PullFact[] = [];
  for (const it of raw) {
    const r = rec(it);
    const number = typeof r?.number === 'number' ? r.number : null;
    const url = https(r?.html_url);
    if (number == null || !url) continue;
    out.push({ number, title: str(r?.title) ?? `#${number}`, url, draft: r?.draft === true, author: str(rec(r?.user)?.login), at: ms(r?.updated_at) });
  }
  return out.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
}

/** GET repos/{r}/actions/runs/{id}/jobs → the first failed job and its first failed step. */
export function failedJob(raw: unknown): { jobId: number; job: string; step?: string } | null {
  const jobs = rec(raw)?.jobs;
  if (!Array.isArray(jobs)) return null;
  for (const it of jobs) {
    const j = rec(it);
    if (!j || typeof j.id !== 'number' || !BAD.has(String(j.conclusion))) continue;
    const steps = Array.isArray(j.steps) ? j.steps.map(rec) : [];
    const step = steps.find((s) => s && BAD.has(String(s.conclusion)));
    return { jobId: j.id, job: str(j.name) ?? 'job', ...(str(step?.name) ? { step: str(step?.name)! } : {}) };
  }
  return null;
}

/** Lines that only say a step failed, and say nothing about why. */
const GENERIC = /process completed with exit code|^##\[error\]$|the operation was canceled|exit code \d+$/i;

/** GET repos/{r}/check-runs/{job}/annotations → the first failure annotation that says what went wrong. */
export function pickAnnotation(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null;
  for (const it of raw) {
    const a = rec(it);
    const msg = str(a?.message);
    if (!msg || a?.annotation_level !== 'failure' || GENERIC.test(msg)) continue;
    const path = str(a?.path);
    const line = typeof a?.start_line === 'number' ? a.start_line : null;
    const where = path && path !== '.github' ? `${path}${line ? `:${line}` : ''}: ` : '';
    return oneLine(where + msg.split('\n')[0], 200);
  }
  return null;
}

/** Strong signs of the actual error, best first. */
const STRONG = [/error TS\d+/, /AssertionError|Assertion failed/i, /^not ok \d+/, /✖|✗|×\s/, /\bFAIL\b/, /\b[A-Z]\w*Error:/, /npm ERR!/, /\berror\b[:\s]/i];

/**
 * One meaningful line from `gh run view --log-failed`. Each log line is "job<TAB>step<TAB>time message";
 * the prefix is dropped. The first line matching the strongest sign wins; generic "exit code" lines never do.
 */
export function errorFromLog(text: string): string | null {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.split('\t').pop() ?? '')
    .map((l) => l.replace(/^﻿?\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, '').replace(/^##\[(error|warning)\]/, '').replace(/\x1b\[[\d;]*m/g, '').trim())
    .filter((l) => l && !GENERIC.test(l));
  for (const re of STRONG) {
    const hit = lines.find((l) => re.test(l));
    if (hit) return oneLine(hit, 200);
  }
  return null;
}

/** GET repos/{r}/releases/latest → its tag. */
export function parseRelease(raw: unknown): string | null {
  const t = str(rec(raw)?.tag_name);
  return t && t.length <= 100 ? t : null;
}
/** GET repos/{r}/tags → the first tag in GitHub's order (not sorted by version). */
export function parseFirstTag(raw: unknown): string | null {
  if (!Array.isArray(raw)) return null;
  const t = str(rec(raw[0])?.name);
  return t && t.length <= 100 ? t : null;
}
/** package.json text → its "version". */
export function packageVersion(text: string): string | null {
  try {
    const v = str(rec(JSON.parse(text))?.version);
    return v && v.length <= 60 ? v : null;
  } catch {
    return null;
  }
}

// ───────────── what the table shows ─────────────

export type Tone = 'ok' | 'bad' | 'warn' | 'info' | 'muted';

export interface Cell {
  /** The badge: one or two words. */
  label: string;
  tone: Tone;
  /** One short line under the badge: the error, the workflow, the count of drafts. */
  detail?: string;
  /** Where the badge links: the failing run, the deploy run, the pull request list. */
  url?: string;
  /** A moment the UI shows as "3h ago" next to the detail. */
  at?: number;
  /** Everything there is to say, for the tooltip. */
  tip: string;
}

export interface ProjectView {
  status: Cell;
  deploy: Cell;
  ci: Cell;
  prs: Cell & { count: number | null };
  version?: string;
  pushedAt?: number;
  htmlUrl?: string;
  /** When the GitHub facts were read; absent until the first pass finished. */
  fetchedAt?: number;
}

export interface ViewInput {
  repo: Pick<Repo, 'name' | 'github' | 'remote' | 'defaultBranch'>;
  facts: ProjectFacts | undefined;
  /** The newest deploy autobots ran here (deployFromTasks). */
  local: DeployFact | null;
  /** Why GitHub cannot be read at all (gh missing), when that is the case. */
  ghProblem?: string;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

/** Facts → the four cells of one Projects table row, plus the version and push time for its title line. */
export function projectView(x: ViewInput): ProjectView {
  const { repo, facts, local } = x;
  const onGitHub = repo.github && !!repo.remote;
  const unread = !facts && onGitHub && !x.ghProblem;
  // Why a GitHub value is unknown: gh missing, the pass failed, or it has not run yet.
  const why = x.ghProblem ?? facts?.error ?? (unread ? 'GitHub has not been read yet; the first check runs shortly after start.' : 'GitHub could not be read.');
  const unknown = (what: string): Cell => (unread ? { label: 'checking', tone: 'muted', tip: `${what}: ${why}` } : { label: 'unknown', tone: 'muted', tip: `${what} unknown: ${why}` });
  const branch = repo.defaultBranch;

  // ── CI ──
  let ci: Cell;
  if (!onGitHub) ci = { label: 'no CI', tone: 'muted', tip: 'Not a GitHub repo, so there is no GitHub Actions CI to read.' };
  else if (facts?.ci === undefined) ci = unknown('CI');
  else if (facts.ci === null) ci = { label: 'no CI', tone: 'muted', tip: `No finished workflow runs on ${branch}, apart from deploys.` };
  else {
    const c = facts.ci;
    const list = c.workflows.map((w) => `${w.name}: ${w.conclusion}`).join('\n');
    if (c.state === 'failing' && c.failing) {
      const f = c.failing;
      const where = [f.error?.job, f.error?.step].filter(Boolean).join(' › ');
      const detail = f.error?.message ?? (where ? `${where} failed` : `${f.workflow} failed`);
      ci = {
        label: 'failing',
        tone: 'bad',
        detail,
        url: f.url,
        ...(f.at ? { at: f.at } : {}),
        tip: [`"${f.workflow}" is failing on ${branch}${f.title ? ` (${f.title})` : ''}.`, where ? `Failed in ${where}.` : '', f.error?.message ? `Error: ${f.error.message}` : 'No error line could be read from the run.', '', list, '', 'Click to open the failing run.'].filter((l, i, a) => l || (i > 0 && a[i - 1])).join('\n').trim(),
      };
    } else if (c.state === 'running') {
      ci = { label: 'running', tone: 'info', detail: `${plural(c.running, 'run')} in progress`, tip: `${plural(c.running, 'workflow run')} in progress on ${branch}.${list ? `\nLast finished:\n${list}` : ''}` };
    } else {
      const newest = c.workflows.reduce<number>((a, w) => Math.max(a, w.at ?? 0), 0);
      ci = {
        label: 'passing',
        tone: 'ok',
        detail: c.running ? `${plural(c.workflows.length, 'workflow')}, ${c.running} running` : plural(c.workflows.length, 'workflow'),
        ...(c.workflows[0] ? { url: c.workflows[0].url } : {}),
        ...(newest ? { at: newest } : {}),
        tip: `Every workflow passed on its latest run on ${branch}:\n${list}`,
      };
    }
  }

  // ── Deployment: GitHub (deploy-like workflow run, else GitHub deployment) or autobots' own deploy, the newest ──
  const ghDeploy = onGitHub ? facts?.deploy : null;
  const d = newestDeploy(ghDeploy, local);
  let deploy: Cell;
  if (!d) {
    deploy = onGitHub && ghDeploy === undefined
      ? unknown('Last deployment')
      : { label: 'none', tone: 'muted', tip: onGitHub ? `No deploy found: no deploy, release, publish or Pages workflow run on ${branch}, no GitHub deployment and no autobots deploy.` : 'No autobots deploy for this project (set repos.<name>.deploy in the config to add one).' };
  } else {
    const from = d.source === 'workflow' ? `workflow "${d.name}"` : d.source === 'deployment' ? `GitHub deployment to ${d.name}` : d.name;
    const base = { detail: d.source === 'autobots' ? 'autobots deploy' : d.name, ...(d.url ? { url: d.url } : {}), ...(d.at ? { at: d.at } : {}) };
    deploy =
      d.state === 'succeeded'
        ? { label: 'deployed', tone: 'ok', ...base, tip: `Last deployment succeeded: ${from}.` }
        : d.state === 'failed'
          ? { label: 'failed', tone: 'bad', ...base, tip: `Last deployment failed: ${from}.${d.reason ? `\nReason: ${d.reason}` : ''}` }
          : { label: 'deploying', tone: 'info', ...base, tip: `Deploying now: ${from}.` };
  }

  // ── Open pull requests ──
  let prs: ProjectView['prs'];
  if (!onGitHub) prs = { label: '—', tone: 'muted', count: null, tip: 'Not a GitHub repo, so there are no pull requests.' };
  else if (!facts?.pulls) prs = { ...unknown('Open pull requests'), count: null };
  else {
    const p = facts.pulls;
    const drafts = p.filter((x) => x.draft).length;
    const url = `https://github.com/${repo.remote}/pulls`;
    prs = p.length
      ? { label: String(p.length), tone: 'info', count: p.length, url, ...(drafts ? { detail: `${drafts} draft${drafts === 1 ? '' : 's'}` } : {}), tip: [`${plural(p.length, 'open pull request')}:`, ...p.slice(0, 8).map((x) => `#${x.number} ${oneLine(x.title, 70)}${x.draft ? ' (draft)' : ''}${x.author ? ` by ${x.author}` : ''}`), ...(p.length > 8 ? [`and ${p.length - 8} more`] : []), '', 'Click to open them on GitHub.'].join('\n') }
      : { label: '0', tone: 'muted', count: 0, url, tip: 'No open pull requests.' };
  }

  // ── Status: one word for the whole project, with every reason in the tooltip ──
  const bad: string[] = [];
  const good: string[] = [];
  if (ci.tone === 'bad') bad.push(`CI failing: ${facts?.ci?.failing?.workflow ?? 'a workflow'}`);
  else if (ci.label === 'passing') good.push('CI passing');
  if (d?.state === 'failed') bad.push('last deploy failed');
  else if (d?.state === 'succeeded') good.push('last deploy succeeded');
  const h = facts?.health;
  if (h?.state === 'offline') bad.push(`site offline (${h.detail})`);
  else if (h?.state === 'online') good.push('site online');
  let status: Cell;
  if (bad.length) status = { label: bad.length > 1 ? 'failing' : bad[0]!.startsWith('site') ? 'offline' : 'failing', tone: 'bad', tip: `Needs attention:\n- ${bad.join('\n- ')}${good.length ? `\nFine:\n- ${good.join('\n- ')}` : ''}` };
  else if (d?.state === 'running') status = { label: 'deploying', tone: 'info', tip: `A deploy is running.${good.length ? `\n- ${good.join('\n- ')}` : ''}` };
  else if (good.length) status = { label: 'healthy', tone: 'ok', tip: `Nothing failing:\n- ${good.join('\n- ')}` };
  else if (!onGitHub) status = { label: 'local', tone: 'muted', tip: 'Not on GitHub and no autobots deploy or health check, so there is nothing to check.' };
  else if (unread) status = { label: 'checking', tone: 'muted', tip: why };
  else if (ci.label === 'unknown' || deploy.label === 'unknown') status = { label: 'unknown', tone: 'muted', tip: `Status unknown: ${why}` };
  else status = { label: 'quiet', tone: 'muted', tip: 'No CI runs, deploys or health check to judge by, and nothing failing.' };
  if (h) status.tip += `\nHealth check ${h.url}: ${h.detail}.`;

  return {
    status,
    deploy,
    ci,
    prs,
    ...(facts?.version ? { version: facts.version.value } : {}),
    ...(facts?.pushedAt ? { pushedAt: facts.pushedAt } : {}),
    ...(facts?.htmlUrl ? { htmlUrl: facts.htmlUrl } : {}),
    ...(facts ? { fetchedAt: facts.fetchedAt } : {}),
  };
}

// ───────────── collection ─────────────

export interface GhResult {
  code: number | null;
  stdout: string;
  out: string;
}
export type GhExec = (args: string[]) => Promise<GhResult>;

/** Thrown for a failed `gh api` call. `missing` = HTTP 404, which several endpoints use for "there is none". */
export class GhError extends Error {
  readonly missing: boolean;
  readonly limited: boolean;
  constructor(message: string, missing: boolean, limited: boolean) {
    super(message);
    this.missing = missing;
    this.limited = limited;
  }
}

export interface CollectorDeps {
  gh?: GhExec;
  /** Whether gh is installed. Default: looks on PATH. */
  hasGh?: () => boolean;
  fetch?: typeof fetch;
  now?: () => number;
  /** package.json on the default branch of the local clone. Default: git show. */
  localPackage?: (repo: Repo) => Promise<string | null>;
  /** Repos read at once. Default 3. */
  concurrency?: number;
}

const VERSION_EVERY = 30 * 60_000;
/** Shortest gap between two passes started by hand. */
export const REFRESH_GAP_MS = 20_000;

/**
 * Reads the facts for every project and keeps the latest in memory. Emits 'change' after each pass.
 * Error details of a failing run never change, so they are read once per run id.
 */
export class FactsCollector extends EventEmitter {
  private facts = new Map<string, ProjectFacts>();
  private errors = new Map<number, CiError>();
  private versions = new Map<string, { at: number; v: ProjectFacts['version'] }>();
  private inflight: Promise<void> | null = null;
  lastPassAt = 0;
  readonly deps: Required<Omit<CollectorDeps, 'fetch'>> & { fetch: typeof fetch };

  constructor(deps: CollectorDeps = {}) {
    super();
    this.deps = {
      gh: deps.gh ?? ((args) => run('gh', args, { timeoutMs: 45_000 })),
      hasGh: deps.hasGh ?? (() => !!which('gh')),
      fetch: deps.fetch ?? fetch,
      now: deps.now ?? now,
      localPackage: deps.localPackage ?? (async (repo) => {
        const ref = repo.hasOrigin ? `origin/${repo.defaultBranch}` : repo.defaultBranch;
        const r = await gitRaw(repo.path, ['show', `${ref}:package.json`], 15_000);
        return r.code === 0 ? r.stdout : null;
      }),
      concurrency: deps.concurrency ?? 3,
    };
  }

  get(name: string): ProjectFacts | undefined {
    return this.facts.get(name);
  }

  /** Why GitHub facts cannot be read at all right now, or undefined. */
  ghProblem(): string | undefined {
    return this.deps.hasGh() ? undefined : 'gh (the GitHub CLI) is not installed on this computer, so GitHub cannot be read. Install it and run "gh auth login".';
  }

  get busy(): boolean {
    return !!this.inflight;
  }

  /** Read every project once. Joins a pass already running instead of starting a second. */
  refresh(repos: readonly Repo[]): Promise<void> {
    if (this.inflight) return this.inflight;
    this.inflight = this.pass(repos).finally(() => {
      this.inflight = null;
      this.lastPassAt = this.deps.now();
      this.emit('change');
    });
    return this.inflight;
  }

  private async pass(repos: readonly Repo[]): Promise<void> {
    const hasGh = this.deps.hasGh();
    let limited: string | null = null;
    const names = new Set(repos.map((r) => r.name));
    for (const k of this.facts.keys()) if (!names.has(k)) this.facts.delete(k);
    let next = 0;
    const worker = async () => {
      while (next < repos.length) {
        const repo = repos[next++]!;
        const f: ProjectFacts = { fetchedAt: this.deps.now() };
        try {
          await this.local(repo, f);
          if (repo.github && repo.remote) {
            if (!hasGh) f.error = this.ghProblem();
            else if (limited) f.error = limited;
            else await this.github(repo, f);
          }
        } catch (e) {
          if (e instanceof GhError && e.limited) limited = e.message;
          f.error = e instanceof Error ? e.message : String(e);
        }
        // Keep last pass's values for anything this pass could not read, so one hiccup does not blank the row.
        const prev = this.facts.get(repo.name);
        if (prev && f.error) for (const k of ['ci', 'deploy', 'pulls', 'pushedAt', 'htmlUrl', 'version'] as const) if (f[k] === undefined && prev[k] !== undefined) (f as unknown as Record<string, unknown>)[k] = prev[k];
        this.facts.set(repo.name, f);
      }
    };
    await Promise.all(Array.from({ length: Math.max(1, Math.min(this.deps.concurrency, repos.length)) }, worker));
  }

  private async api(path: string): Promise<unknown> {
    const r = await this.deps.gh(['api', '-H', 'Accept: application/vnd.github+json', path]);
    if (r.code === 0) {
      try {
        return JSON.parse(r.stdout || 'null');
      } catch {
        throw new GhError(`GitHub sent something that is not JSON for ${path.split('?')[0]}`, false, false);
      }
    }
    const out = r.out || r.stdout;
    const missing = /HTTP 404|Not Found/i.test(out);
    const limited = /rate limit|HTTP 429|secondary rate/i.test(out);
    const auth = /gh auth login|HTTP 401|authentication/i.test(out);
    const msg = limited ? 'GitHub rate limit reached; facts resume on a later pass.' : auth ? 'gh is not signed in to GitHub. Run "gh auth login".' : `gh api ${path.split('?')[0]} failed: ${oneLine(out, 160) || `exit ${r.code}`}`;
    throw new GhError(msg, missing, limited);
  }
  /** Like api(), but null for a 404 (no release, no runs because Actions is off). */
  private async maybe(path: string): Promise<unknown> {
    try {
      return await this.api(path);
    } catch (e) {
      if (e instanceof GhError && e.missing) return null;
      throw e;
    }
  }

  private async local(repo: Repo, f: ProjectFacts): Promise<void> {
    if (repo.deploy?.healthUrl) f.health = await this.probe(repo.deploy.healthUrl);
    if (!(repo.github && repo.remote)) {
      const pkg = await this.deps.localPackage(repo);
      const v = pkg ? packageVersion(pkg) : null;
      f.version = v ? { value: v, from: 'package.json' } : null;
    }
  }

  private async probe(url: string): Promise<HealthFact> {
    const at = this.deps.now();
    try {
      const res = await this.deps.fetch(url, { signal: AbortSignal.timeout(8_000), redirect: 'follow' });
      await res.body?.cancel().catch(() => undefined);
      return { state: res.ok ? 'online' : 'offline', url, detail: `HTTP ${res.status}`, at };
    } catch (e) {
      const name = (e as Error)?.name;
      return { state: 'offline', url, detail: name === 'TimeoutError' || name === 'AbortError' ? 'no answer within 8 s' : 'could not connect', at };
    }
  }

  private async github(repo: Repo, f: ProjectFacts): Promise<void> {
    const slug = repo.remote!;
    const branch = encodeURIComponent(repo.defaultBranch);
    const wf = repo.deploy?.workflow;

    const meta = rec(await this.api(`repos/${slug}`));
    f.pushedAt = ms(meta?.pushed_at);
    const html = https(meta?.html_url);
    if (html) f.htmlUrl = html;

    const runs = parseRuns(await this.maybe(`repos/${slug}/actions/runs?branch=${branch}&per_page=50&exclude_pull_requests=true`));
    const ci = ciFromRuns(runs, wf);
    if (ci?.failing) {
      const id = ci.failing.runId;
      let err = this.errors.get(id);
      if (!err) {
        err = await this.failure(slug, id);
        this.errors.set(id, err);
        if (this.errors.size > 200) this.errors.delete(this.errors.keys().next().value!);
      }
      ci.failing.error = err;
    }
    f.ci = ci;

    let deploy = deployFromRuns(runs, wf);
    if (!deploy) {
      const list = await this.maybe(`repos/${slug}/deployments?per_page=1`);
      const id = Array.isArray(list) ? rec(list[0])?.id : undefined;
      deploy = typeof id === 'number' ? deployFromDeployment(list, await this.maybe(`repos/${slug}/deployments/${id}/statuses?per_page=1`)) : null;
    }
    f.deploy = deploy;

    f.pulls = parsePulls(await this.api(`repos/${slug}/pulls?state=open&per_page=50`));

    // The version rarely changes: read it every 30 minutes, not every pass.
    const cached = this.versions.get(repo.name);
    if (cached && this.deps.now() - cached.at < VERSION_EVERY) f.version = cached.v;
    else {
      const rel = parseRelease(await this.maybe(`repos/${slug}/releases/latest`));
      const tag = rel ? null : parseFirstTag(await this.maybe(`repos/${slug}/tags?per_page=1`));
      const pkg = rel || tag ? null : packageVersion((await this.deps.localPackage(repo)) ?? '');
      f.version = rel ? { value: rel, from: 'release' } : tag ? { value: tag, from: 'tag' } : pkg ? { value: pkg, from: 'package.json' } : null;
      this.versions.set(repo.name, { at: this.deps.now(), v: f.version });
    }
  }

  /** Why a run failed: the failed job and step, then the first useful annotation, else a line from the failed log. */
  private async failure(slug: string, runId: number): Promise<CiError> {
    const err: CiError = {};
    try {
      const job = failedJob(await this.api(`repos/${slug}/actions/runs/${runId}/jobs?filter=latest&per_page=50`));
      if (job) {
        err.job = job.job;
        if (job.step) err.step = job.step;
        const note = pickAnnotation(await this.maybe(`repos/${slug}/check-runs/${job.jobId}/annotations?per_page=50`));
        if (note) err.message = note;
      }
      if (!err.message) {
        const r = await this.deps.gh(['run', 'view', String(runId), '--log-failed', '-R', slug]);
        const line = r.code === 0 ? errorFromLog(r.stdout.slice(-200_000)) : null;
        if (line) err.message = line;
      }
    } catch (e) {
      if (e instanceof GhError && e.limited) throw e;
      // The run is still known to be failing; only the detail is missing.
    }
    return err;
  }
}
