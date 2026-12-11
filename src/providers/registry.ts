import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Ops } from '../ops.ts';
import { oneLine } from '../util.ts';
import { builtin } from './builtin.ts';
import { chat, listModels, ping, type QuotaWindow } from './client.ts';
import type { ProviderStat } from '../types.ts';
import { estimateCallTokens, type QuotaHint } from '../usage.ts';
import { DEFAULT_PRICES, priceFor, readOverrides } from '../pricing.ts';
import { DEFAULT_LOCAL, LocalGate, isLocalUrl, type GateView, type LocalLimits } from './localgate.ts';
import type { MachineStats } from '../machine.ts';
import { ProviderError, type ChatMessage, type ErrorKind, type ProviderPlugin, type Resolved } from './types.ts';

/** What a caller learns about each attempt of one chat call, as it happens: a start, then an end. */
export type AttemptEvent =
  | { type: 'start'; provider: string; model: string }
  | { type: 'end'; provider: string; model: string; outcome: 'ok' | 'error' | 'aborted'; kind?: ErrorKind; message?: string; latencyMs: number };

interface Lane {
  inFlight: number;
  limit: number;
  max: number;
  /** Successful calls since the limit last changed. */
  ok: number;
  waiters: (() => void)[];
}

export interface Health {
  status: 'ok' | 'error' | 'unchecked' | 'no-key' | 'disabled';
  checkedAt?: number;
  latencyMs?: number;
  calls: number;
  failures: number;
  lastOkAt?: number;
  /** Last failed call/probe, and when the current unbroken run of failures began (cleared on success). */
  lastFailAt?: number;
  failingSince?: number;
  lastError?: { kind: ErrorKind; message: string; at: number; status?: number; raw?: string; link?: string };
  holdUntil?: number;
  /** Rate-limit windows from the last successful response's headers, or exhausted after a quota error. */
  quota?: { windows: QuotaWindow[]; at: number; exhausted?: boolean };
}

export interface ProviderView {
  id: string;
  name: string;
  model: string;
  priority: number;
  limits?: string;
  /** Published numeric limits, for usage estimates. */
  quota?: QuotaHint;
  signup?: string;
  /** The user picked this model (env var or keys.json) instead of the default. */
  modelOverridden?: boolean;
  /** The model is detected from the local server unless overridden. */
  autoModel?: boolean;
  source: 'builtin' | 'plugin';
  health: Health;
  /** Which env/keys vars are missing, when status is no-key. */
  missing: string[];
  /** Every credential var the provider takes (names only), so the UI can replace a rejected key. */
  vars: string[];
}

interface Entry {
  plugin: ProviderPlugin;
  source: 'builtin' | 'plugin';
  health: Health;
}

const healKey = (provider: string, model: string) => `${provider}\n${model}`;

/** The provider rejected the model id itself (unknown, ambiguous, not served), not the request or the account. */
export const isModelError = (e: ProviderError): boolean => e.kind === 'bad_request' && /\b(model|alias)\b|no such/i.test(e.message);

/** The catalog id that means the same model as `want`: same id ignoring case, then `vendor/want`, `want:free`, `want-…`. */
export function matchModel(want: string, ids: string[]): string | undefined {
  const w = want.toLowerCase();
  const bare = (s: string) => s.toLowerCase().replace(/:free$/, '');
  const tail = (s: string) => bare(s).split('/').pop()!;
  const shortest = (xs: string[]) => [...xs].sort((a, b) => a.length - b.length)[0];
  const chatty = ids.filter((id) => !/embed|rerank|whisper|tts|image|moderation/i.test(id));
  return (
    chatty.find((id) => id.toLowerCase() === w) ??
    shortest(chatty.filter((id) => bare(id) === w)) ??
    shortest(chatty.filter((id) => tail(id) === w)) ??
    shortest(chatty.filter((id) => tail(id).startsWith(w + '-')))
  );
}

