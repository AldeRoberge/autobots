import { existsSync, lstatSync, readFileSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { gitRaw } from './git.ts';
import { run, tail } from './util.ts';

type PM = 'npm' | 'pnpm' | 'yarn';
const pmOf = (dir: string): PM => (existsSync(join(dir, 'pnpm-lock.yaml')) ? 'pnpm' : existsSync(join(dir, 'yarn.lock')) ? 'yarn' : 'npm');

/** Checks for a checkout: package.json scripts, pytest, go, cargo. Empty = nothing to verify with. */
export function detectChecks(dir: string): string[] {
  const checks: string[] = [];
  const pj = join(dir, 'package.json');
  if (existsSync(pj)) {
    try {
      const scripts = (JSON.parse(readFileSync(pj, 'utf8')).scripts ?? {}) as Record<string, string>;
      const pm = pmOf(dir);
      for (const s of ['typecheck', 'lint', 'test']) {
        const body = scripts[s];
        if (body && !/no test specified/.test(body)) checks.push(`${pm} run ${s}`);
      }
    } catch {
      /* unreadable package.json: no node checks */
    }
  }
  if (existsSync(join(dir, 'pytest.ini')) || existsSync(join(dir, 'tests')) && existsSync(join(dir, 'pyproject.toml'))) checks.push('python -m pytest -q');
  if (existsSync(join(dir, 'go.mod'))) checks.push('go test ./...');
  if (existsSync(join(dir, 'Cargo.toml'))) checks.push('cargo test');
  return checks;
}

export const usesNode = (checks: string[]) => checks.some((c) => /^(npm|pnpm|yarn) /.test(c));

/** Link the main checkout's node_modules into a worktree so engines can run code. Never used when deps changed. */
export function linkModules(main: string, wt: string) {
  const src = join(main, 'node_modules');
  const dst = join(wt, 'node_modules');
  if (existsSync(src) && !existsSync(dst) && existsSync(join(wt, 'package.json'))) {
    try {
      symlinkSync(src, dst, 'junction');
    } catch {
      /* engines work without it */
    }
  }
}

/** Remove only the link, never the target. Must run before any worktree removal or install. */
export function unlinkModules(wt: string) {
  const p = join(wt, 'node_modules');
  try {
    if (lstatSync(p).isSymbolicLink()) {
      try {
        rmdirSync(p);
      } catch {
        unlinkSync(p);
      }
    }
  } catch {
    /* not there */
  }
}

export async function install(dir: string, timeoutMs: number, signal: AbortSignal): Promise<string | null> {
  const pm = pmOf(dir);
  const cmd =
    pm === 'pnpm' ? 'pnpm install --frozen-lockfile' : pm === 'yarn' ? 'yarn install --frozen-lockfile' : existsSync(join(dir, 'package-lock.json')) ? 'npm ci --no-audit --no-fund' : 'npm install --no-audit --no-fund';
  const r = await run(cmd, [], { cwd: dir, shell: true, timeoutMs, signal });
  return r.code === 0 ? null : `${cmd} ${r.timedOut ? 'timed out' : `exited ${r.code}`}: ${tail(r.out, 1500)}`;
}

const MANIFEST = /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock)$/;
const JSON_MANIFEST = /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json)$/;
const DEP_KEYS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'bundleDependencies', 'bundledDependencies', 'overrides', 'resolutions', 'workspaces', 'packageManager', 'pnpm'];

/** The part of a package.json or npm lockfile that decides what an install puts in node_modules. */
export function installRelevant(file: string, text: string): string {
  const j = JSON.parse(text);
  if (/(^|\/)package\.json$/.test(file)) return JSON.stringify(DEP_KEYS.map((k) => j[k] ?? null));
  delete j.version;
  if (j.packages?.['']) delete j.packages[''].version;
  return JSON.stringify(j);
}

/**
 * Whether going from `from` to `to` changed the dependencies, so node_modules must be reinstalled.
 * Bumping the project's own version (package.json and the lockfile's root entry) does not.
 */
export async function depsChanged(dir: string, from: string, to: string): Promise<boolean> {
  const d = await gitRaw(dir, ['diff', '--name-only', from, to]);
  if (d.code !== 0) return true;
  for (const f of d.stdout.split('\n').map((x) => x.trim()).filter((x) => MANIFEST.test(x))) {
    if (!JSON_MANIFEST.test(f)) return true;
    const [a, b] = await Promise.all([gitRaw(dir, ['show', `${from}:${f}`]), gitRaw(dir, ['show', `${to}:${f}`])]);
    if (a.code !== 0 || b.code !== 0) return true;
    try {
      if (installRelevant(f, a.stdout) !== installRelevant(f, b.stdout)) return true;
    } catch {
      return true;
    }
  }
  return false;
}

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/g;

/**
 * The failing tests or errors a check printed, normalised so two runs can be compared
 * (vitest, jest, node --test/TAP, pytest, go, cargo, tsc). Empty when the output is not understood.
 */
