import { json, type Route } from '../http.ts';
import type { ServerCtx } from './context.ts';

// Other computers: add one by its address, or remove one from the list.
export function peerRoutes(s: ServerCtx): Route[] {
  const { peers, push } = s;
  return [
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
