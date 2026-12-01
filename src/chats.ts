import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ProviderError, type ChatMessage as ModelMessage } from './providers/types.ts';
import { newId, now, oneLine } from './util.ts';

// Chats for the IDE view (docs/chat-api.md): one JSON file per chat in <home>/chats, so a chat survives restarts and a
// broken file loses only itself. The turn logic is here too, with the engines and providers passed in so tests can fake them.

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  at: number;
  backend?: string;
  model?: string;
  ms?: number;
  error?: boolean;
}
export interface ChatSummary {
  id: string;
  repo: string;
  title: string;
  backend: string;
  model?: string;
  createdAt: number;
  updatedAt: number;
  busy: boolean;
  messages: number;
  preview: string;
  archived?: boolean;
}
export interface ChatSession extends ChatSummary {
  log: ChatMessage[];
}
/** What is stored: a session without the fields computed on read. */
type Stored = Omit<ChatSession, 'busy' | 'messages' | 'preview'>;

/** Newest turns that fit in this many characters go to the backend; the stored log stays whole. */
export const HISTORY_CHARS = 60_000;
const SMALL_HISTORY_CHARS = 8_000;
const ID = /^[a-f0-9]{8}$/;

export const titleFrom = (text: string) => oneLine(text.replace(/\s+/g, ' ').trim(), 60) || 'New chat';

/** The turns that fit in `budget` characters, newest kept, always at least the last one. */
export function trimHistory(log: ChatMessage[], budget = HISTORY_CHARS): ChatMessage[] {
  const out: ChatMessage[] = [];
  let n = 0;
  for (let i = log.length - 1; i >= 0; i--) {
    const m = log[i]!;
    if (out.length && n + m.content.length > budget) break;
    out.unshift(m);
    n += m.content.length;
  }
  while (out.length > 1 && out[0]!.role === 'assistant') out.shift();
  return out;
}

