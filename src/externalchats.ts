import { closeSync, existsSync, openSync, readFileSync, readSync, readdirSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { oneLine } from './util.ts';
import type { ChatMessage } from './chats.ts';

// Chats other tools keep on this computer (Claude Code, Codex, Cursor), read from their own session files so the IDE can
// show them. Read-only: nothing here writes to those tools' folders. Cloud-only chats are not on disk, so they are not here.

export type ExternalSource = 'claude' | 'codex' | 'cursor';
export interface ExternalChat { id: string; source: ExternalSource; title: string; updatedAt: number; messages: number; cwd?: string }
interface Entry { id: string; source: ExternalSource; file: string; mtime: number; slug: string; cwd?: string }

const MAX_BYTES = 40 * 1024 * 1024;
export const slugOf = (p: string) => p.replace(/[^A-Za-z0-9]/g, '-').toLowerCase();
const dirs = (p: string) => { try { return readdirSync(p, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { return []; } };
const files = (p: string, ext: string) => { try { return readdirSync(p).filter((f) => f.endsWith(ext)); } catch { return []; } };
const mtimeOf = (f: string) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
const lines = (file: string): any[] => {
  try {
    if (statSync(file).size > MAX_BYTES) return [];
    return readFileSync(file, 'utf8').split('\n').flatMap((l) => { try { return l ? [JSON.parse(l)] : []; } catch { return []; } });
  } catch { return []; }
};
const textOf = (c: unknown): string => typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (b && typeof b === 'object' && typeof (b as any).text === 'string' && ['text', 'input_text', 'output_text'].includes((b as any).type) ? (b as any).text : '')).filter(Boolean).join('\n') : '';
/** Injected context, not something the person typed. */
const noise = (t: string) => !t.trim() || /^\s*<(system-reminder|command-|local-command|environment_context|user_instructions|app-context|permissions|turn_aborted|ide_)/.test(t) || /^# AGENTS\.md/.test(t);
const clean = (t: string) => t.replace(/^# Files pasted by the user:[\s\S]*?## My request:\s*/, '').replace(/^\s*<user_query>\s*/, '').replace(/\s*<\/user_query>\s*$/, '').replace(/\[REDACTED\]/g, '').trim();

/** Every chat file the tools keep, found by walking their folders (stat only, nothing parsed). */
function scan(home = homedir()): Entry[] {
  const out: Entry[] = [];
  const claude = join(home, '.claude', 'projects');
  for (const d of dirs(claude)) for (const f of files(join(claude, d), '.jsonl')) out.push({ id: `claude:${f.slice(0, -6)}`, source: 'claude', file: join(claude, d, f), mtime: mtimeOf(join(claude, d, f)), slug: d.toLowerCase() });
  const codex = join(home, '.codex', 'sessions');
  for (const y of dirs(codex)) for (const m of dirs(join(codex, y))) for (const d of dirs(join(codex, y, m))) for (const f of files(join(codex, y, m, d), '.jsonl')) {
    const p = join(codex, y, m, d, f);
    out.push({ id: `codex:${f.replace(/\.jsonl$/, '').replace(/^rollout-/, '')}`, source: 'codex', file: p, mtime: mtimeOf(p), slug: '' });
  }
  const cursor = join(home, '.cursor', 'projects');
  for (const d of dirs(cursor)) for (const s of dirs(join(cursor, d, 'agent-transcripts'))) {
    const p = join(cursor, d, 'agent-transcripts', s, `${s}.jsonl`);
    if (existsSync(p)) out.push({ id: `cursor:${s}`, source: 'cursor', file: p, mtime: mtimeOf(p), slug: d.toLowerCase() });
  }
  return out;
}

interface Parsed { title: string; log: ChatMessage[]; cwd?: string }
const cache = new Map<string, { mtime: number; v: Parsed }>();
function parse(e: Entry): Parsed {
  const hit = cache.get(e.file);
  if (hit && hit.mtime === e.mtime) return hit.v;
  const log: ChatMessage[] = [];
  let cwd: string | undefined;
  const push = (role: 'user' | 'assistant', raw: string, at: number) => {
    const content = clean(raw);
    if (!content) return;
    const last = log[log.length - 1];
    if (last && last.role === role && role === 'assistant') { last.content += `\n\n${content}`; return; } // one answer spread over several steps
    log.push({ id: createHash('sha1').update(`${e.id}:${log.length}`).digest('hex').slice(0, 10), role, content, at, backend: e.source });
  };
  for (const l of lines(e.file)) {
    const at = Date.parse(l.timestamp) || e.mtime;
    if (e.source === 'claude') {
      if (l.isSidechain || l.isMeta || (l.type !== 'user' && l.type !== 'assistant')) continue;
      cwd ||= l.cwd;
      const t = textOf(l.message?.content);
      if (l.type === 'user' ? !noise(t) : t.trim()) push(l.type, t, at);
    } else if (e.source === 'codex') {
      if (l.type === 'session_meta') cwd = l.payload?.cwd;
      if (l.type !== 'response_item' || l.payload?.type !== 'message') continue;
      const role = l.payload.role, t = textOf(l.payload.content);
      if (role === 'user' && !noise(t)) push('user', t, at);
      else if (role === 'assistant' && t.trim()) push('assistant', t, at);
    } else {
      const role = l.role === 'user' || l.role === 'assistant' ? l.role : null;
      const t = textOf(l.message?.content);
      if (role && t.trim()) push(role, t, e.mtime);
    }
  }
  const first = log.find((m) => m.role === 'user');
  const v = { title: oneLine((first?.content ?? 'Untitled').replace(/\s+/g, ' ').trim(), 60), log, ...(cwd ? { cwd } : {}) };
  cache.set(e.file, { mtime: e.mtime, v });
  return v;
}

const cwds = new Map<string, string | undefined>();
/** A Codex file's folder, from its first line only (the files can be large). */
function codexCwd(e: Entry): string | undefined {
  if (cwds.has(e.file)) return cwds.get(e.file);
  let cwd: string | undefined;
  try {
    const fd = openSync(e.file, 'r');
    try {
      const buf = Buffer.alloc(512 * 1024);
      const n = readSync(fd, buf, 0, buf.length, 0);
      const line = buf.subarray(0, n).toString('utf8').split('\n')[0]!;
      cwd = JSON.parse(line)?.payload?.cwd;
    } finally { closeSync(fd); }
  } catch { /* unreadable or first line too long: not shown */ }
  cwds.set(e.file, cwd);
  return cwd;
}

const inside = (child: string, parent: string) => { const c = child.replace(/\\/g, '/').toLowerCase(), p = parent.replace(/\\/g, '/').toLowerCase().replace(/\/$/, ''); return c === p || c.startsWith(`${p}/`); };

/** Chats from other tools that were run in `repoPath` (or a folder inside it), newest first. */
export function listExternal(repoPath: string, home?: string, limit = 60): ExternalChat[] {
  const slug = slugOf(repoPath);
  const out: ExternalChat[] = [];
  for (const e of scan(home).sort((x, y) => y.mtime - x.mtime)) {
    if (out.length >= limit) break;
    if (e.source !== 'codex' && !(e.slug === slug || e.slug.startsWith(`${slug}-`))) continue;
    if (e.source === 'codex') { // the folder is inside the file: read just the first line before parsing the rest
      const cwd = codexCwd(e);
      if (!cwd || !inside(cwd, repoPath)) continue;
    }
    const p = parse(e);
    if (p.log.length) out.push({ id: e.id, source: e.source, title: p.title, updatedAt: e.mtime, messages: p.log.length, ...(p.cwd ? { cwd: p.cwd } : {}) });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function readExternal(id: string, home?: string): { id: string; source: ExternalSource; title: string; log: ChatMessage[]; updatedAt: number } | undefined {
  const e = scan(home).find((x) => x.id === id);
  if (!e) return undefined;
  const p = parse(e);
  return { id, source: e.source, title: p.title, log: p.log, updatedAt: e.mtime };
}