const valid = (p: unknown): p is ProviderPlugin => {
  const x = p as ProviderPlugin;
  return !!x && typeof x.id === 'string' && /^[a-z0-9_-]+$/.test(x.id) && typeof x.name === 'string' && typeof x.baseUrl === 'string' && typeof x.model === 'string' && Array.isArray(x.vars);
};

/** Whether a call carries an image (a list of content parts with an image in it). */
const hasImages = (messages: ChatMessage[]): boolean => messages.some((m) => Array.isArray(m.content) && (m.content as { type?: string }[]).some((c) => c?.type === 'image_url' || c?.type === 'image'));

/** Plugin registry: loads built-ins and `<home>/plugins/*`, resolves credentials, tracks health, fails over. */
export class Registry {
  private entries = new Map<string, Entry>();
  /** Plugins that failed to load, shown in the UI instead of crashing the app. */
  readonly loadErrors: { file: string; message: string }[] = [];
  private keys: Record<string, { vars?: Record<string, string>; model?: string }> = {};

  /** Sink for per-request stats (wired to Store.recordStat at boot). Never throws into the call path. */
  onStat?: (id: string, stat: ProviderStat) => void;
  /** Where calls and probes show up as live operations (wired by the Runner). */
  ops?: Ops;
  private home: string;
  private disabled: string[];
  /** Price overrides from <home>/pricing.json, read once. */
  private prices: Record<string, [number, number]>;
  constructor(home: string, disabled: string[] = []) {
    this.home = home;
    this.prices = readOverrides(home);
    this.disabled = disabled;
  }

  async load() {
    this.entries.clear();
    this.loadErrors.length = 0;
    for (const p of builtin) this.add(p, 'builtin');
    const dir = join(this.home, 'plugins');
    if (existsSync(dir)) {
      for (const f of readdirSync(dir).filter((f) => /\.(m?js|ts)$/.test(f))) {
        try {
          const mod = (await import(pathToFileURL(join(dir, f)).href)) as { default?: unknown };
          const list = Array.isArray(mod.default) ? mod.default : [mod.default];
          for (const p of list) {
            if (!valid(p)) throw new Error('default export is not a valid provider plugin (id, name, baseUrl, model, vars)');
            this.add(p, 'plugin');
          }
        } catch (e) {
          this.loadErrors.push({ file: f, message: oneLine(String((e as Error).message), 200) });
        }
      }
    }
    this.readKeys();
  }

  private add(plugin: ProviderPlugin, source: Entry['source']) {
    this.entries.set(plugin.id, { plugin, source, health: { status: 'unchecked', calls: 0, failures: 0 } });
  }

  private readKeys() {
    try {
      this.keys = JSON.parse(readFileSync(join(this.home, 'keys.json'), 'utf8'));
    } catch {
      this.keys = {};
    }
  }

  /** A model the user picked: env var first, then keys.json (set from the UI). Empty means use the plugin default. */
  private modelOverride(p: ProviderPlugin): string {
    return (p.modelVar && this.varOf(p.id, p.modelVar)) || this.keys[p.id]?.model || '';
  }

  /** Persist (or clear, with '') the chosen model for a provider in keys.json, keeping everything else in the file. */
  setModel(id: string, model: string): void {
    if (!this.entries.has(id)) throw new Error(`no provider called "${id}"`);
    const m = model.trim();
    if (m.length > 200 || [...m].some((c) => c < ' ')) throw new Error('that is not a valid model id');
    let file: Record<string, { vars?: Record<string, string>; model?: string }> = {};
    try {
      file = JSON.parse(readFileSync(join(this.home, 'keys.json'), 'utf8'));
    } catch {
      // no keys.json yet
    }
    const entry = (file[id] ??= {});
    if (m) entry.model = m;
    else delete entry.model;
    mkdirSync(this.home, { recursive: true });
    const tmp = join(this.home, 'keys.json.tmp');
    writeFileSync(tmp, JSON.stringify(file, null, 2) + '\n');
    renameSync(tmp, join(this.home, 'keys.json'));
    this.readKeys();
  }

