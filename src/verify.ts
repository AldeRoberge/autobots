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

/** Files whose changes can change what gets installed. */
export const DEP_FILE = /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock)$/;
// The package.json fields an install reads. Name, version, scripts, description and the rest do not change node_modules.
const DEP_KEYS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'peerDependenciesMeta', 'bundleDependencies', 'bundledDependencies', 'overrides', 'resolutions', 'workspaces', 'packageManager', 'pnpm'];

const canon = (v: unknown): string =>
  v && typeof v === 'object' ? (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(',')}}`) : JSON.stringify(v ?? null);

/**
 * Whether two versions of a dependency file install the same thing. A version bump touches package.json and the
 * lockfile's own version, but not one dependency, so it must not cost a full reinstall (or fail on one).
 * Anything unparsable, or a lockfile format autobots does not read, counts as a change.
 */
export function sameDeps(file: string, before: string | null, after: string | null): boolean {
  if (before === after) return true;
  if (before === null || after === null) return false;
  const name = file.split('/').pop()!;
  try {
    const a = JSON.parse(before) as Record<string, unknown>;
    const b = JSON.parse(after) as Record<string, unknown>;
    if (name === 'package.json') {
      const deps = (j: Record<string, unknown>) => canon(Object.fromEntries(DEP_KEYS.filter((k) => k in j).map((k) => [k, j[k]])));
      return deps(a) === deps(b);
    }
    if (name === 'package-lock.json' || name === 'npm-shrinkwrap.json') {
      const strip = (j: Record<string, unknown>) => {
        const { version: _v, ...rest } = j;
        const pk = rest.packages as Record<string, Record<string, unknown>> | undefined;
        if (pk?.['']) {
          const { version: _rv, ...root } = pk[''];
          rest.packages = { ...pk, '': root };
        }
        return canon(rest);
      };
      return strip(a) === strip(b);
    }
  } catch {
    /* not JSON: treat as changed */
  }
  return false;
}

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

export async function install(dir: string, timeoutMs: number, signal: AbortSignal, onData?: (s: string) => void): Promise<string | null> {
  const pm = pmOf(dir);
  const cmd =
    pm === 'pnpm' ? 'pnpm install --frozen-lockfile' : pm === 'yarn' ? 'yarn install --frozen-lockfile' : existsSync(join(dir, 'package-lock.json')) ? 'npm ci --no-audit --no-fund' : 'npm install --no-audit --no-fund';
  onData?.(`$ ${cmd}\n`);
  const r = await run(cmd, [], { cwd: dir, shell: true, timeoutMs, signal, ...(onData ? { onData } : {}) });
  return r.code === 0 ? null : `${cmd} ${r.timedOut ? 'timed out' : `exited ${r.code}`}:\n${tail(r.out, 2500)}`;
}

/**
 * Run each check in order and stop at the first failure. With `rerun`, a check that fails (but did not time out)
 * runs once more: a test that passes the second time is flaky, not broken by the change, and is reported as such.
 */
/** Whether the dependency files differ between two commits in a way an install would notice. */
export async function depsChanged(dir: string, from: string, to: string): Promise<boolean> {
  if (from === to) return false;
  const d = await gitRaw(dir, ['diff', '--name-only', from, to]);
  if (d.code !== 0) return true;
  const show = async (ref: string, f: string) => {
    const r = await gitRaw(dir, ['show', `${ref}:${f}`]);
    return r.code === 0 ? r.stdout : null;
  };
  for (const f of d.stdout.split('\n').map((x) => x.trim()).filter((x) => DEP_FILE.test(x))) {
    if (!sameDeps(f, await show(from, f), await show(to, f))) return true;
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

/** Base-commit results by repo, commit and check: a base commit never changes, so a slow suite runs there only once. */
const baseRuns = new Map<string, BaseRun>();

/**
 * Run one check on commit `sha` in `dir`, then put `dir` back where it was. Null when the base could not be checked out
 * or the run was stopped. It reuses the node_modules already in `dir`, which is what the change was checked with.
 */
export async function runAtBase(dir: string, sha: string, check: string, timeoutMs: number, signal: AbortSignal, onData: (s: string) => void): Promise<BaseRun | null> {
  const root = (await gitRaw(dir, ['rev-parse', '--git-common-dir'])).stdout.trim();
  const key = `${root}\0${sha}\0${check}`;
  const hit = baseRuns.get(key);
  if (hit) {
    onData(`[autobots] \`${check}\` on the base commit ${sha.slice(0, 7)}: ${hit.ok ? 'passed' : 'failed'} (already run for an earlier attempt)\n`);
    return hit;
  }
  const head = (await gitRaw(dir, ['rev-parse', 'HEAD'])).stdout.trim();
  const branch = (await gitRaw(dir, ['symbolic-ref', '-q', '--short', 'HEAD'])).stdout.trim();
  if (!head || (await gitRaw(dir, ['checkout', '-q', '--force', '--detach', sha])).code !== 0) return null;
  try {
    onData(`$ ${check}   (on the base commit ${sha.slice(0, 7)}, without the change)\n`);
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
  /** The check command that failed. */
  failed?: string;
  /** For a failed check: true when it also fails without the change, false when it passes there. Unset when unknown. */
  preexisting?: boolean;
  /** Checks that fail the same way without the change (pre-existing), with the failing tests. */
  known: string[];
  /** Checks that failed once and passed when run again. */
  flaky: string[];
}

