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
export type Source = 'manual' | 'file' | 'ci';

export interface Attempt {
  n: number;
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
}

export interface State {
  v: 1;
  tasks: Task[];
  paused: boolean;
  engineHold: Record<string, { until: number; reason: string }>;
  engineFails: Record<string, number>;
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
  github: boolean;
  deliver: Deliver;
  verify?: string[];
  ci: boolean;
  engines?: string[];
}
