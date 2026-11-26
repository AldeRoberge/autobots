import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { attempt, type AttemptResult } from './attempt.ts';
import { Council } from './brain.ts';
import { ciStatus, failedLog } from './ci.ts';
import { CodeIndex } from './codeindex.ts';
import type { Config } from './config.ts';
import { discoverRepos, readTaskFiles } from './discover.ts';
import { buildEngines, type Engine } from './engines.ts';
import { gitRaw } from './git.ts';
import { enterPhase, finishSteps, planSteps } from './progress.ts';
import { Registry } from './providers/registry.ts';
import type { Log, Store } from './store.ts';
import type { Repo, Source, Task } from './types.ts';
import { hash, newId, now, oneLine } from './util.ts';
import { unlinkModules } from './verify.ts';

export interface NewTask {
  repo: string;
  prompt: string;
  priority?: 1 | 2 | 3;
  engine?: string;
  source?: Source;
  sourceRef?: string;
  key?: string;
  status?: 'inbox' | 'queued';
}

const MIN = 60_000;
/** Phase shown on a queued task whose repo is no longer found under the roots. */
export const REPO_DELETED = 'This project has been deleted from disk';

export class Runner {
  repos: Repo[] = [];
  readonly engines: Map<string, Engine>;
  readonly running = new Map<string, { ac: AbortController; done: Promise<void> }>();
  /** Heartbeat for the UI: proves the loop is alive even when nothing is happening. */
  lastTickAt = 0;
  lastScanAt = 0;
  private refreshing?: Promise<void>;
  lastCiAt = 0;
  startedAt = now();
  ciGh: 'ok' | 'missing' | 'unknown' = 'unknown';
  readonly council = new Council(this);
  private busy = false;
  private timer?: NodeJS.Timeout;
  private locks = new Map<string, Promise<unknown>>();
  private stopping = false;
  /** Local code search index over every repo; opened by start(), null until then. */
  index: CodeIndex | null = null;
  private indexTimer?: NodeJS.Timeout;
  private indexAc = new AbortController();

  readonly cfg: Config;
  readonly store: Store;
  readonly log: Log;
  readonly registry: Registry;
  constructor(cfg: Config, store: Store, log: Log, registry: Registry) {
    this.cfg = cfg;
    this.store = store;
    this.log = log;
    this.registry = registry;
    this.engines = buildEngines(cfg, registry, () => this.index, () => this.repos);
  }

  // ───────────── lifecycle ─────────────

  async boot() {
    mkdirSync(join(this.cfg.home, 'runs'), { recursive: true });
    // A crash or restart mid-attempt must not lose or double-count work.
    this.store.mutate((s) => {
      for (const t of s.tasks) {
        if (t.status !== 'running') continue;
        const a = t.attempts.at(-1);
        if (a && !a.endedAt) t.attempts.pop();
        t.status = 'queued';
        t.phase = 'restarted';
      }
    });
    await this.registry.load();
    await this.refresh();
    // Remove worktrees left by a crash. Safe: they only ever hold throwaway branches.
    const wt = join(this.cfg.home, 'wt');
    try {
      for (const d of readdirSync(wt)) {
        unlinkModules(join(wt, d));
        rmSync(join(wt, d), { recursive: true, force: true });
      }
    } catch {
      /* none */
    }
    for (const r of this.repos) await gitRaw(r.path, ['worktree', 'prune']);
  }

  start() {
    void this.boot().catch((e) => this.log.add('err', `boot failed: ${oneLine(String((e as Error)?.message ?? e), 160)}`)).then(() => {
      this.log.add('info', `runner started on ${this.cfg.name}: ${this.repos.length} repos`);
      void this.registry.probe();
      this.startIndex();
      setInterval(() => void this.registry.probe(), 5 * MIN).unref();
      this.timer = setInterval(() => void this.tick(), this.cfg.pollMs);
      void this.tick();
    });
  }

