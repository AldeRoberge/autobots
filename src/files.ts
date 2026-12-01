import { existsSync } from 'node:fs';
import { readdir, readFile, realpath, stat } from 'node:fs/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { defaultBranch, git, gitRaw } from './git.ts';

// The IDE's work surface: browse a project's files, read one, and see what changed. Everything is read-only and
// confined to one root (a project's clone or a task's worktree); no path can leave it.

export class PathError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const MAX_READ = 512 * 1024;
const HIDDEN_DIRS = new Set(['.git', 'node_modules']);

export interface Entry {
  name: string;
  /** Path relative to the root, always with "/". */
  path: string;
  type: 'dir' | 'file';
  size?: number;
}

/** "/"-separated and without a leading "./" so the UI and git agree on one spelling. */
export const clean = (p: string) => p.replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '');

/**
 * Turn a path the browser sent into an absolute path inside `root`. Throws PathError for anything that escapes
 * (`..`, absolute paths, drive letters, NUL, symlinks pointing outside) or that touches `.git`.
 */
export async function safePath(root: string, rel: string): Promise<string> {
  if (rel.includes('\0')) throw new PathError(400, 'bad path');
  const c = clean(rel);
  if (isAbsolute(rel) || /^[a-zA-Z]:/.test(c) || c.startsWith('/')) throw new PathError(400, 'path must be relative to the project');
  const parts = c.split('/').filter(Boolean);
  if (parts.includes('..')) throw new PathError(400, 'path cannot leave the project');
  if (parts.some((p) => p.toLowerCase() === '.git')) throw new PathError(403, 'the .git folder is not shown');
  const base = await realpath(root);
  const full = resolve(base, ...parts);
  const inside = (p: string) => p === base || p.startsWith(base + sep);
  if (!inside(full)) throw new PathError(400, 'path cannot leave the project');
  if (existsSync(full)) {
    const real = await realpath(full);
    if (!inside(real)) throw new PathError(403, 'that link points outside the project');
    return real;
  }
  throw new PathError(404, 'no such file');
}

/** One folder level (folders first, then files, A to Z). */
export async function listDir(root: string, rel: string): Promise<Entry[]> {
  const dir = await safePath(root, rel);
  if (!(await stat(dir)).isDirectory()) throw new PathError(400, 'not a folder');
  const base = await realpath(root);
  const out: Entry[] = [];
  for (const d of await readdir(dir, { withFileTypes: true })) {
    if (HIDDEN_DIRS.has(d.name)) continue;
    const full = join(dir, d.name);
    const path = clean(relative(base, full));
    if (d.isDirectory()) out.push({ name: d.name, path, type: 'dir' });
    else if (d.isFile()) out.push({ name: d.name, path, type: 'file', size: (await stat(full)).size });
    else if (d.isSymbolicLink()) {
      // A link counts only when it stays inside the project.
      try {
        const real = await realpath(full);
        if (real !== base && !real.startsWith(base + sep)) continue;
        const s = await stat(real);
        out.push(s.isDirectory() ? { name: d.name, path, type: 'dir' } : { name: d.name, path, type: 'file', size: s.size });
      } catch { /* dangling link */ }
    }
  }
  return out.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name, undefined, { numeric: true }) : a.type === 'dir' ? -1 : 1));
}

const LANG: Record<string, string> = {
  '.ts': 'typescript', '.tsx': 'typescript', '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.json': 'json', '.md': 'markdown', '.css': 'css', '.html': 'html', '.py': 'python', '.sh': 'shell', '.ps1': 'powershell',
  '.bat': 'batch', '.yml': 'yaml', '.yaml': 'yaml', '.rs': 'rust', '.go': 'go', '.java': 'java', '.cs': 'csharp', '.c': 'c', '.h': 'c',
  '.cpp': 'cpp', '.sql': 'sql', '.toml': 'toml', '.svg': 'xml', '.xml': 'xml',
};
export const languageOf = (path: string) => LANG[extname(path).toLowerCase()] ?? 'text';

export interface FileView {
  path: string;
  language: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  text: string;
}

/** A file's text for the viewer: cut at 512 KB, and binary files come back without text. */
export async function readFileView(root: string, rel: string): Promise<FileView> {
  const full = await safePath(root, rel);
  const s = await stat(full);
  if (!s.isFile()) throw new PathError(400, 'not a file');
  const path = clean(rel);
  const buf = await readFile(full);
  const head = buf.subarray(0, 8000);
  if (head.includes(0)) return { path, language: 'binary', size: s.size, binary: true, truncated: false, text: '' };
  const truncated = buf.length > MAX_READ;
  return { path, language: languageOf(path), size: s.size, binary: false, truncated, text: buf.subarray(0, MAX_READ).toString('utf8') };
}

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
  await safePath(root, path).catch((e) => { if (!(e instanceof PathError && e.status === 404)) throw e; }); // deleted files are fine
  const base = await baseOf(root);
  const r = await gitRaw(root, ['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', base, '--', path]);
  if (r.stdout.trim()) return r.stdout.slice(0, 2_000_000);
  const untracked = (await git(root, ['ls-files', '-z', '--others', '--exclude-standard', '--', path]).catch(() => '')).split('\0').includes(path);
  if (!untracked) return '';
  const full = await safePath(root, path);
  const none = process.platform === 'win32' ? 'NUL' : '/dev/null';
  const d = await gitRaw(root, ['diff', '--no-color', '--no-index', '--', none, full]);
  return d.stdout.slice(0, 2_000_000);
}
