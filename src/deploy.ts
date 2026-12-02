import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { failedLog } from './ci.ts';
import { git, gitRaw } from './git.ts';
import type { RunnerHost } from './runner.ts';
import type { Deploy, DeployConfig, Repo, Task } from './types.ts';
import { appendLog, now, run, sleep, tail, which } from './util.ts';
import { install, linkModules, unlinkModules } from './verify.ts';

export interface DeployCtx {
  home: string;
  repo: Repo & { deploy: DeployConfig };
  commit: string;
  signal: AbortSignal;
  log: (s: string) => void;
  /** Progress for the dashboard: what is happening, plus the run link once one exists. */
  update: (p: Partial<Pick<Deploy, 'phase' | 'url' | 'runId'>>) => void;
  /** A run this deploy already started or found before a restart, so it is watched again instead of started twice. */
  runId?: number;
  /** How often to poll gh and the health URL. */
  pollMs?: number;
}

export interface DeployResult {
  ok: boolean;
  reason: string;
  detail?: string;
}

/** Deploy one merged commit: the workflow and/or command, then the health check. Never throws. */
export async function runDeploy(c: DeployCtx): Promise<DeployResult> {
  const d = c.repo.deploy;
  const deadline = now() + d.timeoutMs;
  try {
    if (d.workflow) {
      const r = await watchWorkflow(c, d.workflow, d.dispatch === true, deadline);
      if (!r.ok) return r;
    }
    if (d.command) {
      const r = await runCommand(c, d.command, deadline);
      if (!r.ok) return r;
    }
    if (d.healthUrl) {
      const r = await health(c, d.healthUrl, Math.min(deadline, now() + 5 * 60_000));
      if (!r.ok) return r;
    }
    return { ok: true, reason: 'deployed' };
  } catch (e) {
    if (c.signal.aborted) return { ok: false, reason: 'stopped' };
    return { ok: false, reason: 'the deploy could not be run', detail: tail(String((e as Error)?.message ?? e), 1500) };
  }
}

interface GhRun {
  databaseId: number;
  status: string;
  conclusion: string;
  url: string;
  headSha?: string;
}

async function watchWorkflow(c: DeployCtx, workflow: string, dispatch: boolean, deadline: number): Promise<DeployResult> {
  const { repo, commit } = c;
  if (!repo.github || !which('gh')) return { ok: false, reason: 'watching a deploy workflow needs gh and a GitHub repo' };
  const poll = c.pollMs ?? 15_000;
  const gh = (args: string[]) => run('gh', args, { cwd: repo.path, timeoutMs: 60_000, signal: c.signal });
  let id = c.runId;
  if (!id) {
    if (dispatch) {
      c.update({ phase: `starting the "${workflow}" workflow` });
      const r = await gh(['workflow', 'run', workflow, '--ref', repo.defaultBranch]);
      if (r.code !== 0) return { ok: false, reason: `could not start the "${workflow}" workflow`, detail: tail(r.out, 1500) };
    }
    c.update({ phase: `waiting for the "${workflow}" workflow to start` });
    // A push or dispatch can take a while to show up as a run. Five minutes without one is a failure.
    const findBy = Math.min(deadline, now() + 5 * 60_000);
    while (!id) {
      if (c.signal.aborted) return { ok: false, reason: 'stopped' };
      const r = await gh(['run', 'list', '--workflow', workflow, '--branch', repo.defaultBranch, '--limit', '20', '--json', 'databaseId,status,conclusion,url,headSha']);
      if (r.code === 0) {
        try {
          const runs = JSON.parse(r.stdout) as GhRun[];
          const mine = runs.find((x) => x.headSha === commit);
          if (mine) id = mine.databaseId;
        } catch {
          /* try again */
        }
      }
      if (id) break;
      if (now() > findBy) return { ok: false, reason: `no "${workflow}" run started for ${commit.slice(0, 7)}`, detail: r.code === 0 ? undefined : tail(r.out, 800) };
      await sleep(poll);
    }
  }
  c.update({ runId: id, phase: `watching the "${workflow}" workflow` });
  for (;;) {
    if (c.signal.aborted) return { ok: false, reason: 'stopped' };
    const r = await gh(['run', 'view', String(id), '--json', 'databaseId,status,conclusion,url']);
    if (r.code === 0) {
      try {
        const x = JSON.parse(r.stdout) as GhRun;
        c.update({ url: x.url, phase: `"${workflow}" is ${x.status.replace(/_/g, ' ')}` });
        if (x.status === 'completed') {
          if (x.conclusion === 'success') {
            c.log(`workflow ${workflow} succeeded: ${x.url}\n`);
            return { ok: true, reason: 'workflow succeeded' };
          }
          const logText = await failedLog(repo, id);
          c.log(`workflow ${workflow} ended ${x.conclusion}: ${x.url}\n${logText}\n`);
          return { ok: false, reason: `the "${workflow}" workflow ended ${x.conclusion || 'without success'}`, detail: logText };
        }
      } catch {
        /* try again */
      }
    }
    if (now() > deadline) return { ok: false, reason: `the "${workflow}" workflow did not finish in time` };
    await sleep(poll);
  }
}