  async stop() {
    this.stopping = true;
    clearInterval(this.timer);
    clearInterval(this.indexTimer);
    this.indexAc.abort();
    for (const r of this.running.values()) r.ac.abort('shutdown');
    await Promise.all([...this.running.values()].map((r) => r.done));
    this.store.flush();
    this.index?.close();
    this.index = null;
  }

  /** Open the code index and keep it fresh: once now, then every 10 minutes. Only changed files are re-read. */
  startIndex() {
    if (!this.cfg.codeIndex || this.index) return;
    try {
      this.index = new CodeIndex(join(this.cfg.home, 'index.db'));
    } catch (e) {
      this.log.add('err', `code index unavailable: ${oneLine(String((e as Error)?.message ?? e), 160)}`);
      return;
    }
    const pass = async () => {
      const idx = this.index;
      if (!idx || this.stopping) return;
      try {
        await idx.indexAll(this.repos.map((r) => ({ name: r.name, path: r.path })), this.indexAc.signal);
      } catch {
        /* retried on the next pass */
      }
    };
    void pass().then(() => {
      if (this.index) this.log.add('info', `code index ready: ${this.index.stats().files} files in ${this.index.stats().repos} repos`);
    });
    this.indexTimer = setInterval(() => void pass(), 10 * MIN);
    this.indexTimer.unref();
  }

  /** Run until nothing is queued or running. For tests and `autobots run`. */
  async drain(limit = 200) {
    for (let i = 0; i < limit; i++) {
      await this.tick();
      await Promise.all([...this.running.values()].map((r) => r.done));
      const open = this.store.state.tasks.some((t) => t.status === 'queued' && (t.retryAt ?? 0) <= now());
      if (!open && !this.running.size) return;
    }
  }

  // ───────────── intake ─────────────

  async refresh() {
    this.repos = await discoverRepos(this.cfg);
    this.lastScanAt = now();
    // Read every repo's task files at once: one slow repo must not hold up the rest.
    const perRepo = await Promise.all(this.repos.map(async (repo) => ({ repo, tasks: await readTaskFiles(repo) })));
    for (const { repo, tasks } of perRepo) {
      for (const ft of tasks) {
        this.add({ repo: repo.name, prompt: ft.prompt, priority: ft.priority, source: 'file', key: `file:${repo.name}:${hash(ft.title)}`, status: this.cfg.autoqueue ? 'queued' : 'inbox' });
      }
    }
  }

  /** Add a task unless one with the same key ever existed. */
  add(n: NewTask): Task | null {
    const repo = this.repos.find((r) => r.name === n.repo);
    if (!repo) throw new Error(`unknown repo "${n.repo}"`);
    const prompt = n.prompt.trim();
    if (!prompt) throw new Error('the task needs a description');
    const key = n.key ?? `manual:${newId()}`;
    if (this.store.state.seen[key] || this.store.state.tasks.some((t) => t.key === key)) return null;
    const t: Task = {
      id: newId(),
      key,
      repo: repo.name,
      title: oneLine(prompt.split('\n')[0]!, 90),
      prompt,
      priority: n.priority ?? 2,
      ...(n.engine ? { engine: n.engine } : {}),
      source: n.source ?? 'manual',
      ...(n.sourceRef ? { sourceRef: n.sourceRef } : {}),
      status: n.status ?? 'queued',
      attempts: [],
      created: now(),
      updated: now(),
      blockedCount: 0,
    };
    this.store.mutate((s) => {
      s.tasks.push(t);
      s.seen[key] = now();
    });
    this.log.add('info', `new ${t.source} task in ${t.repo}: ${t.title}`, t.id);
    return t;
  }

