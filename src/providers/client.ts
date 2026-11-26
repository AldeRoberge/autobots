import { oneLine, replyText } from '../util.ts';
import { ProviderError, type ChatMessage, type ErrorKind, type Resolved } from './types.ts';

export function classify(status: number, body: string): ErrorKind {
  if (status === 401 || status === 403) return 'auth';
  if (status === 429) return /quota|credit|billing|exceeded your current/i.test(body) ? 'quota' : 'rate_limit';
  if (status === 402) return 'quota';
  if (status === 408) return 'timeout';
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
  ...(p.key ? { authorization: `Bearer ${p.key}` } : {}),
  ...p.headers,
});

async function call(p: Resolved, url: string, init: RequestInit, signal: AbortSignal, timeoutMs: number): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) });
  } catch (e) {
    if (signal.aborted) throw new ProviderError('aborted', p.id, 'aborted');
    const name = (e as Error).name;
    if (name === 'TimeoutError' || name === 'AbortError') throw new ProviderError('timeout', p.id, `no answer in ${timeoutMs / 1000}s`);
    throw new ProviderError('network', p.id, oneLine(String((e as Error).cause ?? (e as Error).message), 120));
  }
}

async function fail(p: Resolved, r: Response): Promise<never> {
  const body = await r.text().catch(() => '');
  const ra = retryAfter(r.headers);
  throw new ProviderError(classify(r.status, body), p.id, `HTTP ${r.status}: ${oneLine(body, 160)}`, {
    status: r.status,
    ...(ra !== undefined ? { retryAfterMs: ra } : {}),
  });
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

/** One chat completion. Throws ProviderError only. */
export async function chat(p: Resolved, messages: ChatMessage[], tools: unknown[], signal: AbortSignal, usage?: { tokensIn?: number; tokensOut?: number }): Promise<ChatMessage> {
  if (p.autoModel) p = { ...p, model: await detectModel(p, signal) };
  const r = await call(
    p,
    root(p) + '/chat/completions',
    { method: 'POST', headers: headers(p), body: JSON.stringify({ model: p.model, messages,temperature: 0.2, ...(tools.length ? { tools, tool_choice: 'auto' } : {}), ...p.extraBody }) },
    signal,
    120_000,
  );
  if (!r.ok) await fail(p, r);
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

/** Liveness: GET /models. Free of cost on every provider that has the endpoint. */
export async function ping(p: Resolved, signal: AbortSignal): Promise<void> {
  const r = await call(p, root(p) + (p.pingPath ?? '/models'), { headers: headers(p) }, signal, 15_000);
  if (!r.ok) await fail(p, r);
}
