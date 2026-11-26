import { appendFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.ts';
import type { Engine } from './engines.ts';
import { capture } from './evidence.ts';
import { git, gitRaw } from './git.ts';
import type { Attempt, Deliver, Outcome, Repo, Task } from './types.ts';
import { run, tail, which } from './util.ts';
import { DEP_FILE, detectChecks, install, linkModules, runChecks, sameDeps, unlinkModules, usesNode } from './verify.ts';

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

export type AttemptResult = Pick<Attempt, 'reason' | 'detail' | 'branch' | 'commit' | 'verified' | 'delivered' | 'prUrl' | 'files' | 'failedCheck' | 'preexisting' | 'flaky'> & {
  outcome: Outcome;
  limitUntil?: number;
  /** Our own plumbing failed (git, disk): do not blame the engine. */
  infra?: boolean;
};

// Task files are the queue itself; the engine must never ship edits to them.
const TASK_FILES = new Set(['TASKS.md', 'TODO.md', 'docs/TASKS.md']);
/** The worktree's node_modules link (or anything under it) never belongs in a change. */
const isModules = (p: string) => p === 'node_modules' || p.startsWith('node_modules/');

/**
 * The paths the engine changed that may be committed: modified and deleted tracked files, plus new files that
 * .gitignore does not cover. Ignored paths are never listed, so they can never reach `git add`.
 */
export async function changedPaths(wt: string): Promise<string[]> {
  const out = await git(wt, ['ls-files', '-z', '--modified', '--deleted', '--others', '--exclude-standard']);
  return [...new Set(out.split('\0').filter(Boolean))].filter((p) => !TASK_FILES.has(p) && !isModules(p));
}

/**
 * Stage the engine's work by explicit path. `git add -A -- .` refuses the whole add when a pathspec touches an
 * ignored path ("The following paths are ignored by one of your .gitignore files"), and the worktree's
 * node_modules link is exactly that, so autobots never asks git to add anything it did not list itself.
 */
export async function stageChanges(wt: string): Promise<number> {
  const paths = await changedPaths(wt);
  if (!paths.length) return 0;
  await git(wt, ['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], 120_000, paths.join('\0'));
  return paths.length;
}
/** Whether the dependency files differ between two commits in a way an install would notice. */
export async function depsChanged(wt: string, from: string, to: string): Promise<boolean> {
  if (from === to) return false;
  const files = (await git(wt, ['diff', '--name-only', from, to])).split('\n').filter((f) => DEP_FILE.test(f));
  const show = async (ref: string, f: string) => {
    const r = await gitRaw(wt, ['show', `${ref}:${f}`]);
    return r.code === 0 ? r.stdout : null;
  };
  for (const f of files) if (!sameDeps(f, await show(from, f), await show(to, f))) return true;
  return false;
}

/** Whether a check fails on a given base commit, per repo, so a slow suite is not run twice for the same base. */
const baseVerdicts = new Map<string, boolean>();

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

/**
 * Files the engine's own report says it created that are not actually there. A report is a claim, not proof:
 * "I created `VERSION`" with no such file in the commit must not count as a finished task.
 */
export function missingClaims(report: string, exists: (path: string) => boolean): string[] {
  const missing = new Set<string>();
  for (const line of report.slice(-6000).split('\n')) {
    if (!/\b(created|wrote|new file)\b/i.test(line) || /\b(delet|remov|didn't|did not|not created|couldn't|could not)/i.test(line)) continue;
    for (const m of line.matchAll(/`([^`\s]+)`/g)) {
      const p = m[1]!;
      const fileLike = /^[\w./-]+$/.test(p) && (/\.[A-Za-z]\w*$/.test(p) || /^[A-Z][A-Z_]{2,}$/.test(p));
      if (!fileLike || p.startsWith('/') || p.split('/').includes('..') || /^https?:/.test(p)) continue;
      if (!exists(p)) missing.add(p);
    }
  }
  return [...missing];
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
      // A previous attempt of this task may have left its worktree behind (Windows file locks): clear it first.
      // The node_modules link is removed before anything else so neither git nor rm can follow it into the user's checkout.
      unlinkModules(wt);
      // Nothing to clear on a clean start, so skip those git processes; prune only if the first add is refused.
      if (existsSync(wt)) {
        await gitRaw(repo.path, ['worktree', 'remove', '--force', wt]);
        rmSync(wt, { recursive: true, force: true });
      }
      const add = ['worktree', 'add', '--force', '--no-track', '-B', branch, wt, base];
      if ((await gitRaw(repo.path, add)).code !== 0) {
        // An add that was cut short (disk full, killed mid-checkout) leaves its registration locked ("initializing"),
        // which plain prune keeps and which blocks the branch forever. A doubled --force removes even a locked one.
        await gitRaw(repo.path, ['worktree', 'remove', '--force', '--force', wt]);
        rmSync(wt, { recursive: true, force: true });
        await git(repo.path, ['worktree', 'prune']);
        await git(repo.path, add);
      }
    });
    // Reuse the user's installed dependencies instead of a fresh `npm ci` for every attempt (the slowest step by far).
    linkModules(repo.path, wt);
    let baseSha = await git(wt, ['rev-parse', 'HEAD']);
    let installedAt = baseSha;
    // Checks are decided from the untouched base tree, so an engine cannot grant itself a passing check.
    const checks = repo.verify ?? detectChecks(wt);

    c.phase(`running ${c.engine.name}`);
    const er = await c.engine.run({ cwd: wt, repo: repo.name, prompt: c.prompt, timeoutMs: cfg.engineTimeoutMs, signal, onData: log });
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
    await git(wt, await commitArgs(repo.path, wt, msg));
    await git(wt, ['reset', '-q', '--hard', 'HEAD']);

    const phantom = missingClaims(er.out, (p) => existsSync(join(wt, p)));
    if (phantom.length) {
      const list = phantom.map((p) => `\`${p}\``).join(', ');
      return { outcome: 'verify-failed', reason: `the engine said it created ${list}, but ${phantom.length > 1 ? 'those files are' : 'that file is'} not in the change`, detail: `Engine report (tail):\n${tail(er.out, 1500)}`, files, verified: false };
    }

    // ── verify ──
    const startSha = installedAt;
    const flaky = new Set<string>();
    type CheckFail = { reason: string; detail: string; failedCheck?: string };
    const verifyTree = async (): Promise<CheckFail | null> => {
      if (!checks.length) return null;
      c.phase('verifying');
      if (usesNode(checks)) {
        const head = await git(wt, ['rev-parse', 'HEAD']);
        // Reinstall only when what gets installed changed: a version bump alone keeps the linked dependencies.
        if (!existsSync(join(wt, 'node_modules')) || (await depsChanged(wt, installedAt, head))) {
          installedAt = head;
          c.phase('installing dependencies');
          // Changed dependencies must install into the worktree itself, never into the linked user checkout.
          unlinkModules(wt);
          const err = await install(wt, cfg.verifyTimeoutMs, signal, log);
          if (err) return { reason: 'installing the dependencies failed', detail: err };
          c.phase('verifying');
        }
      }
      const v = await runChecks(wt, checks, cfg.verifyTimeoutMs, signal, log, { rerun: true });
      for (const f of v.flaky ?? []) flaky.add(f);
      if (v.ok) return null;
      return { reason: "the repo's checks failed", detail: v.failure ?? 'checks failed', ...(v.failed ? { failedCheck: v.failed } : {}) };
    };
    /**
     * Run a failing check on the untouched base commit: was it already failing before the engine touched anything?
     * null when that cannot be told fairly (the change installed different dependencies) or the attempt was stopped.
     */
    const failsOnBase = async (check: string): Promise<boolean | null> => {
      if (installedAt !== startSha) return null;
      const key = `${repo.path}\0${baseSha}\0${check}`;
      const known = baseVerdicts.get(key);
      if (known !== undefined) return known;
      c.phase(`comparing with ${repo.defaultBranch}`);
      log(`\n[autobots] Running \`${check}\` on the untouched ${repo.defaultBranch} to see whether this failure was already there.\n`);
      await git(wt, ['checkout', '-q', '-f', '--detach', baseSha]);
      let v;
      try {
        v = await runChecks(wt, [check], cfg.verifyTimeoutMs, signal, log, { rerun: true });
      } finally {
        await git(wt, ['checkout', '-q', '-f', branch]);
      }
      if (signal.aborted) return null;
      baseVerdicts.set(key, !v.ok);
      return !v.ok;
    };
    const fail = await verifyTree();
    const s2 = stopped();
    if (s2) return s2;
    if (fail) {
      const res: AttemptResult = { outcome: 'verify-failed', reason: fail.reason, detail: fail.detail, files, verified: false, ...(fail.failedCheck ? { failedCheck: fail.failedCheck } : {}) };
      if (!fail.failedCheck) return res;
      const pre = await failsOnBase(fail.failedCheck);
      const s3 = stopped();
      if (s3) return s3;
      if (pre === null) return res;
      const cmd = `\`${fail.failedCheck}\``;
      return {
        ...res,
        preexisting: pre,
        reason: pre ? `the repo's checks failed: ${cmd} was already failing on ${repo.defaultBranch} before this change` : `the repo's checks failed: this change broke ${cmd} (it passes on ${repo.defaultBranch})`,
        detail: `${pre ? `${cmd} fails the same way on the untouched ${repo.defaultBranch}, so the failure is older than this change.` : `${cmd} passes on the untouched ${repo.defaultBranch}, so this change caused the failure.`}\n\n${fail.detail}`,
      };
    }
    const verified = checks.length ? true : null;
    const withFlaky = (r: AttemptResult): AttemptResult => (flaky.size && r.outcome === 'delivered' ? { ...r, flaky: [...flaky] } : r);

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
      return withFlaky({ outcome: 'delivered', reason: `kept on branch ${branch}: ${why || 'delivery is set to branch'}`, branch, commit: await git(wt, ['rev-parse', 'HEAD']), files, verified, delivered: 'branch' });
    }
    if (mode === 'pr') return withFlaky(await c.lock(async () => stopped() ?? openPr()));

    return withFlaky(await c.lock(async (): Promise<AttemptResult> => {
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
          if (f) return { outcome: 'verify-failed', reason: `checks failed after rebasing onto newer ${repo.defaultBranch}`, detail: f.detail, files, verified: false, ...(f.failedCheck ? { failedCheck: f.failedCheck } : {}) };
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
    }));
  } catch (e) {
    return stopped() ?? { outcome: 'engine-error', infra: true, reason: 'unexpected error while preparing or delivering', detail: tail(String((e as Error).message ?? e), 1500) };
  } finally {
    unlinkModules(wt);
    const had = existsSync(wt);
    const removed = had ? (await gitRaw(repo.path, ['worktree', 'remove', '--force', wt])).code === 0 : false;
    try {
      rmSync(wt, { recursive: true, force: true });
    } catch {
      /* next boot prunes it */
    }
    // `worktree remove` already drops the registration; prune only when it did not run or failed.
    if (!removed) await gitRaw(repo.path, ['worktree', 'prune']);
    if (!keepBranch) await gitRaw(repo.path, ['branch', '-D', branch]);
  }
}

/** Commit args that work on machines with no git identity. */
const identity = new Map<string, Promise<string>>();
async function commitArgs(repoPath: string, wt: string, msg: string): Promise<string[]> {
  // The identity is repo/user config, so ask once per repo instead of once per attempt.
  let q = identity.get(repoPath);
  if (!q) identity.set(repoPath, (q = gitRaw(wt, ['config', 'user.email']).then((r) => r.stdout.trim())));
  const has = await q;
  return [...(has ? [] : ['-c', 'user.name=autobots', '-c', 'user.email=autobots@localhost']), 'commit', '-q', '--no-verify', '-m', msg];
}