  /**
   * Save (or, with '', remove) one credential of a provider in keys.json, keeping everything else in the file.
   * `name` must be one of the provider's own vars. The value takes effect at once: no restart. It is never logged or returned.
   */
  setKey(id: string, name: string, value: string): void {
    const e = this.entries.get(id);
    if (!e) throw new Error(`no provider called "${id}"`);
    if (!e.plugin.vars.includes(name)) throw new Error(`${e.plugin.name} has no setting called ${name}`);
    const v = value.trim();
    if (v.length > 4000 || [...v].some((c) => c < ' ')) throw new Error('that is not a valid key (no line breaks, at most 4000 characters)');
    let file: Record<string, { vars?: Record<string, string>; model?: string }> = {};
    try {
      file = JSON.parse(readFileSync(join(this.home, 'keys.json'), 'utf8'));
    } catch {
      // no keys.json yet
    }
    const entry = (file[id] ??= {});
    if (v) (entry.vars ??= {})[name] = v;
    else if (entry.vars) {
      delete entry.vars[name];
      if (!Object.keys(entry.vars).length) delete entry.vars;
    }
    if (!entry.vars && !entry.model) delete file[id];
    mkdirSync(this.home, { recursive: true });
    const tmp = join(this.home, 'keys.json.tmp');
    writeFileSync(tmp, JSON.stringify(file, null, 2) + '\n');
    renameSync(tmp, join(this.home, 'keys.json'));
    this.readKeys();
    // A fresh key starts from a clean slate: forget the failures and the hold left by the old (missing or wrong) one.
    this.record(id, (h) => {
      h.status = 'unchecked';
      delete h.lastError;
      delete h.failingSince;
      delete h.holdUntil;
    });
  }

  /** Models the provider's server lists, for the picker. */
  async models(id: string): Promise<{ models: string[]; current: string; auto: boolean; overridden: boolean }> {
    const e = this.entries.get(id);
    const { r } = e ? this.resolve(e) : {};
    if (!e || !r) throw new ProviderError('auth', id, e ? "add this provider's key first" : `no provider called "${id}"`);
    const op = this.ops?.start({ kind: 'provider', title: `List the models of ${r.name}`, step: `asking ${r.name} which models it serves`, root: true });
    let models: string[];
    try {
      models = await listModels(r, AbortSignal.timeout(10_000));
      op?.end('ok');
    } catch (e) {
      op?.end('failed', String((e as Error)?.message ?? e));
      throw e;
    }
    return { models, current: r.model, auto: !!r.autoModel, overridden: !!this.modelOverride(e.plugin) };
  }

  private varOf(id: string, name: string): string | undefined {
    return process.env[name] || this.keys[id]?.vars?.[name] || undefined;
  }

  private resolve(e: Entry): { r?: Resolved; missing: string[] } {
    const p = e.plugin;
    const vals: Record<string, string> = {};
    const missing: string[] = [];
    for (const [i, v] of p.vars.entries()) {
      const x = this.varOf(p.id, v) ?? (i === 0 ? (p.keyAliases ?? []).map((a) => this.varOf(p.id, a)).find(Boolean) : undefined);
      if (x) vals[v] = x;
      else missing.push(v);
    }
    if (missing.length && !p.keyless) return { missing };
    const urlOverride = [p.urlVar ?? []].flat().map((v) => this.varOf(p.id, v)).find(Boolean);
    const baseUrl = (urlOverride || p.baseUrl).replace(/\{(\w+)\}/g, (_, k: string) => vals[k] ?? '');
    const modelOverride = this.modelOverride(p);
    const r: Resolved = {
      id: p.id,
      name: p.name,
      baseUrl,
      model: modelOverride || p.model,
      ...(!modelOverride && p.autoModel ? { autoModel: true } : {}),
      ...(p.fallbackModels?.length ? { fallbackModels: p.fallbackModels } : {}),
      key: p.vars[0] ? (vals[p.vars[0]] ?? '') : '',
      priority: p.priority ?? 50,
      ...(p.limits ? { limits: p.limits } : {}),
      ...(p.signup ? { signup: p.signup } : {}),
      ...(p.pingPath ? { pingPath: p.pingPath } : {}),
      ...(p.extraBody ? { extraBody: p.extraBody } : {}),
      ...(p.headers ? { headers: p.headers } : {}),
    };
    return { r, missing: [] };
  }

