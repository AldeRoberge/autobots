import type { ScoutLive } from './brain.ts';
import type { RepoConfig } from './config.ts';
import type { MachineStats } from './machine.ts';
import { askFor, type Ask } from './needs.ts';
import type { Goal, ProjectSwitch, Repo, Task } from './types.ts';
import { DAY, oneLine } from './util.ts';

// What the server shows: the computer summary peers read, goal rollups, and the pieces of /api/state.
// Pure functions of their inputs (no runner, no clock), so they are easy to test.

/**
 * One agent at work under a computer's orchestrator (its runner): a coding engine on a task, in that task's own
 * worktree and branch. Every field after `phase` is optional so summaries from older peers still read.
 */
export interface AgentSummary {
  id: string;
  title: string;
  repo: string;
  phase?: string;
  /** Engine running the attempt, e.g. "claude". */
  engine?: string;
  /** The worktree branch the agent commits to, e.g. "autobots/t-12". */
  branch: string;
  /** The project's default branch the work starts from and lands on. */
  base?: string;
  attempt?: number;
  startedAt?: number;
  /** Label of the stage running now ("Run engine", "Repo checks", ...). */
  step?: string;
  /** Stages finished and total, for a progress bar. */
  done?: number;
  steps?: number;
  source?: string;
}
/** What an orchestrator reports up: work that ended recently, and work that is stuck on you. */
export interface ReportItem {
  id: string;
  title: string;
  repo: string;
  status: string;
  at: number;
  note?: string;
  /** For a blocked task: what you need to do about it, and why. */
  ask?: Ask;
  branch?: string;
  how?: string;
  prUrl?: string;
}
export interface Summary {
  name: string;
  tickAt: number;
  startedAt: number;
  paused: boolean;
  running: AgentSummary[];
  queued: number;
  blocked: number;
  delivered24h: number;
  repos: number;
  /** CPU, memory, disk, GPUs and runners. Absent from peers on an older version. */
  machine?: MachineStats | null;
  /** Scout agents (the idea council), only while a pass is running. */
  scouts?: { repo: string; stage: string; since: number; agents: { name: string; state: string; doing: string; since: number; provider?: string }[] };
  /** Blocked tasks, newest first (at most 5). */
  needsYou?: ReportItem[];
  /** Tasks that finished in the last 24 hours, newest first (at most 6). */
  reports?: ReportItem[];
}

/** The agent working on a running task, as other computers see it. */
export function agentOf(t: Task, repos: readonly Pick<Repo, 'name' | 'defaultBranch'>[]): AgentSummary {
  const a = t.attempts.at(-1);
  const steps = a?.steps ?? [];
  const cur = steps.find((x) => x.state === 'running' && !x.sub) ?? steps.find((x) => x.state === 'running');
  const repo = repos.find((x) => x.name === t.repo);
  return {
    id: t.id,
    title: t.title,
    repo: t.repo,
    ...(t.phase ? { phase: t.phase } : {}),
    branch: a?.branch || `autobots/${t.id}`,
    ...(a ? { engine: a.engine, attempt: a.n, startedAt: a.startedAt } : {}),
    ...(repo ? { base: repo.defaultBranch } : {}),
    ...(cur ? { step: cur.label } : {}),
    ...(steps.length ? { done: steps.filter((x) => !x.sub && ['done', 'skipped'].includes(x.state)).length, steps: steps.filter((x) => !x.sub).length } : {}),
    source: t.source,
  };
}

/** A finished or blocked task, trimmed for the summary. */
export function reportOf(t: Task): ReportItem {
  const a = [...t.attempts].reverse().find((x) => x.outcome === 'delivered') ?? t.attempts.at(-1);
  const note = t.note || a?.reason;
  const ask = askFor(t);
  return {
    id: t.id,
    title: t.title,
    repo: t.repo,
    status: t.merged ? 'merged' : t.status,
    at: t.updated,
    ...(note ? { note: oneLine(note, 140) } : {}),
    ...(ask ? { ask: { to: oneLine(ask.to, 120), why: oneLine(ask.why, 280) } } : {}),
    ...(a?.branch ? { branch: a.branch } : {}),
    ...(a?.delivered ? { how: a.delivered } : {}),
    ...(a?.prUrl ? { prUrl: a.prUrl } : {}),
  };
}

/** The scout council for the summary: present only while a pass is running. */
export function scoutsOf(sc: ScoutLive): Pick<Summary, 'scouts'> {
  if (!sc.repo) return {};
  return { scouts: { repo: sc.repo, stage: sc.stage, since: sc.since, agents: sc.agents.map((x) => ({ name: x.name, state: x.state, doing: oneLine(x.doing, 120), since: x.since, ...(x.provider ? { provider: x.provider } : {}) })) } };
}

