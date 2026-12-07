import { oneLine, replyText } from '../util.ts';
import { networkReason } from './explain.ts';
import { ProviderError, type ChatMessage, type ErrorKind, type Resolved } from './types.ts';
import { fromAnthropic, toAnthropic } from './wire.ts';

// How providers say "this conversation does not fit": llama.cpp/LM Studio ("Context size has been exceeded"), OpenAI
// (context_length_exceeded), Anthropic-style ("prompt is too long"), Groq (413 "Request too large for model").
const CONTEXT_FULL = /context[\s_-]*(size|length|window)|prompt is too long|request too large|too many tokens|maximum.{0,30}\btokens?\b|exceeds? the (maximum|limit|model)|input.{0,20}too (long|large)/i;

export function classify(status: number, body: string): ErrorKind {
  if (status === 401 || status === 403) return 'auth';
  if (status === 413) return 'context';
  if (status === 429) return /quota|credit|billing|exceeded your current/i.test(body) ? 'quota' : 'rate_limit';
  if (status === 402) return 'quota';
  if (status === 408) return 'timeout';
  if ((status === 400 || status === 422) && CONTEXT_FULL.test(body)) return 'context';
  // The model is down, not our request: counts as a server error so the provider's next model is tried and the hold is short.
  if (status >= 400 && /model_unavailable|model\b.{0,80}\b(currently|temporarily) unavailable/i.test(body)) return 'server';
  if (status >= 500) return 'server';
  if (status >= 400) return 'bad_request';
  return 'unknown';
}

function retryAfter(h: Headers): number | undefined {
  const v = h.get('retry-after');
  if (!v) return undefined;
  const s = Number(v);
  if (Number.isFinite(s)) return s * 1000;
  const d = Date.parse(v);
  return Number.isNaN(d) ? undefined : Math.max(0, d - Date.now());
}

const root = (p: Resolved) => p.baseUrl.replace(/\/$/, '');
const headers = (p: Resolved) => ({
  'content-type': 'application/json',
  ...(p.wire === 'anthropic' ? { 'x-api-key': p.key, 'anthropic-version': '2023-06-01' } : p.key ? { authorization: `Bearer ${p.key}` } : {}),
  ...p.headers,
});

async function call(p: Resolved, url: string, init: RequestInit, signal: AbortSignal, timeoutMs: number): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
  } catch (e) {
    if (signal.aborted) throw new ProviderError('aborted', p.id, 'aborted');
    const name = (e as Error).name;
    if (name === 'TimeoutError' || name === 'AbortError') throw new ProviderError('timeout', p.id, `no answer in ${timeoutMs / 1000}s`);
    throw new ProviderError('network', p.id, networkReason(e, url));
  }
}

