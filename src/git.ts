import { run, type RunResult } from './util.ts';

export class GitError extends Error {}

const ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GCM_INTERACTIVE: 'never' };

export function gitRaw(cwd: string, args: string[], timeoutMs = 120_000, input?: string, onData?: (chunk: string) => void): Promise<RunResult> {
  return run('git', args, { cwd, timeoutMs, env: ENV, ...(input === undefined ? {} : { input }), ...(onData ? { onData } : {}) });
}

/** Run git, return trimmed stdout, throw GitError on failure. */
export async function git(cwd: string, args: string[], timeoutMs = 120_000, input?: string): Promise<string> {
  const r = await gitRaw(cwd, args, timeoutMs, input);
  if (r.code !== 0) throw new GitError(`git ${args.slice(0, 3).join(' ')}: ${r.out.trim().slice(-600)}`);
  return r.stdout.trim();
}

export const gitOk = async (cwd: string, args: string[]) => (await gitRaw(cwd, args)).code === 0;

/** Default branch: origin/HEAD, else main/master, else current. */
export async function defaultBranch(cwd: string): Promise<string> {
  const sym = await gitRaw(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (sym.code === 0) return sym.stdout.trim().replace(/^origin\//, '');
  for (const b of ['main', 'master']) {
    if (await gitOk(cwd, ['rev-parse', '--verify', '-q', `refs/heads/${b}`])) return b;
  }
  const cur = await gitRaw(cwd, ['branch', '--show-current']);
  return cur.stdout.trim() || 'main';
}

export const hasOrigin = async (cwd: string) => (await gitRaw(cwd, ['remote', 'get-url', 'origin'])).code === 0;
