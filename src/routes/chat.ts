import { HttpError, json, type Route } from '../http.ts';
import { listBackends, runTurn, type ChatEvent, type ChatHost } from '../chats.ts';
import type { ServerCtx } from './context.ts';

/** What a chat turn needs from the runner (engines, providers, project folders). */
export function chatHost(s: ServerCtx): ChatHost {
  const { r } = s;
  return {
    engines: r.engineStatus().map((e) => ({
      name: e.name,
      ready: e.ready,
      reason: e.reason,
      run: (o) => r.engines.get(e.name)!.run({ cwd: o.cwd, repo: o.repo, prompt: o.prompt, ...(o.model ? { model: o.model } : {}), timeoutMs: 15 * 60_000, signal: o.signal, onData: o.onData }),
    })),
    providers: r.registry.list().map((p) => {
      const ok = p.health.status !== 'no-key' && p.health.status !== 'disabled';
      return { id: p.id, name: p.name, model: p.model, ready: ok, reason: ok ? null : p.health.status === 'no-key' ? 'no key yet' : 'turned off' };
    }),
    chat: async (messages, signal, onNote, provider, model) => {
      const a = await r.registry.chat(messages, [], signal, onNote, undefined, provider, model);
      return { text: a.message.content ?? '', ...(model ? { model } : {}) };
    },
    repoPath: (repo) => r.repos.find((x) => x.name === repo)?.path,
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
    if (!listBackends(host).some((b) => b.id === id)) throw new HttpError(400, 'unknown_backend', `unknown backend "${id}"; GET /api/chat/backends lists them`);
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
        json(res, 200, { sessions: chats.list({ repo: q.get('repo') || undefined, q: q.get('q') || undefined, archived: q.get('archived') === '1', limit: Number(q.get('limit')) || undefined }) });
      },
    },
    {
      method: 'POST',
      path: '/api/chat/sessions',
      handle: ({ res, body: b }) => {
        const repo = needRepo(b.repo);
        const host = chatHost(s);
        const backend = typeof b.backend === 'string' && b.backend ? b.backend : (() => {
          const ready = listBackends(host).filter((x) => x.kind === 'engine' && x.ready);
          const first = r.cfg.engines.order.map((n) => ready.find((x) => x.id === `engine:${n}`)).find(Boolean) ?? ready[0] ?? listBackends(host).find((x) => x.ready);
          if (!first) throw new HttpError(400, 'no_backend', 'no engine or provider is ready; see the Setup tab');
          return first.id;
        })();
        backendOk(host, backend);
        json(res, 200, chats.create({ repo: repo.name, backend, ...(typeof b.model === 'string' && b.model.trim() ? { model: b.model.trim() } : {}), ...(typeof b.title === 'string' ? { title: b.title } : {}) }));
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