  private status(e: Entry, missing: string[]): Health['status'] {
    if (this.disabled.includes(e.plugin.id)) return 'disabled';
    if (missing.length && !e.plugin.keyless) return 'no-key';
    return e.health.status === 'no-key' || e.health.status === 'disabled' ? 'unchecked' : e.health.status;
  }

  list(): ProviderView[] {
    return [...this.entries.values()]
      .map((e) => {
        const { missing } = this.resolve(e);
        return {
          id: e.plugin.id,
          name: e.plugin.name,
          model: this.modelOverride(e.plugin) || e.plugin.model,
          ...(this.modelOverride(e.plugin) ? { modelOverridden: true } : {}),
          ...(e.plugin.autoModel ? { autoModel: true } : {}),
          priority: e.plugin.priority ?? 50,
          ...(e.plugin.limits ? { limits: e.plugin.limits } : {}),
          ...(e.plugin.quota ? { quota: e.plugin.quota } : {}),
          ...(e.plugin.signup ? { signup: e.plugin.signup } : {}),
          source: e.source,
          health: { ...e.health, status: this.status(e, missing) },
          missing,
          vars: [...e.plugin.vars],
        };
      })
      .sort((a, b) => a.priority - b.priority);
  }

  /** Providers that can be called right now, best first. */
  usable(): Resolved[] {
    const t = Date.now();
    return [...this.entries.values()]
      .filter((e) => !this.disabled.includes(e.plugin.id) && !(e.health.holdUntil && e.health.holdUntil > t))
      .map((e) => this.resolve(e).r)
      .filter((r): r is Resolved => !!r)
      .sort((a, b) => a.priority - b.priority);
  }

  /** Reason one specific provider can't run right now, or null. Used by single-provider engines like bionic. */
  unavailableFor(id: string): string | null {
    if (this.usable().some((p) => p.id === id)) return null;
    const v = this.list().find((p) => p.id === id);
    if (!v) return `provider ${id} is not installed`;
    if (v.health.status === 'disabled') return `${v.name} is disabled`;
    if (v.health.status === 'no-key') return `${v.name} has no key`;
    return `${v.name} is paused after errors (see Providers)`;
  }

  /** Reason nothing can run, or null. */
  unavailable(): string | null {
    if (this.usable().length) return null;
    const any = this.list().some((p) => p.health.status !== 'no-key' && p.health.status !== 'disabled');
    return any ? 'every provider is paused after errors (see Providers)' : 'no provider has a key: add data/keys.json or env vars';
  }

  private record(id: string, f: (h: Health) => void) {
    const e = this.entries.get(id);
    if (e) f(e.health);
  }

  private fail(id: string, err: ProviderError) {
    this.record(id, (h) => {
      h.failures++;
      h.status = 'error';
      if (err.kind !== 'aborted') {
        h.lastFailAt = Date.now();
        h.failingSince ??= h.lastFailAt;
      }
      h.lastError = { kind: err.kind, message: err.message, at: Date.now(), ...(err.status ? { status: err.status } : {}), ...(err.raw ? { raw: err.raw } : {}), ...(err.link ? { link: err.link } : {}) };
      if (err.kind === 'quota') h.quota = { windows: h.quota?.windows ?? [], at: Date.now(), exhausted: true };
      if (err.kind !== 'aborted') h.holdUntil = Date.now() + err.holdMs;
    });
  }

