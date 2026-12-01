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
export type Source = 'manual' | 'file' | 'ci' | 'goal' | 'scout' | 'deploy' | 'checks' | 'todo';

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
  /**
   * Set when you vetoed the idea by hand. A vetoed idea never becomes a task, and scouts are told
   * about it and never propose it (or one with nearly the same title) again. Saved in state.json.
   * `task` is the status its task had when the veto cancelled it, so Restore can put it back.
   */
  vetoed?: { at: number; task?: Status };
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
  /** The check command that failed, when the repo's checks are what stopped this attempt. */
  failedCheck?: string;
  /** true = every failure of that check also happens on the base without the change, false = the change caused one. Unset when not compared. */
  preexisting?: boolean;
  /** Checks that failed once and passed when run again. */
  flaky?: string[];
  /** Checks that fail the same way on the base without this change, so they did not stop delivery (never a merge). */
  known?: string[];
  /** true = checks passed, false = failed, null = no checks exist for this repo */
  verified?: boolean | null;
  delivered?: Deliver;
  prUrl?: string;
  files?: number;
  /** Tokens the built-in agent sent and got back, per model. CLI engines do not report them. */
  tokens?: TokenUse[];
}

export interface TokenUse {
  model: string;
  in: number;
  out: number;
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
  /** Set once the one extra recovery attempt for failing checks was granted in the current round. */
  recovery?: boolean;
  limitHits?: number;
  goal?: string;
  ideaId?: string;
  /** Screenshot file names under data/evidence, captured from the finished change. */
  evidence?: string[];
  /** Set once the change is on the default branch: merged by autobots after its checks, or by you with the Merge button. */
  merged?: { commit: string; at: number; branch: string; by: 'autobots' | 'you'; how: string };
  /** The deploy of this task's merged commit, once it reached the default branch of a repo with `deploy` set. */
  deploy?: Deploy;
  /** For a deploy fix: the task whose deploy failed. */
  parent?: string;
  /** How many deploy fixes in a row led to this task (0 for an ordinary task). */
  fixDepth?: number;
  /**
   * The newest fix found outside autobots: a commit or pull request carrying `Autobots-Task: <id>`, made by any AI or
   * person from a copied prompt. Kept so the same commit is checked only once. `ok` is whether the repo's checks passed on it.
   */
  outside?: OutsideFix & { at: number; ok: boolean };
  /** When someone reported this task done with POST /api/tasks/:id/done; autobots then looks for the fix right away. */
  reportedAt?: number;
}

/** Where a fix made outside autobots was found. */
export interface OutsideFix {
  /** merged = on the default branch; pr = an open pull request; branch = a pushed or local branch not merged yet. */
  kind: 'merged' | 'pr' | 'branch';
  /** The commit that carries the marker (for a merged pull request, its merge commit). */
  commit: string;
  /** The commit the fix sits on, to tell its failures from ones that were already there. */
  base?: string;
  branch?: string;
  prUrl?: string;
  prNumber?: number;
}

/** What `repos.<name>.deploy` asks for. At least one of workflow, command or healthUrl is set. */
export interface DeployConfig {
  /** GitHub Actions workflow (file name or name) that deploys on a push to the default branch. */
  workflow?: string;
  /** true = start the workflow with `gh workflow run` instead of waiting for the push to start it. */
  dispatch?: boolean;
  /** Shell command run in a clean checkout of the merged commit, e.g. "npm run deploy". */
  command?: string;
  /** Polled after the deploy until it answers 2xx. */
  healthUrl?: string;
  timeoutMs: number;
  /** Fix tasks in a row before autobots gives up and asks you. 0 = never fix by itself. */
  maxFixes: number;
}

export interface Deploy {
  state: 'pending' | 'running' | 'succeeded' | 'failed' | 'superseded';
  commit: string;
  queuedAt: number;
  startedAt?: number;
  endedAt?: number;
  /** What is happening now, in plain words ("waiting for the deploy workflow", "checking https://..."). */
  phase?: string;
  reason?: string;
  detail?: string;
  /** Link to the workflow run, when there is one. */
  url?: string;
  runId?: number;
  /** The fix task queued after a failure. */
  fixTask?: string;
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
  /**
   * Project names in the priority order you set by hand, top first. Unset or empty = A to Z.
   * Higher projects are scheduled first among tasks of the same priority, and scouted first.
   * Projects not listed (found after the order was set) come after the listed ones, A to Z.
   */
  repoOrder?: string[];
  /**
   * Per-project switches, by project name. Every switch is on unless it is stored here as false,
   * so projects never touched (and state files from before this existed) keep working as before.
   */
  projects?: Record<string, ProjectSwitches>;
  /** Per-provider request log, newest last, capped per provider (see Store.recordStat). */
  providerStats?: Record<string, ProviderStat[]>;
  /** Per-provider, per-day roll-up of the same calls, kept for months (see providerhistory.ts). */
  providerDaily?: Record<string, Record<string, import('./providerhistory.ts').DayRoll>>;
}

/**
 * What autobots may do on its own in one project:
 * - ideas: scouts propose ideas for it (and pick one into a task)
 * - goals: goals typed in the chat box are planned for it
 * - files: unchecked items in its task files become tasks
 * - ci: a failing CI workflow on its default branch becomes a fix task
 * - run: its queued tasks start (off = the project is paused; running tasks finish)
 * - merge: a finished task is merged to the default branch once its checks pass (default from config `deliver`)
 */
export type ProjectSwitch = 'ideas' | 'goals' | 'files' | 'ci' | 'run' | 'merge';
export type ProjectSwitches = Partial<Record<ProjectSwitch, boolean>>;

export interface ProviderStat {
  t: number;
  outcome: 'success' | 'error' | 'timeout';
  latencyMs: number;
  tokensIn?: number;
  tokensOut?: number;
  /** The provider did not report token counts, so these were estimated from the text sent and received. */
  tokensEst?: true;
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
  deploy?: DeployConfig;
}
