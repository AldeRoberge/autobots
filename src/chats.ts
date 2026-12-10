import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
  const head = `${repo ? `You are helping with the project "${repo}", in the current folder.` : 'You are a helpful assistant answering general questions; no project is attached.'} Below is the conversation so far; answer the last message from the user.`;
  return `${head}\n\n${turns.map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}:\n${m.content}`).join('\n\n')}\n\nAssistant:`;
}

/** Messages for a model provider (no file access, so the system line says so). */
/** What a plain model can be told about a project without file access: the root file names and the start of the README. */
export function projectContext(cwd: string | undefined): string {
  if (!cwd) return '';
  try {
    const names = readdirSync(cwd).filter((n) => n !== '.git' && n !== 'node_modules').slice(0, 60);
    const readme = names.find((n) => /^readme(.w+)?$/i.test(n));
    const text = readme ? readFileSync(join(cwd, readme), 'utf8').slice(0, 3000) : '';
    return `

Files in the project root: ${names.join(', ')}.${text ? `

Start of its README:
${text}` : ''}`;
  } catch {
    return '';
  }
}

export function providerMessages(repo: string, log: ChatMessage[], budget = HISTORY_CHARS, context = ''): ModelMessage[] {
  const system = repo ? `You are a coding assistant in a chat about the project "${repo}". You cannot open its files, so you only know what is below and what the user pastes. Never invent details about the project: say what you cannot see.${context} Be concise and use Markdown.` : 'You are a helpful assistant in a chat with no project attached. You cannot open files. Be concise and use Markdown.';
  return [{ role: 'system', content: system }, ...trimHistory(log, budget).map((m) => ({ role: m.role, content: m.content }))];
}

/** Where chats without a project run: an empty folder of their own. */
function scratchDir(): string {
  const d = join(tmpdir(), 'autobots-chat');
  mkdirSync(d, { recursive: true });
  return d;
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

  list(o: { repo?: string; none?: boolean; q?: string; archived?: boolean; limit?: number } = {}): ChatSummary[] {
    const q = o.q?.toLowerCase();
    return [...this.cache.values()]
      .filter((c) => (o.none ? !c.repo : (!o.repo || c.repo === o.repo)) && !!c.archived === !!o.archived && (!q || c.title.toLowerCase().includes(q) || c.log.some((m) => m.content.toLowerCase().includes(q))))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, Math.min(200, Math.max(1, o.limit ?? 50)))
      .map((c) => this.summary(c));
  }

  /** `log` seeds the chat with earlier messages (a fork); they are copied, with new ids. */
  create(o: { repo: string; backend: string; model?: string; title?: string; log?: ChatMessage[] }): ChatSession {
    let id = newId();
    while (this.cache.has(id)) id = newId();
    const t = now();
    const log = (o.log ?? []).map((m) => ({ ...m, id: newId() }));
    const c: Stored = { id, repo: o.repo, title: o.title?.trim() ? titleFrom(o.title) : 'New chat', backend: o.backend, ...(o.model ? { model: o.model } : {}), createdAt: t, updatedAt: t, log };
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
  | { type: 'trying'; backend: string; model?: string; index: number; total: number } // a backend is about to be asked (Auto may try several)
  | { type: 'note'; text: string; level?: 'info' | 'warn' | 'error' } // a retry, a fallback, a failure: what happens under the hood
  | { type: 'reset' } // the backend that was answering failed: drop the text streamed so far, the next one starts over
  | { type: 'message'; message: ChatMessage }
  | { type: 'error'; message: string }
  | { type: 'done'; ms: number };

/** What a turn needs from the runner, so tests can fake it. */
export interface ChatHost {
  engines: { name: string; ready: boolean; reason?: string | null; run: (o: { cwd: string; repo: string; prompt: string; model?: string; chat?: boolean; signal: AbortSignal; onData: (s: string) => void }) => Promise<{ ok: boolean; out: string; aborted?: boolean; timedOut?: boolean; loginNeeded?: boolean }> }[];
  providers: { id: string; name: string; model: string; ready: boolean; reason: string | null }[];
  chat: (messages: ModelMessage[], signal: AbortSignal, onNote: (s: string) => void, provider: string, model?: string, hooks?: { onDelta?: (s: string) => void; onReset?: () => void }) => Promise<{ text: string; model?: string }>;
  repoPath: (repo: string) => string | undefined;
  /** Engine names in the order Auto tries them (config `engines.order`); the rest follow. */
  order?: string[];
}

/** The backend id that means "pick for me, and fall back when one fails". */
export const AUTO = 'auto';
const AUTO_ENGINES = 2; // coding agents tried before the plain providers
const AUTO_PROVIDERS = 4;

/**
 * Ready backends in the order Auto tries them: up to two coding agents first (they can edit files), then up to four plain
 * providers. An engine that only wraps one provider (lmlink, bionic, lmstudio...) is left out: that provider is tried directly.
 */
export function autoOrder(h: ChatHost): string[] {
  const rank = (n: string) => { const i = h.order?.indexOf(n) ?? -1; return i < 0 ? 999 : i; };
  const engines = h.engines.filter((e) => e.ready && !h.providers.some((p) => p.id === e.name)).sort((a, b) => rank(a.name) - rank(b.name)).slice(0, AUTO_ENGINES).map((e) => `engine:${e.name}`);
  return [...engines, ...h.providers.filter((p) => p.ready).slice(0, AUTO_PROVIDERS).map((p) => `provider:${p.id}`)];
}

const ENGINE_MODELS: Record<string, string[]> = { claude: ['sonnet', 'opus', 'haiku'], codex: ['gpt-6.2-astra', 'gpt-6.2-sol', 'gpt-6-astra', 'gpt-6.1-sol'] };

export function listBackends(h: ChatHost): BackendInfo[] {
  const engines = h.engines.map((e): BackendInfo => ({ id: `engine:${e.name}`, kind: 'engine', name: e.name, ready: e.ready, reason: e.reason ?? null, canEdit: true, models: ENGINE_MODELS[e.name] ?? [] }));
  const providers = h.providers.map((p): BackendInfo => ({ id: `provider:${p.id}`, kind: 'provider', name: p.name, ready: p.ready, reason: p.reason, canEdit: false, models: p.model ? [p.model] : [] }));
  return [...engines, ...providers];
}

const TURN_MS = 15 * 60_000;

type Attempt = { ok: true; content: string; model?: string } | { ok: false; content: string };

/** One turn: saves the user message, asks the backend, saves the answer. Never throws; failures become an error message.
 * With backend "auto" it walks the ready backends and moves on to the next one whenever one fails. */
export async function runTurn(store: ChatStore, h: ChatHost, id: string, text: string, emit: (e: ChatEvent) => void): Promise<void> {
  const t0 = now();
  const done = () => emit({ type: 'done', ms: now() - t0 });
  const chat = store.get(id);
  const ac = store.begin(id);
  if (!chat || !ac) return;
  let partial = '';
  let used = chat.backend;
  const finish = (content: string, error: boolean, model?: string) => {
    const message: ChatMessage = { id: newId(), role: 'assistant', content, at: now(), backend: used, ...(model ?? chat.model ? { model: model ?? chat.model } : {}), ms: now() - t0, ...(error ? { error: true } : {}) };
    store.append(id, message);
    emit({ type: 'message', message });
    if (error) emit({ type: 'error', message: content });
  };
  const stopped = () => finish(partial.trim() ? `${partial.trim()}\n\n_(stopped)_` : '_(stopped)_', false);
  const label = (b: string) => b.slice(b.indexOf(':') + 1);
  const attempt = async (backend: string, history: ChatMessage[], auto: boolean, index: number, total: number): Promise<Attempt> => {
    const kind = backend.slice(0, backend.indexOf(':'));
    const name = label(backend);
    const model = auto ? undefined : chat.model; // a model picked for one backend means nothing to the next
    partial = '';
    emit({ type: 'trying', backend, ...(model ? { model } : {}), index, total });
    const fail = (content: string): Attempt => ({ ok: false, content });
    const cwd = chat.repo ? h.repoPath(chat.repo) : scratchDir(); // no project: an empty scratch folder, so an agent has nothing of yours to edit
    try {
      if (kind === 'engine') {
        const e = h.engines.find((x) => x.name === name);
        if (!e) return fail(`There is no engine called "${name}". Pick another one for this chat.`);
        if (!cwd) return fail(`The project "${chat.repo}" is no longer here.`);
        if (!e.ready) return fail(`${name} is not ready: ${e.reason ?? 'unavailable'}.`);
        const r = await e.run({ cwd, repo: chat.repo, chat: true, prompt: enginePrompt(chat.repo, history), ...(model ? { model } : {}), signal: AbortSignal.any([ac.signal, AbortSignal.timeout(TURN_MS)]), onData: (s) => { partial += s; emit({ type: 'delta', text: s }); } });
        const out = (r.out || partial).trim();
        if (r.aborted && ac.signal.aborted) return { ok: true, content: out ? `${out}\n\n_(stopped)_` : '_(stopped)_' };
        if (!r.ok) return fail(r.loginNeeded ? `${name} is not signed in. Sign in once in a terminal, then try again.` : r.timedOut ? `${name} took too long and was stopped.${out ? `\n\n${out}` : ''}` : out || `${name} failed without saying why.`);
        return { ok: true, content: out || '_(no answer)_' };
      }
      if (kind === 'provider') {
        const p = h.providers.find((x) => x.id === name);
        if (!p) return fail(`There is no provider called "${name}". Pick another one for this chat.`);
        if (!p.ready) return fail(`${p.name} is not ready: ${p.reason ?? 'unavailable'}.`);
        const note = (s: string) => emit({ type: 'note', text: s, level: 'warn' });
        let streamed = false;
        const hooks = { onDelta: (s: string) => { streamed = true; partial += s; emit({ type: 'delta', text: s }); }, onReset: () => { streamed = false; partial = ''; emit({ type: 'reset' }); } };
        const ask = (budget: number) => h.chat(providerMessages(chat.repo, history, budget, projectContext(chat.repo ? cwd : undefined)), ac.signal, note, name, model, hooks);
        let r;
        try {
          r = await ask(HISTORY_CHARS);
        } catch (e) {
          if (!(e instanceof ProviderError && e.kind === 'context')) throw e;
          note('The conversation was too big for this model; sending only the latest part.');
          r = await ask(SMALL_HISTORY_CHARS);
        }
        if (!streamed) emit({ type: 'delta', text: r.text }); // the server did not stream: show the whole answer at once
        return { ok: true, content: r.text.trim() || '_(no answer)_', ...(r.model ? { model: r.model } : {}) };
      }
      return fail(`Unknown backend "${backend}".`);
    } catch (e) {
      if (ac.signal.aborted) return { ok: true, content: partial.trim() ? `${partial.trim()}\n\n_(stopped)_` : '_(stopped)_' };
      return fail(oneLine(String((e as Error)?.message ?? e), 300));
    }
  };
  try {
    const user: ChatMessage = { id: newId(), role: 'user', content: text, at: now() };
    const withUser = store.append(id, user)!;
    emit({ type: 'start', user, backend: chat.backend, ...(chat.model ? { model: chat.model } : {}) });
    const auto = chat.backend === AUTO;
    const order = auto ? autoOrder(h) : [chat.backend];
    if (!order.length) return finish('Nothing is ready to answer: every agent and provider is paused, out of quota or missing a key. Open Providers to fix one.', true);
    const failures: string[] = [];
    for (const [i, backend] of order.entries()) {
      used = backend;
      const r = await attempt(backend, withUser.log, auto, i + 1, order.length);
      if (r.ok) return finish(r.content, false, r.model);
      if (ac.signal.aborted) return stopped();
      failures.push(`${label(backend)}: ${oneLine(r.content, 160)}`);
      emit({ type: 'note', level: 'error', text: `${label(backend)} failed: ${oneLine(r.content, 240)}` });
      if (!auto) return finish(r.content, true);
      const next = order[i + 1];
      if (next) {
        emit({ type: 'note', level: 'warn', text: `Moving on to ${label(next)}.` });
        emit({ type: 'reset' });
      }
    }
    finish(`Auto tried ${failures.length} backend${failures.length === 1 ? '' : 's'} and none could answer:\n\n${failures.map((f) => `- ${f}`).join('\n')}`, true);
  } catch (e) {
    if (ac.signal.aborted) stopped();
    else finish(oneLine(String((e as Error)?.message ?? e), 300), true);
  } finally {
    store.end(id);
    done();
  }
}
