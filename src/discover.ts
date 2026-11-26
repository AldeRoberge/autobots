import { readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Config } from './config.ts';
import { defaultBranch, gitRaw, hasOrigin } from './git.ts';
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
      const origin = await hasOrigin(path);
      const url = origin ? (await gitRaw(path, ['remote', 'get-url', 'origin'])).stdout.trim() : '';
      return {
        name,
        path,
        defaultBranch: await defaultBranch(path),
        hasOrigin: origin,
        github: /github\.com/.test(url),
        deliver: rc.deliver ?? cfg.deliver,
        ci: rc.ci ?? cfg.ci,
        ...(rc.verify ? { verify: rc.verify } : {}),
        ...(rc.engines ? { engines: rc.engines } : {}),
      };
    }),
  );
  return repos.filter((r): r is Repo => !!r).sort((a, b) => a.name.localeCompare(b.name));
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
  for (const f of FILES) {
    const r = await gitRaw(repo.path, ['show', `${ref}:${f}`]);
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
