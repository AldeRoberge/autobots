import { appendFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ENGINE_ACCOUNTS, engineQuota, type Accounts, type Quota } from './accounts.ts';
import { attempt, type AttemptResult } from './attempt.ts';
import { Council } from './brain.ts';
import { ciStatus, failedLog } from './ci.ts';
import { CodeIndex } from './codeindex.ts';
import type { Config } from './config.ts';
import { discoverRepos, readTaskFiles } from './discover.ts';
import { buildEngines, type Engine } from './engines.ts';
import { installable } from './installer.ts';
import { gitRaw } from './git.ts';
import { fixPrompt, runDeploy } from './deploy.ts';
import { mergeDelivered, pendingDelivery } from './merge.ts';
import { Machine } from './machine.ts';
import { checkOutsideFix, describeFix, findOutsideFixes, fixFromCommit, markerLine } from './outside.ts';
import { findCodeNotes, proposeFromNotes, triage, type Decision } from './orchestrator.ts';
import { enterPhase, finishSteps, planSteps } from './progress.ts';
import { FactsCollector } from './projects.ts';
import { Registry } from './providers/registry.ts';
import type { Log, Store } from './store.ts';
import type { Attempt, Deliver, Deploy, DeployConfig, Idea, OutsideFix, ProjectSwitch, Repo, Source, Task } from './types.ts';
import { PROJECT_SWITCHES, hash, newId, now, oneLine, projectOn, repoRank, sortByOrder } from './util.ts';
import { unlinkModules } from './verify.ts';
import { budgetFor, buildSpendReport, nextMonthUtc, readLimits } from './spend.ts';

/** Shown on a queued task while its project has "Run tasks" off. */
export const PROJECT_PAUSED = 'waiting: this project is paused';
const SWITCH_LOG: Record<ProjectSwitch, string> = { ideas: 'idea generation', goals: 'goal planning', files: 'task files', ci: 'CI fixes', run: 'running tasks', merge: 'merging to main when checks pass' };

export interface NewTask {
  repo: string;
  prompt: string;
  priority?: 1 | 2 | 3;
  engine?: string;
  source?: Source;
  sourceRef?: string;
  key?: string;
  status?: 'inbox' | 'queued';
  parent?: string;
  fixDepth?: number;
}

const MIN = 60_000;
/** The engine name on attempts that record a fix made outside autobots (a copied prompt pasted into another AI). */
export const OUTSIDE = 'outside';
/** Note on a task cancelled because its repo is no longer found under the roots. */
export const REPO_DELETED = 'Cancelled: this project is no longer on disk';
/** Note on a task cancelled because its repo is set to `ignore` in the config. */
export const REPO_IGNORED = 'Cancelled: this project is ignored in the config';
/** Note on a task cancelled because you vetoed the idea it came from. */
export const IDEA_VETOED = 'Cancelled: you vetoed the idea it came from';

