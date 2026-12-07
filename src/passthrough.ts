import { once } from 'node:events';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import { json } from './http.ts';
import type { Registry } from './providers/registry.ts';
import { fromImagen, toImagen } from './providers/wire.ts';

// Passthrough routes ported from vvd-ai-proxy (app/main.py: _forward, _with_key, the /openai, /gemini and /anthropic
// routes, and /ai/v1/images): the request goes to the provider's own API unchanged (path, query, body), the response
// comes back unchanged (status, headers, body, SSE streams), and the provider's key is added when the caller sent none.

/** Headers of one hop that never cross a proxy. */
const HOP_BY_HOP = ['connection', 'keep-alive', 'proxy-connection', 'te', 'trailer', 'transfer-encoding', 'upgrade'];
/**
 * Not sent upstream. `authorization` is dropped on purpose: on these routes it carries autobots' own server token,
 * which must never reach a provider. Provider keys travel in `opts.headers` or in the provider's own header.
 */
const REQUEST_DROP = new Set([...HOP_BY_HOP, 'host', 'content-length', 'accept-encoding', 'authorization']);
const RESPONSE_DROP = new Set(HOP_BY_HOP);

const ANTHROPIC_BASE = 'https://api.anthropic.com';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com';
const OPENAI_BASE = 'https://api.openai.com';
const ANTHROPIC_VERSION = '2023-06-01';
/** Statuses that mean "try another provider": the caller's request is fine, this provider is not. As in vvd-ai-proxy. */
const RETRY_STATUS = new Set([401, 402, 403, 404, 408, 409, 425, 429]);
export const retryableStatus = (status: number): boolean => RETRY_STATUS.has(status) || status >= 500;

/**
 * A request body the server has already read. The server reads every POST body before routing (src/server.ts), so the
 * route handler usually has to pass it on: a string or bytes go as they are, an object is sent as JSON.
 */
export type RequestBody = string | Uint8Array | object;

export interface PassthroughOpts {
  /** Full upstream URL with the path, without the query (the incoming query string is appended). */
  upstream: string;
  /** Headers that replace any incoming header of the same name (the provider's auth). */
  headers?: Record<string, string>;
  /** The body, if the server already read it. Without it, the request stream is piped upstream. */
  body?: RequestBody;
  /**
   * When this says yes for the upstream status (or the upstream cannot be reached), nothing is written to the caller and
   * 'retry' is returned, so the caller can try another provider. Needs `body`: a streamed request cannot be sent twice.
   */
  retryOn?: (status: number) => boolean;
}

/** Relays one request to `opts.upstream` and pipes the upstream status, headers and body (SSE included) back. */
export async function passthrough(req: IncomingMessage, res: ServerResponse, opts: PassthroughOpts): Promise<'retry' | void> {
  const search = req.url?.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined || REQUEST_DROP.has(name)) continue;
    headers.set(name, Array.isArray(value) ? value.join(', ') : value);
  }
  for (const [name, value] of Object.entries(opts.headers ?? {})) headers.set(name, value);
  // Asked for identity: the body is relayed byte for byte, and nothing is decoded on the way.
  headers.set('accept-encoding', 'identity');

  const method = req.method ?? 'GET';
  let body: BodyInit | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    if (opts.body === undefined) {
      body = Readable.toWeb(req) as unknown as BodyInit;
    } else if (typeof opts.body === 'string' || opts.body instanceof Uint8Array) {
      body = opts.body as BodyInit;
    } else {
      body = JSON.stringify(opts.body);
      if (!headers.has('content-type')) headers.set('content-type', 'application/json');
    }
  }

  // The caller hung up: stop the upstream call too.
  const ac = new AbortController();
  res.on('close', () => {
    if (!res.writableFinished) ac.abort();
  });

  let upstream: Response;
  try {
    upstream = await fetch(opts.upstream + search, {
      method,
      headers,
      body,
      duplex: 'half',
      signal: ac.signal,
    } as RequestInit);
  } catch (e) {
    if (ac.signal.aborted) return void res.end();
    if (opts.retryOn) return 'retry';
    const message = `upstream unreachable: ${(e as Error).message}`;
    if (res.headersSent) return void res.end();
    return json(res, 502, { error: { message } });
  }

  if (opts.retryOn?.(upstream.status)) {
    await upstream.body?.cancel().catch(() => {});
    return 'retry';
  }
  const out: Record<string, string | string[]> = {};
  upstream.headers.forEach((value, name) => {
    if (name !== 'set-cookie' && !RESPONSE_DROP.has(name)) out[name] = value;
  });
  const cookies = upstream.headers.getSetCookie();
  if (cookies.length) out['set-cookie'] = cookies;
  res.writeHead(upstream.status, out);

  try {
    if (upstream.body) {
      for await (const chunk of upstream.body) {
        // Each chunk goes out as it arrives, so a streamed (SSE) answer is not held back.
        if (!res.write(chunk)) await once(res, 'drain');
      }
    }
  } catch {
    // The upstream stream was cut or the client left: end what was sent.
  }
  res.end();
}

