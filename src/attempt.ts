import { appendFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { Config } from './config.ts';
import type { Engine } from './engines.ts';
import { capture } from './evidence.ts';
import { AUTOBOTS_EMAIL, AUTOBOTS_NAME, withCoAuthor } from './coauthor.ts';
import { git, gitRaw } from './git.ts';
import type { Attempt, Deliver, Outcome, Repo, Task } from './types.ts';
import { oneLine, run, tail, which } from './util.ts';
import { depsChanged, detectChecks, install, linkModules, unlinkModules, usesNode, verifyChange } from './verify.ts';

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
  /** Tokens a model call of this attempt used. */
  usage?: (u: { model: string; in: number; out: number }) => void;
  /** Serialises delivery per repo. */
  lock: <T>(fn: () => Promise<T>) => Promise<T>;
}

export type AttemptResult = Pick<Attempt, 'reason' | 'detail' | 'branch' | 'commit' | 'verified' | 'delivered' | 'prUrl' | 'files' | 'failedCheck' | 'preexisting' | 'flaky' | 'known'> & {
  outcome: Outcome;
  limitUntil?: number;
  /** The engine's CLI is signed out: it is paused until you sign in, which never counts against the task. */
  loginNeeded?: boolean;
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
    const er = await c.engine.run({ cwd: wt, repo: repo.name, prompt: c.prompt, timeoutMs: cfg.engineTimeoutMs, signal, onData: log, ...(c.usage ? { onUsage: c.usage } : {}) });
    const s1 = stopped();
    if (s1) return s1;
    // An API engine pauses on any provider failure (timeout, 413, bad model...), not only real limits: name the actual cause.
    const cause = /^all providers failed: (.+)/s.exec(er.out)?.[1];
    if (er.limitUntil) return { outcome: 'engine-error', reason: er.loginNeeded ? `${c.engine.name} is not signed in${c.engine.command ? ` (run \`${c.engine.command}\` once in a terminal and sign in)` : ''}` : cause ? `${c.engine.name} could not answer: ${oneLine(cause, 160)}` : `${c.engine.name} is at its limit`, detail: tail(er.out, 1500), limitUntil: er.limitUntil, ...(er.loginNeeded ? { loginNeeded: true } : {}) };
    if (!er.ok) return { outcome: 'engine-error', reason: er.timedOut ? `${c.engine.name} timed out` : `${c.engine.name} failed`, detail: tail(er.out, 2500) };

    c.phase('checking the change');
    await stageChanges(wt);
    const numstat = await git(wt, ['diff', '--cached', '--ignore-all-space', '--numstat']);
    if (!numstat) return { outcome: 'no-change', reason: 'the engine finished without changing any code', detail: tail(er.out, 1500) };
    const files = numstat.split('\n').length;
    const bad = scanDiff(await git(wt, ['diff', '--cached', '-U0']));
    if (bad) return { outcome: 'verify-failed', reason: bad, files };

    const msg = withCoAuthor(`${task.title}\n\nAutobots task ${task.id} (${task.source}).`);
    await git(wt, await commitArgs(repo.path, wt, msg));
    await git(wt, ['reset', '-q', '--hard', 'HEAD']);

    const phantom = missingClaims(er.out, (p) => existsSync(join(wt, p)));
    if (phantom.length) {
      const list = phantom.map((p) => `\`${p}\``).join(', ');
      return { outcome: 'verify-failed', reason: `the engine said it created ${list}, but ${phantom.length > 1 ? 'those files are' : 'that file is'} not in the change`, detail: `Engine report (tail):\n${tail(er.out, 1500)}`, files, verified: false };
    }

    // ── verify ──
    // Failures the base already has (`known`) are not the change's fault, and are never retried as if they were.
    let known: string[] = [];
    let flaky: string[] = [];
    type CheckFail = { reason: string; detail: string; failedCheck?: string; preexisting?: boolean };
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
      // A task queued to fix a check that already fails on the base must make it pass, not be excused by it.
      const v = await verifyChange(wt, checks, baseSha, cfg.verifyTimeoutMs, signal, log, { strict: task.source === 'checks' });
      known = v.known;
      flaky = v.flaky;
      if (v.ok) return null;
      const cmd = v.failed ? `\`${v.failed}\`` : '';
      const reason =
        v.preexisting === true ? `the repo's checks failed: ${cmd} already fails on ${repo.defaultBranch} without this change` : v.preexisting === false ? `the repo's checks failed: this change broke ${cmd}` : "the repo's checks failed";
      return { reason, detail: v.failure ?? 'checks failed', ...(v.failed ? { failedCheck: v.failed } : {}), ...(v.preexisting === undefined ? {} : { preexisting: v.preexisting }) };
    };
    const asFailure = (f: CheckFail, reason = f.reason): AttemptResult => ({
      outcome: 'verify-failed',
      reason,
      detail: f.detail,
      files,
      verified: false,
      ...(f.failedCheck ? { failedCheck: f.failedCheck } : {}),
      ...(f.preexisting === undefined ? {} : { preexisting: f.preexisting }),
    });
    const fail = await verifyTree();
    const s2 = stopped();
    if (s2) return s2;
    if (fail) return asFailure(fail);
    const verified = checks.length ? !known.length : null;
    const knownWhy = () => `checks already fail on ${repo.defaultBranch} without this change (${known.join('; ')}), and the change adds no new failures, so it was not merged straight to ${repo.defaultBranch}`;
    const flakyNote = () => (flaky.length ? ` Flaky: ${flaky.join('; ')} failed once and passed when run again.` : '');
    // Delivered results carry what the checks found, so the runner can queue a fix for failures main already has.
    const withNotes = (r: AttemptResult): AttemptResult => (r.outcome === 'delivered' ? { ...r, ...(flaky.length ? { flaky } : {}), ...(known.length ? { known } : {}) } : r);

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
      // Merging is the last step and needs checks that passed. Anything less waits on a branch for you.
      mode = 'branch';
      why = known.length ? knownWhy() : `the repo has no checks, so it was not merged to ${repo.defaultBranch}`;
    } else if (known.length) {
      why = `checks already fail on ${repo.defaultBranch} without this change (${known.join('; ')}); the change adds no new failures`;
    }
    why += flakyNote();

    const openPr = async (): Promise<AttemptResult> => {
      c.phase('opening a pull request');
      const push = await gitRaw(wt, ['push', '--no-verify', '--force', 'origin', `HEAD:refs/heads/${branch}`]);
      if (push.code !== 0) return { outcome: 'engine-error', reason: 'could not push the branch', detail: tail(push.out, 1500), files, verified };
      const commit = await git(wt, ['rev-parse', 'HEAD']);
      if (!which('gh')) return { outcome: 'delivered', reason: `pushed ${branch}; install gh to open PRs. ${why}`.trim(), branch, commit, files, verified, delivered: 'pr' };
      const body = `${tail(task.prompt, 3000)}\n\n— Autobots task \`${task.id}\`. ${verified ? 'Checks passed.' : known.length ? `Checks already fail on ${repo.defaultBranch} without this change, and it adds no new failures: ${known.join('; ')}.` : 'Not verified: this repo has no checks.'}${flakyNote()}`;
      const r = await run('gh', ['pr', 'create', '--base', repo.defaultBranch, '--head', branch, '--title', task.title.slice(0, 200), '--body', withCoAuthor(body)], { cwd: wt, timeoutMs: 60_000 });
      const url = r.stdout.trim().split('\n').pop() ?? '';
      return { outcome: 'delivered', reason: r.code === 0 ? `opened a pull request. ${why}`.trim() : `pushed ${branch}, but gh pr create failed`, branch, commit, files, verified, delivered: 'pr', ...(r.code === 0 ? { prUrl: url } : { detail: tail(r.out, 800) }) };
    };

    const keepOnBranch = async (detail?: string): Promise<AttemptResult> => {
      keepBranch = true;
      return { outcome: 'delivered', reason: `kept on branch ${branch}: ${why.trim() || 'delivery is set to branch'}`, branch, commit: await git(wt, ['rev-parse', 'HEAD']), files, verified, delivered: 'branch', ...(detail ? { detail } : {}) };
    };

    if (mode === 'branch') return withNotes(await keepOnBranch());
    if (mode === 'pr') return withNotes(await c.lock(async () => stopped() ?? openPr()));

    return withNotes(await c.lock(async (): Promise<AttemptResult> => {
      const early = stopped();
      if (early) return early;
      c.phase('merging to ' + repo.defaultBranch);
      // Merging is the last step. Every way it can fall short keeps the change on its branch instead, at the commit
      // that passed the checks, and the push to the default branch is never forced.
      const passed = await git(wt, ['rev-parse', 'HEAD']);
      const keep = async (reason: string, detail?: string, v = verified): Promise<AttemptResult> => {
        await gitRaw(wt, ['reset', '-q', '--hard', passed]);
        why = reason + flakyNote();
        return { ...(await keepOnBranch(detail)), verified: v };
      };
      for (let i = 0; i < 4; i++) {
        const fetched = await gitRaw(repo.path, ['fetch', 'origin', repo.defaultBranch]);
        if (/couldn't find remote ref|could not find remote ref/i.test(fetched.out) || (await gitRaw(wt, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${repo.defaultBranch}`])).code !== 0) {
          return keep(`origin has no ${repo.defaultBranch} branch to merge into`);
        }
        const rb = await gitRaw(wt, ['rebase', `origin/${repo.defaultBranch}`]);
        if (rb.code !== 0) {
          await gitRaw(wt, ['rebase', '--abort']);
          return keep(`it conflicts with newer work on ${repo.defaultBranch}, so it was not merged`, tail(rb.out, 1200));
        }
        const newBase = await git(wt, ['rev-parse', `origin/${repo.defaultBranch}`]);
        if (newBase !== baseSha) {
          baseSha = newBase;
          const f = await verifyTree();
          const s3 = stopped();
          if (s3) return s3;
          if (f) return keep(`the checks failed on top of newer ${repo.defaultBranch}, so it was not merged`, f.detail);
          if (known.length) return keep(knownWhy(), undefined, false);
        }
        const late = stopped();
        if (late) return late;
        const push = await gitRaw(wt, ['push', '--no-verify', 'origin', `HEAD:${repo.defaultBranch}`]);
        if (push.code === 0) return { outcome: 'delivered', reason: `merged to ${repo.defaultBranch} after the checks passed.${flakyNote()}`.replace(/\.$/, ''), commit: await git(wt, ['rev-parse', 'HEAD']), files, verified, delivered: 'merge' };
        if (/protected|GH006|GH013|rule violations|not allowed/i.test(push.out)) {
          if (repo.github && which('gh')) {
            why = `${repo.defaultBranch} is protected`;
            return openPr();
          }
          return keep(`${repo.defaultBranch} is protected`, tail(push.out, 1200));
        }
        // Anything else (the default branch moved meanwhile, a network error) tries again from the newest default branch.
      }
      return keep(`could not push to ${repo.defaultBranch} after 4 tries`);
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
  return [...(has ? [] : ['-c', `user.name=${AUTOBOTS_NAME}`, '-c', `user.email=${AUTOBOTS_EMAIL}`]), 'commit', '-q', '--no-verify', '-m', msg];
}
