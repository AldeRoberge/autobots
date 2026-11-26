import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { oneLine } from '../util.ts';
import { builtin } from './builtin.ts';
import { chat, ping } from './client.ts';
import { ProviderError, type ChatMessage, type ErrorKind, type ProviderPlugin, type Resolved } from './types.ts';

export interface Health {
  status: 'ok' | 'error' | 'unchecked' | 'no-key' | 'disabled';
  checkedAt?: number;
  latencyMs?: number;
  calls: number;
  failures: number;
  lastOkAt?: number;
  lastError?: { kind: ErrorKind; message: string; at: number };
  holdUntil?: number;
}

export interface ProviderView {
  id: string;
  name: string;
  model: string;
  priority: number;
  limits?: string;
  signup?: string;
  source: 'builtin' | 'plugin';
  health: Health;
  /** Which env/keys vars are missing, when status is no-key. */
  missing: string[];
}

interface Entry {
  plugin: ProviderPlugin;
  source: 'builtin' | 'plugin';
  health: Health;
}

const valid = (p: unknown): p is ProviderPlugin => {
  const x = p as ProviderPlugin;
  return !!x && typeof x.id === 'string' && /^[a-z0-9_-]+$/.test(x.id) && typeof x.name === 'string' && typeof x.baseUrl === 'string' && typeof x.model === 'string' && Array.isArray(x.vars);
};

/** Plugin registry: loads built-ins and `<home>/plugins/*`, resolves credentials, tracks health, fails over. */
export class Registry {
  private entries = new Map<string, Entry>();
  /** Plugins that failed to load, shown in the UI instead of crashing the app. */
  readonly loadErrors: { file: string; message: string }[] = [];
  private keys: Record<string, { vars?: Record<string, string> }> = {};

  private home: string;
  private disabled: string[];
  constructor(home: string, disabled: string[] = []) {
    this.home = home;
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

  private varOf(id: string, name: string): string | undefined {
    return process.env[name] || this.keys[id]?.vars?.[name] || undefined;
  }

  private resolve(e: Entry): { r?: Resolved; missing: string[] } {
    const p = e.plugin;
    const vals: Record<string, string> = {};
    const missing: string[] = [];
    for (const v of p.vars) {
      const x = this.varOf(p.id, v);
      if (x) vals[v] = x;
      else missing.push(v);
    }
    if (missing.length && !p.keyless) return { missing };
    const baseUrl = p.baseUrl.replace(/\{(\w+)\}/g, (_, k: string) => vals[k] ?? '');
    const r: Resolved = {
      id: p.id,
      name: p.name,
      baseUrl,
      model: p.model,
      key: p.vars[0] ? (vals[p.vars[0]] ?? '') : '',
      priority: p.priority ?? 50,
      ...(p.limits ? { limits: p.limits } : {}),
      ...(p.signup ? { signup: p.signup } : {}),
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
          model: e.plugin.model,
          priority: e.plugin.priority ?? 50,
          ...(e.plugin.limits ? { limits: e.plugin.limits } : {}),
          ...(e.plugin.signup ? { signup: e.plugin.signup } : {}),
          source: e.source,
          health: { ...e.health, status: this.status(e, missing) },
          missing,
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
      h.lastError = { kind: err.kind, message: err.message, at: Date.now() };
      if (err.kind !== 'aborted') h.holdUntil = Date.now() + err.holdMs;
    });
  }

  /** One completion with failover down the priority list. Only throws ProviderError('unknown'|last error) when all fail. */
  async chat(messages: ChatMessage[], tools: unknown[], signal: AbortSignal, onNote: (s: string) => void = () => {}, prefer?: number): Promise<{ message: ChatMessage; provider: string }> {
    let last: ProviderError | undefined;
    let order = this.usable();
    // `prefer` rotates the start so different agents are served by different models when several are available.
    if (prefer !== undefined && order.length > 1) {
      const k = prefer % order.length;
      order = [...order.slice(k), ...order.slice(0, k)];
    }
    for (const p of order) {
      const t0 = Date.now();
      this.record(p.id, (h) => h.calls++);
      try {
        const message = await chat(p, messages, tools, signal);
        this.record(p.id, (h) => {
          h.status = 'ok';
          h.lastOkAt = Date.now();
          h.latencyMs = Date.now() - t0;
          delete h.holdUntil;
        });
        return { message, provider: p.id };
      } catch (e) {
        const err = e instanceof ProviderError ? e : new ProviderError('unknown', p.id, String((e as Error)?.message ?? e));
        if (err.kind === 'aborted') throw err;
        this.fail(p.id, err);
        onNote(`${p.id}: ${err.kind} — ${oneLine(err.message, 100)}; trying next`);
        last = err;
      }
    }
    throw last ?? new ProviderError('unknown', 'none', this.unavailable() ?? 'no provider');
  }

  /** Liveness-check one provider (or all). Measured results land in health. */
  async probe(id?: string): Promise<void> {
    const targets = [...this.entries.values()].filter((e) => (!id || e.plugin.id === id) && !this.disabled.includes(e.plugin.id));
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
            delete h.holdUntil;
          });
        } catch (x) {
          const err = x instanceof ProviderError ? x : new ProviderError('unknown', e.plugin.id, String((x as Error)?.message ?? x));
          this.fail(e.plugin.id, err);
          this.record(e.plugin.id, (h) => (h.checkedAt = Date.now()));
        }
      }),
    );
  }
}
