import { readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { deployConfig, type Config } from './config.ts';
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