  approve(t: Task) {
    this.set(t, (x) => void (x.status === 'inbox' && (x.status = 'queued')));
  }
  cancel(t: Task) {
    const r = this.running.get(t.id);
    if (r) r.ac.abort('cancel');
    else if (['inbox', 'queued', 'blocked'].includes(t.status)) this.set(t, (x) => void (x.status = 'cancelled'));
  }
  /** Only blocked or cancelled tasks can be retried. */
  retryable(t: Task) {
    return t.status === 'blocked' || t.status === 'cancelled';
  }
  /** Change a task's priority while it has not started yet (inbox, queued or blocked). */
  setPriority(t: Task, priority: 1 | 2 | 3) {
    if (!['inbox', 'queued', 'blocked'].includes(t.status)) return false;
    this.set(t, (x) => void (x.priority = priority));
    return true;
  }
  retry(t: Task) {
    if (!this.retryable(t)) return;
    this.set(t, (x) => {
      x.status = 'queued';
      x.epoch = x.attempts.length;
      x.blockedCount = 0;
      delete x.retryAt;
      delete x.note;
    });
    void this.tick();
  }
  /** Retry a blocked/cancelled task with a rewritten request and/or a different engine. */
  retryWith(t: Task, o: { prompt?: string; engine?: string }) {
    if (t.status !== 'blocked' && t.status !== 'cancelled') return;
    const prompt = o.prompt?.trim();
    if (o.engine && !this.engines.has(o.engine)) throw new Error(`unknown engine "${o.engine}"`);
    this.set(t, (x) => {
      if (prompt) {
        x.prompt = prompt;
        x.title = oneLine(prompt.split('\n')[0]!, 90);
      }
      if (o.engine) x.engine = o.engine;
    });
    this.retry(t);
  }
  private set(t: Task, f: (t: Task) => void) {
    this.store.mutate(() => {
      f(t);
      t.updated = now();
    });
  }

  private async scanCi() {
    this.lastCiAt = now();
    for (const repo of this.repos.filter((r) => r.ci && r.github)) {
      const wfs = await ciStatus(repo);
      if (!wfs) {
        this.ciGh = 'missing';
        continue;
      }
      this.ciGh = 'ok';
      for (const w of wfs) {
        const ref = `ci:${repo.name}:${w.workflow}`;
        const mine = this.store.state.tasks.filter((t) => t.sourceRef === ref);
        if (w.conclusion === 'success') {
          for (const t of mine) if (t.status === 'queued' || t.status === 'inbox') this.set(t, (x) => ((x.status = 'cancelled'), (x.note = 'CI is green again')));
          continue;
        }
        if (w.conclusion !== 'failure') continue;
        const openOrRecent = mine.some((t) => ['inbox', 'queued', 'running', 'blocked'].includes(t.status) || now() - t.created < 30 * MIN);
        if (openOrRecent || mine.some((t) => t.key === `${ref}:${w.runId}`)) continue;
        const logText = await failedLog(repo, w.runId);
        this.add({
          repo: repo.name,
          priority: 1,
          source: 'ci',
          sourceRef: ref,
          key: `${ref}:${w.runId}`,
          prompt: `CI workflow "${w.workflow}" is failing on ${repo.defaultBranch}. Fix the cause.\nRun: ${w.url}\n\nFailed log (tail):\n${logText}`,
        });
      }
    }
  }

  // ───────────── scheduling ─────────────

  private engineOrder(task: Task, repo: Repo): string[] {
    const base = repo.engines ?? [...new Set([...this.cfg.engines.order, ...Object.keys(this.cfg.engines.custom)])];
    return task.engine ? [task.engine, ...base.filter((e) => e !== task.engine)] : base;
  }

  /** What each engine can do right now, for the UI. */
  engineStatus() {
    const hold = this.store.state.engineHold;
    return [...this.engines.values()].map((e) => {
      const why = e.unavailable();
      const h = hold[e.name];
      const held = h && h.until > now() ? h : undefined;
      return { name: e.name, ready: !why && !held, reason: why ?? (held ? `paused: ${held.reason}` : null), holdUntil: held?.until ?? null, fails: this.store.state.engineFails[e.name] ?? 0 };
    });
  }