  /**
   * Concurrency lanes. Each provider takes at most `limit` calls at once. The limit grows by one after every `limit`
   * successful calls (up to `max`) and halves when the provider pushes back (rate limit, quota, server error, timeout).
   * A local server stays at one slot, and every local server shares one queue (`local`), so models are not loaded together.
   */
  /** The queue for every model server on this computer, and how hard it may push the machine. */
  readonly local = new LocalGate({ ...DEFAULT_LOCAL, gapMs: 0, busyGapMs: 0 }); // no rest until the Runner applies the config
  /** Sets the local limits and where to read this computer's load from (wired at boot). */
  configureLocal(limits: LocalLimits, read?: () => Pick<MachineStats, 'cpu' | 'memory'> | null) {
    this.local.configure(limits, read);
  }
  localView(): GateView {
    return this.local.view();
  }
  /** A provider a waiting local call may go to: hosted, free (never paid, never one with a price), and no images in the call. */
  private canSpillTo(q: Resolved, messages: ChatMessage[]): boolean {
    if (isLocalUrl(q.baseUrl) || q.id in DEFAULT_PRICES || this.unitCost(q) > 0) return false;
    return !hasImages(messages);
  }
  private lanes = new Map<string, Lane>();
  private lane(p: Resolved): Lane {
    let l = this.lanes.get(p.id);
    if (!l) {
      const local = isLocalUrl(p.baseUrl);
      l = { inFlight: 0, limit: local ? 1 : 2, max: local ? 1 : 16, ok: 0, waiters: [] };
      this.lanes.set(p.id, l);
    }
    return l;
  }
  /** Calls in flight plus calls waiting, per slot: lower means less busy. */
  private busyness(p: Resolved): number {
    const l = this.lane(p);
    return (l.inFlight + l.waiters.length) / l.limit;
  }
  /** Price per million tokens (input + output) for a provider's model. 0 means free, or unknown: never invented as paid. */
  private unitCost(p: Resolved): number {
    const pr = priceFor(p.id, p.model, this.prices);
    return pr ? pr[0] + pr[1] : 0;
  }
  /** Hands free slots to waiting calls. */
  private pump(l: Lane) {
    while (l.waiters.length && l.inFlight < l.limit) {
      l.inFlight++;
      l.waiters.shift()!();
    }
  }
  /** Takes a slot on a provider, waiting for one if it is full. Call the returned function to give it back. */
  private async acquire(p: Resolved): Promise<() => void> {
    const l = this.lane(p);
    if (!l.waiters.length && l.inFlight < l.limit) l.inFlight++;
    else await new Promise<void>((resolve) => l.waiters.push(resolve));
    let given = false;
    return () => {
      if (given) return;
      given = true;
      l.inFlight--;
      this.pump(l);
    };
  }
  /** Adjusts a provider's limit from one call's outcome. */
  private learn(p: Resolved, ok: boolean, kind?: ErrorKind) {
    const l = this.lane(p);
    if (ok) {
      l.ok++;
      if (l.ok >= l.limit && l.limit < l.max) {
        l.limit++;
        l.ok = 0;
        this.pump(l);
      }
      return;
    }
    if (kind === 'rate_limit' || kind === 'quota' || kind === 'server' || kind === 'timeout') {
      l.limit = Math.max(1, Math.floor(l.limit / 2));
      l.ok = 0;
    }
  }
  /** Each provider's slots now: calls running, calls waiting, and the current limit. */
  lanesView(): { id: string; inFlight: number; waiting: number; limit: number; max: number }[] {
    return [...this.lanes].map(([id, l]) => ({ id, inFlight: l.inFlight, waiting: l.waiters.length, limit: l.limit, max: l.max }));
  }

