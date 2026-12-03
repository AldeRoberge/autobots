import { dayOf, type RequestEntry } from './requests.ts';

// The Carte: one node per caller (app) and per provider, one edge per (app, provider) pair that has traffic today.
// Pure: the server passes in the journal and the provider slots, so this is easy to test.

export interface GraphApp {
  id: string;
  requests: number;
  ok: number;
  errors: number;
  running: number;
  costUsd: number;
  tokensIn: number;
  tokensOut: number;
}

export interface GraphProvider {
  id: string;
  name: string;
  model: string;
  status: string;
  requests: number;
  errors: number;
  costUsd: number;
  inFlight: number;
  waiting: number;
  limit: number;
  max: number;
}

export interface GraphEdge {
  app: string;
  provider: string;
  requests: number;
  ok: number;
  /** Attempts on this provider that failed for this app: each one is a retry elsewhere. */
  failed: number;
  running: number;
  costUsd: number;
}

export interface GraphInput {
  now: number;
  /** Finished requests (the journal's recent ring). Only today's count. */
  entries: RequestEntry[];
  /** Requests in progress right now. */
  active: RequestEntry[];
  providers: { id: string; name: string; model: string; status: string }[];
  lanes: { id: string; inFlight: number; waiting: number; limit: number; max: number }[];
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;

export function buildGraph(input: GraphInput) {
  const today = dayOf(input.now);
  const done = input.entries.filter((e) => dayOf(e.startedAt) === today);
  const apps = new Map<string, GraphApp>();
  const edges = new Map<string, GraphEdge>();
  const provs = new Map<string, { requests: number; errors: number; costUsd: number }>();

  const app = (id: string): GraphApp => {
    let a = apps.get(id);
    if (!a) apps.set(id, (a = { id, requests: 0, ok: 0, errors: 0, running: 0, costUsd: 0, tokensIn: 0, tokensOut: 0 }));
    return a;
  };
  const edge = (appId: string, provider: string): GraphEdge => {
    const k = `${appId}\u0000${provider}`;
    let e = edges.get(k);
    if (!e) edges.set(k, (e = { app: appId, provider, requests: 0, ok: 0, failed: 0, running: 0, costUsd: 0 }));
    return e;
  };
  const prov = (id: string) => {
    let p = provs.get(id);
    if (!p) provs.set(id, (p = { requests: 0, errors: 0, costUsd: 0 }));
    return p;
  };

  for (const e of done) {
    const a = app(e.app);
    a.requests++;
    if (e.status === 'ok') a.ok++;
    if (e.status === 'error') a.errors++;
    a.costUsd = round(a.costUsd + (e.costUsd ?? 0));
    a.tokensIn += e.tokensIn ?? 0;
    a.tokensOut += e.tokensOut ?? 0;
    if (e.provider) {
      const ed = edge(e.app, e.provider);
      ed.requests++;
      if (e.status === 'ok') ed.ok++;
      ed.costUsd = round(ed.costUsd + (e.costUsd ?? 0));
      const p = prov(e.provider);
      p.requests++;
      if (e.status === 'error') p.errors++;
      p.costUsd = round(p.costUsd + (e.costUsd ?? 0));
    }
    // Every provider that failed this request gets a failed mark on its edge.
    for (const at of e.attempts ?? []) {
      if (at.outcome !== 'error') continue;
      edge(e.app, at.provider).failed++;
      prov(at.provider).errors++;
    }
  }

  for (const e of input.active) {
    app(e.app).running++;
    for (const at of e.attempts ?? []) if (at.outcome === 'running') edge(e.app, at.provider).running++;
  }

  const lanes = new Map(input.lanes.map((l) => [l.id, l]));
  const providers: GraphProvider[] = [];
  for (const p of input.providers) {
    const s = provs.get(p.id) ?? { requests: 0, errors: 0, costUsd: 0 };
    const l = lanes.get(p.id);
    // The map shows traffic: a provider that answered, failed or is answering today. Ready but unused ones stay off it.
    const busy = s.requests > 0 || s.errors > 0 || !!(l && (l.inFlight || l.waiting));
    if (!busy) continue;
    providers.push({
      id: p.id, name: p.name, model: p.model, status: p.status,
      requests: s.requests, errors: s.errors, costUsd: s.costUsd,
      inFlight: l?.inFlight ?? 0, waiting: l?.waiting ?? 0, limit: l?.limit ?? 0, max: l?.max ?? 0,
    });
  }
  // A provider that answered but is not in the registry list (a plugin removed since) still shows.
  for (const [id, s] of provs) {
    if (providers.some((p) => p.id === id)) continue;
    const l = lanes.get(id);
    providers.push({ id, name: id, model: '', status: 'unknown', requests: s.requests, errors: s.errors, costUsd: s.costUsd, inFlight: l?.inFlight ?? 0, waiting: l?.waiting ?? 0, limit: l?.limit ?? 0, max: l?.max ?? 0 });
  }

  return {
    now: input.now,
    apps: [...apps.values()].sort((a, b) => a.id.localeCompare(b.id)),
    providers,
    edges: [...edges.values()].sort((a, b) => a.app.localeCompare(b.app) || a.provider.localeCompare(b.provider)),
    totals: {
      requests: done.length,
      costUsd: round(done.reduce((s, e) => s + (e.costUsd ?? 0), 0)),
      running: input.active.length,
    },
  };
}
