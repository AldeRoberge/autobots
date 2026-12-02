import { oneLine } from '../util.ts';
import { ProviderError, type ErrorKind } from './types.ts';

/**
 * Short, human words for why a provider failed, so "the assistant could not answer" says which models were tried and
 * what went wrong with each (never a bare "AggregateError", never a key).
 */

// Node socket and undici error codes, in the words a person would use.
const NET: Record<string, string> = {
  ECONNREFUSED: 'connection refused',
  ECONNRESET: 'connection reset',
  ECONNABORTED: 'connection aborted',
  ENOTFOUND: 'host not found',
  EAI_AGAIN: 'DNS lookup failed',
  ETIMEDOUT: 'connection timed out',
  EHOSTUNREACH: 'host unreachable',
  ENETUNREACH: 'network unreachable',
  EHOSTDOWN: 'host is down',
  EPIPE: 'connection closed',
  UND_ERR_SOCKET: 'connection closed',
  UND_ERR_CONNECT_TIMEOUT: 'connection timed out',
  UND_ERR_HEADERS_TIMEOUT: 'no reply headers in time',
  CERT_HAS_EXPIRED: 'TLS certificate expired',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'self-signed TLS certificate',
  SELF_SIGNED_CERT_IN_CHAIN: 'self-signed TLS certificate',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'TLS certificate not trusted',
  ERR_TLS_CERT_ALTNAME_INVALID: 'TLS certificate does not match the host',
};

/** Every error in fetch's chain: "fetch failed" → cause → AggregateError.errors (one per address tried). */
function chain(e: unknown, out: Error[] = [], depth = 0): Error[] {
  if (!e || typeof e !== 'object' || depth > 5 || out.includes(e as Error)) return out;
  out.push(e as Error);
  const x = e as { cause?: unknown; errors?: unknown };
  if (Array.isArray(x.errors)) for (const y of x.errors) chain(y, out, depth + 1);
  chain(x.cause, out, depth + 1);
  return out;
}

/**
 * Why a fetch never got a response, e.g. "connection refused at localhost:1235". When `localhost` resolves to both
 * ::1 and 127.0.0.1 (Windows), Node reports an AggregateError with an empty message: its codes are what matters.
 * Only the host and port are shown, never the path or query (where some providers put a key).
 */
export function networkReason(e: unknown, url: string): string {
  let host = '';
  try {
    host = new URL(url).host;
  } catch {
    /* no host to name */
  }
  const errs = chain(e);
  const code = errs.map((x) => (x as { code?: unknown }).code).find((c): c is string => typeof c === 'string' && !!c);
  const words = code ? (NET[code] ?? code) : errs.map((x) => x.message?.trim()).find((m) => m && !/^fetch failed$/i.test(m) && !/^AggregateError$/.test(m)) ?? 'network error';
  return oneLine(host ? `${words} at ${host}` : words, 120);
}

/** Known key values and things shaped like keys, blanked. */
export function redactSecrets(text: string, keys: string[] = []): string {
  let t = text;
  for (const k of keys) if (k && k.length >= 6) t = t.split(k).join('•••');
  return t
    .replace(/\b(Bearer|Basic|token|key)(\s*[:=]?\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1$2•••')
    .replace(/\b(sk|pk|rk|gsk|xai|csk|nvapi|hf|ghp|gho|github_pat|sk-ant|sk-or|AIza)[-_][A-Za-z0-9_-]{8,}/g, '•••')
    .replace(/\bAIza[A-Za-z0-9_-]{20,}/g, '•••')
    .replace(/[A-Za-z0-9_-]{40,}/g, '•••');
}

const KIND: Record<ErrorKind, string> = {
  auth: 'key rejected',
  rate_limit: 'rate limited',
  quota: 'out of credit',
  timeout: 'timed out',
  network: 'unreachable',
  server: 'server error',
  bad_request: 'request refused',
  context: 'conversation too long for it',
  aborted: 'stopped',
  unknown: 'failed',
};

const secs = (ms: number) => (ms >= 90_000 ? `${Math.round(ms / 60_000)} min` : `${Math.max(1, Math.round(ms / 1000))}s`);

/** One provider's failure in a few words: "rate limited, retry in 40s (HTTP 429: slow down)". */
export function failureReason(e: unknown, keys: string[] = []): string {
  if (!(e instanceof ProviderError)) {
    const m = e instanceof Error ? e.message || e.name : String(e ?? '');
    return oneLine(redactSecrets(m || 'failed', keys), 90);
  }
  // "add this provider's key first" is about a missing key, not a rejected one.
  const label = e.kind === 'auth' && /key first|no key|missing/i.test(e.message) ? 'no key' : KIND[e.kind];
  const wait = (e.kind === 'rate_limit' || e.kind === 'quota') && e.retryAfterMs ? `, retry in ${secs(e.retryAfterMs)}` : '';
  const detail = oneLine(redactSecrets(e.message, keys), 80);
  const said = !detail || detail === label || /^aborted$/i.test(detail) ? '' : ` (${detail})`;
  return `${label}${wait}${said}`;
}

/** Every provider that was tried and why it failed: "Bionic: unreachable (…); Groq: rate limited (…)". */
export function explainFailures(tried: { name: string; key?: string; error: unknown }[]): string {
  const keys = tried.map((t) => t.key ?? '');
  const parts = tried.map((t) => `${t.name}: ${failureReason(t.error, keys)}`);
  return parts.length ? parts.join('; ') : 'no provider was tried';
}
