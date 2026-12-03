import type { ServerResponse } from 'node:http';
import type { ChatStore } from '../chats.ts';
import type { Config } from '../config.ts';
import type { Scans } from '../onboarding.ts';
import type { Peers } from '../peers.ts';
import type { StatusCache } from '../projectstatus.ts';
import type { Runner } from '../runner.ts';
import type { RequestJournal } from '../requests.ts';
import type { Budgets } from '../budgets.ts';
import type { Credits } from '../credits.ts';
import type { Store } from '../store.ts';
import type { Task } from '../types.ts';
import type { StateView } from '../server.ts';
import type { Summary } from '../views.ts';

/** What every route table gets from startServer. */
export interface ServerCtx {
  r: Runner;
  cfg: Config;
  store: Store;
  /** Sends the new state to every open browser (coalesced). */
  push: () => void;
  /** The full /api/state view. */
  view: () => StateView;
  summary: () => Summary;
  /** The task matching an id or unique prefix, or a 404. */
  need: (id: string) => Task;
  /** Browsers listening on /api/events. */
  clients: Set<ServerResponse>;
  scans: Scans;
  peers: Peers;
  /** Every project's git and GitHub status, cached for the Projects table. */
  status: StatusCache;
  chats: ChatStore;
  /** Every call made to the OpenAI-compatible endpoint (/v1), live and finished (the Requests tab). */
  requests: RequestJournal;
  /** Per-app spend limits (warn only) and the estimated credit left per provider. */
  budgets: Budgets;
  credits: Credits;
}