  private pick(task: Task, repo: Repo): { engine: Engine } | { wait: string } {
    const hold = this.store.state.engineHold;
    const why: string[] = [];
    for (const name of this.engineOrder(task, repo)) {
      const e = this.engines.get(name);
      if (!e) continue;
      const u = e.unavailable();
      if (u) {
        why.push(`${name}: ${u}`);
        continue;
      }
      const h = hold[name];
      if (h && h.until > now()) {
        why.push(`${name}: ${h.reason}`);
        continue;
      }
      return { engine: e };
    }
    return { wait: why.length ? `waiting for an engine (${why.join('; ')})` : 'no engine configured' };
  }

  async tick() {
    if (this.busy || this.stopping) return;
    this.busy = true;
    try {
      this.lastTickAt = now();
      // Rescan in the background: a slow scan of many repos must not stall scheduling of queued tasks.
      if (now() - this.lastScanAt > MIN && !this.refreshing) {
        this.refreshing = this.refresh()
          .catch((e) => this.log.add('warn', `repo scan failed: ${oneLine(String((e as Error)?.message ?? e), 120)}`))
          .finally(() => (this.refreshing = undefined));
      }
      if (this.cfg.ci && now() - this.lastCiAt > 5 * MIN) void this.scanCi().catch((e) => this.log.add('warn', `CI scan failed: ${oneLine(String(e.message))}`));
      for (const t of this.store.state.tasks) {
        if (t.status === 'blocked' && t.retryAt && t.retryAt <= now()) {
          this.set(t, (x) => ((x.status = 'queued'), delete x.retryAt));
          this.log.add('info', 'retrying a blocked task automatically', t.id);
        }
      }
      if (this.store.state.paused) return;
      this.council.maybe();
      const queued = this.store.state.tasks
        .filter((t) => t.status === 'queued')
        .sort((a, b) => a.priority - b.priority || a.created - b.created);
      for (const t of queued) {
        if (this.running.size >= this.cfg.concurrency) break;
        const repo = this.repos.find((r) => r.name === t.repo);
        if (!repo) {
          if (t.phase !== REPO_DELETED) this.set(t, (x) => (x.phase = REPO_DELETED));
          continue;
        }
        const inRepo = [...this.running.keys()].filter((id) => this.store.state.tasks.find((x) => x.id === id)?.repo === repo.name).length;
        if (inRepo >= this.cfg.perRepo) continue;
        const p = this.pick(t, repo);
        if ('wait' in p) {
          if (t.phase !== p.wait) this.set(t, (x) => (x.phase = p.wait));
          continue;
        }
        this.launch(t, repo, p.engine);
      }
    } catch (e) {
      this.log.add('err', `scheduler error (continuing): ${oneLine(String((e as Error)?.message ?? e), 160)}`);
    } finally {
      this.busy = false;
    }
  }

  private lock(repo: string) {
    return <T,>(fn: () => Promise<T>): Promise<T> => {
      const prev = this.locks.get(repo) ?? Promise.resolve();
      const next = prev.then(fn, fn);
      this.locks.set(repo, next.catch(() => {}));
      return next;
    };
  }

  private launch(task: Task, repo: Repo, engine: Engine) {
    const ac = new AbortController();
    const n = task.attempts.length + 1;
    const logFile = join(this.cfg.home, 'runs', `${task.id}-${n}.log`);
    this.set(task, (x) => {
      x.status = 'running';
      x.phase = 'starting';
      x.attempts.push({ n, engine: engine.name, startedAt: now(), steps: planSteps(engine.name) });
    });
    this.log.add('info', `attempt ${n} on ${repo.name} with ${engine.name}: ${task.title}`, task.id);
    const done = attempt({
      cfg: this.cfg,
      repo,
      task,
      engine,
      prompt: this.promptFor(task, repo),
      logFile,
      signal: ac.signal,
      phase: (p) => this.set(task, (x) => {
        x.phase = p;
        const a = x.attempts.at(-1);
        if (a && !a.endedAt) enterPhase(a, p, now());
      }),
      n,
      evidence: (f) => this.set(task, (x) => void (x.evidence = [...(x.evidence ?? []), f])),
      lock: this.lock(repo.name),
    })
      .catch((e): AttemptResult => ({ outcome: 'engine-error', reason: 'runner error', detail: String(e?.message ?? e) }))
      .then((r) => this.finish(task, engine, r))
      .finally(() => {
        this.running.delete(task.id);
        if (!this.stopping) void this.tick();
      });
    this.running.set(task.id, { ac, done });
  }