  /** Requested model -> the id this provider actually serves it as, learned from a rejection. In memory only. */
  private healed = new Map<string, string>();
  /** Each provider's model list, kept for an hour (five minutes when it could not be read). */
  private catalogs = new Map<string, { ids: string[]; at: number }>();
  private async catalog(p: Resolved, signal: AbortSignal): Promise<string[]> {
    const hit = this.catalogs.get(p.id);
    if (hit && Date.now() - hit.at < (hit.ids.length ? 3_600_000 : 300_000)) return hit.ids;
    let ids: string[] = [];
    try {
      ids = await listModels(p, AbortSignal.any([signal, AbortSignal.timeout(8_000)]));
    } catch {
      // no catalog (endpoint missing or down): the provider's own models are tried instead
    }
    this.catalogs.set(p.id, { ids, at: Date.now() });
    return ids;
  }

  /** One completion with failover down the priority list. Only throws ProviderError('unknown'|last error) when all fail. */
  async chat(messages: ChatMessage[], tools: unknown[], signal: AbortSignal, onNote: (s: string) => void = () => {}, prefer?: number, only?: string, model?: string, hooks?: { onDelta?: (s: string) => void; onReset?: () => void; onAttempt?: (ev: AttemptEvent) => void }): Promise<{ message: ChatMessage; provider: string; use?: { model: string; in: number; out: number } }> {
    let order = only ? this.usable().filter((p) => p.id === only) : this.usable();
    // `prefer` rotates the start so different agents are served by different models when several are available.
    if (prefer !== undefined && order.length > 1) {
      const k = prefer % order.length;
      order = [...order.slice(k), ...order.slice(0, k)];
    } else if (order.length > 1) {
      // Spread the work: the least busy provider first; the priority order only breaks ties.
      // Free providers first, then the cheapest paid one. Among equals: the least busy, then the priority order.
      order = [...order].sort((a, b) => this.unitCost(a) - this.unitCost(b) || this.busyness(a) - this.busyness(b) || a.priority - b.priority);
      // Images need the local vision model, and with spilling off the user wants everything local: local servers go first and wait their turn.
      if (hasImages(messages) || !this.local.limits.spill) order = [...order.filter((p) => isLocalUrl(p.baseUrl)), ...order.filter((p) => !isLocalUrl(p.baseUrl))];
    }
    // Shown live on the Activity page, nested under whatever asked (a scout, a task, a goal).
    const first = order[0];
    const op = this.ops?.start({ kind: 'provider', title: 'Ask a model', step: first ? `waiting for ${first.name} (${model ?? first.model})` : 'no provider available', ...(order.length > 1 ? { detail: `${order.length} providers to try in turn` } : {}) });
    try {
      const res = await this.chatIn(order, messages, tools, signal, onNote, (s) => op?.step(s), model, hooks);
      op?.end('ok', `answered by ${res.provider}`);
      return res;
    } catch (e) {
      op?.end((e as ProviderError)?.kind === 'aborted' ? 'cancelled' : 'failed', String((e as Error)?.message ?? e));
      throw e;
    }
  }