/** A readable message, error code and link from an error body (JSON or text). */
export function readError(body: string): { message: string; code?: string; link?: string } {
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    const html = /<title>([^<]+)<\/title>/i.exec(body);
    return { message: oneLine(html ? html[1]! : body, 200) };
  }
  const first = Array.isArray(j) ? j[0] : j;
  const e = first && typeof first === 'object' ? ((first as Record<string, unknown>).error ?? first) : first;
  const o = e && typeof e === 'object' ? (e as Record<string, unknown>) : {};
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
  const message = str(o.message) ?? str(o.detail) ?? str(o.error) ?? str(e) ?? str((first as Record<string, unknown>)?.message) ?? oneLine(body, 200);
  const code = str(o.code) ?? str(o.type) ?? str(o.status);
  const link = Object.entries(o).find(([k, v]) => /url|link/i.test(k) && typeof v === 'string' && /^https?:\/\//.test(v))?.[1] as string | undefined
    ?? /https?:\/\/[^\s"'<>)]+/.exec(message)?.[0];
  return { message: oneLine(message, 300), ...(code ? { code } : {}), ...(link ? { link } : {}) };
}

async function fail(p: Resolved, r: Response): Promise<never> {
  const body = await r.text().catch(() => '');
  const ra = retryAfter(r.headers);
  const e = readError(body);
  throw new ProviderError(classify(r.status, body), p.id, `HTTP ${r.status}${e.code ? ' ' + e.code : ''}: ${e.message}`, {
    status: r.status,
    ...(ra !== undefined ? { retryAfterMs: ra } : {}),
    ...(body ? { raw: body.slice(0, 2000) } : {}),
    ...(e.link ? { link: e.link } : {}),
  });
}

/** One rate-limit window a provider reported in its response headers. */
export interface QuotaWindow {
  label: string;
  remaining: number;
  limit: number;
  resetAt?: number;
}
// "1m30.5s", "45s", "250ms", plain seconds, or an epoch (s or ms).
function resetIn(v: string | null, now: number): number | undefined {
  if (!v) return undefined;
  const n = Number(v);
  if (Number.isFinite(n)) return n > 1e12 ? n : n > 1e9 ? n * 1000 : now + n * 1000;
  let ms = 0;
  for (const [, x, u] of v.matchAll(/([\d.]+)(ms|h|m|s)/g)) ms += Number(x) * (u === 'h' ? 3_600_000 : u === 'm' ? 60_000 : u === 's' ? 1000 : 1);
  return ms ? now + ms : undefined;
}
/** Remaining/limit pairs from x-ratelimit-* headers (OpenAI, Groq, Cerebras, OpenRouter style). */
export function readQuota(h: Headers, now = Date.now()): QuotaWindow[] {
  const out: QuotaWindow[] = [];
  const pairs: [string, string][] = [['requests', 'requests per minute'], ['tokens', 'tokens per minute'], ['requests-day', 'requests per day'], ['tokens-day', 'tokens per day'], ['', 'requests']];
  for (const [k, label] of pairs) {
    const sfx = k ? '-' + k : '';
    const limit = Number(h.get('x-ratelimit-limit' + sfx));
    const remaining = Number(h.get('x-ratelimit-remaining' + sfx));
    if (!h.has('x-ratelimit-limit' + sfx) || !Number.isFinite(limit) || !Number.isFinite(remaining) || limit <= 0) continue;
    const resetAt = resetIn(h.get('x-ratelimit-reset' + sfx), now);
    out.push({ label, remaining, limit, ...(resetAt ? { resetAt } : {}) });
  }
  return out;
}

/** Every model id the server lists (GET /models). Throws ProviderError. */
export async function listModels(p: Resolved, signal: AbortSignal): Promise<string[]> {
  const r = await call(p, root(p) + '/models', { headers: headers(p) }, signal, 8_000);
  if (!r.ok) await fail(p, r);
  try {
    const j = (await r.json()) as { data?: { id?: unknown }[] };
    return (j.data ?? []).map((m) => m.id).filter((x): x is string => typeof x === 'string').sort();
  } catch {
    throw new ProviderError('server', p.id, 'model list was not JSON');
  }
}

const detected = new Map<string, { id: string; at: number }>();

/** The model a local server has loaded: first non-embedding id from GET /models, cached 30 s. Falls back to the configured model. */
export async function detectModel(p: Resolved, signal: AbortSignal): Promise<string> {
  const hit = detected.get(root(p));
  if (hit && Date.now() - hit.at < 30_000) return hit.id;
  try {
    const r = await call(p, root(p) + '/models', { headers: headers(p) }, signal, 5_000);
    if (r.ok) {
      const j = (await r.json()) as { data?: { id?: unknown }[] };
      const id = j.data?.map((m) => m.id).find((x): x is string => typeof x === 'string' && !/embed/i.test(x));
      if (id) {
        detected.set(root(p), { id, at: Date.now() });
        return id;
      }
    }
  } catch {
    // fall through to the configured model
  }
  return p.model;
}

/** Reads an OpenAI-style event stream (`data: {...}` frames, ending with `data: [DONE]`), passing each piece of text on as it arrives. */
async function readStream(p: Resolved, r: Response, usage: { tokensIn?: number; tokensOut?: number } | undefined, onDelta: (s: string) => void, signal: AbortSignal): Promise<ChatMessage> {
  const reader = r.body!.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let text = '';
  const frame = (line: string) => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    let j: { choices?: { delta?: { content?: unknown } }[]; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown }; error?: { message?: string } };
    try {
      j = JSON.parse(data);
    } catch {
      return; // a broken frame: skip it
    }
    if (j.error) throw new ProviderError('server', p.id, oneLine(String(j.error.message ?? 'the stream reported an error'), 200));
    const c = j.choices?.[0]?.delta?.content;
    const piece = typeof c === 'string' ? c : c != null ? replyText(c as never) : '';
    if (piece) {
      text += piece;
      onDelta(piece);
    }
    if (usage && typeof j.usage?.prompt_tokens === 'number') usage.tokensIn = j.usage.prompt_tokens;
    if (usage && typeof j.usage?.completion_tokens === 'number') usage.tokensOut = j.usage.completion_tokens;
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        frame(buf.slice(0, i).trim());
        buf = buf.slice(i + 1);
      }
    }
    frame(buf.trim());
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    if (signal.aborted) throw new ProviderError('aborted', p.id, 'aborted');
    const name = (e as Error).name;
    if (name === 'TimeoutError' || name === 'AbortError') throw new ProviderError('timeout', p.id, 'the stream stopped before the answer was complete');
    throw new ProviderError('network', p.id, oneLine(String((e as Error).cause ?? (e as Error).message), 120));
  }
  if (!text) throw new ProviderError('server', p.id, 'the stream ended without any text');
  return { role: 'assistant', content: text };
}