/** Run the deploy command in a clean checkout of the merged commit. The user's checkout is never touched. */
async function runCommand(c: DeployCtx, command: string, deadline: number): Promise<DeployResult> {
  const { repo, commit } = c;
  const wt = join(c.home, 'wt', `deploy-${repo.name.replace(/[^\w.-]/g, '_')}-${commit.slice(0, 10)}`);
  c.update({ phase: 'preparing a checkout of the merged commit' });
  unlinkModules(wt);
  if (existsSync(wt)) {
    await gitRaw(repo.path, ['worktree', 'remove', '--force', wt]);
    rmSync(wt, { recursive: true, force: true });
  }
  try {
    if (repo.hasOrigin) await gitRaw(repo.path, ['fetch', 'origin', repo.defaultBranch]);
    await git(repo.path, ['worktree', 'add', '--force', '--detach', wt, commit]);
    if (existsSync(join(wt, 'package.json'))) {
      linkModules(repo.path, wt);
      if (!existsSync(join(wt, 'node_modules'))) {
        c.update({ phase: 'installing dependencies' });
        const err = await install(wt, Math.max(60_000, deadline - now()), c.signal);
        if (err) return { ok: false, reason: 'installing dependencies for the deploy failed', detail: err };
      }
    }
    c.update({ phase: `running ${command}` });
    c.log(`$ ${command}\n`);
    const r = await run(command, [], { cwd: wt, shell: true, timeoutMs: Math.max(1000, deadline - now()), signal: c.signal, onData: c.log });
    if (c.signal.aborted) return { ok: false, reason: 'stopped' };
    if (r.code === 0) return { ok: true, reason: 'deploy command succeeded' };
    return { ok: false, reason: r.timedOut ? `\`${command}\` timed out` : `\`${command}\` exited ${r.code}`, detail: tail(r.out, 4000) };
  } finally {
    unlinkModules(wt);
    await gitRaw(repo.path, ['worktree', 'remove', '--force', wt]);
    try {
      rmSync(wt, { recursive: true, force: true });
    } catch {
      /* next boot clears wt/ */
    }
  }
}

async function health(c: DeployCtx, url: string, until: number): Promise<DeployResult> {
  c.update({ phase: `checking ${url}` });
  let last = '';
  for (;;) {
    if (c.signal.aborted) return { ok: false, reason: 'stopped' };
    try {
      const res = await fetch(url, { signal: AbortSignal.any([c.signal, AbortSignal.timeout(15_000)]), redirect: 'follow' });
      if (res.ok) {
        c.log(`health check ${url}: ${res.status}\n`);
        return { ok: true, reason: 'healthy' };
      }
      last = `HTTP ${res.status}: ${tail(await res.text().catch(() => ''), 600)}`;
    } catch (e) {
      last = String((e as Error)?.message ?? e);
    }
    if (now() > until) {
      c.log(`health check ${url} failed: ${last}\n`);
      return { ok: false, reason: `${url} did not answer with success after the deploy`, detail: last };
    }
    await sleep(Math.min(c.pollMs ?? 5_000, 5_000));
  }
}

/** The prompt for a task that fixes a failed deploy. */
export function fixPrompt(repo: Repo, commit: string, title: string, r: DeployResult, url?: string): string {
  return [
    `The deploy of ${repo.name} failed after "${title}" was merged to ${repo.defaultBranch} (commit ${commit.slice(0, 7)}).`,
    `Find the cause and fix it so the deploy succeeds. Change as little as possible; do not turn off or skip the deploy, its checks or its tests.`,
    `Failure: ${r.reason}`,
    ...(url ? [`Run: ${url}`] : []),
    ...(r.detail ? ['', 'Log (tail):', tail(r.detail, 6000)] : []),
  ].join('\n');
}