  private async chatIn(order: Resolved[], messages: ChatMessage[], tools: unknown[], signal: AbortSignal, note: (s: string) => void, step: (s: string) => void, model?: string, hooks?: { onDelta?: (s: string) => void; onReset?: () => void; onAttempt?: (ev: AttemptEvent) => void }): Promise<{ message: ChatMessage; provider: string; use?: { model: string; in: number; out: number } }> {
    // Failover notes go to the caller's log and also become the live step.
    const onNote = (s: string) => {
      note(s);
      step(s);
    };
    // Text already streamed to the caller by an attempt that then failed: the next attempt starts the answer over.
    let streamed = false;
    const onDelta = hooks?.onDelta ? (s: string) => { streamed = true; hooks.onDelta!(s); } : undefined;
    const restart = () => { if (streamed) { streamed = false; hooks?.onReset?.(); } };
    let last: ProviderError | undefined;
    // A provider that said "too big" is not broken, and the providers tried after it may fail for unrelated reasons (no credit, rate limit).
    // Report the size problem, so the caller shrinks the conversation instead of treating the whole list as down.
    let tooBig: ProviderError | undefined;
    // Local servers share one queue. A call that would wait for it goes to a free hosted provider instead when one is
    // next in line (never a paid one, never with images); a skipped local server is tried again last if they all fail.
    const queue = [...order];
    const forced = new Set<string>();
    for (let i = 0; i < queue.length; i++) {
      const p = queue[i]!;
      const local = isLocalUrl(p.baseUrl);
      if (local && !forced.has(p.id) && this.local.limits.spill && this.local.wouldWait() && queue.slice(i + 1).some((q) => this.canSpillTo(q, messages))) {
        onNote(`${p.id}: this computer's local models are busy; trying a free hosted provider`);
        forced.add(p.id);
        queue.push(p);
        continue;
      }
      const t0 = Date.now();
      step(`waiting for ${p.name} (${model ?? p.model})`);
      const releaseGate = local ? await this.local.acquire(p.id, signal, (why) => onNote(`${p.id}: waiting, ${why}`)) : undefined;
      let releaseLane: () => void;
      try {
        releaseLane = await this.acquire(p);
      } catch (e) {
        releaseGate?.();
        throw e;
      }
      const release = () => {
        releaseLane();
        releaseGate?.();
      };
      hooks?.onAttempt?.({ type: 'start', provider: p.id, model: model ?? p.model });
      this.record(p.id, (h) => h.calls++);
      try {
        const usage: { tokensIn?: number; tokensOut?: number; quota?: QuotaWindow[] } = {};
        let message: ChatMessage | undefined;
        // A requested model goes first (a remembered fix for it, if any), then the provider's own models: a caller's
        // model id that this provider does not know must not make the whole provider fail.
        const own = [p.model, ...(p.fallbackModels ?? [])];
        const models = model ? [...new Set([this.healed.get(healKey(p.id, model)) ?? model, ...own])] : own;
        let answeredBy = p.model;
        let looked = false;
        for (let i = 0; i < models.length; i++) {
          try {
            message = await chat(i || model ? { ...p, model: models[i]! } : p, messages, tools, signal, usage, onDelta);
            answeredBy = models[i]!;
            if (i) onNote(`${p.id}: ${models[0]} unavailable; answered by ${models[i]}`);
            if (model && models[i] !== model && own.indexOf(models[i]!) < 0) this.healed.set(healKey(p.id, model), models[i]!);
            break;
          } catch (me) {
            // Overloaded / rate limited / slow on this model: try the provider's next model before leaving the provider.
            const k = me instanceof ProviderError ? me.kind : '';
            restart();
            if (me instanceof ProviderError && isModelError(me)) {
              // The id is wrong for this provider: forget a remembered fix, then look for the id in the provider's own catalog.
              if (model && models[i] !== model && this.healed.get(healKey(p.id, model)) === models[i]) this.healed.delete(healKey(p.id, model));
              if (model && !looked && i === 0) {
                looked = true;
                const hit = matchModel(model, await this.catalog(p, signal));
                if (hit && !models.includes(hit)) models.splice(1, 0, hit);
              }
              if (i < models.length - 1) {
                onNote(`${p.id}: ${models[i]} not available here; trying ${models[i + 1]}`);
                continue;
              }
            }
            if (i < models.length - 1 && (k === 'server' || k === 'rate_limit' || k === 'timeout')) {
              onNote(`${p.id}: ${models[i]} ${k}; switching to ${models[i + 1]}`);
              continue;
            }
            throw me;
          }
        }
        if (!message) throw new ProviderError('unknown', p.id, 'no model answered');
        const { quota, ...tokens } = usage;
        // No usage field in the reply: estimate from the text, and mark it so it is never shown as measured.
        const est = tokens.tokensIn === undefined || tokens.tokensOut === undefined ? estimateCallTokens(messages, tools, message) : null;
        const stat: ProviderStat = { t: t0, outcome: 'success', latencyMs: Date.now() - t0, tokensIn: tokens.tokensIn ?? est!.tokensIn, tokensOut: tokens.tokensOut ?? est!.tokensOut, ...(est ? { tokensEst: true as const } : {}) };
        this.onStat?.(p.id, stat);
        this.record(p.id, (h) => {
          h.status = 'ok';
          h.lastOkAt = Date.now();
          h.latencyMs = Date.now() - t0;
          delete h.failingSince;
          delete h.holdUntil;
          if (quota) h.quota = { windows: quota, at: Date.now() };
          else if (h.quota?.exhausted) delete h.quota;
        });
        this.learn(p, true);
        hooks?.onAttempt?.({ type: 'end', provider: p.id, model: answeredBy, outcome: 'ok', latencyMs: Date.now() - t0 });
        return { message, provider: p.id, use: { model: answeredBy, in: stat.tokensIn!, out: stat.tokensOut! } };
      } catch (e) {
        const err = e instanceof ProviderError ? e : new ProviderError('unknown', p.id, String((e as Error)?.message ?? e));
        hooks?.onAttempt?.({ type: 'end', provider: p.id, model: model ?? p.model, outcome: err.kind === 'aborted' ? 'aborted' : 'error', kind: err.kind, message: err.message.slice(0, 300), latencyMs: Date.now() - t0 });
        if (err.kind === 'aborted') throw err;
        this.learn(p, false, err.kind);
        restart();
        this.onStat?.(p.id, { t: t0, outcome: err.kind === 'timeout' ? 'timeout' : 'error', latencyMs: Date.now() - t0 });
        if (err.kind === 'context') {
          // Not a provider fault: no failure count, no hold. Another provider may have a bigger window.
          tooBig = err;
          onNote(`${p.id}: conversation too big for it (~${estimateCallTokens(messages, tools, { role: 'assistant' }).tokensIn} tokens sent); trying next`);
          continue;
        }
        // A model id the provider does not know (after every model was tried) is not the provider's fault: no hold.
        if (!isModelError(err)) this.fail(p.id, err);
        onNote(`${p.id}: ${err.kind} — ${oneLine(err.message, 100)}; trying next`);
        last = err;
      } finally {
        release();
      }
    }
    throw tooBig ?? last ?? new ProviderError('unknown', 'none', this.unavailable() ?? 'no provider');
  }

