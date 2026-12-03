import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';

// The request journal: every call sent to autobots' OpenAI-compatible endpoint (/v1/chat/completions), as it happens.
// Live entries go to the Requests tab over SSE (`start`, `note`, `done`). Finished entries are kept in memory (the
// newest few hundred) and appended to `<home>/requests.jsonl`; daily totals per app go to `<home>/requests-totals.json`
// so costs survive a restart. Texts are never stored whole: only a short preview, and not at all when previews are off.
// API keys are never recorded.

import type { AttemptEvent } from './providers/registry.ts';

export type RequestStatus = 'running' | 'ok' | 'error' | 'aborted';

/** One try at a provider inside a request. A request that failed over has one per provider it tried. */
export interface Attempt {
  provider: string;
  model: string;
  outcome: 'running' | 'ok' | 'error' | 'aborted';
  kind?: string;
  message?: string;
  startedAt: number;
  endedAt?: number;
  latencyMs?: number;
}

export interface RequestEntry {
  id: string;
  /** The caller's name, from the X-VVD-App or X-Autobots-App header. "?" when the caller sent none. */
  app: string;
  /** Model asked for by the caller. */
  model: string;
  stream: boolean;
  tools: boolean;
  status: RequestStatus;
  startedAt: number;
  endedAt?: number;
  durationMs?: number;
  /** Provider that answered (or the last one tried, when all failed). */
  provider?: string;
  /** Model the provider actually answered with. */
  usedModel?: string;
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
  /** Last failover note: "groq: rate_limit; trying next". */
  note?: string;
  /** Every provider tried, in order. More than one means the request was retried elsewhere. */
  attempts: Attempt[];
  error?: { kind: string; message: string };
  /** First characters of the last user message. Absent when previews are off. */
  preview?: string;
  /** First characters of the answer. Absent when previews are off or the call failed. */
  reply?: string;
}

export interface Totals {
  requests: number;
  errors: number;
  tokensIn: number;
  tokensOut: number;
  costUsd: number;
}

export type TotalsByDay = Record<string, Record<string, Totals>>;

const RECENT_KEEP = 300;
const PREVIEW_CHARS = 300;
const DAYS_KEEP = 400;
const ZERO: Totals = { requests: 0, errors: 0, tokensIn: 0, tokensOut: 0, costUsd: 0 };

