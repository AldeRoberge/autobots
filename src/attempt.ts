import { appendFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.ts';
import type { Engine } from './engines.ts';
import { capture } from './evidence.ts';
import { git, gitRaw } from './git.ts';
import type { Attempt, Deliver, Outcome, Repo, Task } from './types.ts';
import { run, tail, which } from './util.ts';
import { detectChecks, install, runChecks, unlinkModules, usesNode } from './verify.ts';

export interface AttemptCtx {
  cfg: Config;
  repo: Repo;
  task: Task;
  engine: Engine;
  prompt: string;
  logFile: string;
  /** Aborted with reason 'cancel' (user) or 'shutdown' (process exit). */
  signal: AbortSignal;
  phase: (p: string) => void;
  n: number;
  evidence: (file: string) => void;
  /** Serialises delivery per repo. */
  lock: <T>(fn: () => Promise<T>) => Promise<T>;
}

export type AttemptResult = Pick<Attempt, 'reason' | 'detail' | 'branch' | 'commit' | 'verified' | 'delivered' | 'prUrl' | 'files'> & {
  outcome: Outcome;
  limitUntil?: number;
  /** Our own plumbing failed (git, disk): do not blame the engine. */
  infra?: boolean;
};

// node_modules is deliberately not a pathspec here: git refuses to `add` a pathspec that names a
// path the repo's .gitignore covers ("The following paths are ignored..."), and the worktree's
// node_modules link is exactly that. It is unstaged by name after the add instead.
const EXCLUDE = [':!TASKS.md', ':!TODO.md', ':!docs/TASKS.md'];

/** Stage the engine's work, never the node_modules link or the task files. */
export async function stageChanges(wt: string) {
  await git(wt, ['add', '-A', '--', '.', ...EXCLUDE]);
  await gitRaw(wt, ['rm', '-r', '--cached', '-q', '--ignore-unmatch', '--', 'node_modules']);
}
const SECRET = /AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|gh[pousr]_[A-Za-z0-9]{36,}|sk-[A-Za-z0-9]{32,}|gsk_[A-Za-z0-9]{40,}|nvapi-[A-Za-z0-9_-]{40,}|sk_live_[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{35}|xox[abprs]-[A-Za-z0-9-]{10,}/;
const MARKER = /^(<{7}|>{7})( |$)/;

/** Scan added lines only. Returns a reason when the diff must not ship. */
export function scanDiff(diff: string): string | null {
  const lines = diff.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    // A real file header is "--- a/x" immediately followed by "+++ b/x"; a content line may also start with "++".
    if (!l.startsWith('+') || (l.startsWith('+++ ') && (lines[i - 1] ?? '').startsWith('--- '))) continue;
    if (SECRET.test(l)) return 'the change adds something that looks like a secret';
    if (MARKER.test(l.slice(1))) return 'the change contains merge conflict markers';
  }
  return null;
}

/** One attempt: worktree → engine → commit → verify → deliver → cleanup. Never touches the user's checkout. */
export async function attempt(c: AttemptCtx): Promise<AttemptResult> {
  const { cfg, repo, task, signal } = c;
  const branch = `autobots/${task.id}`;
  const wt = join(cfg.home, 'wt', `${repo.name.replace(/[^\w.-]/g, '_')}-${task.id}`);
  // Each line is prefixed with an invisible \x01<epoch ms>\x02 stamp; the UI turns it into a timestamp.
  let atStart = true;
  const log = (s: string) => {
    try {
      let out = '';
      for (const part of s.split(/(?<=\n)/)) {
        if (atStart && part !== '\n') out += `\x01${Date.now()}\x02`;
        out += part;
        atStart = part.endsWith('\n');
      }
      appendFileSync(c.logFile, out);
    } catch {
      /* log is best effort */
    }
  };
  let keepBranch = false;
  const stopped = (): AttemptResult | null =>
    signal.aborted ? { outcome: signal.reason === 'cancel' ? 'cancelled' : 'interrupted', reason: signal.reason === 'cancel' ? 'cancelled by you' : 'runner stopped; will retry' } : null;

  try {
    c.phase('preparing');
    const base = repo.hasOrigin ? `origin/${repo.defaultBranch}` : repo.defaultBranch;
    await c.lock(async () => {
      if (repo.hasOrigin) await gitRaw(repo.path, ['fetch', '--prune', 'origin']);
      await git(repo.path, ['worktree', 'prune']);
      await git(repo.path, ['worktree', 'add', '--no-track', '-B', branch, wt, base]);
    });
    let baseSha = await git(wt, ['rev-parse', 'HEAD']);
    let installedAt = baseSha;
    // Checks are decided from the untouched base tree, so an engine cannot grant itself a passing check.
    const checks = repo.verify ?? detectChecks(wt);

    c.phase(`running ${c.engine.name}`);
    const er = await c.engine.run({ cwd: wt, prompt: c.prompt, timeoutMs: cfg.engineTimeoutMs, signal, onData: log });
    const s1 = stopped();
    if (s1) return s1;
    if (er.limitUntil) return { outcome: 'engine-error', reason: `${c.engine.name} is at its limit`, detail: tail(er.out, 1500), limitUntil: er.limitUntil };
    if (!er.ok) return { outcome: 'engine-error', reason: er.timedOut ? `${c.engine.name} timed out` : `${c.engine.name} failed`, detail: tail(er.out, 2500) };

    c.phase('checking the change');
    await stageChanges(wt);
    const numstat = await git(wt, ['diff', '--cached', '--ignore-all-space', '--numstat']);
    if (!numstat) return { outcome: 'no-change', reason: 'the engine finished without changing any code', detail: tail(er.out, 1500) };
    const files = numstat.split('\n').length;
    const bad = scanDiff(await git(wt, ['diff', '--cached', '-U0']));
    if (bad) return { outcome: 'verify-failed', reason: bad, files };

    const msg = `${task.title}\n\nAutobots task ${task.id} (${task.source}).`;
    await git(wt, await commitArgs(wt, msg));
    await git(wt, ['reset', '-q', '--hard', 'HEAD']);

    // ── verify ──
    const verifyTree = async (): Promise<string | null> => {
      if (!checks.length) return null;
      c.phase('verifying');
      if (usesNode(checks)) {
        if (!existsSync(join(wt, 'node_modules')) || (await git(wt, ['diff', '--name-only', installedAt, 'HEAD'])).split('\n').some((f) => /(^|\/)(package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock)$/.test(f))) {
          installedAt = await git(wt, ['rev-parse', 'HEAD']);
          c.phase('installing dependencies');
          const err = await install(wt, cfg.verifyTimeoutMs, signal);
          if (err) return err;
          c.phase('verifying');
        }
      }
      const v = await runChecks(wt, checks, cfg.verifyTimeoutMs, signal, log);
      return v.ok ? null : (v.failure ?? 'checks failed');
    };
    const fail = await verifyTree();
    const s2 = stopped();
    if (s2) return s2;
    if (fail) return { outcome: 'verify-failed', reason: 'the repo\'s checks failed', detail: fail, files, verified: false };
    const verified = checks.length ? true : null;

    // ── evidence: a screenshot of the finished change, when the repo can be previewed ──
    const pv = cfg.repos[repo.name]?.preview;
    if (pv) {
      c.phase('taking a screenshot');
      const ev = await capture(cfg.home, `${task.id}-${c.n}`, pv, wt, signal);
      if (ev.file) c.evidence(ev.file);
      else log(`\n[screenshot skipped: ${ev.skipped}]\n`);
    }

    // ── deliver ──
    let mode: Deliver = repo.deliver;
    let why = '';
    if (!repo.hasOrigin && mode !== 'branch') {
      mode = 'branch';
      why = 'no origin remote, so it stays on a local branch';
    } else if (mode === 'merge' && verified !== true) {
      mode = repo.github && which('gh') ? 'pr' : 'branch';
      why = 'the repo has no checks, so it was not merged straight to main';
    }

    const openPr = async (): Promise<AttemptResult> => {
      c.phase('opening a pull request');
      const push = await gitRaw(wt, ['push', '--no-verify', '--force', 'origin', `HEAD:refs/heads/${branch}`]);
      if (push.code !== 0) return { outcome: 'engine-error', reason: 'could not push the branch', detail: tail(push.out, 1500), files, verified };
      const commit = await git(wt, ['rev-parse', 'HEAD']);
      if (!which('gh')) return { outcome: 'delivered', reason: `pushed ${branch}; install gh to open PRs. ${why}`.trim(), branch, commit, files, verified, delivered: 'pr' };
      const body = `${tail(task.prompt, 3000)}\n\n— Autobots task \`${task.id}\`. ${verified ? 'Checks passed.' : 'Not verified: this repo has no checks.'}`;
      const r = await run('gh', ['pr', 'create', '--base', repo.defaultBranch, '--head', branch, '--title', task.title.slice(0, 200), '--body', body], { cwd: wt, timeoutMs: 60_000 });
      const url = r.stdout.trim().split('\n').pop() ?? '';
      return { outcome: 'delivered', reason: r.code === 0 ? `opened a pull request. ${why}`.trim() : `pushed ${branch}, but gh pr create failed`, branch, commit, files, verified, delivered: 'pr', ...(r.code === 0 ? { prUrl: url } : { detail: tail(r.out, 800) }) };
    };

    if (mode === 'branch') {
      keepBranch = true;
      return { outcome: 'delivered', reason: `kept on branch ${branch}: ${why || 'delivery is set to branch'}`, branch, commit: await git(wt, ['rev-parse', 'HEAD']), files, verified, delivered: 'branch' };
    }
    if (mode === 'pr') return await c.lock(async () => stopped() ?? openPr());

    return await c.lock(async (): Promise<AttemptResult> => {
      const early = stopped();
      if (early) return early;
      c.phase('merging to ' + repo.defaultBranch);
      for (let i = 0; i < 4; i++) {
        await git(repo.path, ['fetch', 'origin', repo.defaultBranch]);
        const rb = await gitRaw(wt, ['rebase', `origin/${repo.defaultBranch}`]);
        if (rb.code !== 0) {
          await gitRaw(wt, ['rebase', '--abort']);
          return { outcome: 'conflict', reason: `conflicts with newer work on ${repo.defaultBranch}; retrying from the latest`, detail: tail(rb.out, 1200), files, verified };
        }
        const newBase = await git(wt, ['rev-parse', `origin/${repo.defaultBranch}`]);
        if (newBase !== baseSha) {
          baseSha = newBase;
          const f = await verifyTree();
          if (f) return { outcome: 'verify-failed', reason: `checks failed after rebasing onto newer ${repo.defaultBranch}`, detail: f, files, verified: false };
        }
        const late = stopped();
        if (late) return late;
        const push = await gitRaw(wt, ['push', '--no-verify', 'origin', `HEAD:${repo.defaultBranch}`]);
        if (push.code === 0) return { outcome: 'delivered', reason: `merged to ${repo.defaultBranch}`, commit: await git(wt, ['rev-parse', 'HEAD']), files, verified, delivered: 'merge' };
        if (/protected|GH006|GH013|rule violations|not allowed/i.test(push.out)) {
          why = `${repo.defaultBranch} is protected`;
          return openPr();
        }
      }
      return { outcome: 'conflict', reason: `${repo.defaultBranch} kept moving while pushing; retrying`, files, verified };
    });
  } catch (e) {
    return stopped() ?? { outcome: 'engine-error', infra: true, reason: 'unexpected error while preparing or delivering', detail: tail(String((e as Error).message ?? e), 1500) };
  } finally {
    unlinkModules(wt);
    await gitRaw(repo.path, ['worktree', 'remove', '--force', wt]);
    try {
      rmSync(wt, { recursive: true, force: true });
    } catch {
      /* next boot prunes it */
    }
    await gitRaw(repo.path, ['worktree', 'prune']);
    if (!keepBranch) await gitRaw(repo.path, ['branch', '-D', branch]);
  }
}

/** Commit args that work on machines with no git identity. */
async function commitArgs(wt: string, msg: string): Promise<string[]> {
  const has = (await gitRaw(wt, ['config', 'user.email'])).stdout.trim();
  return [...(has ? [] : ['-c', 'user.name=autobots', '-c', 'user.email=autobots@localhost']), 'commit', '-q', '--no-verify', '-m', msg];
}
