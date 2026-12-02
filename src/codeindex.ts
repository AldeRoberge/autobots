import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gitRaw } from './git.ts';

/**
 * A local code search index over every repo autobots knows about: SQLite FTS5 (BM25) over
 * line-based chunks. No network, no embeddings, no extra dependencies. Identifiers are split
 * into words ("parseConfig" is also findable as "parse config"), and file paths are indexed too.
 */

const MAX_FILE = 400_000;
const CHUNK_LINES = 40;
const OVERLAP = 8;
const CHUNK_CHARS = 2400;

const SKIP_EXT = /\.(png|jpe?g|gif|webp|ico|bmp|svgz?|pdf|zip|gz|tgz|7z|rar|jar|war|class|dll|exe|so|dylib|bin|o|a|lib|pyc|woff2?|ttf|otf|eot|mp[34]|mov|avi|wav|ogg|webm|sqlite3?|db|lock|map|min\.js|min\.css|snap)$/i;
const SKIP_NAME = /^(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|go\.sum|composer\.lock)$/;
/** Never indexed, never readable through the tools: these end up in a model's context. */
const SECRETISH = /(^|\/)(\.env(\..*)?|.*\.(pem|key|p12|pfx|keystore|jks)|id_(rsa|dsa|ecdsa|ed25519)|\.npmrc|\.netrc|credentials(\.json)?|keys\.json)$/i;
const SKIP_DIR = /(^|\/)(node_modules|\.git|dist|build|target|vendor|\.next|coverage)\//;

export const isSecretPath = (p: string) => SECRETISH.test(p.replace(/\\/g, '/')) || /(^|\/)\.(ssh|aws|gnupg)\//.test(p.replace(/\\/g, '/'));

export function indexable(path: string): boolean {
  const p = path.replace(/\\/g, '/');
  return !SKIP_EXT.test(p) && !SKIP_NAME.test(p.split('/').pop() ?? '') && !isSecretPath(p) && !SKIP_DIR.test(p);
}

const STOP = new Set(['the', 'a', 'an', 'of', 'to', 'in', 'is', 'it', 'and', 'or', 'for', 'on', 'how', 'what', 'where', 'does', 'do', 'with', 'this', 'that', 'are', 'be']);

/** "parseHTTPConfig_v2" → ["parse", "http", "config", "v2"] */
export function words(s: string): string[] {
  return s
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 1);
}

/** Extra searchable words for a chunk: its path plus its camel/snake-split identifiers. */
function terms(path: string, body: string): string {
  const ids = new Set<string>(words(path));
  for (const m of body.matchAll(/[A-Za-z_][A-Za-z0-9_]{3,}/g)) {
    const id = m[0];
    if (/[a-z][A-Z]|_/.test(id)) for (const w of words(id)) ids.add(w);
    if (ids.size > 400) break;
  }
  return [...ids].join(' ');
}

export function chunkText(text: string): { start: number; end: number; body: string }[] {
  const lines = text.split(/\r?\n/);
  const out: { start: number; end: number; body: string }[] = [];
  let i = 0;
  while (i < lines.length) {
    let j = i;
    let size = 0;
    while (j < lines.length && j - i < CHUNK_LINES && (size < CHUNK_CHARS || j === i)) size += lines[j++]!.length + 1;
    const body = lines.slice(i, j).join('\n');
    if (body.trim()) out.push({ start: i + 1, end: j, body: body.length > CHUNK_CHARS * 2 ? body.slice(0, CHUNK_CHARS * 2) : body });
    if (j >= lines.length) break;
    i = Math.max(j - OVERLAP, i + 1);
  }
  return out;
}

export interface Hit {
  repo: string;
  path: string;
  start: number;
  end: number;
  score: number;
  text: string;
}
export interface RepoRef {
  name: string;
  path: string;
}
export interface IndexStats {
  files: number;
  chunks: number;
  repos: number;
}

const yieldLoop = () => new Promise<void>((r) => setImmediate(r));

