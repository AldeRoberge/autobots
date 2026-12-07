import type { QuotaHint } from '../usage.ts';

/**
 * Provider plugin contract. A plugin is a plain object (default export of a .ts/.js file, or an array of them).
 * Built-ins live in ./builtin.ts; your own go in `<data>/plugins/*.js` and are loaded at start.
 */
export interface ProviderPlugin {
  /** Unique, lowercase, e.g. "groq". */
  id: string;
  name: string;
  /** Env vars / keys.json vars that hold credentials. All must be present unless `keyless`. */
  vars: string[];
  /** Other env var names accepted in place of `vars[0]` (e.g. GOOGLE_API_KEY for Gemini). The first one set is used as the key. */
  keyAliases?: string[];
  keyless?: boolean;
  /** Runs on this computer: tried first, and the only providers a gateway request may use below the urgency threshold. */
  local?: boolean;
  /** Native API shape: 'openai' (OpenAI-compatible, the default) or 'anthropic' (Messages API, translated). */
  wire?: 'openai' | 'anthropic';
  /** OpenAI-compatible base URL. `{VAR}` placeholders are filled from vars. */
  baseUrl: string;
  /** Optional env / keys.json var that overrides `baseUrl` when set (e.g. a custom host or port). With a list, the first one set wins. */
  urlVar?: string | string[];
  /** Optional env / keys.json var that overrides `model` when set (e.g. BIONIC_MODEL). */
  modelVar?: string;
  /** Ask the server (GET /models) which model is loaded and use that, unless a `modelVar` override is set. For local servers. */
  autoModel?: boolean;
  /** Model used for coding tasks. */
  model: string;
  /** Same-provider models tried in order when `model` is overloaded (5xx), rate limited or slow, before failing over to another provider. */
  fallbackModels?: string[];
  /** Lower runs first. Local = 10, free hosted = 50. */
  priority?: number;
  /** Human-readable limits, shown in the UI. */
  limits?: string;
  /** Published limits as numbers, for estimating what is left when responses carry no rate-limit headers. Numbers in `limits` ("20 req/min") are read too. */
  quota?: QuotaHint;
  signup?: string;
  /** Liveness-check path relative to baseUrl (default "/models"), for providers whose /models rejects GET. */
  pingPath?: string;
  /** Extra JSON merged into every chat request body (e.g. provider routing hints). */
  extraBody?: Record<string, unknown>;
  /** Extra headers. */
  headers?: Record<string, string>;
}

export interface Resolved {
  id: string;
  name: string;
  baseUrl: string;
  model: string;
  autoModel?: boolean;
  fallbackModels?: string[];
  key: string;
  local?: boolean;
  wire?: 'openai' | 'anthropic';
  priority: number;
  limits?: string;
  signup?: string;
  pingPath?: string;
  extraBody?: Record<string, unknown>;
  headers?: Record<string, string>;
}

export type ErrorKind =
  | 'auth' // 401/403: key invalid or revoked; do not retry until the key changes
  | 'rate_limit' // 429: retry after a pause
  | 'quota' // out of free credits for the period
  | 'timeout'
  | 'network'
  | 'server' // 5xx
  | 'bad_request' // 400/404/422: our request or model id is wrong
  | 'context' // the conversation is bigger than this model's context window (or per-request token cap): shrink it, the provider is fine
  | 'aborted'
  | 'unknown';

/** Every failure from a provider is one of these, so callers branch on `kind`, never on strings. */
export class ProviderError extends Error {
  readonly kind: ErrorKind;
  readonly provider: string;
  readonly status?: number;
  readonly retryAfterMs?: number;
  /** The response body as received (trimmed), for "show raw error". */
  readonly raw?: string;
  /** A link the provider sent with the error (billing page, docs). */
  readonly link?: string;
  constructor(kind: ErrorKind, provider: string, message: string, extra: { status?: number; retryAfterMs?: number; raw?: string; link?: string } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.kind = kind;
    this.provider = provider;
    if (extra.status !== undefined) this.status = extra.status;
    if (extra.retryAfterMs !== undefined) this.retryAfterMs = extra.retryAfterMs;
    if (extra.raw) this.raw = extra.raw;
    if (extra.link) this.link = extra.link;
  }
  /** Worth trying the same request on a different provider. */
  get failover(): boolean {
    return this.kind !== 'aborted';
  }
  /** How long this provider should be left alone. */
  get holdMs(): number {
    if (this.retryAfterMs) return Math.min(this.retryAfterMs, 6 * 3_600_000);
    switch (this.kind) {
      case 'auth':
        return 6 * 3_600_000;
      case 'quota':
        return 3_600_000;
      case 'rate_limit':
        return 10 * 60_000;
      case 'bad_request':
        return 30 * 60_000;
      case 'context':
        return 0; // the request was too big, not the provider: never leave it alone for that
      default:
        return 2 * 60_000;
    }
  }
}

export interface ChatMessage {
  role: string;
  content?: string | null;
  tool_calls?: { id: string; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}
