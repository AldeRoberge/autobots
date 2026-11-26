import { existsSync, lstatSync, readFileSync, rmdirSync, symlinkSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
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

export interface Verdict {
  ran: string[];
  ok: boolean;
  failure?: string;
  /** The check that failed. */
  failed?: string;
  /** Checks that failed once and passed when run again. */
  flaky?: string[];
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
export async function runChecks(dir: string, checks: string[], timeoutMs: number, signal: AbortSignal, onData: (s: string) => void, opts: { rerun?: boolean } = {}): Promise<Verdict> {
  const flaky: string[] = [];
  const verdict = (v: Verdict): Verdict => (flaky.length ? { ...v, flaky } : v);
  for (const c of checks) {
    onData(`$ ${c}\n`);
    let r = await run(c, [], { cwd: dir, shell: true, timeoutMs, signal, onData });
    if (r.code !== 0 && opts.rerun && !r.timedOut && !signal.aborted) {
      onData(`\n[autobots] \`${c}\` failed. Running it once more to tell a flaky test from a real failure.\n$ ${c}\n`);
      r = await run(c, [], { cwd: dir, shell: true, timeoutMs, signal, onData });
      if (r.code === 0) {
        onData(`[autobots] \`${c}\` passed on the second run, so the first failure was flaky.\n`);
        flaky.push(c);
        continue;
      }
    }
    if (r.code !== 0) return verdict({ ran: checks, ok: false, failed: c, failure: `\`${c}\` ${r.timedOut ? 'timed out' : `exited ${r.code}`}:\n${tail(r.out, 2500)}` });
  }
  return verdict({ ran: checks, ok: true });
}