/** The key of one registry provider, or '' when it has none (or is not in the registry). */
function keyOf(registry: Registry | undefined, id: string): string {
  return registry?.usable().find((p) => p.id === id)?.key ?? '';
}

function missingKey(res: ServerResponse, varName: string, provider: string): void {
  json(res, 503, { error: { message: `no ${provider} key: set ${varName}`, type: 'autobots_error', code: 'missing_key' } });
}

/** `/anthropic/...` -> https://api.anthropic.com/... (the path keeps its `v1/`, as in vvd-ai-proxy). */
export async function anthropicPassthrough(req: IncomingMessage, res: ServerResponse, registry?: Registry, body?: RequestBody): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const rest = url.pathname.replace(/^\/anthropic\//, '');
  // The caller's own x-api-key wins, as in vvd-ai-proxy; otherwise the registry's key is added.
  const clientKey = req.headers['x-api-key'];
  const key = clientKey ? '' : keyOf(registry, 'anthropic');
  if (!clientKey && !key) return missingKey(res, 'ANTHROPIC_API_KEY', 'Anthropic');
  await passthrough(req, res, {
    upstream: `${ANTHROPIC_BASE}/${rest}`,
    headers: {
      'anthropic-version': String(req.headers['anthropic-version'] ?? ANTHROPIC_VERSION),
      ...(key ? { 'x-api-key': key } : {}),
    },
    ...(body !== undefined ? { body } : {}),
  });
}

/** `/gemini/...` -> https://generativelanguage.googleapis.com/... (the path keeps its `v1beta/`, as in vvd-ai-proxy). */
export async function geminiPassthrough(req: IncomingMessage, res: ServerResponse, registry?: Registry, body?: RequestBody): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const rest = url.pathname.replace(/^\/gemini\//, '');
  // The caller's own key (header or ?key=) wins, as in vvd-ai-proxy; otherwise the registry's key is added.
  const clientKey = req.headers['x-goog-api-key'] || url.searchParams.has('key');
  const key = clientKey ? '' : keyOf(registry, 'gemini');
  if (!clientKey && !key) return missingKey(res, 'GEMINI_API_KEY (or GOOGLE_API_KEY)', 'Gemini');
  await passthrough(req, res, {
    upstream: `${GEMINI_BASE}/${rest}`,
    ...(key ? { headers: { 'x-goog-api-key': key } } : {}),
    ...(body !== undefined ? { body } : {}),
  });
}

const IMAGEN_URL = 'https://generativelanguage.googleapis.com/v1beta/models/imagen-4.0-generate-001:predict';

/**
 * Gemini's Imagen: an OpenAI images request in, the OpenAI images answer out. A limit or an outage returns 'retry' while
 * another provider is left to try (the same rule as passthrough's retryOn).
 */
