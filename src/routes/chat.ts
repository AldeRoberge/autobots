import { HttpError, json, type Route } from '../http.ts';
import { AUTO, listBackends, runTurn, type ChatEvent, type ChatHost, type ChatMessage } from '../chats.ts';
import { listExternal, readExternal } from '../externalchats.ts';
import type { ServerCtx } from './context.ts';

/** What a chat turn needs from the runner (engines, providers, project folders). */
export function chatHost(s: ServerCtx): ChatHost {
  const { r } = s;
  return {
    engines: r.engineStatus().map((e) => ({
      name: e.name,
      ready: e.ready,
      reason: e.reason,
      run: (o) => r.engines.get(e.name)!.run({ cwd: o.cwd, repo: o.repo, prompt: o.prompt, ...(o.chat ? { chat: true } : {}),...(o.model ? { model: o.model } : {}), timeoutMs: 15 * 60_000, signal: o.signal, onData: o.onData }),
    })),
    providers: r.registry.list().map((p) => {
      const ok = p.health.status !== 'no-key' && p.health.status !== 'disabled';
      return { id: p.id, name: p.name, model: p.model, ready: ok, reason: ok ? null : p.health.status === 'no-key' ? 'no key yet' : 'turned off' };
    }),
    chat: async (messages, signal, onNote, provider, model, hooks) => {
      const a = await r.registry.chat(messages, [], signal, onNote, undefined, provider, model, hooks);
      return { text: a.message.content ?? '', ...(model ? { model } : {}) };
    },
    repoPath: (repo) => r.repos.find((x) => x.name === repo)?.path,
    order: r.cfg.engines.order,
  };
}

