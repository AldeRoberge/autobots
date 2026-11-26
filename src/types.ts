export type Status = 'inbox' | 'queued' | 'running' | 'delivered' | 'blocked' | 'cancelled';
export type Outcome =
  | 'delivered'
  | 'no-change'
  | 'verify-failed'
  | 'engine-error'
  | 'conflict'
  | 'interrupted'
  | 'cancelled';
export type Deliver = 'merge' | 'pr' | 'branch';
export type Source = 'manual' | 'file' | 'ci' | 'goal' | 'scout';

/** A request typed into the chat box, fanned out into one child per repo. */
export interface Goal {
  id: string;
  text: string;
  created: number;
  status: 'planning' | 'active' | 'done' | 'failed';
  error?: string;
  items: GoalItem[];
}
export interface GoalItem {
  repo: string;
  state: 'planning' | 'task' | 'skipped' | 'error';
  /** Why the planner skipped it, or what went wrong. */
  reason?: string;
  taskId?: string;
}

export interface Opinion {
  agent: string;
  provider: string;
  text: string;
  value?: number;
  risk?: number;
  effort?: number;
}
/** A change a scout agent proposed, debated by others, then picked or dropped. */
export interface Idea {
  id: string;
  repo: string;
  title: string;
  prompt: string;
  proposedBy: string;
  created: number;
  status: 'debating' | 'picked' | 'rejected';
  score?: number;
  opinions: Opinion[];
  taskId?: string;
}

/** One stage of an attempt, shown as a node in the task's progress tree. */
export interface Step {
  /** Stable id used for time estimates, e.g. "engine:claude". */
  key: string;
  label: string;
  state: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  startedAt?: number;
  endedAt?: number;
  /** Why it failed or was skipped, in plain words. */
  detail?: string;
  /** Runs inside the step above it (dependency install runs inside verify). */
  sub?: boolean;
}

export interface Attempt {
  n: number;
  /** The stages of this attempt, in order, with timestamps. Pending stages are listed up front. */
  steps?: Step[];
  engine: string;
  startedAt: number;
  endedAt?: number;
  outcome?: Outcome;
  reason?: string;
  detail?: string;
  branch?: string;
  commit?: string;
  /** true = checks passed, false = failed, null = no checks exist for this repo */
  verified?: boolean | null;
  delivered?: Deliver;
  prUrl?: string;
  files?: number;
}

export interface Task {
  id: string;
  key: string;
  repo: string;
  title: string;
  prompt: string;
  priority: 1 | 2 | 3;
  engine?: string;
  source: Source;
  sourceRef?: string;
  status: Status;
  attempts: Attempt[];
  created: number;
  updated: number;
  phase?: string;
  note?: string;
  retryAt?: number;
  blockedCount: number;
  /** attempts.length when the task was last (re)queued by a human; attempts before it do not count. */
  epoch?: number;
  limitHits?: number;
  goal?: string;
  ideaId?: string;
  /** Screenshot file names under data/evidence, captured from the finished change. */
  evidence?: string[];
}

export interface State {
  v: 1;
  tasks: Task[];
  goals: Goal[];
  ideas: Idea[];
  paused: boolean;
  /** Scout loop on/off (the chat box and queue keep working when off). */
  scouting: boolean;
  scoutedAt: Record<string, number>;
  /** Every task key ever created, so pruned or finished file tasks are never re-created. */
  seen: Record<string, number>;
  engineHold: Record<string, { until: number; reason: string }>;
  engineFails: Record<string, number>;
  /** Per-provider request log, newest last, capped per provider (see Store.recordStat). */
  providerStats?: Record<string, ProviderStat[]>;
}

export interface ProviderStat {
  t: number;
  outcome: 'success' | 'error' | 'timeout';
  latencyMs: number;
  tokensIn?: number;
  tokensOut?: number;
}

export interface Activity {
  t: number;
  level: 'info' | 'ok' | 'warn' | 'err';
  msg: string;
  task?: string;
}

export interface Repo {
  name: string;
  path: string;
  defaultBranch: string;
  hasOrigin: boolean;
  /** "owner/repo" parsed from the origin URL, for display. Empty when there is no origin. */
  remote?: string;
  github: boolean;
  deliver: Deliver;
  verify?: string[];
  ci: boolean;
  engines?: string[];
}
