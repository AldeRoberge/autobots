import { readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { deployConfig, envRoots, type Config } from './config.ts';
import { defaultBranch, gitRaw } from './git.ts';
import type { Repo } from './types.ts';

const SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'target', 'vendor']);

function isDir(p: string) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** Every git clone under the roots, two levels deep. */
export function findClones(roots: string[]): string[] {
  const out: string[] = [];
  const walk = (dir: string, depth: number) => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      if (SKIP.has(n) || n.startsWith('.')) continue;
      const p = join(dir, n);
      if (!isDir(p)) continue;
      if (isDir(join(p, '.git'))) out.push(p);
      else if (depth < 2) walk(p, depth + 1);
    }
  };
  for (const r of roots) walk(r, 1);
  return out;
}

export interface ScanOptions {
  /** How many folder levels below each start folder to look (1 = its direct children). */
  maxDepth?: number;
  /** Stop after this many milliseconds; the result so far is returned with `truncated` set. */
  maxMs?: number;
  /** Stop after this many repos. */
  maxRepos?: number;
  signal?: AbortSignal;
  onFound?: (path: string) => void;
  onProgress?: (dirsScanned: number) => void;
}
export interface ScanResult {
  repos: string[];
  dirs: number;
  truncated: boolean;
}

/** Folders never worth walking when hunting for clones (build output, caches, system folders). */
const SCAN_SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'target', 'vendor', 'appdata', 'windows', 'program files', 'program files (x86)', 'programdata', '$recycle.bin', 'system volume information', 'library', 'applications']);

const hasGit = (p: string) => {
  try {
    const s = statSync(join(p, '.git'));
    return s.isDirectory() || s.isFile(); // a .git file marks a worktree or submodule
  } catch {
    return false;
  }
};

/**
 * Find git clones below the start folders. Unlike findClones this goes as deep as asked, understands worktrees,
 * can be stopped (time, count, abort signal) and reports as it goes. A folder holding a clone is not searched further.
 * Async with a yield between folders, so a long scan never freezes the server.
 */
export async function scanForRepos(starts: string[], opt: ScanOptions = {}): Promise<ScanResult> {
  const { maxDepth = 3, maxMs = 30_000, maxRepos = 2000 } = opt;
  const t0 = Date.now();
  const seen = new Set<string>();
  const repos: string[] = [];
  let dirs = 0;
  let truncated = false;
  const stop = () => {
    if (opt.signal?.aborted || Date.now() - t0 > maxMs || repos.length >= maxRepos) truncated = true;
    return truncated;
  };
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (stop()) return;
    let names: import('node:fs').Dirent[];
    try {
      names = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    dirs++;
    if (dirs % 50 === 0) {
      opt.onProgress?.(dirs);
      await new Promise((r) => setImmediate(r)); // let HTTP requests through
    }
    for (const d of names) {
      if (!d.isDirectory() || d.isSymbolicLink() || d.name.startsWith('.') || SCAN_SKIP.has(d.name.toLowerCase())) continue;
      const p = join(dir, d.name);
      if (hasGit(p)) {
        if (!seen.has(p)) {
          seen.add(p);
          repos.push(p);
          opt.onFound?.(p);
        }
      } else if (depth < maxDepth) await walk(p, depth + 1);
      if (stop()) return;
    }
  };
  for (const s of starts) {
    if (!isDir(s)) continue;
    // The start folder may itself be a clone: report it, there is nothing to walk.
    if (hasGit(s)) {
      if (!seen.has(s)) {
        seen.add(s);
        repos.push(s);
        opt.onFound?.(s);
      }
      continue;
    }
    await walk(s, 1);
  }
  opt.onProgress?.(dirs);
  return { repos, dirs, truncated };
}

/** The usual places people keep code, that exist on this computer. */
export function candidateScanRoots(extra: string[] = []): string[] {
  const home = homedir();
  const names = ['GitHub', 'Documents/GitHub', 'Documents/Projects', 'Documents/Code', 'Documents', 'Desktop', 'source', 'source/repos', 'code', 'Code', 'dev', 'Dev', 'projects', 'Projects', 'repos', 'Repos', 'src', 'work', 'workspace', 'git', 'OneDrive/Documents', 'OneDrive/Documents/GitHub', 'OneDrive/Desktop'];
  const out = new Set<string>();
  for (const p of [...extra, ...(envRoots() ?? []), ...names.map((n) => join(home, n))]) if (isDir(p)) out.add(resolve(p));
  if (process.platform === 'win32') {
    for (const drive of 'CDEFGH') for (const n of ['dev', 'code', 'repos', 'projects', 'git', 'GitHub', 'source']) if (isDir(`${drive}:\\${n}`)) out.add(`${drive}:\\${n}`);
  }
  return [...out];
}