type DeployHost = Pick<RunnerHost, 'cfg' | 'log' | 'deploying' | 'deployPollMs' | 'stopping' | 'set' | 'add' | 'tick'> & Partial<Pick<RunnerHost, 'ops'>>;

/** Deploy a task's merged commit in the background; a failure queues a fix task. */
export function startDeploy(h: DeployHost, task: Task, repo: Repo & { deploy: DeployConfig }) {
  const ac = new AbortController();
  const dep = task.deploy!;
  const logFile = join(h.cfg.home, 'runs', `${task.id}-deploy.log`);
  const op = h.ops?.start({ kind: 'deploy', title: `Deploy ${repo.name}`, project: repo.name, task: task.id, step: 'starting', detail: `at ${dep.commit.slice(0, 7)}`, root: true });
  const upd = (p: Partial<Deploy>) => {
    if (p.phase) op?.step(p.phase);
    h.set(task, (x) => void Object.assign(x.deploy!, p));
  };
  upd({ state: 'running', startedAt: now() });
  h.log.add('info', `deploying ${repo.name} at ${dep.commit.slice(0, 7)}`, task.id);
  const done = runDeploy({
    home: h.cfg.home,
    repo,
    commit: dep.commit,
    signal: ac.signal,
    log: (s) => appendLog(logFile, s),
    update: upd,
    pollMs: h.deployPollMs,
    ...(dep.runId ? { runId: dep.runId } : {}),
  })
    .then((r) => {
      if (ac.signal.aborted) return upd({ state: 'pending', phase: 'restarted' });
      if (r.ok) {
        upd({ state: 'succeeded', endedAt: now(), reason: r.reason, phase: 'deployed' });
        h.log.add('ok', `deployed ${repo.name} at ${dep.commit.slice(0, 7)}`, task.id);
        return;
      }
      upd({ state: 'failed', endedAt: now(), reason: r.reason, ...(r.detail ? { detail: r.detail.slice(-6000) } : {}), phase: 'failed' });
      onDeployFailed(h, task, repo, r);
    })
    .catch((e) => upd({ state: 'failed', endedAt: now(), reason: 'deploy crashed', detail: String((e as Error)?.message ?? e) }))
    .finally(() => {
      const d = task.deploy;
      op?.end(d?.state === 'succeeded' ? 'ok' : d?.state === 'failed' ? 'failed' : 'cancelled', d?.reason);
      h.deploying.delete(repo.name);
      if (!h.stopping) h.tick();
    });
  h.deploying.set(repo.name, { ac, done, task: task.id });
}

/** Queue a fix for a failed deploy, unless this is already the last fix allowed in a row. */
function onDeployFailed(h: DeployHost, task: Task, repo: Repo & { deploy: DeployConfig }, r: { ok: boolean; reason: string; detail?: string }) {
  const depth = task.fixDepth ?? 0;
  const max = repo.deploy.maxFixes;
  if (depth >= max) {
    const msg = max === 0 ? 'automatic fixes are off for this repo' : `gave up after ${depth} fix${depth === 1 ? '' : 'es'} in a row`;
    h.set(task, (x) => void (x.deploy!.reason = `${r.reason}; ${msg}`));
    h.log.add('err', `deploy of ${repo.name} failed: ${r.reason}. ${msg[0]!.toUpperCase() + msg.slice(1)}; it needs you.`, task.id);
    return;
  }
  const fix = h.add({
    repo: repo.name,
    priority: 1,
    source: 'deploy',
    sourceRef: `deploy:${repo.name}`,
    key: `deploy:${task.id}:${task.deploy!.commit}`,
    parent: task.id,
    fixDepth: depth + 1,
    prompt: fixPrompt(repo, task.deploy!.commit, task.title, r, task.deploy!.url),
  });
  if (fix) h.set(task, (x) => void (x.deploy!.fixTask = fix.id));
  h.log.add('warn', `deploy of ${repo.name} failed: ${r.reason}. Queued fix ${depth + 1} of at most ${max}.`, task.id);
}