// The IDE chat API (docs/chat-api.md): project chats kept on disk, answered by an engine or a provider.
export function chatRoutes(s: ServerCtx): Route[] {
  const { r, chats } = s;
  const need = (id: string) => {
    const c = chats.get(id);
    if (!c) throw new HttpError(404, 'no_such_chat', `no chat matches "${id}"`);
    return c;
  };
  const needRepo = (name: unknown) => {
    const repo = r.repos.find((x) => x.name === String(name ?? ''));
    if (!repo) throw new HttpError(400, 'unknown_repo', `unknown project "${String(name ?? '')}"`);
    return repo;
  };
  const backendOk = (host: ChatHost, id: string) => {
    if (id !== AUTO && !listBackends(host).some((b) => b.id === id)) throw new HttpError(400, 'unknown_backend', `unknown backend "${id}"; GET /api/chat/backends lists them`);
  };
  return [
    { method: 'GET', path: '/api/chat/backends', handle: ({ res }) => json(res, 200, { backends: listBackends(chatHost(s)) }) },
    {
      method: 'GET',
      path: '/api/chat/projects',
      handle: ({ res }) => {
        const projects = r.repos.map((x) => {
          const all = chats.list({ repo: x.name, limit: 200 });
          return { name: x.name, path: x.path, branch: x.defaultBranch, chats: all.length, recent: all.slice(0, 5) };
        });
        projects.sort((a, b) => (b.recent[0]?.updatedAt ?? 0) - (a.recent[0]?.updatedAt ?? 0) || a.name.localeCompare(b.name));
        json(res, 200, { projects });
      },
    },
    {
      method: 'GET',
      path: '/api/chat/sessions',
      handle: ({ res, url }) => {
        const q = url.searchParams;
        json(res, 200, { sessions: chats.list({ repo: q.get('repo') || undefined, none: q.get('none') === '1', q: q.get('q') || undefined, archived: q.get('archived') === '1', limit: Number(q.get('limit')) || undefined }) });
      },
    },
    {
      method: 'POST',
      path: '/api/chat/sessions',
      handle: ({ res, body: b }) => {
        const repoName = typeof b.repo === 'string' && b.repo ? needRepo(b.repo).name : ''; // no project is allowed: a general chat
        const host = chatHost(s);
        const backend = typeof b.backend === 'string' && b.backend ? b.backend : AUTO;
        backendOk(host, backend);
        let log: ChatMessage[] | undefined;
        if (typeof b.forkFrom === 'string' && b.forkFrom) { // fork: copy the messages up to and including `forkUpto`
          const src = need(b.forkFrom);
          const at = src.log.findIndex((m) => m.id === b.forkUpto);
          if (at < 0) throw new HttpError(400, 'bad_fork', `message "${String(b.forkUpto)}" is not in chat ${b.forkFrom}`);
          log = src.log.slice(0, at + 1);
        }
        if (typeof b.importFrom === 'string' && b.importFrom) { // continue an outside chat here: copy its messages
          const src = readExternal(b.importFrom);
          if (!src) throw new HttpError(404, 'no_such_chat', `no outside chat matches "${b.importFrom}"`);
          log = src.log;
          if (typeof b.title !== 'string') b.title = src.title;
        }
        json(res, 200, chats.create({ repo: repoName, backend, ...(log ? { log } : {}),...(typeof b.model === 'string' && b.model.trim() ? { model: b.model.trim() } : {}), ...(typeof b.title === 'string' ? { title: b.title } : {}) }));
      },
    },
    // Chats other tools (Claude Code, Codex, Cursor) kept on this computer for a project: listed, read, or copied into a chat here.
    { method: 'GET', path: '/api/chat/external', handle: ({ res, url }) => json(res, 200, { chats: listExternal(needRepo(url.searchParams.get('repo')).path) }) },
    {
      method: 'GET',
      path: /^\/api\/chat\/external\/([a-z]+(?::|%3A)[A-Za-z0-9._-]+)$/i, // the dashboard sends the colon encoded (claude%3A<uuid>)
      handle: ({ res, params }) => {
        const c = readExternal(decodeURIComponent(params[0]!));
        if (!c) throw new HttpError(404, 'no_such_chat', `no outside chat matches "${params[0]}"`);
        json(res, 200, c);
      },
    },
    { method: 'GET', path: /^\/api\/chat\/sessions\/([a-f0-9]{8})$/, handle: ({ res, params }) => json(res, 200, need(params[0]!)) },
    {
      method: 'POST',
      path: /^\/api\/chat\/sessions\/([a-f0-9]{8})$/,
      handle: ({ res, params, body: b }) => {
        need(params[0]!);
        if (typeof b.backend === 'string' && b.backend) backendOk(chatHost(s), b.backend);
        json(res, 200, chats.update(params[0]!, { title: b.title as string, backend: b.backend as string, model: b.model as string, archived: b.archived as boolean }));
      },
    },
    {
      method: 'POST',
      path: /^\/api\/chat\/sessions\/([a-f0-9]{8})\/delete$/,
      handle: ({ res, params }) => {
        need(params[0]!);
        json(res, 200, { ok: chats.remove(params[0]!) });
      },
    },
    {
      method: 'POST',
      path: /^\/api\/chat\/sessions\/([a-f0-9]{8})\/stop$/,
      handle: ({ res, params }) => {
        need(params[0]!);
        json(res, 200, { ok: true, stopped: chats.stop(params[0]!) });
      },
    },
    {
      method: 'POST',
      path: /^\/api\/chat\/sessions\/([a-f0-9]{8})\/send$/,
      handle: async ({ res, params, body: b }) => {
        const id = params[0]!;
        need(id);
        const text = typeof b.text === 'string' ? b.text.trim() : '';
        if (!text) throw new HttpError(400, 'empty_message', 'write a message first');
        if (chats.busy(id)) throw new HttpError(409, 'busy', 'this chat is still answering; stop it or wait');
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        // The turn keeps going if the page goes away: only /stop ends it.
        const emit = (e: ChatEvent) => {
          if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(e)}\n\n`);
        };
        await runTurn(chats, chatHost(s), id, text, emit);
        res.end();
      },
    },
  ];
}
