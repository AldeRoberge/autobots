import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { CodeIndex, isSecretPath, type RepoRef } from './codeindex.ts';

/** Local tools every engine can use. One definition serves the MCP server and the built-in api engine. */
export interface LocalTool {
  name: string;
  description: string;
  /** JSON-schema `properties`; names listed in `required` must be given. */
  props: Record<string, { type: 'string' | 'number'; description: string }>;
  required: string[];
  run(args: Record<string, unknown>): Promise<string> | string;
}

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v));
const num = (v: unknown) => (typeof v === 'number' ? v : Number(v));

export interface ToolEnv {
  index: CodeIndex;
  /** Repos to (re)index on demand. */
  repos: () => Promise<RepoRef[]> | RepoRef[];
  /** Repo to search first when the caller does not name one. */
  defaultRepo?: string;
}

function resolveInRepo(env: ToolEnv, repo: string, path: string): string {
  const root = env.index.repoPath(repo);
  if (!root) throw new Error(`unknown repo "${repo}" (see list_repos)`);
  const abs = resolve(root, path || '.');
  const rel = relative(resolve(root), abs);
  if (rel.startsWith('..') || resolve(root, rel) !== abs) throw new Error('path escapes the repo');
  const top = rel.split(sep);
  if (top.includes('.git') || top.includes('node_modules')) throw new Error('that folder is off limits');
  if (isSecretPath(rel)) throw new Error('that file may hold secrets and is off limits');
  return abs;
}

export function localTools(env: ToolEnv): LocalTool[] {
  return [
    {
      name: 'search_code',
      description:
        'Search the local code index (all of the user\'s repos) for the code most relevant to a query: identifiers, error messages, file names or plain words. Returns ranked snippets with repo, path and line range. Use it before reading files.',
      props: {
        query: { type: 'string', description: 'Words or identifiers to look for, e.g. "retry backoff" or "parseConfig".' },
        repo: { type: 'string', description: 'Limit to one repo (name from list_repos). Optional.' },
        path: { type: 'string', description: 'Limit to paths starting with this prefix, e.g. "src/". Optional.' },
        limit: { type: 'number', description: 'Max results, default 8.' },
      },
      required: ['query'],
      run(a) {
        const q = str(a.query);
        const repo = str(a.repo) || env.defaultRepo || undefined;
        let hits = env.index.search(q, { ...(repo ? { repo } : {}), ...(str(a.path) ? { path: str(a.path) } : {}), ...(a.limit ? { limit: num(a.limit) } : {}) });
        let note = '';
        // A default repo is a preference, not a wall: fall back to everything when it has nothing.
        if (!hits.length && repo && !str(a.repo)) {
          hits = env.index.search(q, { ...(str(a.path) ? { path: str(a.path) } : {}), ...(a.limit ? { limit: num(a.limit) } : {}) });
          note = `(nothing in ${repo}; searched all repos)\n`;
        }
        if (!hits.length) return env.index.stats().chunks ? 'no matches' : 'the index is empty; call reindex_code first';
        return (
          note +
          hits
            .map((h) => `${h.repo}/${h.path}:${h.start}-${h.end}  (score ${h.score})\n${h.text.length > 1400 ? h.text.slice(0, 1400) + '\n…' : h.text}`)
            .join('\n\n---\n')
        );
      },
    },
    {
      name: 'list_repos',
      description: 'List the repos in the local code index with their paths and file counts.',
      props: {},
      required: [],
      run() {
        const r = env.index.repos();
        return r.length ? r.map((x) => `${x.name}  ${x.path}  (${x.files} files${x.indexedAt ? '' : ', not indexed yet'})`).join('\n') : 'no repos indexed yet; call reindex_code';
      },
    },
    {
      name: 'find_files',
      description: 'Find files by part of their path (case-insensitive), across repos or in one repo.',
      props: {
        name: { type: 'string', description: 'Part of the path, e.g. "runner.ts" or "test/".' },
        repo: { type: 'string', description: 'Limit to one repo. Optional.' },
      },
      required: ['name'],
      run(a) {
        const r = env.index.findFiles(str(a.name), str(a.repo) ? { repo: str(a.repo) } : {});
        return r.length ? r.map((f) => `${f.repo}/${f.path}`).join('\n') : 'no matching files';
      },
    },
    {
      name: 'read_repo_file',
      description: 'Read a file (or a line range) from any indexed repo, as it is in the user\'s checkout. Directories are listed instead. Secret files such as .env are refused.',
      props: {
        repo: { type: 'string', description: 'Repo name from list_repos.' },
        path: { type: 'string', description: 'Path inside the repo; "." lists the root.' },
        start: { type: 'number', description: 'First line (1-based). Optional.' },
        end: { type: 'number', description: 'Last line. Optional.' },
      },
      required: ['repo', 'path'],
      run(a) {
        const abs = resolveInRepo(env, str(a.repo), str(a.path));
        if (!existsSync(abs)) throw new Error('no such file');
        if (statSync(abs).isDirectory()) {
          return readdirSync(abs)
            .filter((n) => n !== '.git' && n !== 'node_modules' && !isSecretPath(n))
            .map((n) => (statSync(join(abs, n)).isDirectory() ? n + '/' : n))
            .join('\n');
        }
        if (statSync(abs).size > 2_000_000) throw new Error('file is too large to read whole');
        const lines = readFileSync(abs, 'utf8').split(/\r?\n/);
        const s = Math.max(1, a.start ? num(a.start) : 1);
        const e = Math.min(lines.length, a.end ? num(a.end) : s + 399);
        const body = lines.slice(s - 1, e).map((l, i) => `${s + i}\t${l}`).join('\n');
        return `${str(a.repo)}/${str(a.path)} lines ${s}-${e} of ${lines.length}\n${body.length > 30_000 ? body.slice(0, 30_000) + '\n…' : body}`;
      },
    },
    {
      name: 'reindex_code',
      description: 'Refresh the code index from disk (only changed files are re-read). Do this if search results look stale.',
      props: { repo: { type: 'string', description: 'Only this repo. Optional.' } },
      required: [],
      async run(a) {
        const all = await env.repos();
        const pick = str(a.repo) ? all.filter((r) => r.name === str(a.repo)) : all;
        if (!pick.length) throw new Error(str(a.repo) ? `unknown repo "${str(a.repo)}"` : 'no repos found');
        const r = str(a.repo) ? await env.index.indexRepo(pick[0]!) : await env.index.indexAll(pick);
        const s = env.index.stats();
        return `reindexed: ${r.added} files updated, ${r.removed} removed; index holds ${s.files} files in ${s.repos} repos`;
      },
    },
  ];
}

/** OpenAI-style function definitions, for the built-in api engine. */
export function toFunctionDefs(tools: LocalTool[]) {
  return tools.map((t) => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: { type: 'object', properties: t.props, required: t.required } },
  }));
}