export class Runner {
  repos: Repo[] = [];
  readonly engines: Map<string, Engine>;
  readonly running = new Map<string, { ac: AbortController; done: Promise<void> }>();
  /** One deploy at a time per repo, keyed by repo name. */
  readonly deploying = new Map<string, { ac: AbortController; done: Promise<void>; task: string }>();
  /** Tasks being merged by hand right now. */
  readonly merging = new Set<string>();
  /** Tasks whose outside fix is being checked right now: they are not started meanwhile. */
  readonly checkingOutside = new Set<string>();
  /** Outside-fix scans run one at a time, in order. */
  private outsideChain: Promise<unknown> = Promise.resolve();
  private readonly outsideAc = new AbortController();
  /** The first scan waits one interval after start, so a restart does not fetch every repo at once. */
  lastOutsideAt = now();
  /** Running tasks stopped by a veto that was undone before they finished stopping: queued again once they stop. */
  private readonly requeueOnStop = new Set<string>();
  /** How often deploys poll gh and health URLs (tests shorten it). */
  deployPollMs = 15_000;
  /** Heartbeat for the UI: proves the loop is alive even when nothing is happening. */
  lastTickAt = 0;
  lastScanAt = 0;
  private refreshing?: Promise<void>;
  lastCiAt = 0;
  lastOrchestrateAt = 0;
  /** The orchestrator pass in progress, awaited by stop() so no git process outlives the runner. */
  private orchestrating?: Promise<void>;
  startedAt = now();
  ciGh: 'ok' | 'missing' | 'unknown' = 'unknown';
  readonly council = new Council(this);
  /** What the Projects table shows per project: CI and its latest error, last deployment, open PRs, version. */
  readonly facts = new FactsCollector();
  private busy = false;
  private timer?: NodeJS.Timeout;
  private locks = new Map<string, Promise<unknown>>();
  private stopping = false;
  /** Usage of the accounts behind the CLI engines; set by the CLI before start(). Without it every engine has quota. */
  accounts: Accounts | null = null;
  /** CPU, memory, disk, GPUs and self-hosted runners of this computer, for the Computers tab and peers. */
  readonly machine: Machine;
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
    this.machine = new Machine(cfg.home);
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
      // A deploy cut short by a restart is picked up again; a known workflow run is watched, not started twice.
      for (const t of s.tasks) if (t.deploy?.state === 'running') (t.deploy.state = 'pending'), (t.deploy.phase = 'restarted');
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
      this.accounts?.start();
      this.timer = setInterval(() => void this.tick(), this.cfg.pollMs);
      void this.tick();
    });
  }

  async stop() {
    this.stopping = true;
    clearInterval(this.timer);
    this.accounts?.stop();
    clearInterval(this.indexTimer);
    this.indexAc.abort();
    for (const r of this.running.values()) r.ac.abort('shutdown');
    for (const d of this.deploying.values()) d.ac.abort('shutdown');
    this.outsideAc.abort('shutdown');
    await Promise.all([...this.running.values(), ...this.deploying.values()].map((r) => r.done));
    await this.orchestrating;
    await this.outsideChain;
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
      await Promise.all([...this.running.values(), ...this.deploying.values()].map((r) => r.done));
      const open = this.store.state.tasks.some((t) => (t.status === 'queued' && (t.retryAt ?? 0) <= now()) || t.deploy?.state === 'pending');
      if (!open && !this.running.size && !this.deploying.size) return;
    }
  }

  // ───────────── intake ─────────────

  async refresh() {
    this.repos = sortByOrder(await discoverRepos(this.cfg), this.store.state.repoOrder);
    this.lastScanAt = now();
    // Read every repo's task files at once: one slow repo must not hold up the rest.
    // Projects with task files turned off are not even read: their unchecked items stay unseen until it is back on.
    const perRepo = await Promise.all(this.repos.filter((repo) => this.projectOn(repo.name, 'files')).map(async (repo) => ({ repo, tasks: await readTaskFiles(repo) })));
    for (const { repo, tasks } of perRepo) {
      for (const ft of tasks) {
        this.add({ repo: repo.name, prompt: ft.prompt, priority: ft.priority, source: 'file', key: `file:${repo.name}:${hash(ft.title)}`, status: this.cfg.autoqueue ? 'queued' : 'inbox' });
      }
    }
    this.closeOrphans();
  }

  /**
   * Set the manual priority order of the projects, top first. An empty list goes back to A to Z.
   * Names not on disk are dropped, except projects already in the order that are missing right now
   * (an unplugged drive): they keep a place after the given ones, so they come back where they were.
   */
  setRepoOrder(names: readonly string[]): string[] {
    const onDisk = new Set(this.repos.map((r) => r.name));
    const given = [...new Set(names)].filter((n) => onDisk.has(n));
    const away = given.length ? (this.store.state.repoOrder ?? []).filter((n) => !onDisk.has(n) && !given.includes(n)) : [];
    const order = [...given, ...away];
    this.store.mutate((s) => {
      if (order.length) s.repoOrder = order;
      else delete s.repoOrder;
    });
    // Start from the scan order (A to Z), so a reset really goes back to it.
    this.repos = sortByOrder([...this.repos].sort((a, b) => a.name.localeCompare(b.name)), this.store.state.repoOrder);
    this.log.add('info', order.length ? `project order set: ${given.slice(0, 5).join(', ')}${given.length > 5 ? ', …' : ''}` : 'project order reset to A to Z');
    return this.store.state.repoOrder ?? [];
  }

  /** Whether project `name` has switch `key` on (see ProjectSwitch). */
  projectOn(name: string, key: ProjectSwitch): boolean {
    return projectOn(this.store.state, name, key, this.switchDefault(name, key));
  }

  /**
   * What a switch is before anyone flips it. Every switch starts on, except "merge", which follows the config
   * file's delivery mode for the project: `deliver: "merge"` (the default) starts it on, `pr` or `branch` off.
   */
  switchDefault(name: string, key: ProjectSwitch): boolean {
    if (key !== 'merge') return true;
    return (this.repos.find((r) => r.name === name)?.deliver ?? this.cfg.deliver) === 'merge';
  }

  /**
   * How a finished task in this project is delivered. "Merge to main" on merges it once the checks pass;
   * off keeps the config file's mode, or a branch when that mode is merge.
   */
  deliverFor(repo: Repo): Deliver {
    if (this.projectOn(repo.name, 'merge')) return 'merge';
    return repo.deliver === 'merge' ? 'branch' : repo.deliver;
  }

  /**
   * Turn one per-project switch on or off. Only a value that differs from the switch's default is stored,
   * so a project left as it was leaves no trace in state.json. Returns the project's switches after the change.
   */
  setProjectSwitch(name: string, key: ProjectSwitch, on: boolean): Record<ProjectSwitch, boolean> {
    if (!this.repos.some((r) => r.name === name)) throw new Error(`unknown project "${name}"`);
    if (!PROJECT_SWITCHES.includes(key)) throw new Error(`unknown switch "${key}"`);
    const was = this.projectOn(name, key);
    this.store.mutate((s) => {
      const all = (s.projects ??= {});
      const mine = (all[name] ??= {});
      if (on === this.switchDefault(name, key)) delete mine[key];
      else mine[key] = on;
      if (!Object.keys(mine).length) delete all[name];
      if (!Object.keys(all).length) delete s.projects;
    });
    if (was !== on) this.log.add('info', `${name}: ${SWITCH_LOG[key]} ${on ? 'on' : 'off'}`);
    if (key === 'run' && on) {
      for (const t of this.store.state.tasks) if (t.repo === name && t.phase === PROJECT_PAUSED) this.set(t, (x) => void delete x.phase);
      void this.tick();
    }
    return this.projectSwitches(name);
  }

  /** All of a project's switches, on or off. */
  projectSwitches(name: string): Record<ProjectSwitch, boolean> {
    return Object.fromEntries(PROJECT_SWITCHES.map((k) => [k, this.projectOn(name, k)])) as Record<ProjectSwitch, boolean>;
  }

  /**
   * Cancel open tasks whose repo is gone (deleted, moved) or ignored, so they stop waiting and retrying.
   * Skipped when the scan found nothing at all: an unplugged drive must not cancel every task.
   */
  closeOrphans() {
    if (!this.repos.length) return;
    const names = new Set(this.repos.map((r) => r.name));
    const orphans = this.store.state.tasks.filter((t) => ['inbox', 'queued', 'blocked'].includes(t.status) && !names.has(t.repo));
    if (!orphans.length) return;
    for (const t of orphans) {
      const ignored = this.cfg.repos[t.repo]?.ignore === true;
      this.set(t, (x) => {
        x.status = 'cancelled';
        x.note = ignored ? REPO_IGNORED : REPO_DELETED;
        delete x.phase;
        delete x.retryAt;
      });
      this.log.add('warn', `cancelled "${t.title}": ${t.repo} is ${ignored ? 'ignored in the config' : 'no longer on disk'}`, t.id);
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
      ...(n.parent ? { parent: n.parent } : {}),
      ...(n.fixDepth ? { fixDepth: n.fixDepth } : {}),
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

  /**
   * One orchestrator pass (every 30 minutes, see orchestrator.ts): cancel waiting tasks that autobots found by itself and
   * that are vague, bloated, stale, duplicated or part of a flood; note the same on tasks you added; then suggest up to
   * three tasks per project from TODO/FIXME notes on its default branch, into the inbox. Projects with Task files off are skipped.
   */
  async orchestrate(): Promise<{ decisions: Decision[]; suggested: number }> {
    this.lastOrchestrateAt = now();
    const decisions = triage(this.store.state.tasks, { now: now() });
    for (const d of decisions) {
      const t = this.store.state.tasks.find((x) => x.id === d.id);
      if (!t) continue;
      if (d.action === 'cancel') {
        this.set(t, (x) => ((x.status = 'cancelled'), (x.note = `Cancelled by the orchestrator (${d.rule}): ${d.reason} Retry runs it anyway.`)));
        this.log.add('warn', `orchestrator cancelled a ${t.source} task (${d.rule}): ${d.reason}`, t.id);
      } else if (!t.note) {
        this.set(t, (x) => void (x.note = `Orchestrator (${d.rule}): ${d.reason}`));
        this.log.add('info', `orchestrator flagged a task (${d.rule}): ${d.reason}`, t.id);
      }
    }
    let suggested = 0;
    const PER_REPO = 3;
    for (const repo of this.repos) {
      if (this.stopping || !this.projectOn(repo.name, 'files')) continue;
      const waiting = this.store.state.tasks.filter((t) => t.repo === repo.name && t.source === 'todo' && ['inbox', 'queued', 'running'].includes(t.status)).length;
      if (waiting >= PER_REPO) continue;
      const ref = repo.hasOrigin ? `origin/${repo.defaultBranch}` : repo.defaultBranch;
      for (const p of proposeFromNotes(await findCodeNotes(repo.path, ref), PER_REPO - waiting)) {
        const t = this.add({ repo: repo.name, prompt: p.prompt, priority: p.priority, source: 'todo', key: `todo:${repo.name}:${hash(p.file)}`, status: 'inbox' });
        if (t) suggested++;
      }
    }
    if (decisions.length || suggested) this.log.add('info', `orchestrator: ${decisions.filter((d) => d.action === 'cancel').length} cancelled, ${decisions.filter((d) => d.action === 'flag').length} flagged, ${suggested} suggested from TODO/FIXME notes`);
    return { decisions, suggested };
  }

  approve(t: Task) {
    this.set(t, (x) => void (x.status === 'inbox' && (x.status = 'queued')));
  }
  cancel(t: Task) {
    const r = this.running.get(t.id);
    if (r) r.ac.abort('cancel');
    else if (['inbox', 'queued', 'blocked'].includes(t.status)) this.set(t, (x) => void (x.status = 'cancelled'));
  }
  /** Only blocked or cancelled tasks of a repo that still exists, and not made from an idea you vetoed, can be retried. */
  retryable(t: Task) {
    return (t.status === 'blocked' || t.status === 'cancelled') && this.repos.some((r) => r.name === t.repo) && !this.ideaOf(t)?.vetoed;
  }

  /** The scout idea a task was made from, if any. */
  ideaOf(t: Task): Idea | undefined {
    return t.ideaId ? this.store.state.ideas.find((i) => i.id === t.ideaId) : undefined;
  }

  /**
   * Veto a scout idea by hand. It never becomes a task, and scouts never propose it again (see brain.ts).
   * If a task was already made from it and has not finished, that task is cancelled (stopped if running);
   * a delivered one stays, since its change is already made. Returns what happened to the task.
   */
  vetoIdea(idea: Idea): 'cancelled' | 'kept' | 'none' {
    if (idea.vetoed) return 'none';
    const t = idea.taskId ? this.store.state.tasks.find((x) => x.id === idea.taskId) : undefined;
    const open = t && ['inbox', 'queued', 'blocked', 'running'].includes(t.status) ? t : undefined;
    this.store.mutate(() => void (idea.vetoed = { at: now(), ...(open ? { task: open.status } : {}) }));
    if (open) {
      this.requeueOnStop.delete(open.id);
      this.cancel(open);
      this.set(open, (x) => void (x.note = IDEA_VETOED));
    }
    this.log.add('info', `you vetoed the idea "${idea.title}" for ${idea.repo}${open ? '; its task was cancelled' : ''}`, open?.id);
    return open ? 'cancelled' : t ? 'kept' : 'none';
  }

  /** Undo a veto. A task the veto cancelled goes back to where it was (a task that was running is queued again). */
  restoreIdea(idea: Idea): 'restored' | 'none' {
    const was = idea.vetoed?.task;
    if (!idea.vetoed) return 'none';
    this.store.mutate(() => void delete idea.vetoed);
    this.log.add('info', `you restored the idea "${idea.title}" for ${idea.repo}`);
    const t = idea.taskId ? this.store.state.tasks.find((x) => x.id === idea.taskId) : undefined;
    if (!was || !t || t.note !== IDEA_VETOED) return 'none';
    if (t.status === 'running') {
      // Still stopping: queue it again as soon as it has stopped.
      this.requeueOnStop.add(t.id);
      return 'restored';
    }
    if (t.status !== 'cancelled') return 'none';
    this.set(t, (x) => {
      x.status = was === 'running' ? 'queued' : was;
      if (was === 'running') x.epoch = x.attempts.length; // the stopped attempt was not its fault
      delete x.note;
    });
    void this.tick();
    return 'restored';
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
      delete x.recovery;
      delete x.retryAt;
      delete x.note;
    });
    void this.tick();
  }
  /** Retry a blocked/cancelled task with a rewritten request and/or a different engine. */
  retryWith(t: Task, o: { prompt?: string; engine?: string }) {
    if (!this.retryable(t)) return;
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
    for (const repo of this.repos.filter((r) => r.ci && r.github && this.projectOn(r.name, 'ci'))) {
      const wfs = await ciStatus(repo);
      if (!wfs) {
        this.ciGh = 'missing';
        continue;
      }
      this.ciGh = 'ok';
      for (const w of wfs) {
        // The deploy workflow is watched and fixed by the deploy flow; two fixers for one failure would race.
        if (repo.deploy?.workflow && repo.deploy.workflow.toLowerCase() === w.workflow.toLowerCase()) continue;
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

  /**
   * How much an engine may still spend: its accounts' usage windows and the monthly caps in limits.json.
   * Only engines that cost money are capped (claude, codex, antigravity, and any engine named in a cap); free engines are always "ok".
   */
  quota(engine: string): Quota {
    const accounts = this.accounts?.list() ?? [];
    const limits = readLimits(this.cfg.home);
    const q = engineQuota(engine, accounts);
    if (!ENGINE_ACCOUNTS[engine] && limits.monthlyUsd[engine] == null) return q;
    const b = budgetFor(buildSpendReport(accounts, limits), [engine, ...(ENGINE_ACCOUNTS[engine] ?? [])]);
    const name = b?.key === 'total' ? 'total monthly' : `${b?.key} monthly`;
    if (b?.state === 'over') return { state: 'exhausted', reason: `${name} spend cap of $${b.limitUsd} reached ($${b.spentUsd} spent)`, until: nextMonthUtc(now()) };
    if (q.state === 'ok' && b?.state === 'warn') return { state: 'low', reason: `${b.percent}% of the ${name} spend cap used` };
    return q;
  }

  /** What each engine can do right now, for the UI. */
  engineStatus() {
    const hold = this.store.state.engineHold;
    // An engine no order names never gets a task, however ready it is (antigravity is off until you add it).
    const used = new Set([...this.cfg.engines.order, ...Object.keys(this.cfg.engines.custom), ...this.repos.flatMap((r) => r.engines ?? [])]);
    return [...this.engines.values()].map((e) => {
      const why = e.unavailable();
      const h = hold[e.name];
      const held = h && h.until > now() ? h : undefined;
      const q = this.quota(e.name);
      const out = q.state === 'exhausted' ? q : undefined;
      return {
        name: e.name,
        ready: !why && !held && !out,
        /** The CLI is missing and autobots can install it for the user (no admin rights): the dashboard shows "Install now". */
        installable: !!why && installable(e.command),
        reason: why ?? (held ? `paused: ${held.reason}` : out ? `paused: ${out.reason}` : null),
        holdUntil: held?.until ?? out?.until ?? null,
        fails: this.store.state.engineFails[e.name] ?? 0,
        quota: q,
        inOrder: used.has(e.name),
      };
    });
  }

  /**
   * Why nothing is running while work waits, in words for the dashboard. null when something is running,
   * nothing waits, or the next task is about to start.
   */
  queueStatus(): { text: string; until?: number } | null {
    const st = this.store.state;
    if (st.paused || this.running.size) return null;
    const queued = st.tasks.filter((t) => t.status === 'queued');
    if (!queued.length) {
      const inbox = st.tasks.filter((t) => t.status === 'inbox').length;
      return inbox ? { text: `${inbox} task${inbox === 1 ? '' : 's'} wait${inbox === 1 ? 's' : ''} in the inbox for your approval.` } : null;
    }
    const runnable = queued.filter((t) => this.repos.some((r) => r.name === t.repo));
    if (!runnable.length) return { text: `${queued.length} queued task${queued.length === 1 ? ' is' : 's are'} for projects that are no longer on disk.` };
    const waits = runnable.map((t) => this.pick(t, this.repos.find((r) => r.name === t.repo)!));
    if (waits.some((w) => 'engine' in w)) return null;
    // No queued task can get an engine: say which engines are out and when the first one is back.
    const held = this.engineStatus().filter((e) => !e.ready);
    const until = Math.min(...held.map((e) => e.holdUntil ?? Infinity));
    const why = held.map((e) => `${e.name}: ${e.reason?.replace(/^paused: /, '') ?? 'unavailable'}`).join('; ');
    const text = `${runnable.length} task${runnable.length === 1 ? ' is' : 's are'} waiting for an engine. ${held.length ? `Every engine is paused (${why}).` : 'No engine is configured.'}`;
    return Number.isFinite(until) ? { text, until } : { text };
  }

  private pick(task: Task, repo: Repo): { engine: Engine } | { wait: string } {
    const hold = this.store.state.engineHold;
    const why: string[] = [];
    let low: Engine | undefined;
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
      const q = this.quota(name);
      if (q.state === 'exhausted') {
        why.push(`${name}: ${q.reason}`);
        continue;
      }
      // An engine close to its limit is kept as a fallback: one with room to spare goes first.
      if (q.state === 'low') {
        low ??= e;
        continue;
      }
      return { engine: e };
    }
    if (low) return { engine: low };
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
      // Project facts for the Projects table, every 5 minutes (after the first repo scan found the repos).
      if (this.repos.length && now() - this.facts.lastPassAt > 5 * MIN && !this.facts.busy) void this.facts.refresh(this.repos).catch((e) => this.log.add('warn', `reading project facts failed: ${oneLine(String((e as Error)?.message ?? e))}`));
      if (this.cfg.ci && now() - this.lastCiAt > 5 * MIN) void this.scanCi().catch((e) => this.log.add('warn', `CI scan failed: ${oneLine(String(e.message))}`));
      for (const t of this.store.state.tasks) {
        if (t.status === 'blocked' && t.retryAt && t.retryAt <= now()) {
          this.set(t, (x) => ((x.status = 'queued'), delete x.retryAt));
          this.log.add('info', 'retrying a blocked task automatically', t.id);
        }
      }
      this.deployTick();
      if (this.cfg.outsideFixes && now() - this.lastOutsideAt > 5 * MIN) {
        this.lastOutsideAt = now();
        void this.scanOutside();
      }
      if (this.store.state.paused) return;
      // Not while paused: nothing would run the tasks it keeps or suggests, and it reads every repo.
      if (this.cfg.orchestrator && this.lastScanAt && !this.orchestrating && now() - this.lastOrchestrateAt > 30 * MIN) {
        this.orchestrating = this.orchestrate()
          .catch((e) => void this.log.add('warn', `orchestrator failed: ${oneLine(String((e as Error)?.message ?? e), 120)}`))
          .then(() => void (this.orchestrating = undefined));
      }
      this.council.maybe();
      const queued = this.store.state.tasks
        .filter((t) => t.status === 'queued')
        .sort((a, b) => a.priority - b.priority || repoRank(this.store.state.repoOrder, a.repo) - repoRank(this.store.state.repoOrder, b.repo) || a.created - b.created);
      for (const t of queued) {
        if (this.running.size >= this.cfg.concurrency) break;
        const repo = this.repos.find((r) => r.name === t.repo);
        if (!repo) {
          this.closeOrphans();
          continue;
        }
        if (this.checkingOutside.has(t.id)) continue;
        if (!this.projectOn(repo.name, 'run')) {
          if (t.phase !== PROJECT_PAUSED) this.set(t, (x) => (x.phase = PROJECT_PAUSED));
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
      // The project's "Merge to main" switch picks the delivery. A deploy fix has to reach the default branch
      // to be deployed, so it always merges (still only when the checks pass).
      repo: { ...repo, deliver: task.source === 'deploy' ? 'merge' : this.deliverFor(repo) },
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
      .then((r) => this.finish(task, engine, r, repo))
      .finally(() => {
        this.running.delete(task.id);
        if (!this.stopping) void this.tick();
      });
    this.running.set(task.id, { ac, done });
  }

  // ───────────── merge and deploy ─────────────

  /** Whether a task's branch or pull request can be merged by hand now. */
  mergeable(t: Task) {
    return !!pendingDelivery(t) && !this.merging.has(t.id) && this.repos.some((r) => r.name === t.repo);
  }

  /** Merge a task delivered to a branch or pull request, then deploy it if the repo deploys. Resolves when done. */
  async merge(t: Task): Promise<{ ok: boolean; reason: string }> {
    const repo = this.repos.find((r) => r.name === t.repo);
    if (!repo) return { ok: false, reason: `${t.repo} is no longer on disk` };
    if (!this.mergeable(t)) return { ok: false, reason: 'this task has nothing waiting to be merged' };
    this.merging.add(t.id);
    const ac = new AbortController();
    const logFile = join(this.cfg.home, 'runs', `${t.id}-merge.log`);
    try {
      this.log.add('info', `merging "${t.title}" into ${repo.defaultBranch}`, t.id);
      const r = await this.lock(repo.name)(() =>
        mergeDelivered({
          home: this.cfg.home,
          repo,
          task: t,
          verifyTimeoutMs: this.cfg.verifyTimeoutMs,
          signal: ac.signal,
          phase: (p) => this.set(t, (x) => void (x.phase = p)),
          log: (s) => appendLog(logFile, s),
        }),
      );
      this.set(t, (x) => {
        delete x.phase;
        if (!r.ok) return void (x.note = `Merge failed: ${r.reason}`);
        x.note = r.how;
        x.merged = { commit: r.commit, at: now(), branch: repo.defaultBranch, by: 'you', how: r.how };
        if (repo.deploy) x.deploy = { state: 'pending', commit: r.commit, queuedAt: now() };
      });
      this.log.add(r.ok ? 'ok' : 'warn', r.ok ? `${r.how}: ${t.title}` : `could not merge "${t.title}": ${r.reason}`, t.id);
      void this.tick();
      return r.ok ? { ok: true, reason: r.how } : r;
    } finally {
      this.merging.delete(t.id);
    }
  }

  /** Deploy a task's merged commit again (after a manual fix outside autobots, or a flaky host). */
  redeploy(t: Task) {
    const repo = this.repos.find((r) => r.name === t.repo);
    if (!repo?.deploy) throw new Error(`${t.repo} has no deploy set up`);
    if (!t.merged) throw new Error('this task has not been merged yet');
    if (t.deploy && (t.deploy.state === 'pending' || t.deploy.state === 'running')) throw new Error('this task is already deploying');
    this.set(t, (x) => void (x.deploy = { state: 'pending', commit: x.merged!.commit, queuedAt: now() }));
    void this.tick();
  }

  // ───────────── fixes made outside autobots ─────────────
  // A copied prompt asks whichever AI fixes the task to put `Autobots-Task: <id>` in its commit message and pull
  // request. These find that marker on GitHub and in git, run the repo's checks on the fix, and close the task.

  /** Tasks that a fix made outside autobots could close: open ones, recently cancelled ones, and outside fixes not merged yet. */
  outsideCandidates(): Task[] {
    const recent = now() - 30 * 24 * 60 * MIN;
    return this.store.state.tasks.filter((t) => {
      if (this.running.has(t.id) || this.merging.has(t.id) || this.checkingOutside.has(t.id)) return false;
      if (t.status === 'blocked' || t.status === 'queued' || t.status === 'inbox') return true;
      if (t.status === 'cancelled') return t.updated > recent;
      return t.status === 'delivered' && !t.merged && t.attempts.at(-1)?.engine === OUTSIDE;
    });
  }

  /**
   * Look for outside fixes, one scan at a time: of every candidate task, or of one task (when it was reported done).
   * `commit` is a commit the report named, used when no commit or pull request carries the marker.
   * Resolves with what was found for `only`, or null.
   */
  scanOutside(only?: Task, commit?: string): Promise<OutsideFix | null> {
    const p = this.outsideChain.then(() => this.outsideScan(only, commit)).catch((e) => {
      this.log.add('warn', `looking for outside fixes failed: ${oneLine(String((e as Error)?.message ?? e), 160)}`);
      return null;
    });
    this.outsideChain = p;
    return p;
  }

  private async outsideScan(only?: Task, commit?: string): Promise<OutsideFix | null> {
    const tasks = only ? [only] : this.outsideCandidates();
    const byRepo = new Map<string, Task[]>();
    for (const t of tasks) byRepo.set(t.repo, [...(byRepo.get(t.repo) ?? []), t]);
    let mine: OutsideFix | null = null;
    for (const [name, ts] of byRepo) {
      if (this.stopping) break;
      const repo = this.repos.find((r) => r.name === name);
      if (!repo) continue;
      const since = Math.min(...ts.map((t) => t.created)) - 24 * 60 * MIN;
      const found = await findOutsideFixes(repo, ts.map((t) => t.id), since);
      if (only && commit && !found.has(only.id.toLowerCase())) {
        const f = await fixFromCommit(repo, commit);
        if (f) found.set(only.id.toLowerCase(), f);
      }
      for (const t of ts) {
        const f = found.get(t.id.toLowerCase());
        if (!f || this.stopping) continue;
        if (t === only) mine = f;
        await this.takeOutsideFix(t, repo, f);
      }
    }
    return mine;
  }

  /** Check an outside fix and record it on its task: delivered when the checks pass, otherwise noted on the task. */
  private async takeOutsideFix(t: Task, repo: Repo, f: OutsideFix) {
    const seen = t.outside;
    if (seen && seen.commit === f.commit && seen.kind === f.kind) return; // already checked this one
    if (this.running.has(t.id) || this.merging.has(t.id) || this.checkingOutside.has(t.id)) return;
    const where = describeFix(f, repo.defaultBranch);

    // A pull request or branch that already passed and has now been merged: the merge is all that is new.
    if (t.status === 'delivered' && f.kind === 'merged' && seen?.ok) {
      const how = `fixed outside autobots: ${where}`;
      this.set(t, (x) => {
        x.outside = { ...f, at: now(), ok: true };
        x.note = how;
        x.merged = { commit: f.commit, at: now(), branch: repo.defaultBranch, by: 'you', how };
        if (repo.deploy) x.deploy = { state: 'pending', commit: f.commit, queuedAt: now() };
      });
      this.log.add('ok', `${how}: ${t.title}`, t.id);
      return;
    }

    this.checkingOutside.add(t.id);
    const startedAt = now();
    const logFile = join(this.cfg.home, 'runs', `${t.id}-outside.log`);
    try {
      this.log.add('info', `found a fix made outside autobots (${where}); running the checks on it: ${t.title}`, t.id);
      const c = await this.lock(repo.name)(() =>
        checkOutsideFix({
          home: this.cfg.home,
          repo,
          id: t.id,
          fix: f,
          timeoutMs: this.cfg.verifyTimeoutMs,
          signal: this.outsideAc.signal,
          phase: (p) => this.set(t, (x) => void (x.phase = p)),
          log: (s) => appendLog(logFile, s),
        }),
      );
      if (this.stopping) return this.set(t, (x) => void delete x.phase);
      const ok = c.verified !== false;
      const v = c.checked;
      const known = v?.known ?? [];
      const reason = ok
        ? `fixed outside autobots: ${where}${c.verified === null ? ' (this repo has no checks to run)' : known.length ? ` (checks pass apart from failures ${repo.defaultBranch} already had: ${known.join('; ')})` : ', and the checks pass'}`
        : `a fix was made outside autobots (${where}), but ${c.error ? 'its checks could not run' : "the repo's checks fail on it"}`;
      this.set(t, (x) => {
        delete x.phase;
        const a: Attempt = {
          n: x.attempts.length + 1,
          engine: OUTSIDE,
          startedAt,
          endedAt: now(),
          outcome: ok ? 'delivered' : 'verify-failed',
          reason,
          commit: f.commit,
          verified: c.verified,
          ...(f.kind === 'merged' ? { delivered: 'merge' as const } : ok ? { delivered: f.kind === 'pr' ? ('pr' as const) : ('branch' as const) } : {}),
          ...(f.branch ? { branch: f.branch } : {}),
          ...(f.prUrl ? { prUrl: f.prUrl } : {}),
          ...(c.error || v?.failure ? { detail: c.error ?? v!.failure } : {}),
          ...(v?.failed ? { failedCheck: v.failed } : {}),
          ...(v?.preexisting != null ? { preexisting: v.preexisting } : {}),
          ...(known.length ? { known } : {}),
          ...(v?.flaky.length ? { flaky: v.flaky } : {}),
        };
        x.attempts.push(a);
        x.outside = { ...f, at: now(), ok };
        x.note = reason;
        if (ok) {
          x.status = 'delivered';
          delete x.retryAt;
          if (f.kind === 'merged') {
            x.merged = { commit: f.commit, at: now(), branch: repo.defaultBranch, by: 'you', how: reason };
            if (repo.deploy) x.deploy = { state: 'pending', commit: f.commit, queuedAt: now() };
          }
        } else {
          if (x.status === 'delivered') x.status = 'blocked';
          // Someone else's attempt does not use up autobots' own attempts at the task.
          if (x.status !== 'blocked') x.epoch = x.attempts.length;
        }
      });
      this.log.add(ok ? 'ok' : 'warn', `${reason}: ${t.title}`, t.id);
    } finally {
      this.checkingOutside.delete(t.id);
    }
  }

  /**
   * Someone (or the AI that did the work) says a task is done. Look for its fix now instead of at the next scan.
   * Resolves with what was found, or null when nothing carries the marker yet (the next scans keep looking).
   */
  async reportDone(t: Task, o: { commit?: string; note?: string } = {}): Promise<OutsideFix | null> {
    this.set(t, (x) => void (x.reportedAt = now()));
    this.log.add('info', `reported done from outside autobots${o.note ? `: ${oneLine(o.note, 120)}` : ''}; looking for the fix`, t.id);
    const f = await this.scanOutside(t, o.commit);
    if (!f && !t.outside) this.set(t, (x) => void (x.note = `Reported done from outside autobots, but no commit or pull request with "${markerLine(t.id)}" was found yet. autobots keeps looking every few minutes.`));
    return f;
  }

  /** Start the newest pending deploy of each repo that is not deploying. Older pending deploys are covered by it. */
  private deployTick() {
    if (this.stopping) return;
    const pending = this.store.state.tasks.filter((t) => t.deploy?.state === 'pending');
    const byRepo = new Map<string, Task[]>();
    for (const t of pending) byRepo.set(t.repo, [...(byRepo.get(t.repo) ?? []), t]);
    for (const [name, list] of byRepo) {
      if (this.deploying.has(name)) continue;
      const repo = this.repos.find((r) => r.name === name);
      if (!repo?.deploy) {
        for (const t of list) this.set(t, (x) => Object.assign(x.deploy!, { state: 'failed', endedAt: now(), reason: repo ? 'deploy is no longer set up for this repo' : 'the repo is no longer on disk' }));
        continue;
      }
      list.sort((a, b) => b.deploy!.queuedAt - a.deploy!.queuedAt);
      const [newest, ...older] = list;
      for (const t of older) this.set(t, (x) => Object.assign(x.deploy!, { state: 'superseded', endedAt: now(), reason: `included in the deploy of ${newest!.deploy!.commit.slice(0, 7)}` }));
      this.startDeploy(newest!, repo as Repo & { deploy: DeployConfig });
    }
  }

  private startDeploy(task: Task, repo: Repo & { deploy: DeployConfig }) {
    const ac = new AbortController();
    const dep = task.deploy!;
    const logFile = join(this.cfg.home, 'runs', `${task.id}-deploy.log`);
    const upd = (p: Partial<Deploy>) => this.set(task, (x) => void Object.assign(x.deploy!, p));
    upd({ state: 'running', startedAt: now() });
    this.log.add('info', `deploying ${repo.name} at ${dep.commit.slice(0, 7)}`, task.id);
    const done = runDeploy({
      home: this.cfg.home,
      repo,
      commit: dep.commit,
      signal: ac.signal,
      log: (s) => appendLog(logFile, s),
      update: upd,
      pollMs: this.deployPollMs,
      ...(dep.runId ? { runId: dep.runId } : {}),
    })
      .then((r) => {
        if (ac.signal.aborted) return upd({ state: 'pending', phase: 'restarted' });
        if (r.ok) {
          upd({ state: 'succeeded', endedAt: now(), reason: r.reason, phase: 'deployed' });
          this.log.add('ok', `deployed ${repo.name} at ${dep.commit.slice(0, 7)}`, task.id);
          return;
        }
        upd({ state: 'failed', endedAt: now(), reason: r.reason, ...(r.detail ? { detail: r.detail.slice(-6000) } : {}), phase: 'failed' });
        this.onDeployFailed(task, repo, r);
      })
      .catch((e) => upd({ state: 'failed', endedAt: now(), reason: 'deploy crashed', detail: String((e as Error)?.message ?? e) }))
      .finally(() => {
        this.deploying.delete(repo.name);
        if (!this.stopping) void this.tick();
      });
    this.deploying.set(repo.name, { ac, done, task: task.id });
  }

  /** Queue a fix for a failed deploy, unless this is already the last fix allowed in a row. */
  private onDeployFailed(task: Task, repo: Repo & { deploy: DeployConfig }, r: { ok: boolean; reason: string; detail?: string }) {
    const depth = task.fixDepth ?? 0;
    const max = repo.deploy.maxFixes;
    if (depth >= max) {
      const msg = max === 0 ? 'automatic fixes are off for this repo' : `gave up after ${depth} fix${depth === 1 ? '' : 'es'} in a row`;
      this.set(task, (x) => void (x.deploy!.reason = `${r.reason}; ${msg}`));
      this.log.add('err', `deploy of ${repo.name} failed: ${r.reason}. ${msg[0]!.toUpperCase() + msg.slice(1)}; it needs you.`, task.id);
      return;
    }
    const fix = this.add({
      repo: repo.name,
      priority: 1,
      source: 'deploy',
      sourceRef: `deploy:${repo.name}`,
      key: `deploy:${task.id}:${task.deploy!.commit}`,
      parent: task.id,
      fixDepth: depth + 1,
      prompt: fixPrompt(repo, task.deploy!.commit, task.title, r, task.deploy!.url),
    });
    if (fix) this.set(task, (x) => void (x.deploy!.fixTask = fix.id));
    this.log.add('warn', `deploy of ${repo.name} failed: ${r.reason}. Queued fix ${depth + 1} of at most ${max}.`, task.id);
  }

  private promptFor(task: Task, repo: Repo): string {
    const prev = task.attempts.slice(task.epoch ?? 0).filter((a) => a.outcome && a.outcome !== 'interrupted').at(-1);
    const head = [
      `You are working autonomously in a fresh git worktree of the repo "${repo.name}" (branch cut from ${repo.defaultBranch}).`,
      'Make the change below. Keep it minimal and correct. Run the repo\'s checks if you can. Do not edit TASKS.md/TODO.md.',
      'Just leave your edits and new files in the working tree. Autobots itself stages, commits, verifies and delivers them afterwards, so never run git add/commit/push and never report staging or committing as a step left for the user.',
      '',
      `TASK: ${task.prompt}`,
    ];
    if (task.recovery && prev?.failedCheck) return [...head, '', recoveryNote(prev, repo)].join('\n');
    return [...head, ...(prev ? ['', `A previous attempt failed: ${prev.reason}.`, prev.detail ? `Details:\n${prev.detail}` : '', 'Fix that this time.'] : [])].join('\n');
  }

  private finish(task: Task, engine: Engine, r: AttemptResult, repo?: Repo) {
    const st = this.store.state;
    let recovering = false;
    this.set(task, (t) => {
      const a = t.attempts.at(-1)!;
      delete t.phase;
      const counted = () => t.attempts.length - (t.epoch ?? 0);
      if (r.limitUntil && !r.loginNeeded && (t.limitHits = (t.limitHits ?? 0) + 1) > 6) {
        delete r.limitUntil; // a task that keeps hitting "limits" is the problem, not the engine
        r.reason = `${r.reason ?? `${engine.name} failed`}, and it has stopped ${t.limitHits} times in a row`;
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
        if (r.delivered === 'merge' && r.commit && repo) {
          t.merged = { commit: r.commit, at: now(), branch: repo.defaultBranch, by: 'autobots', how: r.reason ?? 'merged' };
          if (repo.deploy) t.deploy = { state: 'pending', commit: r.commit, queuedAt: now() };
        }
        return;
      }
      if (r.outcome === 'cancelled') {
        t.status = 'cancelled';
        if (this.requeueOnStop.delete(t.id)) {
          // Stopped by a veto you undid while it was stopping.
          t.status = 'queued';
          t.epoch = t.attempts.length;
          delete t.note;
        }
        return;
      }
      if (r.outcome === 'engine-error' && !r.infra) {
        const f = (st.engineFails[engine.name] = (st.engineFails[engine.name] ?? 0) + 1);
        if (f >= 3) st.engineHold[engine.name] = { until: now() + 15 * MIN, reason: `failed ${f} times in a row` };
      }
      if (counted() < this.cfg.maxAttempts + (t.recovery ? 1 : 0)) {
        t.status = 'queued';
      } else if (r.failedCheck && !t.recovery) {
        // Out of attempts because the repo's checks keep failing: one more try, aimed only at making them pass.
        t.recovery = true;
        t.status = 'queued';
        recovering = true;
      } else {
        t.status = 'blocked';
        t.note = r.reason ?? 'failed';
        if (this.cfg.retryBlockedMin > 0 && t.blockedCount < 3) t.retryAt = now() + this.cfg.retryBlockedMin * MIN * 2 ** t.blockedCount;
        t.blockedCount++;
      }
    });
    const lvl = r.outcome === 'delivered' ? 'ok' : r.outcome === 'cancelled' || r.outcome === 'interrupted' ? 'info' : 'warn';
    this.log.add(lvl, `${r.outcome}: ${r.reason ?? ''} (${task.title})`, task.id);
    if (recovering) this.log.add('info', `checks still failing after ${this.cfg.maxAttempts} attempts: one recovery attempt to make \`${r.failedCheck}\` pass`, task.id);
    if (r.outcome === 'delivered' && r.known?.length && repo && task.source !== 'checks') this.queueKnownFix(repo, r.known, task);
  }

  /**
   * The base branch fails checks without any change, so verified work can no longer merge there. Queue one task to
   * make them pass, unless such a task is already open. The same set of failures is never queued twice.
   */
  private queueKnownFix(repo: Repo, known: string[], from: Task) {
    const ref = `checks:${repo.name}`;
    if (!projectOn(this.store.state, repo.name, 'ci')) return;
    if (this.store.state.tasks.some((t) => t.sourceRef === ref && ['inbox', 'queued', 'running', 'blocked'].includes(t.status))) return;
    const fix = this.add({ repo: repo.name, priority: 1, source: 'checks', sourceRef: ref, key: `${ref}:${hash(known.join('\n'))}`, prompt: knownFixPrompt(repo, known, from.title) });
    if (fix) this.log.add('warn', `${repo.name}'s checks already fail on ${repo.defaultBranch}; queued a task to fix them`, fix.id);
  }
}

/** The request for a task that makes the base branch's failing checks pass again. */
export function knownFixPrompt(repo: Pick<Repo, 'defaultBranch'>, known: string[], foundBy: string): string {
  return [
    `Fix the checks that already fail on ${repo.defaultBranch}`,
    '',
    `These checks fail on ${repo.defaultBranch} even without any change. Until they pass, autobots cannot merge verified work here:`,
    ...known.map((k) => `- ${k}`),
    '',
    'Find the cause and make the smallest change that makes them pass. Run them yourself before finishing.',
    'Do not delete, skip or loosen tests, and do not change the check scripts. If a test depends on timing, make it deterministic instead of raising its timeout.',
    '',
    `Found while delivering: ${foundBy}`,
  ].join('\n');
}

/** What the one recovery attempt is told: the failing check, its output, and whether the failure predates the task. */
export function recoveryNote(prev: { failedCheck?: string; preexisting?: boolean; detail?: string }, repo: Pick<Repo, 'defaultBranch'>): string {
  const cmd = `\`${prev.failedCheck}\``;
  const origin =
    prev.preexisting === true
      ? `${cmd} was already failing on the untouched ${repo.defaultBranch} before this task. It is not caused by the task, but it still blocks delivery, so fix its cause too.`
      : prev.preexisting === false
        ? `${cmd} failed because of the earlier attempts' change: those failures are not on the untouched ${repo.defaultBranch}. Make the task's change in a way that keeps it passing.`
        : '';
  return [
    `RECOVERY: earlier attempts made the change, but the repo's check ${cmd} failed every time. This is the last automatic try before the task is blocked.`,
    ...(origin ? [origin] : []),
    `Do the task, then make the smallest change that makes ${cmd} pass, and run ${cmd} yourself before finishing.`,
    'Fix the cause in the code or the test setup. Do not delete, skip or loosen tests, and do not change the check scripts.',
    ...(prev.detail ? ['', `Output of the failing check (tail):\n${prev.detail}`] : []),
  ].join('\n');
}

function appendLog(file: string, s: string) {
  try {
    appendFileSync(file, s);
  } catch {
    /* logs are best effort */
  }
}

const pick = (r: AttemptResult) => {
  const { outcome: _o, limitUntil: _l, infra: _i, ...rest } = r;
  return rest;
};
