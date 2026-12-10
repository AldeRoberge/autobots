import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

// Online model prices (USD per million tokens) and the cost of one request. Ported from vvd-ai-proxy's app/pricing.py.
// These are estimates: prices change. Fix them without touching code with `<home>/pricing.json`, e.g.
//   { "gpt-4o": [2.5, 10], "my-model": { "in": 1, "out": 3 } }
// which wins over the table below. A model not in either is free (cost 0), never invented. Local models are free.

type Price = [number, number];

/** Prefix of a model name -> price. The longest matching prefix wins. */
export const DEFAULT_PRICES: Record<string, Record<string, Price>> = {
  openai: {
    // Standard text rates from developers.openai.com/api/docs/pricing. The -law and -healthcare variants share their base model's prefix and price.
    'gpt-6.2-astra': [8, 40], 'gpt-6.2-sol': [2, 10], 'gpt-6.1-sol': [2, 10], 'gpt-6-astra': [10, 50],
    'gpt-6-cyber': [20, 100], 'gpt-6-rosalind': [10, 50], 'chat-latest': [5, 30],
    'gpt-5-nano': [0.05, 0.4], 'gpt-5-mini': [0.25, 2], 'gpt-5': [1.25, 10],
    'gpt-4.1-nano': [0.1, 0.4], 'gpt-4.1-mini': [0.4, 1.6], 'gpt-4.1': [2, 8],
    'gpt-4o-mini': [0.15, 0.6], 'gpt-4o': [2.5, 10],
    'o4-mini': [1.1, 4.4], 'o3-mini': [1.1, 4.4], o3: [2, 8], 'o1-mini': [1.1, 4.4], o1: [15, 60],
  },
  gemini: {
    'gemini-2.5-flash-lite': [0.1, 0.4], 'gemini-2.5-flash': [0.3, 2.5], 'gemini-2.5-pro': [1.25, 10],
    'gemini-2.0-flash-lite': [0.075, 0.3], 'gemini-2.0-flash': [0.1, 0.4],
    'gemini-1.5-flash': [0.075, 0.3], 'gemini-1.5-pro': [1.25, 5],
  },
  anthropic: {
    'claude-opus': [15, 75], 'claude-sonnet': [3, 15], 'claude-haiku': [0.8, 4],
    'claude-3-5-haiku': [0.8, 4], 'claude-3-haiku': [0.25, 1.25], 'claude-3-opus': [15, 75],
  },
  deepseek: { 'deepseek-chat': [0.27, 1.1], 'deepseek-reasoner': [0.55, 2.19] },
  xai: { 'grok-3-mini': [0.3, 0.5], 'grok-3': [3, 15], 'grok-4': [3, 15] },
};

/** Parses `<home>/pricing.json`. Bad entries are skipped; a missing or unreadable file gives no overrides. */
export function readOverrides(home: string): Record<string, Price> {
  const out: Record<string, Price> = {};
  const file = join(home, 'pricing.json');
  if (!existsSync(file)) return out;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return out;
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [model, price] of Object.entries(raw as Record<string, unknown>)) {
    let inP: unknown;
    let outP: unknown;
    if (Array.isArray(price)) [inP, outP] = price;
    else if (price && typeof price === 'object') ({ in: inP, out: outP } = price as { in?: unknown; out?: unknown });
    const a = Number(inP);
    const b = Number(outP);
    if (Number.isFinite(a) && Number.isFinite(b) && (inP !== undefined && inP !== null) && (outP !== undefined && outP !== null)) out[model.toLowerCase()] = [a, b];
  }
  return out;
}

function lookup(table: Record<string, Price>, model: string): Price | undefined {
  let best: string | undefined;
  for (const prefix of Object.keys(table)) if (model.startsWith(prefix) && (best === undefined || prefix.length > best.length)) best = prefix;
  return best === undefined ? undefined : table[best];
}

/** Price per million tokens for a provider's model, or undefined when unknown. */
export function priceFor(provider: string, model: string, overrides: Record<string, Price> = {}): Price | undefined {
  if (provider === 'local') return [0, 0];
  const m = (model || '').toLowerCase().replace(/^models\//, '');
  return lookup(overrides, m) ?? lookup(DEFAULT_PRICES[provider] ?? {}, m);
}

/** Estimated cost in USD of one request. Unknown models cost 0. */
export function costUsd(provider: string, model: string, tokensIn: number | undefined, tokensOut: number | undefined, overrides: Record<string, Price> = {}): number {
  const p = priceFor(provider, model, overrides);
  if (!p) return 0;
  return Math.round((((tokensIn ?? 0) * p[0] + (tokensOut ?? 0) * p[1]) / 1_000_000) * 1e6) / 1e6;
}