/** How many tasks were delivered after `since`. */
export const deliveredSince = (tasks: readonly Task[], since: number) => tasks.filter((t) => t.status === 'delivered' && t.updated > since).length;

export interface SummaryInput {
  name: string;
  tickAt: number;
  startedAt: number;
  paused: boolean;
  tasks: readonly Task[];
  repos: readonly Pick<Repo, 'name' | 'defaultBranch'>[];
  machine: MachineStats | null;
  scouts: ScoutLive;
}

/** What this computer reports to the others (GET /api/summary), as of `t0`. */
export function buildSummary(s: SummaryInput, t0: number): Summary {
  const { tasks } = s;
  return {
    name: s.name,
    tickAt: s.tickAt,
    startedAt: s.startedAt,
    paused: s.paused,
    running: tasks.filter((t) => t.status === 'running').map((t) => agentOf(t, s.repos)),
    queued: tasks.filter((t) => t.status === 'queued').length,
    blocked: tasks.filter((t) => t.status === 'blocked').length,
    delivered24h: deliveredSince(tasks, t0 - DAY),
    repos: s.repos.length,
    machine: s.machine,
    ...scoutsOf(s.scouts),
    needsYou: tasks.filter((t) => t.status === 'blocked').sort((a, b) => b.updated - a.updated).slice(0, 5).map(reportOf),
    reports: tasks.filter((t) => (t.status === 'delivered' || t.status === 'cancelled') && t.updated > t0 - DAY).sort((a, b) => b.updated - a.updated).slice(0, 6).map(reportOf),
  };
}

export type GoalRollup = Omit<Goal, 'status'> & { status: Goal['status'] | 'attention'; planned: number; done: number };

/** A goal with its status worked out from its tasks, and how many of them are planned and delivered. */
export function rollup(g: Goal, tasks: readonly Task[]): GoalRollup {
  const mine = g.items.map((i) => (i.taskId ? tasks.find((t) => t.id === i.taskId) : undefined));
  const planned = g.items.filter((i) => i.state === 'task').length;
  const done = mine.filter((t) => t?.status === 'delivered').length;
  const open = mine.some((t) => t && ['inbox', 'queued', 'running'].includes(t.status));
  const stuck = mine.some((t) => t?.status === 'blocked');
  const status = g.status === 'failed' ? 'failed' : g.items.some((i) => i.state === 'planning') ? 'planning' : open ? 'active' : stuck ? 'attention' : 'done';
  return { ...g, status, planned, done };
}

/** Switches the config file decides for a project, with why: the Projects tab shows them greyed out. */
export function lockedSwitches(x: Pick<Repo, 'github' | 'ci'>, rc: Pick<RepoConfig, 'scout'> | undefined): Partial<Record<ProjectSwitch, string>> {
  return {
    ...(rc?.scout === false ? { ideas: 'Turned off in the config file (scout: false)' } : {}),
    ...(!x.github ? { ci: 'Needs a GitHub origin to read CI' } : !x.ci ? { ci: 'CI checks are off in the config file' } : {}),
  };
}

/** Deliveries per day over the last 14 days, oldest first (the last entry is today). */
export function deliveredByDay(tasks: readonly Task[], t0: number): number[] {
  const days: number[] = Array(14).fill(0);
  for (const t of tasks) if (t.status === 'delivered') {
    const d = Math.floor((t0 - t.updated) / DAY);
    if (d >= 0 && d < 14) days[13 - d]!++;
  }
  return days;
}

/** The delivery counts on the Overview: 24 hours, 7 days, per day, and attempts that ended in the last 24 hours. */
export function deliveryStats(tasks: readonly Task[], t0: number) {
  return {
    delivered24h: deliveredSince(tasks, t0 - DAY),
    delivered7d: deliveredSince(tasks, t0 - 7 * DAY),
    days: deliveredByDay(tasks, t0),
    attempts24h: tasks.reduce((n, t) => n + t.attempts.filter((a) => (a.endedAt ?? 0) > t0 - DAY).length, 0),
  };
}

/** A task as /api/state sends it: what a blocked task needs from you, and long prompts and attempt details cut. */
export function trimTask(t: Task) {
  return { ...t, ...(t.status === 'blocked' ? { ask: askFor(t) } : {}), prompt: t.prompt.slice(0, 2500), attempts: t.attempts.map((a) => ({ ...a, detail: a.detail?.slice(0, 900) })) };
}

/** The newest 40 ideas, plus every idea you vetoed (however old), so each one can be restored. */
export function visibleIdeas<I extends { vetoed?: unknown }>(ideas: readonly I[]): I[] {
  return [...ideas.filter((i) => !i.vetoed).slice(0, 40), ...ideas.filter((i) => i.vetoed)];
}