async function imagenRelay(res: ServerResponse, key: string, body: RequestBody | undefined, last: boolean): Promise<'retry' | void> {
  const text = typeof body === 'string' ? body : body instanceof Uint8Array ? new TextDecoder().decode(body) : JSON.stringify(body ?? {});
  let input: { prompt?: unknown; n?: unknown; size?: unknown };
  try {
    input = JSON.parse(text) as typeof input;
  } catch {
    return void json(res, 400, { error: { message: 'invalid JSON' } });
  }
  if (typeof input.prompt !== 'string' || !input.prompt) return void json(res, 400, { error: { message: 'prompt is required' } });
  let upstream: Response;
  try {
    upstream = await fetch(IMAGEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify(toImagen(input.prompt, Number(input.n) || 1, typeof input.size === 'string' ? input.size : undefined)),
    });
  } catch (e) {
    if (!last) return 'retry';
    return void json(res, 502, { error: { message: `upstream unreachable: ${(e as Error).message}` } });
  }
  if (!upstream.ok) {
    if (!last && retryableStatus(upstream.status)) {
      await upstream.body?.cancel().catch(() => {});
      return 'retry';
    }
    res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/json' });
    return void res.end(await upstream.text());
  }
  try {
    return void json(res, 200, fromImagen((await upstream.json()) as Parameters<typeof fromImagen>[0]));
  } catch (e) {
    if (!last) return 'retry';
    return void json(res, 502, { error: { message: (e as Error).message } });
  }
}

/** `/openai/...` -> https://api.openai.com/... (the path keeps its `v1/`, as in vvd-ai-proxy). The registry's key is added. */
export async function openaiPassthrough(req: IncomingMessage, res: ServerResponse, registry?: Registry, body?: RequestBody): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const rest = url.pathname.replace(/^\/openai\//, '');
  const key = keyOf(registry, 'openai');
  if (!key) return missingKey(res, 'OPENAI_API_KEY', 'OpenAI');
  await passthrough(req, res, {
    upstream: `${OPENAI_BASE}/${rest}`,
    headers: { authorization: `Bearer ${key}` },
    ...(body !== undefined ? { body } : {}),
  });
}

/**
 * `/ai/v1/images/generations` or `/ai/v1/images/edits`: relayed to the first provider (OpenAI first, then priority order)
 * that has an OpenAI-style base URL and a key. Answers 503 when no provider can make images.
 */
export async function imageRoute(req: IncomingMessage, res: ServerResponse, registry: Registry | undefined, kind: 'generations' | 'edits', body?: RequestBody): Promise<void> {
  // `usable()` is sorted by priority; a stable sort then moves OpenAI to the front.
  const candidates = (registry?.usable() ?? [])
    .filter((p) => p.key && /^https?:\/\//.test(p.baseUrl))
    .filter((p) => kind === 'generations' || p.id !== 'gemini') // Imagen does generations only; edits are multipart
    .sort((a, b) => Number(b.id === 'openai') - Number(a.id === 'openai'));
  if (!candidates.length) {
    return json(res, 503, { error: { message: 'no provider can make images: add an OpenAI-style key (e.g. OPENAI_API_KEY)', type: 'autobots_error', code: 'no_image_provider' } });
  }
  // Each provider in turn: a limit, a bad key or an outage moves on to the next one. The last one's answer is final.
  // Without a buffered body the request cannot be sent twice, so only the first provider is tried.
  const chain = body === undefined ? candidates.slice(0, 1) : candidates;
  for (const [i, p] of chain.entries()) {
    const last = i === chain.length - 1;
    const result = p.id === 'gemini' ? await imagenRelay(res, p.key, body, last) : await passthrough(req, res, {
      upstream: `${p.baseUrl.replace(/\/+$/, '')}/images/${kind}`,
      headers: { authorization: `Bearer ${p.key}` },
      ...(body !== undefined ? { body } : {}),
      ...(last ? {} : { retryOn: retryableStatus }),
    });
    if (result !== 'retry') return;
  }
}
