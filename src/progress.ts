import type { Attempt, Outcome, Step } from './types.ts';

/**
 * The stages of one attempt, as a tree the dashboard can show: what is done, what is running
 * (with its clock), what is still to come, and how long earlier runs of each stage took.
 * Pure functions over the attempt record, so the runner stays the only writer.
 */

const LABELS = {
  prepare: 'Prepare a fresh worktree',
  check: 'Review the change',
  verify: "Run the repo's checks",
  install: 'Install dependencies',
  baseline: 'Check whether the failure was already there',
  screenshot: 'Take a screenshot',
  deliver: 'Deliver the change',
} as const;

/** The stages every attempt starts with, in order. The engine stage is named after the engine. */
export function planSteps(engine: string): Step[] {
  return [
    { key: 'prepare', label: LABELS.prepare, state: 'pending' },
    { key: `engine:${engine}`, label: `${engine} works on the request`, state: 'pending' },
    { key: 'check', label: LABELS.check, state: 'pending' },
    { key: 'verify', label: LABELS.verify, state: 'pending' },
    { key: 'deliver', label: LABELS.deliver, state: 'pending' },
  ];
}

/** Map a runner phase message (e.g. "running claude") to the stage it belongs to. */
function describe(phase: string, engine: string): { key: string; label: string; sub?: boolean } {
  if (phase === 'preparing') return { key: 'prepare', label: LABELS.prepare };
  if (phase.startsWith('running ')) return { key: `engine:${engine}`, label: `${engine} works on the request` };
  if (phase === 'checking the change') return { key: 'check', label: LABELS.check };
  if (phase === 'verifying') return { key: 'verify', label: LABELS.verify };
  if (phase === 'installing dependencies') return { key: 'install', label: LABELS.install, sub: true };
  if (phase.startsWith('comparing with ')) return { key: 'baseline', label: LABELS.baseline, sub: true };
  if (phase === 'taking a screenshot') return { key: 'screenshot', label: LABELS.screenshot };
  if (phase === 'opening a pull request' || phase.startsWith('merging to ')) return { key: 'deliver', label: phase.startsWith('merging') ? phase[0]!.toUpperCase() + phase.slice(1) : 'Open a pull request' };
  return { key: `other:${phase}`, label: phase };
}

/**
 * Record that the attempt moved into `phase` at `now`. Closes the running stage, then either
 * reopens an earlier stage of the same name or inserts a new one in its place in the order.
 */
export function enterPhase(a: Attempt, phase: string, now: number) {
  const engine = a.engine;
  const steps = (a.steps ??= planSteps(engine));
  const want = describe(phase, engine);
  const cur = steps.find((s) => s.state === 'running');
  if (cur?.key === want.key) return;
  if (cur) {
    cur.state = 'done';
    cur.endedAt = now;
  }
  const have = steps.find((s) => s.key === want.key);
  if (have) {
    have.state = 'running';
    delete have.endedAt;
    have.startedAt ??= now;
    return;
  }
  const fresh: Step = { key: want.key, label: want.label, state: 'running', startedAt: now, ...(want.sub ? { sub: true } : {}) };
  // Install and the base comparison run inside verify, after any sub-stage already there; a screenshot runs after the checks and before delivery.
  let at = steps.length;
  if (want.sub) {
    const v = steps.findIndex((s) => s.key === 'verify');
    if (v >= 0) {
      at = v + 1;
      while (steps[at]?.sub) at++;
    }
  } else {
    const d = steps.findIndex((s) => s.key === 'deliver');
    if (d >= 0) at = d;
  }
  steps.splice(at, 0, fresh);
}

/** Close the attempt's stages once it has an outcome. Unreached stages are skipped, not left pending. */
export function finishSteps(a: Attempt, outcome: Outcome, now: number) {
  const steps = a.steps;
  if (!steps) return;
  const ok = outcome === 'delivered' || outcome === 'no-change';
  for (const s of steps) {
    if (s.state === 'running') {
      s.state = ok ? 'done' : 'failed';
      s.endedAt = now;
      if (!ok) s.detail = outcome === 'cancelled' ? 'cancelled by you' : outcome === 'interrupted' ? 'the runner stopped' : a.reason;
    } else if (s.state === 'pending') {
      s.state = 'skipped';
      s.detail = s.key === 'verify' && outcome === 'delivered' ? 'this repo has no checks' : s.key === 'deliver' || !ok ? 'an earlier stage failed' : 'not needed for this change';
    }
  }
}

/** Average duration of each stage across finished stages on this computer, keyed by stage. */
export function stageAverages(attempts: Attempt[]): Record<string, { avgMs: number; n: number }> {
  const sum: Record<string, { total: number; n: number }> = {};
  for (const a of attempts) {
    for (const s of a.steps ?? []) {
      if (s.state !== 'done' || !s.startedAt || !s.endedAt) continue;
      const x = (sum[s.key] ??= { total: 0, n: 0 });
      x.total += s.endedAt - s.startedAt;
      x.n++;
    }
  }
  return Object.fromEntries(Object.entries(sum).map(([k, x]) => [k, { avgMs: Math.round(x.total / x.n), n: x.n }]));
}
