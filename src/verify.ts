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
}

export async function install(dir: string, timeoutMs: number, signal: AbortSignal): Promise<string | null> {
  const pm = pmOf(dir);
  const cmd =
    pm === 'pnpm' ? 'pnpm install --frozen-lockfile' : pm === 'yarn' ? 'yarn install --frozen-lockfile' : existsSync(join(dir, 'package-lock.json')) ? 'npm ci --no-audit --no-fund' : 'npm install --no-audit --no-fund';
  const r = await run(cmd, [], { cwd: dir, shell: true, timeoutMs, signal });
  return r.code === 0 ? null : `${cmd} failed: ${tail(r.out, 1500)}`;
}

export async function runChecks(dir: string, checks: string[], timeoutMs: number, signal: AbortSignal, onData: (s: string) => void): Promise<Verdict> {
  for (const c of checks) {
    onData(`$ ${c}\n`);
    const r = await run(c, [], { cwd: dir, shell: true, timeoutMs, signal, onData });
    if (r.code !== 0) return { ran: checks, ok: false, failure: `\`${c}\` ${r.timedOut ? 'timed out' : `exited ${r.code}`}:\n${tail(r.out, 2500)}` };
  }
  return { ran: checks, ok: true };
}