export const dayOf = (t: number): string => {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

/** The caller's name from request headers. Non-printable or very long names are cut down to something harmless. */
export function appName(headers: Record<string, string | string[] | undefined>): string {
  const raw = headers['x-vvd-app'] ?? headers['x-autobots-app'];
  const v = (Array.isArray(raw) ? raw[0] : raw) ?? '';
  const clean = v.replace(/[^\w.@ -]/g, '').trim().slice(0, 60);
  return clean || '?';
}

/** Short single-line text for a preview. */
export function preview(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const one = text.replace(/\s+/g, ' ').trim();
  return one ? one.slice(0, PREVIEW_CHARS) : undefined;
}

/** Adds `v` into `t`. */
function sum(t: Totals, v: Totals) {
  t.requests += v.requests;
  t.errors += v.errors;
  t.tokensIn += v.tokensIn;
  t.tokensOut += v.tokensOut;
  t.costUsd = Math.round((t.costUsd + v.costUsd) * 1e6) / 1e6;
}

/** Adds one finished request into `t`. */
function add(t: Totals, e: { status: RequestStatus; tokensIn?: number; tokensOut?: number; costUsd?: number }) {
  sum(t, { requests: 1, errors: e.status === 'error' ? 1 : 0, tokensIn: e.tokensIn ?? 0, tokensOut: e.tokensOut ?? 0, costUsd: e.costUsd ?? 0 });
}

export class RequestJournal extends EventEmitter {
  /** Finished requests, oldest first. */
  readonly recent: RequestEntry[] = [];
  private readonly active = new Map<string, RequestEntry>();
  private totals: TotalsByDay = {};
  private readonly file?: string;
  private readonly totalsFile?: string;
  private seq = 0;

  /**
   * `home` is the data directory; without it the journal lives in memory only (tests). The newest lines of
   * requests.jsonl and the saved totals are read back on start.
   */
  constructor(home?: string) {
    super();
    if (home) {
      mkdirSync(home, { recursive: true });
      this.file = join(home, 'requests.jsonl');
      this.totalsFile = join(home, 'requests-totals.json');
      this.load();
    }
  }

  private load() {
    try {
      if (this.file && existsSync(this.file)) {
        const lines = readFileSync(this.file, 'utf8').split('\n').filter(Boolean);
        for (const line of lines.slice(-RECENT_KEEP)) {
          try {
            this.recent.push(JSON.parse(line) as RequestEntry);
          } catch {
            /* a torn line from a crash: skip it */
          }
        }
      }
      if (this.totalsFile && existsSync(this.totalsFile)) this.totals = JSON.parse(readFileSync(this.totalsFile, 'utf8')) as TotalsByDay;
    } catch {
      /* an unreadable journal must not stop the server */
    }
  }

  /** A request has arrived and is being answered. */
  begin(input: { app: string; model: string; stream: boolean; tools: boolean; preview?: string }): RequestEntry {
    const e: RequestEntry = {
      id: `req_${Date.now().toString(36)}${(this.seq++).toString(36)}`,
      app: input.app,
      model: input.model,
      stream: input.stream,
      tools: input.tools,
      status: 'running',
      startedAt: Date.now(),
      attempts: [],
      ...(input.preview ? { preview: input.preview } : {}),
    };
    this.active.set(e.id, e);
    this.emit('change', { type: 'start', entry: e });
    return e;
  }

  /** The provider moved on, e.g. after a failover. Not stored: it only shows on the live row. */
  note(id: string, text: string) {
    const e = this.active.get(id);
    if (!e) return;
    e.note = text.slice(0, 200);
    this.emit('change', { type: 'note', entry: e });
  }

  /** A provider attempt started or ended. The live views get the whole entry, so the thread redraws in place. */
  attempt(id: string, ev: AttemptEvent) {
    const e = this.active.get(id);
    if (!e) return;
    if (ev.type === 'start') {
      e.attempts.push({ provider: ev.provider, model: ev.model, outcome: 'running', startedAt: Date.now() });
    } else {
      const a = [...e.attempts].reverse().find((x) => x.outcome === 'running' && x.provider === ev.provider);
      if (a) Object.assign(a, { outcome: ev.outcome, latencyMs: ev.latencyMs, endedAt: Date.now(), ...(ev.kind ? { kind: ev.kind } : {}), ...(ev.message ? { message: ev.message } : {}) });
    }
    this.emit('change', { type: 'attempt', entry: e });
  }

  /** The request is over. Stores it, adds it to the day's totals, and tells the live views. */
  finish(id: string, r: Omit<Partial<RequestEntry>, 'id' | 'app' | 'model' | 'stream' | 'tools' | 'startedAt'> & { status: RequestStatus }): RequestEntry | undefined {
    const e = this.active.get(id);
    if (!e) return undefined;
    this.active.delete(id);
    Object.assign(e, r, { endedAt: Date.now(), durationMs: Date.now() - e.startedAt });
    delete e.note;
    this.recent.push(e);
    if (this.recent.length > RECENT_KEEP) this.recent.shift();
    const day = (this.totals[dayOf(e.startedAt)] ??= {});
    add((day[e.app] ??= { ...ZERO }), e);
    this.persist(e);
    this.emit('change', { type: 'done', entry: e });
    return e;
  }

  private persist(e: RequestEntry) {
    if (this.file) {
      try {
        appendFileSync(this.file, JSON.stringify(e) + '\n');
      } catch {
        /* logging must never break a request */
      }
    }
    if (this.totalsFile) {
      try {
        const days = Object.keys(this.totals).sort();
        for (const d of days.slice(0, Math.max(0, days.length - DAYS_KEEP))) delete this.totals[d];
        writeFileSync(this.totalsFile, JSON.stringify(this.totals));
      } catch {
        /* same */
      }
    }
  }

  /** Requests in progress, oldest first. */
  activeList(): RequestEntry[] {
    return [...this.active.values()];
  }

  /** Totals by app for one day (default today), and for the month that day falls in. */
  totalsFor(t = Date.now()): { day: { all: Totals; apps: Record<string, Totals> }; month: Totals } {
    const today = dayOf(t);
    const month = today.slice(0, 7);
    const apps: Record<string, Totals> = {};
    const all: Totals = { ...ZERO };
    const mon: Totals = { ...ZERO };
    for (const [d, byApp] of Object.entries(this.totals)) {
      if (!d.startsWith(month)) continue;
      for (const [app, v] of Object.entries(byApp)) {
        sum(mon, v);
        if (d !== today) continue;
        apps[app] = { ...v };
        sum(all, v);
      }
    }
    return { day: { all, apps }, month: mon };
  }

  /** What the Requests tab needs on first paint: live rows, the newest finished rows, and totals. */
  snapshot(now = Date.now()) {
    return { now, active: this.activeList(), recent: this.recent.slice(-100).reverse(), totals: this.totalsFor(now) };
  }
}
