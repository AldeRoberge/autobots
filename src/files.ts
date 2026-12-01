// Read-only file browsing for the IDE view: list a folder, read a text file, always inside one project folder.
import { readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

/** Folders never listed: git internals and installed dependencies. */
export const HIDDEN_DIRS = new Set(['.git', 'node_modules']);
/** Largest file the viewer returns; bigger files are cut to this many bytes. */
export const MAX_READ = 512 * 1024;

export class FileError extends Error {
  readonly code: 'outside' | 'missing' | 'not_dir' | 'not_file';
  constructor(code: 'outside' | 'missing' | 'not_dir' | 'not_file', message: string) {
    super(message);
    this.code = code;
  }
}

export interface FileEntry { name: string; path: string; dir: boolean; size: number }
export interface FileView { path: string; size: number; binary: boolean; truncated: boolean; lines: number; text: string }

/** Resolve `rel` inside `root` (following symlinks), or throw when it would leave the project folder. */
export function safeJoin(root: string, rel: string): string {
  const base = realpathSync(root);
  const full = resolve(base, rel.replace(/^[\\/]+/, ''));
  let real: string;
  try {
    real = realpathSync(full);
  } catch {
    throw new FileError('missing', `no such path "${rel}"`);
  }
  const r = relative(base, real);
  if (r === '..' || r.startsWith('..' + sep) || isAbsolute(r)) throw new FileError('outside', 'that path is outside the project');
  if (r.split(sep).some((p) => HIDDEN_DIRS.has(p))) throw new FileError('outside', 'that folder is not browsable');
  return real;
}

const posix = (p: string) => p.split(sep).join('/');

/** The entries of a folder: folders first, then files, each sorted by name. `rel` is '' for the project root. */
export function listDir(root: string, rel = ''): FileEntry[] {
  const dir = safeJoin(root, rel);
  if (!statSync(dir).isDirectory()) throw new FileError('not_dir', `"${rel}" is not a folder`);
  const base = realpathSync(root);
  const out: FileEntry[] = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (HIDDEN_DIRS.has(d.name)) continue;
    const full = join(dir, d.name);
    let st;
    try {
      safeJoin(root, relative(base, full)); // a link that leaves the project is not listed
      st = statSync(full); // follows symlinks; a broken link is skipped
    } catch {
      continue;
    }
    out.push({ name: d.name, path: posix(relative(base, full)), dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size });
  }
  return out.sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name));
}

/** A text file's contents for the code viewer. Binary files come back without text; large ones are cut at MAX_READ. */
export function readText(root: string, rel: string): FileView {
  const file = safeJoin(root, rel);
  const st = statSync(file);
  if (!st.isFile()) throw new FileError('not_file', `"${rel}" is not a file`);
  const buf = readFileSync(file);
  const head = buf.subarray(0, Math.min(buf.length, 8000));
  const path = posix(relative(realpathSync(root), file));
  if (head.includes(0)) return { path, size: st.size, binary: true, truncated: false, lines: 0, text: '' };
  const truncated = buf.length > MAX_READ;
  const text = buf.subarray(0, MAX_READ).toString('utf8');
  return { path, size: st.size, binary: false, truncated, lines: text.split('\n').length, text };
}
