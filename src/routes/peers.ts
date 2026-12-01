import { HttpError, json, type Route } from '../http.ts';
import type { PeerAction, PeerFeed } from '../peers.ts';
import type { ServerCtx } from './context.ts';

// Other computers: add one by its address, or remove one from the list.
export function peerRoutes(s: ServerCtx): Route[] {
  const { peers, push, r, store } = s;
  return [
    // What this computer shares so the others can list and steer its tasks. Same token rules as every other route.
    {
      method: 'GET',
      path: '/api/peer/feed',
      handle: ({ res }) => {
        const open = ['inbox', 'queued', 'running', 'blocked'];
        const all = [...store.state.tasks].sort((a, b) => b.updated - a.updated);
        const keep = [...all.filter((t) => open.includes(t.status)), ...all.filter((t) => !open.includes(t.status)).slice(0, 40)].slice(0, 150);
        const feed: PeerFeed = {
          paused: store.state.paused,
          repos: r.repos.map((x) => x.name),
          tasks: keep.map((t) => {
            const actions: PeerAction[] = [];
            if (t.status === 'inbox') actions.push('approve');
            if (r.retryable(t)) actions.push('retry');
            if (open.includes(t.status)) actions.push('cancel');
            if (r.mergeable(t)) actions.push('merge');
            return { id: t.id, repo: t.repo, title: t.title, status: t.status, priority: t.priority, updated: t.updated, source: t.source, ...(t.note ? { note: t.note.slice(0, 200) } : {}), ...(t.merged ? { merged: true } : {}), actions };
          }),
        };
        json(res, 200, feed);
      },
    },
    // Do something on another computer: forwarded with that computer's token, only for the paths in FORWARDABLE.
    {
      method: 'POST',
      path: '/api/peers/act',
      handle: async ({ res, body: b }) => {
        if (typeof b.path !== 'string') throw new HttpError(400, 'bad_request', 'path is required');
        const out = await peers.act(String(b.name ?? ''), b.path, b.body);
        push();
        json(res, out.status, out.body);
      },
    },
    {
      method: 'POST',
      path: '/api/peers',
      handle: async ({ res, body: b }) => {
        const name = await peers.add(String(b.url ?? ''), String(b.token ?? '').trim(), String(b.name ?? '').trim());
        push();
        json(res, 201, { ok: true, name });
      },
    },
    {
      method: 'POST',
      path: '/api/peers/remove',
      handle: ({ res, body: b }) => {
        peers.remove(String(b.name ?? ''));
        push();
        json(res, 200, { ok: true });
      },
    },
  ];
}