export class CodeIndex {
  private db: DatabaseSync;
  private closed = false;

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS repos (name TEXT PRIMARY KEY, path TEXT NOT NULL, indexed_at INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS files (repo TEXT NOT NULL, path TEXT NOT NULL, mtime INTEGER NOT NULL, size INTEGER NOT NULL, PRIMARY KEY (repo, path));
      CREATE TABLE IF NOT EXISTS chunks (id INTEGER PRIMARY KEY, repo TEXT NOT NULL, path TEXT NOT NULL, start INTEGER NOT NULL, end INTEGER NOT NULL, body TEXT NOT NULL, terms TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS chunks_file ON chunks (repo, path);
      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(body, terms, content='chunks', content_rowid='id', tokenize='unicode61');
      CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
        INSERT INTO chunks_fts(rowid, body, terms) VALUES (new.id, new.body, new.terms);
      END;
      CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
        INSERT INTO chunks_fts(chunks_fts, rowid, body, terms) VALUES ('delete', old.id, old.body, old.terms);
      END;
    `);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }

  stats(): IndexStats {
    const n = (sql: string) => (this.db.prepare(sql).get() as { n: number }).n;
    return { files: n('SELECT count(*) n FROM files'), chunks: n('SELECT count(*) n FROM chunks'), repos: n('SELECT count(*) n FROM repos') };
  }

  repos(): { name: string; path: string; indexedAt: number; files: number }[] {
    return (this.db.prepare('SELECT r.name, r.path, r.indexed_at AS indexedAt, (SELECT count(*) FROM files f WHERE f.repo = r.name) AS files FROM repos r ORDER BY r.name').all() as unknown) as { name: string; path: string; indexedAt: number; files: number }[];
  }

  repoPath(name: string): string | null {
    const r = this.db.prepare('SELECT path FROM repos WHERE name = ?').get(name) as { path: string } | undefined;
    return r?.path ?? null;
  }

  /** Bring one repo's index in line with its working tree (uncommitted edits included). Only changed files are re-read. */
  indexRepo(repo: RepoRef, signal?: AbortSignal): Promise<{ added: number; removed: number; files: number }> {
    // One writer at a time per handle: the transaction is committed and reopened across awaits.
    const next = this.chain.then(() => this.indexRepoNow(repo, signal));
    this.chain = next.catch(() => {});
    return next;
  }

  private chain: Promise<unknown> = Promise.resolve();

  private async indexRepoNow(repo: RepoRef, signal?: AbortSignal): Promise<{ added: number; removed: number; files: number }> {
    if (this.closed) return { added: 0, removed: 0, files: 0 };
    const ls =await gitRaw(repo.path, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
    if (ls.code !== 0) return { added: 0, removed: 0, files: 0 };
    const listed = [...new Set(ls.stdout.split('\0').filter(Boolean))].filter(indexable);
    this.db.prepare('INSERT INTO repos (name, path) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET path = excluded.path').run(repo.name, repo.path);

    const known = new Map<string, { mtime: number; size: number }>();
    for (const r of this.db.prepare('SELECT path, mtime, size FROM files WHERE repo = ?').all(repo.name) as { path: string; mtime: number; size: number }[]) known.set(r.path, r);

    const delChunks = this.db.prepare('DELETE FROM chunks WHERE repo = ? AND path = ?');
    const delFile = this.db.prepare('DELETE FROM files WHERE repo = ? AND path = ?');
    const putFile = this.db.prepare('INSERT OR REPLACE INTO files (repo, path, mtime, size) VALUES (?, ?, ?, ?)');
    const putChunk = this.db.prepare('INSERT INTO chunks (repo, path, start, end, body, terms) VALUES (?, ?, ?, ?, ?, ?)');

    let added = 0;
    let removed = 0;
    const seen = new Set<string>();
    let batch = 0;
    this.db.exec('BEGIN');
    try {
      for (const path of listed) {
        if (signal?.aborted || this.closed) break;
        let st;
        try {
          st = lstatSync(join(repo.path, path));
        } catch {
          continue; // tracked but deleted in the working tree: not seen, so it is pruned below
        }
        seen.add(path);
        if (!st.isFile() || st.size > MAX_FILE) continue;
        const mtime = Math.floor(st.mtimeMs);
        const old = known.get(path);
        if (old && old.mtime === mtime && old.size === st.size) continue;
        let text: string;
        try {
          const buf = readFileSync(join(repo.path, path));
          if (buf.subarray(0, 8000).includes(0)) continue; // binary
          text = buf.toString('utf8');
        } catch {
          continue;
        }
        delChunks.run(repo.name, path);
        for (const c of chunkText(text)) putChunk.run(repo.name, path, c.start, c.end, c.body, terms(path, c.body));
        putFile.run(repo.name, path, mtime, st.size);
        added++;
        if (++batch % 40 === 0) {
          this.db.exec('COMMIT');
          await yieldLoop(); // keep the runner's event loop responsive on big repos
          if (this.closed) return { added, removed, files: seen.size };
          this.db.exec('BEGIN');
        }
      }
      if (!signal?.aborted) {
        for (const path of known.keys()) {
          if (seen.has(path)) continue;
          delChunks.run(repo.name, path);
          delFile.run(repo.name, path);
          removed++;
        }
        this.db.prepare('UPDATE repos SET indexed_at = ? WHERE name = ?').run(Date.now(), repo.name);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        /* no open transaction */
      }
      throw e;
    }
    return { added, removed, files: seen.size };
  }

  /** Index every repo, drop repos that are no longer known. One bad repo never stops the rest. */
  async indexAll(repos: RepoRef[], signal?: AbortSignal, onRepo?: (name: string, i: number) => void): Promise<{ added: number; removed: number }> {
    let added = 0;
    let removed = 0;
    const names = new Set(repos.map((r) => r.name));
    for (const r of this.repos()) {
      if (names.has(r.name)) continue;
      for (const t of ['chunks', 'files', 'repos']) this.db.prepare(`DELETE FROM ${t} WHERE ${t === 'repos' ? 'name' : 'repo'} = ?`).run(r.name);
    }
    for (const [i, r] of repos.entries()) {
      if (signal?.aborted || this.closed) break;
      onRepo?.(r.name, i);
      try {
        const x = await this.indexRepo(r, signal);
        added += x.added;
        removed += x.removed;
      } catch {
        /* a locked or vanished repo is retried on the next pass */
      }
    }
    return { added, removed };
  }

  /** BM25 search. `query` is free text or identifiers; results are the best-matching chunks. */
  search(query: string, o: { repo?: string; path?: string; limit?: number } = {}): Hit[] {
    const ws = [...new Set(words(query).filter((w) => !STOP.has(w)))].slice(0, 12);
    if (!ws.length) return [];
    const match = ws.map((w) => (w.length >= 4 ? `"${w}"*` : `"${w}"`)).join(' OR ');
    const limit = Math.min(Math.max(o.limit ?? 8, 1), 30);
    const args: (string | number)[] = [match];
    let sql = 'SELECT c.repo, c.path, c.start, c.end, c.body, bm25(chunks_fts, 1.0, 0.6) AS s FROM chunks_fts JOIN chunks c ON c.id = chunks_fts.rowid WHERE chunks_fts MATCH ?';
    if (o.repo) {
      sql += ' AND c.repo = ?';
      args.push(o.repo);
    }
    if (o.path) {
      sql += " AND c.path LIKE ? ESCAPE '\\'";
      args.push(o.path.replace(/[\\%_]/g, '\\$&') + '%');
    }
    // Over-fetch, then keep at most 2 chunks per file so one big file cannot fill the page.
    sql += ' ORDER BY s LIMIT ?';
    args.push(limit * 4);
    const rows = this.db.prepare(sql).all(...args) as { repo: string; path: string; start: number; end: number; body: string; s: number }[];
    const perFile = new Map<string, number>();
    const out: Hit[] = [];
    for (const r of rows) {
      const k = `${r.repo}/${r.path}`;
      const n = perFile.get(k) ?? 0;
      if (n >= 2) continue;
      perFile.set(k, n + 1);
      out.push({ repo: r.repo, path: r.path, start: r.start, end: r.end, score: Math.round(-r.s * 100) / 100, text: r.body });
      if (out.length >= limit) break;
    }
    return out;
  }

  /** Files whose path contains `part` (case-insensitive). */
  findFiles(part: string, o: { repo?: string; limit?: number } = {}): { repo: string; path: string }[] {
    const like = '%' + part.replace(/[\\%_]/g, '\\$&') + '%';
    const limit = Math.min(Math.max(o.limit ?? 50, 1), 200);
    const sql = `SELECT repo, path FROM files WHERE path LIKE ? ESCAPE '\\'${o.repo ? ' AND repo = ?' : ''} ORDER BY length(path), path LIMIT ?`;
    const args: (string | number)[] = o.repo ? [like, o.repo, limit] : [like, limit];
    return this.db.prepare(sql).all(...args) as { repo: string; path: string }[];
  }
}