/** One prompt holding the conversation, for engines (CLIs) that take a single prompt. */
export function enginePrompt(repo: string, log: ChatMessage[], budget = HISTORY_CHARS): string {
  const turns = trimHistory(log, budget);
  if (turns.length === 1) return turns[0]!.content;
  const head = `You are helping with the project "${repo}", in the current folder. Below is the conversation so far; answer the last message from the user.`;
  return `${head}\n\n${turns.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}:\n${m.content}`).join('\n\n')}\n\nAssistant:`;
}

/** Messages for a model provider (no file access, so the system line says so). */
export function providerMessages(repo: string, log: ChatMessage[], budget = HISTORY_CHARS): ModelMessage[] {
  const system = `You are a coding assistant in a chat about the project "${repo}". You cannot see its files unless the user pastes them. Be concise and use Markdown.`;
  return [{ role: 'system', content: system }, ...trimHistory(log, budget).map((m) => ({ role: m.role, content: m.content }))];
}

export class ChatStore {
  private readonly dir: string;
  private readonly cache = new Map<string, Stored>();
  private readonly running = new Map<string, AbortController>();
  /** Called after every change (create, edit, answer, delete). */
  onChange: (c: { id: string; repo: string; updatedAt: number; busy: boolean; deleted?: boolean }) => void = () => {};

  constructor(home: string) {
    this.dir = join(home, 'chats');
    if (!existsSync(this.dir)) return;
    for (const f of readdirSync(this.dir)) {
      if (!f.endsWith('.json')) continue;
      try {
        const c = JSON.parse(readFileSync(join(this.dir, f), 'utf8')) as Stored;
        if (ID.test(c.id) && Array.isArray(c.log)) this.cache.set(c.id, c);
      } catch {
        /* a damaged file is skipped, not fatal */
      }
    }
  }

  private save(c: Stored) {
    mkdirSync(this.dir, { recursive: true });
    const f = join(this.dir, `${c.id}.json`);
    writeFileSync(`${f}.tmp`, JSON.stringify(c));
    renameSync(`${f}.tmp`, f);
    this.cache.set(c.id, c);
    this.onChange({ id: c.id, repo: c.repo, updatedAt: c.updatedAt, busy: this.busy(c.id) });
  }

  busy = (id: string) => this.running.has(id);

  private view(c: Stored): ChatSession {
    const last = c.log.at(-1);
    return { ...c, busy: this.busy(c.id), messages: c.log.length, preview: last ? oneLine(last.content.replace(/\s+/g, ' '), 120) : '' };
  }
  summary(c: ChatSession | Stored): ChatSummary {
    const { log: _log, ...rest } = this.view(c as Stored);
    return rest;
  }

  get(id: string): ChatSession | undefined {
    const c = this.cache.get(id);
    return c ? this.view(c) : undefined;
  }

  list(o: { repo?: string; q?: string; archived?: boolean; limit?: number } = {}): ChatSummary[] {
    const q = o.q?.toLowerCase();
    return [...this.cache.values()]
      .filter((c) => (!o.repo || c.repo === o.repo) && !!c.archived === !!o.archived && (!q || c.title.toLowerCase().includes(q) || c.log.some((m) => m.content.toLowerCase().includes(q))))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, Math.min(200, Math.max(1, o.limit ?? 50)))
      .map((c) => this.summary(c));
  }

  create(o: { repo: string; backend: string; model?: string; title?: string }): ChatSession {
    let id = newId();
    while (this.cache.has(id)) id = newId();
    const t = now();
    const c: Stored = { id, repo: o.repo, title: o.title?.trim() ? titleFrom(o.title) : 'New chat', backend: o.backend, ...(o.model ? { model: o.model } : {}), createdAt: t, updatedAt: t, log: [] };
    this.save(c);
    return this.view(c);
  }

  update(id: string, p: { title?: string; backend?: string; model?: string; archived?: boolean }): ChatSession | undefined {
    const c = this.cache.get(id);
    if (!c) return undefined;
    const n: Stored = { ...c };
    if (typeof p.title === 'string' && p.title.trim()) n.title = titleFrom(p.title);
    if (typeof p.backend === 'string' && p.backend) n.backend = p.backend;
    if (typeof p.model === 'string') {
      if (p.model.trim()) n.model = p.model.trim();
      else delete n.model;
    }
    if (typeof p.archived === 'boolean') {
      if (p.archived) n.archived = true;
      else delete n.archived;
    }
    this.save(n);
    return this.view(n);
  }

  append(id: string, m: ChatMessage): ChatSession | undefined {
    const c = this.cache.get(id);
    if (!c) return undefined;
    const n: Stored = { ...c, log: [...c.log, m], updatedAt: m.at };
    // The first message names the chat, unless the person already did.
    if (!c.log.length && c.title === 'New chat' && m.role === 'user') n.title = titleFrom(m.content);
    this.save(n);
    return this.view(n);
  }

  remove(id: string): boolean {
    const c = this.cache.get(id);
    if (!c) return false;
    this.running.get(id)?.abort();
    this.running.delete(id);
    this.cache.delete(id);
    rmSync(join(this.dir, `${id}.json`), { force: true });
    this.onChange({ id, repo: c.repo, updatedAt: now(), busy: false, deleted: true });
    return true;
  }

  stop(id: string): boolean {
    const ac = this.running.get(id);
    ac?.abort();
    return !!ac;
  }

  /** Marks the chat busy; false when an answer is already being written. */
  begin(id: string): AbortController | undefined {
    if (this.running.has(id) || !this.cache.has(id)) return undefined;
    const ac = new AbortController();
    this.running.set(id, ac);
    const c = this.cache.get(id)!;
    this.onChange({ id, repo: c.repo, updatedAt: c.updatedAt, busy: true });
    return ac;
  }
  end(id: string) {
    this.running.delete(id);
    const c = this.cache.get(id);
    if (c) this.onChange({ id, repo: c.repo, updatedAt: c.updatedAt, busy: false });
  }
}

// ───────────────────────── backends ─────────────────────────

export interface BackendInfo {
  id: string;
  kind: 'engine' | 'provider';
  name: string;
  ready: boolean;
  reason: string | null;
  /** Can read and change files in the project folder. */
  canEdit: boolean;
  models: string[];
}

export type ChatEvent =
  | { type: 'start'; user: ChatMessage; backend: string; model?: string }
  | { type: 'delta'; text: string }
  | { type: 'note'; text: string }
  | { type: 'message'; message: ChatMessage }
  | { type: 'error'; message: string }
  | { type: 'done'; ms: number };

/** What a turn needs from the runner, so tests can fake it. */
export interface ChatHost {
  engines: { name: string; ready: boolean; reason?: string | null; run: (o: { cwd: string; repo: string; prompt: string; model?: string; signal: AbortSignal; onData: (s: string) => void }) => Promise<{ ok: boolean; out: string; aborted?: boolean; timedOut?: boolean; loginNeeded?: boolean }> }[];
  providers: { id: string; name: string; model: string; ready: boolean; reason: string | null }[];
  chat: (messages: ModelMessage[], signal: AbortSignal, onNote: (s: string) => void, provider: string, model?: string) => Promise<{ text: string; model?: string }>;
  repoPath: (repo: string) => string | undefined;
}

const ENGINE_MODELS: Record<string, string[]> = { claude: ['sonnet', 'opus', 'haiku'], codex: [] };

export function listBackends(h: ChatHost): BackendInfo[] {
  const engines = h.engines.map((e): BackendInfo => ({ id: `engine:${e.name}`, kind: 'engine', name: e.name, ready: e.ready, reason: e.reason ?? null, canEdit: true, models: ENGINE_MODELS[e.name] ?? [] }));
  const providers = h.providers.map((p): BackendInfo => ({ id: `provider:${p.id}`, kind: 'provider', name: p.name, ready: p.ready, reason: p.reason, canEdit: false, models: p.model ? [p.model] : [] }));
  return [...engines, ...providers];
}

const TURN_MS = 15 * 60_000;

/** One turn: saves the user message, asks the backend, saves the answer. Never throws; failures become an error message. */
export async function runTurn(store: ChatStore, h: ChatHost, id: string, text: string, emit: (e: ChatEvent) => void): Promise<void> {
  const t0 = now();
  const done = () => emit({ type: 'done', ms: now() - t0 });
  const chat = store.get(id);
  const ac = store.begin(id);
  if (!chat || !ac) return;
  const [kind, name = ''] = [chat.backend.slice(0, chat.backend.indexOf(':')), chat.backend.slice(chat.backend.indexOf(':') + 1)];
  let partial = '';
  const finish = (content: string, error: boolean, model?: string) => {
    const message: ChatMessage = { id: newId(), role: 'assistant', content, at: now(), backend: chat.backend, ...(model ?? chat.model ? { model: model ?? chat.model } : {}), ms: now() - t0, ...(error ? { error: true } : {}) };
    store.append(id, message);
    emit({ type: 'message', message });
    if (error) emit({ type: 'error', message: content });
  };
  try {
    const user: ChatMessage = { id: newId(), role: 'user', content: text, at: now() };
    const withUser = store.append(id, user)!;
    emit({ type: 'start', user, backend: chat.backend, ...(chat.model ? { model: chat.model } : {}) });
    const cwd = h.repoPath(chat.repo);
    if (kind === 'engine') {
      const e = h.engines.find((x) => x.name === name);
      if (!e) return finish(`There is no engine called "${name}". Pick another one for this chat.`, true);
      if (!cwd) return finish(`The project "${chat.repo}" is no longer here.`, true);
      if (!e.ready) return finish(`${name} is not ready: ${e.reason ?? 'unavailable'}.`, true);
      const r = await e.run({ cwd, repo: chat.repo, prompt: enginePrompt(chat.repo, withUser.log), ...(chat.model ? { model: chat.model } : {}), signal: AbortSignal.any([ac.signal, AbortSignal.timeout(TURN_MS)]), onData: (s) => { partial += s; emit({ type: 'delta', text: s }); } });
      const out = (r.out || partial).trim();
      if (r.aborted && ac.signal.aborted) return finish(out ? `${out}\n\n_(stopped)_` : '_(stopped)_', false);
      if (!r.ok) return finish(r.loginNeeded ? `${name} is not signed in. Sign in once in a terminal, then try again.` : r.timedOut ? `${name} took too long and was stopped.${out ? `\n\n${out}` : ''}` : out || `${name} failed without saying why.`, true);
      return finish(out || '_(no answer)_', false);
    }
    if (kind === 'provider') {
      const p = h.providers.find((x) => x.id === name);
      if (!p) return finish(`There is no provider called "${name}". Pick another one for this chat.`, true);
      if (!p.ready) return finish(`${p.name} is not ready: ${p.reason ?? 'unavailable'}.`, true);
      const note = (s: string) => emit({ type: 'note', text: s });
      const ask = (budget: number) => h.chat(providerMessages(chat.repo, withUser.log, budget), ac.signal, note, name, chat.model);
      let r;
      try {
        r = await ask(HISTORY_CHARS);
      } catch (e) {
        if (!(e instanceof ProviderError && e.kind === 'context')) throw e;
        note('The conversation was too big for this model; sending only the latest part.');
        r = await ask(SMALL_HISTORY_CHARS);
      }
      emit({ type: 'delta', text: r.text });
      return finish(r.text.trim() || '_(no answer)_', false, r.model);
    }
    finish(`Unknown backend "${chat.backend}".`, true);
  } catch (e) {
    if (ac.signal.aborted) finish(partial.trim() ? `${partial.trim()}\n\n_(stopped)_` : '_(stopped)_', false);
    else finish(oneLine(String((e as Error)?.message ?? e), 300), true);
  } finally {
    store.end(id);
    done();
  }
}