/** Every drive root (Windows) or the root folder, for the opt-in whole-computer scan. */
export function driveRoots(): string[] {
  if (process.platform !== 'win32') return [homedir()];
  return [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((d) => `${d}:\\`).filter(isDir);
}

export interface RootSuggestion {
  dir: string;
  count: number;
  sample: string[];
}

/** Group clones by their parent folder: those folders are what `roots` should hold. Biggest first. */
export function suggestRoots(repos: string[]): RootSuggestion[] {
  const by = new Map<string, string[]>();
  for (const p of repos) {
    const dir = dirname(p);
    (by.get(dir) ?? by.set(dir, []).get(dir)!).push(basename(p));
  }
  return [...by.entries()]
    .map(([dir, names]) => ({ dir, count: names.length, sample: names.sort().slice(0, 4) }))
    .sort((a, b) => b.count - a.count || a.dir.localeCompare(b.dir));
}

export async function discoverRepos(cfg: Config): Promise<Repo[]> {
  const paths = findClones(cfg.roots);
  const names = new Map<string, number>();
  for (const p of paths) names.set(basename(p), (names.get(basename(p)) ?? 0) + 1);
  const repos = await Promise.all(
    paths.map(async (path): Promise<Repo | null> => {
      const base = basename(path);
      const name = (names.get(base) ?? 0) > 1 ? `${basename(join(path, '..'))}/${base}` : base;
      const rc = cfg.repos[name] ?? cfg.repos[base] ?? {};
      if (rc.ignore) return null;
      if (!(await gitRaw(path, ['rev-parse', '--verify', '-q', 'HEAD'])).stdout.trim()) return null; // no commits yet: nothing to branch from
      // One call answers both "has origin?" and "what is its URL?" (was two git processes per repo).
      const [remote, branch] = await Promise.all([gitRaw(path, ['remote', 'get-url', 'origin']), defaultBranch(path)]);
      const origin = remote.code === 0;
      const url = origin ? remote.stdout.trim() : '';
      const deploy = deployConfig(rc.deploy);
      return {
        name,
        path,
        defaultBranch: branch,
        hasOrigin: origin,
        ...(remoteSlug(url) ? { remote: remoteSlug(url) } : {}),
        github: /github\.com/.test(url),
        deliver: rc.deliver ?? cfg.deliver,
        ci: rc.ci ?? cfg.ci,
        ...(rc.verify ? { verify: rc.verify } : {}),
        ...(rc.engines ? { engines: rc.engines } : {}),
        ...(deploy ? { deploy } : {}),
      };
    }),
  );
  return repos.filter((r): r is Repo => !!r).sort((a, b) => a.name.localeCompare(b.name));
}

/** "owner/repo" from an origin URL (https or scp-style ssh), or "" when it does not look like one. */
export function remoteSlug(url: string): string {
  const m = /[/:]([^/:]+\/[^/]+?)(?:\.git)?\/?$/.exec(url.trim());
  return m?.[1] ?? '';
}

export interface FileTask {
  title: string;
  prompt: string;
  priority: 1 | 2 | 3;
}

const FILES = ['TASKS.md', 'docs/TASKS.md', 'TODO.md'];

/** Unchecked `- [ ]` items from the default branch's task files (never the dirty working tree). */
export async function readTaskFiles(repo: Repo): Promise<FileTask[]> {
  const ref = repo.hasOrigin ? `origin/${repo.defaultBranch}` : repo.defaultBranch;
  const out: FileTask[] = [];
  // One cheap listing says which task files exist (most repos have none), then only those are read.
  const listed = await gitRaw(repo.path, ['ls-tree', '--name-only', ref, '--', ...FILES]);
  const present = new Set(listed.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean));
  const shown = await Promise.all(FILES.filter((f) => present.has(f)).map((f) => gitRaw(repo.path, ['show', `${ref}:${f}`])));
  for (const r of shown) {
    if (r.code !== 0) continue;
    const lines = r.stdout.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const m = /^(\s*)- \[ \] (.+)$/.exec(lines[i]!);
      if (!m) continue;
      const indent = m[1]!.length;
      const body = [m[2]!.trim()];
      while (i + 1 < lines.length) {
        const nx = lines[i + 1]!;
        const ni = /^(\s*)/.exec(nx)![1]!.length;
        if (nx.trim() === '' || ni <= indent || /^\s*- \[[ x]\]/.test(nx)) break;
        body.push(nx.trim());
        i++;
      }
      const first = body[0]!;
      const pm = /\(p([123])\)\s*$|!(high|low)\s*$/i.exec(first);
      const priority = (pm ? (pm[1] ? Number(pm[1]) : pm[2]!.toLowerCase() === 'high' ? 1 : 3) : 2) as 1 | 2 | 3;
      const title = first.replace(/\s*(\(p[123]\)|!(high|low))\s*$/i, '');
      out.push({ title, prompt: [title, ...body.slice(1)].join('\n'), priority });
    }
  }
  return out;
}