  private promptFor(task: Task, repo: Repo): string {
    const prev = task.attempts.slice(task.epoch ?? 0).filter((a) => a.outcome && a.outcome !== 'interrupted').at(-1);
    return [
      `You are working autonomously in a fresh git worktree of the repo "${repo.name}" (branch cut from ${repo.defaultBranch}).`,
      'Make the change below. Keep it minimal and correct. Run the repo\'s checks if you can. Do not edit TASKS.md/TODO.md.',
      'Just leave your edits and new files in the working tree. Autobots itself stages, commits, verifies and delivers them afterwards, so never run git add/commit/push and never report staging or committing as a step left for the user.',
      '',
      `TASK: ${task.prompt}`,
      ...(prev ? ['', `A previous attempt failed: ${prev.reason}.`, prev.detail ? `Details:\n${prev.detail}` : '', 'Fix that this time.'] : []),
    ].join('\n');
  }

  private finish(task: Task, engine: Engine, r: AttemptResult) {
    const st = this.store.state;
    this.set(task, (t) => {
      const a = t.attempts.at(-1)!;
      delete t.phase;
      const counted = () => t.attempts.length - (t.epoch ?? 0);
      if (r.limitUntil && (t.limitHits = (t.limitHits ?? 0) + 1) > 6) {
        delete r.limitUntil; // a task that keeps hitting "limits" is the problem, not the engine
      }
      if (r.outcome === 'interrupted' || r.limitUntil) {
        t.attempts.pop(); // does not count against the task
        t.status = 'queued';
        if (r.limitUntil) st.engineHold[engine.name] = { until: r.limitUntil, reason: r.reason ?? 'limit' };
        return;
      }
      Object.assign(a, { endedAt: now(), outcome: r.outcome }, pick(r));
      finishSteps(a, r.outcome, now());
      if (r.outcome === 'delivered') {
        t.status = 'delivered';
        t.note = r.reason ?? '';
        st.engineFails[engine.name] = 0;
        return;
      }
      if (r.outcome === 'cancelled') {
        t.status = 'cancelled';
        return;
      }
      if (r.outcome === 'engine-error' && !r.infra) {
        const f = (st.engineFails[engine.name] = (st.engineFails[engine.name] ?? 0) + 1);
        if (f >= 3) st.engineHold[engine.name] = { until: now() + 15 * MIN, reason: `failed ${f} times in a row` };
      }
      if (counted() < this.cfg.maxAttempts) {
        t.status = 'queued';
      } else {
        t.status = 'blocked';
        t.note = r.reason ?? 'failed';
        if (this.cfg.retryBlockedMin > 0 && t.blockedCount < 3) t.retryAt = now() + this.cfg.retryBlockedMin * MIN * 2 ** t.blockedCount;
        t.blockedCount++;
      }
    });
    const lvl = r.outcome === 'delivered' ? 'ok' : r.outcome === 'cancelled' || r.outcome === 'interrupted' ? 'info' : 'warn';
    this.log.add(lvl, `${r.outcome}: ${r.reason ?? ''} (${task.title})`, task.id);
  }
}

const pick = (r: AttemptResult) => {
  const { outcome: _o, limitUntil: _l, infra: _i, ...rest } = r;
  return rest;
};