export function failuresIn(out: string): string[] {
  const found = new Set<string>();
  const add = (s: string) => {
    const t = s.replace(/\s+/g, ' ').replace(/\s+\(?\d+(\.\d+)?\s*m?s\)?$/, '').trim();
    if (t) found.add(t);
  };
  for (const raw of out.replace(ANSI, '').split(/\r?\n/)) {
    const l = raw.trim();
    let m: RegExpExecArray | null;
    if ((m = /^FAIL\s+(\S.*)$/.exec(l))) add(m[1]!); // vitest / jest: FAIL  src/x.test.ts > suite > name
    else if ((m = /^●\s+(.+›.+)$/.exec(l))) add(m[1]!); // jest: ● suite › name
    else if ((m = /^not ok \d+ - (.+?)(\s+#.*)?$/.exec(l))) add(m[1]!); // TAP, node --test
    else if ((m = /^✖\s+(.+)$/.exec(l)) && !/^failing tests:?$/.test(m[1]!)) add(m[1]!); // node --test spec reporter
    else if ((m = /^FAILED\s+(\S+::\S+)/.exec(l))) add(m[1]!); // pytest
    else if ((m = /^--- FAIL: (\S+)/.exec(l))) add(m[1]!); // go
    else if ((m = /^test (\S+) \.\.\. FAILED$/.exec(l))) add(m[1]!); // cargo
    else if ((m = /^(.+?)(?:\(\d+,\d+\)|:\d+:\d+)[\s:-]*error (TS\d+): (.*)$/.exec(l))) add(`${m[1]} ${m[2]} ${m[3]}`); // tsc, position dropped
  }
  return [...found].sort();
}

export interface BaseRun {
  ok: boolean;
  tests: string[];
}

/** Base-commit results by commit and check: a base commit never changes, so its checks need running only once. */
const baseRuns = new Map<string, BaseRun>();

/**
 * Run one check on commit `sha` in `dir`, then put `dir` back where it was. Null when the base could not be checked out.
 * It reuses the node_modules already in `dir`, which is what the change was checked with.
 */
export async function runAtBase(dir: string, sha: string, check: string, timeoutMs: number, signal: AbortSignal, onData: (s: string) => void): Promise<BaseRun | null> {
  const key = `${sha}\0${check}`;
  const hit = baseRuns.get(key);
  if (hit) return hit;
  const head = (await gitRaw(dir, ['rev-parse', 'HEAD'])).stdout.trim();
  const branch = (await gitRaw(dir, ['symbolic-ref', '-q', '--short', 'HEAD'])).stdout.trim();
  if (!head || (await gitRaw(dir, ['checkout', '-q', '--force', '--detach', sha])).code !== 0) return null;
  try {
    onData(`$ ${check}   (on the base commit ${sha.slice(0, 7)})\n`);
    const r = await run(check, [], { cwd: dir, shell: true, timeoutMs, signal, onData });
    if (signal.aborted) return null;
    const res = { ok: r.code === 0, tests: failuresIn(r.out) };
    if (!r.timedOut) baseRuns.set(key, res);
    return res;
  } finally {
    await gitRaw(dir, ['checkout', '-q', '--force', ...(branch ? [branch] : ['--detach', head])]);
  }
}

/**
 * Whether a failure is one the base commit already has: the base fails the same check, and every failing test
 * the change shows fails there too. When neither run names its failing tests, the same check failing on both counts.
 */
export function alreadyFailing(change: string[], base: BaseRun | null): boolean {
  if (!base || base.ok) return false;
  if (!change.length) return !base.tests.length;
  return change.every((t) => base.tests.includes(t));
}

export interface Checked {
  ok: boolean;
  failure?: string;
  /** Checks that fail the same way without the change (pre-existing), with the failing tests. */
  known: string[];
  /** Checks that failed once and passed when run again. */
  flaky: string[];
}

const list = (xs: string[], n = 5) => xs.slice(0, n).join('; ') + (xs.length > n ? `; and ${xs.length - n} more` : '');

/**
 * Run the checks, blaming the change only for failures it caused. A check that fails is run on `base` (the commit the
 * change sits on): when it fails there the same way, the failure is pre-existing and is reported in `known` instead.
 * Otherwise it is run once more, and a pass then counts as a flaky pass. A timeout is always a failure.
 */
export async function verifyChange(dir: string, checks: string[], base: string | null, timeoutMs: number, signal: AbortSignal, onData: (s: string) => void): Promise<Checked> {
  const known: string[] = [];
  const flaky: string[] = [];
  for (const c of checks) {
    onData(`$ ${c}\n`);
    const r = await run(c, [], { cwd: dir, shell: true, timeoutMs, signal, onData });
    if (r.code === 0) continue;
    const failure = `\`${c}\` ${r.timedOut ? 'timed out' : `exited ${r.code}`}:\n${tail(r.out, 2500)}`;
    if (r.timedOut || signal.aborted || !base) return { ok: false, failure, known, flaky };
    const tests = failuresIn(r.out);
    onData(`\n[autobots] \`${c}\` failed. Running it without the change to see whether the failure is new.\n`);
    const b = await runAtBase(dir, base, c, timeoutMs, signal, onData);
    if (signal.aborted) return { ok: false, failure, known, flaky };
    if (alreadyFailing(tests, b)) {
      const what = `\`${c}\`${tests.length ? `: ${list(tests)}` : ''}`;
      known.push(what);
      onData(`\n[autobots] Already failing without the change, so not caused by it: ${what}\n`);
      continue;
    }
    onData(`\n[autobots] Running \`${c}\` once more in case the failure is flaky.\n`);
    const again = await run(c, [], { cwd: dir, shell: true, timeoutMs, signal, onData });
    if (again.code === 0) {
      flaky.push(`\`${c}\`${tests.length ? `: ${list(tests)}` : ''}`);
      continue;
    }
    const fresh = b && !b.ok ? tests.filter((t) => !b.tests.includes(t)) : [];
    const why = b?.ok
      ? `\n\n\`${c}\` passes on the base commit without this change, so the change caused this failure.`
      : fresh.length
        ? `\n\nThese failures are new with this change (the others already fail without it): ${list(fresh, 10)}`
        : '';
    return { ok: false, failure: failure + why, known, flaky };
  }
  return { ok: true, known, flaky };
}