/** One chat completion. Throws ProviderError only. With `onDelta` and no tools it streams, and calls it with each piece of text. */
export async function chat(p: Resolved, messages: ChatMessage[], tools: unknown[], signal: AbortSignal, usage?: { tokensIn?: number; tokensOut?: number; quota?: QuotaWindow[] }, onDelta?: (s: string) => void): Promise<ChatMessage> {
  if (p.wire === 'anthropic') return anthropicChat(p, messages, signal, usage);
  if (p.autoModel) p = { ...p, model: await detectModel(p, signal) };
  // Text-only calls with a listener ask for a stream, so the answer can be shown as it is written.
  const wantStream = !!onDelta && !tools.length;
  const r = await call(
    p,
    root(p) + '/chat/completions',
    { method: 'POST', headers: headers(p), body: JSON.stringify({ model: p.model, messages,temperature: 0.2, ...(tools.length ? { tools, tool_choice: 'auto' } : {}), ...(wantStream ? { stream: true, stream_options: { include_usage: true } } : {}), ...p.extraBody }) },
    signal,
    wantStream ? 600_000 : 120_000,
  );
  if (!r.ok) await fail(p, r);
  if (usage) {
    const q = readQuota(r.headers);
    if (q.length) usage.quota = q;
  }
  if (wantStream && /text\/event-stream/i.test(r.headers.get('content-type') ?? '') && r.body) return readStream(p, r, usage, onDelta!, signal);
  let j: { choices?: { message?: ChatMessage }[]; usage?: { prompt_tokens?: unknown; completion_tokens?: unknown } };
  try {
    j = (await r.json()) as typeof j;
  } catch {
    throw new ProviderError('server', p.id, 'response was not JSON');
  }
  const m = j.choices?.[0]?.message;
  if (!m) throw new ProviderError('server', p.id, 'response had no choices');
  // Some servers send content as a list of parts (text, thinking): everything downstream expects a string.
  if (m.content != null && typeof m.content !== 'string') m.content = replyText(m.content);
  if (usage) {
    if (typeof j.usage?.prompt_tokens === 'number') usage.tokensIn = j.usage.prompt_tokens;
    if (typeof j.usage?.completion_tokens === 'number') usage.tokensOut = j.usage.completion_tokens;
  }
  return m;
}

/** Anthropic's Messages API: the conversation is translated out, the answer back. Text and images; no tool calls (see gating.ts). */
async function anthropicChat(p: Resolved, messages: ChatMessage[], signal: AbortSignal, usage?: { tokensIn?: number; tokensOut?: number; quota?: QuotaWindow[] }): Promise<ChatMessage> {
  const r = await call(p, root(p) + '/messages', { method: 'POST', headers: headers(p), body: JSON.stringify(toAnthropic(messages, p.model)) }, signal, 120_000);
  if (!r.ok) await fail(p, r);
  let j: Parameters<typeof fromAnthropic>[0];
  try {
    j = (await r.json()) as Parameters<typeof fromAnthropic>[0];
  } catch {
    throw new ProviderError('server', p.id, 'response was not JSON');
  }
  const t = fromAnthropic(j);
  if (usage) {
    if (t.tokensIn !== undefined) usage.tokensIn = t.tokensIn;
    if (t.tokensOut !== undefined) usage.tokensOut = t.tokensOut;
  }
  return t.message;
}

/** Liveness: GET /models. Free of cost on every provider that has the endpoint. */
export async function ping(p: Resolved, signal: AbortSignal): Promise<void> {
  const r = await call(p, root(p) + (p.pingPath ?? '/models'), { headers: headers(p) }, signal, 15_000);
  if (!r.ok) await fail(p, r);
}
