import { AsyncLocalStorage } from 'node:async_hooks';
import { EventEmitter } from 'node:events';
import { newId, now, oneLine } from './util.ts';

/**
 * Everything the runner is doing right now, in one place: running tasks, scouting passes, goal
 * planning, CI checks, provider calls, deploys, merges, scans and the runner loop itself.
 * The Activity page lists it live. Code that starts work registers an operation and updates its
 * current step; an operation started inside another one (a provider call made by a scout, say)
 * is nested under it and inherits its project.
 */

export type OpKind = 'runner' | 'task' | 'scout' | 'plan' | 'ci' | 'provider' | 'probe' | 'scan' | 'index' | 'merge' | 'deploy' | 'assistant' | 'facts' | 'outside' | 'orchestrator';
export type OpOutcome = 'ok' | 'failed' | 'cancelled';

export interface Op {
  id: string;
  kind: OpKind;
  /** What it is, in plain words: "Scout ideas", "Ask Groq". */
  title: string;
  /** Project (repo name) it belongs to. Unset for work that spans every project. */
  project?: string;
  /** Task it works on, so the page can open it. */
  task?: string;
  /** The operation it runs inside, when there is one. */
  parent?: string;
  startedAt: number;
  /** What it is doing now, and since when. */
  step: string;
  stepAt: number;
  /** A short fact that does not change, e.g. "attempt 2 · claude" or the model asked. */
  detail?: string;
}

/** A running operation as listed: `depth` is how deep it is nested under running operations. */
export interface LiveOp extends Op {
  depth: number;
}

export interface DoneOp extends Op {
  endedAt: number;
  outcome: OpOutcome;
  /** Why it failed or how it ended, when that is worth saying. */
  note?: string;
}

export interface OpSpec {
  kind: OpKind;
  title: string;
  step: string;
  project?: string;
  task?: string;
  detail?: string;
  /** Do not nest under the operation this one was started from (top-level work like a task attempt). */
  root?: boolean;
}

export interface OpHandle {
  readonly id: string;
  /** Change the current step. A step equal to the current one is ignored. */
  step(step: string): void;
  /** Change the project, for work that moves from one project to the next. */
  project(name: string | undefined): void;
  /** Finish the operation. Later calls do nothing. */
  end(outcome?: OpOutcome, note?: string): void;
}

/** How many finished operations the page keeps under "Just finished". */
export const RECENT_CAP = 25;

export class Ops extends EventEmitter {
  private live = new Map<string, Op>();
  private done: DoneOp[] = [];
  private ctx = new AsyncLocalStorage<string>();

  /** Register an operation. Pair with end(); prefer run() when the work is one async function. */
  start(spec: OpSpec): OpHandle {
    const parentId = spec.root ? undefined : this.ctx.getStore();
    const parent = parentId ? this.live.get(parentId) : undefined;
    const t = now();
    const project = spec.project ?? parent?.project;
    const task = spec.task ?? parent?.task;
    const op: Op = {
      id: newId(),
      kind: spec.kind,
      title: oneLine(spec.title, 120),
      ...(project ? { project } : {}),
      ...(task ? { task } : {}),
      ...(parent ? { parent: parent.id } : {}),
      ...(spec.detail ? { detail: oneLine(spec.detail, 120) } : {}),
      startedAt: t,
      step: oneLine(spec.step, 200),
      stepAt: t,
    };
    this.live.set(op.id, op);
    this.emit('change');
    let ended = false;
    return {
      id: op.id,
      step: (s) => {
        const x = oneLine(s, 200);
        if (ended || x === op.step) return;
        op.step = x;
        op.stepAt = now();
        this.emit('change');
      },
      project: (name) => {
        if (ended || name === op.project) return;
        if (name) op.project = name;
        else delete op.project;
        this.emit('change');
      },
      end: (outcome = 'ok', note) => {
        if (ended) return;
        ended = true;
        this.live.delete(op.id);
        this.done.unshift({ ...op, endedAt: now(), outcome, ...(note ? { note: oneLine(note, 200) } : {}) });
        if (this.done.length > RECENT_CAP) this.done.length = RECENT_CAP;
        this.emit('change');
      },
    };
  }

  /**
   * Run `fn` as an operation: it ends when `fn` settles, as failed if it throws (cancelled if it was
   * aborted). Operations started inside `fn`, however deep, are nested under this one.
   */
  async run<T>(spec: OpSpec, fn: (op: OpHandle) => Promise<T>): Promise<T> {
    const op = this.start(spec);
    try {
      const v = await this.ctx.run(op.id, () => fn(op));
      op.end('ok');
      return v;
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      op.end((e as { kind?: string })?.kind === 'aborted' || (e as Error)?.name === 'AbortError' ? 'cancelled' : 'failed', msg);
      throw e;
    }
  }

  /** Run `fn` outside any operation, so work it starts is top-level (the scheduler loop). */
  detached<T>(fn: () => T): T {
    return this.ctx.exit(fn);
  }

  /** Run `fn` with `op` as the current operation, so work it starts is nested under it. */
  within<T>(op: OpHandle, fn: () => T): T {
    return this.ctx.run(op.id, fn);
  }

  /** What is running now, oldest first; children come right after their parent. */
  list(): LiveOp[] {
    const all = [...this.live.values()].sort((a, b) => a.startedAt - b.startedAt);
    const kids = new Map<string, Op[]>();
    const tops: Op[] = [];
    for (const o of all) {
      if (o.parent && this.live.has(o.parent)) kids.set(o.parent, [...(kids.get(o.parent) ?? []), o]);
      else tops.push(o);
    }
    const out: LiveOp[] = [];
    const walk = (o: Op, depth: number) => {
      out.push({ ...o, depth });
      for (const k of kids.get(o.id) ?? []) walk(k, depth + 1);
    };
    for (const o of tops) walk(o, 0);
    return out;
  }

  /** The last RECENT_CAP operations that finished, newest first. */
  recent(): DoneOp[] {
    return [...this.done];
  }

  get size() {
    return this.live.size;
  }
}
