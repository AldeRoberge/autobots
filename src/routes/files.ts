import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { changedFiles, fileDiff, listDir, PathError, readFileView } from '../files.ts';
import { HttpError, json, type Route } from '../http.ts';
import type { ServerCtx } from './context.ts';

// The IDE work surface API: file tree, file contents, and the changes an agent made. Read-only.
export function fileRoutes(s: ServerCtx): Route[] {
  const { r, cfg } = s;
  /** The folder to browse: a task's worktree while it exists, otherwise the project's clone. */
  const rootOf = (q: URLSearchParams): string => {
    const repo = r.repos.find((x) => x.name === (q.get('repo') ?? ''));
    if (!repo) throw new HttpError(404, 'no_project', `no project named "${q.get('repo') ?? ''}"`);
    const taskId = q.get('task');
    if (taskId) {
      const t = s.need(taskId);
      const wt = join(cfg.home, 'wt', `${repo.name.replace(/[^\w.-]/g, '_')}-${t.id}`);
      if (existsSync(wt)) return wt;
    }
    return repo.path;
  };
  const guard = async <T>(f: () => Promise<T>): Promise<T> => {
    try {
      return await f();
    } catch (e) {
      if (e instanceof PathError) throw new HttpError(e.status, 'bad_path', e.message);
      throw e;
    }
  };
  return [
    { method: 'GET', path: '/api/files/tree', handle: async ({ res, url }) => json(res, 200, { entries: await guard(() => listDir(rootOf(url.searchParams), url.searchParams.get('path') ?? '')) }) },
    { method: 'GET', path: '/api/files/read', handle: async ({ res, url }) => json(res, 200, await guard(() => readFileView(rootOf(url.searchParams), url.searchParams.get('path') ?? ''))) },
    { method: 'GET', path: '/api/files/changes', handle: async ({ res, url }) => json(res, 200, { files: await changedFiles(rootOf(url.searchParams)) }) },
    { method: 'GET', path: '/api/files/diff', handle: async ({ res, url }) => json(res, 200, { diff: await guard(() => fileDiff(rootOf(url.searchParams), url.searchParams.get('path') ?? '')) }) },
  ];
}
