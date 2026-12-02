import { git, gitRaw, defaultBranch } from './git.ts';
import { FileError, safeJoin } from './files.ts';

// What an agent changed in a project or task worktree: the file list and one file's unified diff.

const clean = (p: string) => p.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');

export interface Change {
  path: string;
  /** A added, M modified, D deleted, R renamed, U untracked. */
  status: 'A' | 'M' | 'D' | 'R' | 'U';
}

/** The commit changes are measured against: where this branch left the default branch (or HEAD if unrelated). */
async function baseOf(root: string): Promise<string> {
  const def = await defaultBranch(root);
  for (const ref of [`origin/${def}`, def]) {
    const r = await gitRaw(root, ['merge-base', ref, 'HEAD']);
    if (r.code === 0 && r.stdout.trim()) return r.stdout.trim();
  }
  return 'HEAD';
}

/** Files this branch changed (committed or not) plus untracked ones: what the agent did in a worktree. */
export async function changedFiles(root: string): Promise<Change[]> {
  const base = await baseOf(root);
  const out = await git(root, ['diff', '--name-status', '-z', '--no-renames', base]).catch(() => '');
  const seen = new Map<string, Change>();
  const f = out.split('\0').filter(Boolean);
  for (let i = 0; i + 1 < f.length; i += 2) {
    const code = f[i]![0];
    seen.set(f[i + 1]!, { path: f[i + 1]!, status: code === 'A' ? 'A' : code === 'D' ? 'D' : 'M' });
  }
  const untracked = await git(root, ['ls-files', '-z', '--others', '--exclude-standard']).catch(() => '');
  for (const p of untracked.split('\0').filter(Boolean)) if (!seen.has(p)) seen.set(p, { path: p, status: 'U' });
  return [...seen.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** A unified diff of one file against the same base; untracked files diff against nothing. */
export async function fileDiff(root: string, rel: string): Promise<string> {
  const path = clean(rel);
  if (path.split('/').some((x) => x === '..' || x.toLowerCase() === '.git')) throw new FileError('outside', 'that path is outside the project');
  const base = await baseOf(root);
  const r = await gitRaw(root, ['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', base, '--', path]);
  if (r.stdout.trim()) return r.stdout.slice(0, 2_000_000);
  const untracked = (await git(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', path]).catch(() => '')).split('\0').includes(path);
  if (!untracked) return '';
  const full = safeJoin(root, path);
  const none = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const d = await gitRaw(root, ['diff', '--no-color', '--no-index', '--', none, full]);
  return d.stdout.slice(0, 2_000_000);
}