const list = (xs: string[], n = 5) => xs.slice(0, n).join('; ') + (xs.length > n ? `; and ${xs.length - n} more` : '');

/**
 * Run the checks, blaming the change only for failures it caused. A check that fails is run on `base` (the commit the
 * change sits on). When it fails there the same way, the failure is pre-existing: it goes in `known` and the remaining
 * checks still run, unless `strict` (a task whose job is to fix that very failure), where it is a failure like any other.
 * Otherwise it runs once more, and a pass then counts as a flaky pass. A timeout is always a failure.
 */
export async function verifyChange(dir: string, checks: string[], base: string | null, timeoutMs: number, signal: AbortSignal, onData: (s: string) => void, opts: { strict?: boolean } = {}): Promise<Checked> {
  const known: string[] = [];
  const flaky: string[] = [];
  for (const c of checks) {
    onData(`$ ${c}\n`);
    const r = await run(c, [], { cwd: dir, shell: true, timeoutMs, signal, onData });
    if (r.code === 0) continue;
    const failure = `\`${c}\` ${r.timedOut ? 'timed out' : `exited ${r.code}`}:\n${tail(r.out, 2500)}`;
    if (r.timedOut || signal.aborted || !base) return { ok: false, failure, failed: c, known, flaky };
    const tests = failuresIn(r.out);
    onData(`\n[autobots] \`${c}\` failed. Running it without the change to see whether the failure is new.\n`);
    const b = await runAtBase(dir, base, c, timeoutMs, signal, onData);
    if (signal.aborted) return { ok: false, failure, failed: c, known, flaky };
    const old = alreadyFailing(tests, b);
    const pre = b ? { preexisting: old } : {};
    if (old) {
      const what = `\`${c}\`${tests.length ? `: ${list(tests)}` : ''}`;
      if (opts.strict) return { ok: false, failure: `${failure}\n\n${what} already fails without this change, and this task has to make it pass.`, failed: c, ...pre, known, flaky };
      known.push(what);
      onData(`\n[autobots] Already failing without the change, so not caused by it: ${what}\n`);
      continue;
    }
    onData(`\n[autobots] Running \`${c}\` once more in case the failure is flaky.\n`);
    const again = await run(c, [], { cwd: dir, shell: true, timeoutMs, signal, onData });
    if (again.code === 0) {
      flaky.push(`\`${c}\`${tests.length ? `: ${list(tests)}` : ''}`);
      onData(`[autobots] \`${c}\` passed on the second run, so the first failure was flaky.\n`);
      continue;
    }
    const fresh = b && !b.ok ? tests.filter((t) => !b.tests.includes(t)) : [];
    const why = b?.ok
      ? `\n\n\`${c}\` passes on the base commit without this change, so the change caused this failure.`
      : fresh.length
        ? `\n\nThese failures are new with this change (the others already fail without it): ${list(fresh, 10)}`
        : '';
    return { ok: false, failure: failure + why, failed: c, ...pre, known, flaky };
  }
  return { ok: true, known, flaky };
}
