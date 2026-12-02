// Pushes a read-only copy of the dashboard state to the hosted Worker (worker/, https://<your-domain>/autobots).
// Off unless publish.url and publish.token are set. Never throws: a failed
// push is logged once per kind of error and retried on the next change or heartbeat.
import type { PublishConfig } from './config.ts';
import { sanitizeSubscriptions, type SubscriptionsView } from './subscriptions.ts';

/** Push at least this often even when nothing changed, so the hosted page can tell a quiet runner from a stopped one. */
export const HEARTBEAT_MS = 5 * 60_000;

/** What the hosted copy must not show: other computers' addresses on this network, the email addresses of your AI accounts, and the mail settings. */
export function sanitize<T extends { computers?: unknown; accounts?: unknown; subscriptions?: unknown }>(state: T): T {
  const computers = Array.isArray(state.computers) ? state.computers.map((c: Record<string, unknown>) => ({ ...c, url: undefined, feed: undefined })) : state.computers;
  const accounts = Array.isArray(state.accounts) ? state.accounts.map((a: Record<string, unknown>) => ({ ...a, label: typeof a.label === 'string' && a.label.includes('@') ? String(a.provider ?? 'account') : a.label })) : state.accounts;
  const subscriptions = state.subscriptions && typeof state.subscriptions === 'object' ? sanitizeSubscriptions(state.subscriptions as SubscriptionsView) : state.subscriptions;
  return { ...state, computers, ...(accounts ? { accounts } : {}), ...(subscriptions ? { subscriptions } : {}) };
}

export interface Publisher {
  /** Ask for a push; coalesced and spaced by publish.minGapMs. */
  poke(): void;
  stop(): void;
  /** For tests and the doctor: the last outcome. */
  status(): { lastOkAt: number; lastError: string };
}

export function startPublisher(cfg: PublishConfig, view: () => object, log: (msg: string) => void, f: typeof fetch = fetch): Publisher | null {
  if (!cfg.url || !cfg.token) return null;
  const endpoint = `${cfg.url}/ingest`;
  let lastAt = 0;
  let lastOkAt = 0;
  let lastError = '';
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight = false;
  let again = false;

  const send = async () => {
    timer = null;
    if (inflight) {
      again = true;
      return;
    }
    inflight = true;
    lastAt = Date.now();
    try {
      const res = await f(endpoint, {
        method: 'PUT',
        headers: { authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json' },
        body: JSON.stringify(sanitize(view() as { computers?: unknown })),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(res.status === 401 ? 'the hosted dashboard refused the token (publish.token must equal the Worker INGEST_TOKEN)' : `HTTP ${res.status}`);
      if (lastError) log(`publish: pushing to ${cfg.url} works again`);
      lastOkAt = Date.now();
      lastError = '';
    } catch (e) {
      const msg = (e as Error).message;
      if (msg !== lastError) log(`publish: could not update ${cfg.url}: ${msg}`);
      lastError = msg;
    } finally {
      inflight = false;
      if (again) {
        again = false;
        poke();
      }
    }
  };

  const poke = () => {
    if (timer) return;
    timer = setTimeout(send, Math.max(0, lastAt + cfg.minGapMs - Date.now()));
    timer.unref?.();
  };

  const beat = setInterval(poke, HEARTBEAT_MS);
  beat.unref?.();
  poke();
  return {
    poke,
    stop: () => {
      clearInterval(beat);
      if (timer) clearTimeout(timer);
      timer = null;
    },
    status: () => ({ lastOkAt, lastError }),
  };
}
