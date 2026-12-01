import { FileError, listDir, readText } from '../files.ts';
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
  const repoPath = (name: string | null) => {
    const repo = r.repos.find((x) => x.name === (name ?? ''));
    if (!repo) throw new HttpError(400, 'unknown_repo', `unknown project "${name ?? ''}"`);
    return repo.path;
  };
  return [
    { method: 'GET', path: '/api/files/tree', handle: ({ res, url }) => json(res, 200, { entries: run(() => listDir(repoPath(url.searchParams.get('repo')), url.searchParams.get('path') ?? '')) }) },
    { method: 'GET', path: '/api/files/read', handle: ({ res, url }) => json(res, 200, run(() => readText(repoPath(url.searchParams.get('repo')), url.searchParams.get('path') ?? ''))) },
  ];
}