  /** Liveness-check one provider (or all). Measured results land in health. */
  async probe(id?: string): Promise<void> {
    const targets = [...this.entries.values()].filter((e) => (!id || e.plugin.id === id) && !this.disabled.includes(e.plugin.id) && this.resolve(e).r);
    if (!targets.length) return;
    const waiting = new Set(targets.map((e) => e.plugin.name));
    const left = () => `waiting for ${[...waiting].slice(0, 4).join(', ')}${waiting.size > 4 ? ` and ${waiting.size - 4} more` : ''}`;
    const op = this.ops?.start({ kind: 'probe', title: id ? `Check ${targets[0]!.plugin.name}` : 'Check the model providers', step: left(), detail: `${targets.length} provider${targets.length === 1 ? '' : 's'}`, root: true });
    try {
      await this.probeAll(targets, () => op?.step(left()), waiting);
    } finally {
      op?.end('ok');
    }
  }

  private async probeAll(targets: Entry[], tick: () => void, waiting: Set<string>) {
    await Promise.all(
      targets.map(async (e) => {
        const { r } = this.resolve(e);
        if (!r) return;
        const t0 = Date.now();
        try {
          await ping(r, AbortSignal.timeout(20_000));
          this.record(e.plugin.id, (h) => {
            h.status = 'ok';
            h.checkedAt = Date.now();
            h.latencyMs = h.checkedAt - t0;
            h.lastOkAt = h.checkedAt;
            delete h.failingSince;
            delete h.holdUntil;
          });
        } catch (x) {
          const err = x instanceof ProviderError ? x : new ProviderError('unknown', e.plugin.id, String((x as Error)?.message ?? x));
          this.fail(e.plugin.id, err);
          this.record(e.plugin.id, (h) => (h.checkedAt = Date.now()));
        } finally {
          waiting.delete(e.plugin.name);
          if (waiting.size) tick();
        }
      }),
    );
  }
}
