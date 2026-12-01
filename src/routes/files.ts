import { changedFiles, fileDiff } from '../changes.ts';
import { FileError, listDir, readText } from '../files.ts';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { HttpError, json, type Route } from '../http.ts';
import type { ServerCtx } from './context.ts';

// Read-only project browsing for the IDE view's code viewer (docs/chat-api.md#files).
export function fileRoutes(s: ServerCtx): Route[] {
  const { r } = s;
  const run = <T>(f: () => T): T => {
    try {
      return f();
    } catch (e) {
      if (e instanceof FileError) throw new HttpError(e.code === 'missing' ? 404 : 400, e.code === 'missing' ? 'no_such_file' : 'bad_path', e.message);
      throw e;
    }
  };
  const repoPath = (name: string | null, taskId?: string | null) => {
    const repo = r.repos.find((x) => x.name === (name ?? ''));
    if (!repo) throw new HttpError(400, 'unknown_repo', `unknown project "${name ?? ''}"`);
    if (taskId) {
      const wt = join(s.cfg.home, 'wt', `${repo.name.replace(/[^\w.-]/g, '_')}-${s.need(taskId).id}`);
      if (existsSync(wt)) return wt;
    }
    return repo.path;
  };
  return [
    { method: 'GET', path: '/api/files/tree', handle: ({ res, url }) => json(res, 200, { entries: run(() => listDir(repoPath(url.searchParams.get('repo')), url.searchParams.get('path') ?? '')) }) },
    { method: 'GET', path: '/api/files/read', handle: ({ res, url }) => json(res, 200, run(() => readText(repoPath(url.searchParams.get('repo')), url.searchParams.get('path') ?? ''))) },
    { method: 'GET', path: '/api/files/changes', handle: async ({ res, url }) => json(res, 200, { files: await changedFiles(repoPath(url.searchParams.get('repo'), url.searchParams.get('task'))) }) },
    { method: 'GET', path: '/api/files/diff', handle: async ({ res, url }) => json(res, 200, { diff: await run(() => fileDiff(repoPath(url.searchParams.get('repo'), url.searchParams.get('task')), url.searchParams.get('path') ?? '')) }) },
  ];
}
