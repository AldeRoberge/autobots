// Crédit restant chez les fournisseurs en ligne, avec alerte quand il devient bas.
//
// Aucun fournisseur n'expose le solde prépayé avec une clé d'API ordinaire. Le solde est donc *estimé* : vous indiquez
// ce qu'il restait à une date (le montant de la dernière recharge), le proxy retranche ce qu'il a lui-même mesuré depuis.
// Un refus « crédit épuisé » d'un fournisseur fait foi, quel que soit le calcul.
//
// `data/credits.json` : {"openai": {"balance_usd": 20, "as_of": 1790000000, "warn_usd": 5, "exhausted_at": null}}
// Port of vvd-ai-proxy app/credits.py.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const CREDIT_PROVIDERS = [
  'openai', 'anthropic', 'gemini', 'mistral', 'groq', 'deepseek', 'xai', 'openrouter',
  'cerebras', 'zai', 'nvidia', 'cloudflare', 'axforge',
] as const;
export const DEFAULT_WARN_USD = 5;

export interface CreditEntry {
  balance_usd?: number | null;
  as_of?: number | null;
  warn_usd?: number | null;
  exhausted_at?: number | null;
}

export type CreditState = 'none' | 'ok' | 'low' | 'empty';

export interface CreditStatus {
  state: CreditState;
  balance_usd: number | null;
  as_of: number | null;
  warn_usd: number;
  spent_usd: number;
  remaining_usd: number | null;
  exhausted_at: number | null;
}

function round(n: number, digits: number): number {
  const f = 10 ** digits;
  return Math.round(n * f) / f;
}

function isNil(v: unknown): v is null | undefined {
  return v === null || v === undefined;
}

function isDict(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isProvider(p: string): boolean {
  return (CREDIT_PROVIDERS as readonly string[]).includes(p);
}

export class Credits {
  path: string;
  private data = new Map<string, CreditEntry>();

  constructor(path: string) {
    this.path = path;
    this.load();
  }

  /** Reads the file; a missing or unreadable file gives no entries. Unknown providers are dropped. */
  load(): void {
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.path, 'utf8'));
    } catch {
      raw = {};
    }
    const next = new Map<string, CreditEntry>();
    if (isDict(raw)) {
      for (const [p, cfg] of Object.entries(raw)) {
        if (isProvider(p) && isDict(cfg)) next.set(p, { ...cfg } as CreditEntry);
      }
    }
    this.data = next;
  }

  get(provider: string): CreditEntry {
    return this.data.get(provider) ?? {};
  }

  /** Declared balance as of now (null removes it); a recharge clears the exhausted flag. */
  set(provider: string, balance_usd: number | null | undefined, warn_usd: number | null | undefined): void {
    if (isNil(balance_usd)) {
      this.data.delete(provider);
    } else {
      this.data.set(provider, {
        balance_usd: Number(balance_usd),
        as_of: Date.now() / 1000,
        warn_usd: isNil(warn_usd) ? DEFAULT_WARN_USD : Number(warn_usd),
        exhausted_at: null,
      });
    }
    this.save();
  }

  /** The provider refused a request for lack of credit: keep it flagged even without a declared balance. */
  markExhausted(provider: string): void {
    if (!isProvider(provider)) return;
    let cfg = this.data.get(provider);
    if (!cfg) {
      cfg = {};
      this.data.set(provider, cfg);
    }
    if (!cfg.exhausted_at) {
      cfg.exhausted_at = Date.now() / 1000;
      this.save();
    }
  }

  /** A request succeeded since: the credit is back (recharged outside the proxy). */
  clearExhausted(provider: string): void {
    const cfg = this.data.get(provider);
    if (cfg && cfg.exhausted_at) {
      cfg.exhausted_at = null;
      this.save();
    }
  }

  /** Per provider: state none | ok | low | empty, estimated balance, spend since the declared balance. */
  status(spentSince: Record<string, number>): Record<string, CreditStatus> {
    const out: Record<string, CreditStatus> = {};
    for (const p of CREDIT_PROVIDERS) {
      const cfg = this.data.get(p) ?? {};
      const balance = cfg.balance_usd ?? null;
      const warn = cfg.warn_usd ?? DEFAULT_WARN_USD;
      const spent = spentSince[p] ?? 0;
      const remaining = balance === null ? null : round(balance - spent, 4);
      let state: CreditState;
      if (cfg.exhausted_at || (remaining !== null && remaining <= 0)) state = 'empty';
      else if (remaining !== null && remaining <= warn) state = 'low';
      else state = remaining === null ? 'none' : 'ok';
      out[p] = {
        state,
        balance_usd: balance,
        as_of: cfg.as_of ?? null,
        warn_usd: warn,
        spent_usd: round(spent, 4),
        remaining_usd: remaining,
        exhausted_at: cfg.exhausted_at ?? null,
      };
    }
    return out;
  }

  private save(): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(Object.fromEntries(this.data), null, 2), 'utf8');
  }
}
