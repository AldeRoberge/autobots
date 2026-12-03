import { createReadStream } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

// Small HTTP helpers shared by server.ts and the route tables in src/routes/.

export class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

export function json(res: ServerResponse, status: number, body: unknown, extra: Record<string, string | string[]> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra });
  res.end(JSON.stringify(body));
}

/** The raw request bytes, up to `limit`. */
export async function readRaw(req: IncomingMessage, limit: number): Promise<Buffer> {
  const parts: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    const b = Buffer.isBuffer(c) ? c : Buffer.from(c);
    size += b.length;
    if (size > limit) throw new HttpError(413, 'too_large', 'request body too large');
    parts.push(b);
  }
  return Buffer.concat(parts);
}

export async function readBody(req: IncomingMessage, limit = 200_000): Promise<Record<string, unknown>> {
  let s = '';
  for await (const c of req) {
    s += c;
    if (s.length > limit) throw new HttpError(413, 'too_large', 'request body too large');
  }
  try {
    const v: unknown = s ? JSON.parse(s) : {};
    if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'bad_json', 'request body must be valid JSON holding an object, e.g. {"repo": "name", "prompt": "..."}');
  }
}

export function sendFile(res: ServerResponse, path: string, cache = 'no-cache') {
  const ext = path.slice(path.lastIndexOf('.'));
  res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', 'cache-control': cache });
  createReadStream(path).pipe(res);
}

/** One request as a route handler sees it. */
export interface Call {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  path: string;
  /** Capture groups of a RegExp path, in order. */
  params: string[];
  /** The parsed JSON body of a POST ({} for GET). */
  body: Record<string, unknown>;
  /** The raw bytes of a POST to an SDK path (/v1, /ai/v1, /anthropic, /gemini, /openai): for passthrough and multipart uploads. */
  raw?: Buffer;
}

export interface Route {
  method: 'GET' | 'POST';
  /** An exact path, or a RegExp tested against the whole path. */
  path: string | RegExp;
  handle: (c: Call) => unknown;
}

/** The first route for this method and path, with its captured parameters. */
export function matchRoute(routes: readonly Route[], method: string, path: string): { route: Route; params: string[] } | undefined {
  for (const route of routes) {
    if (route.method !== method) continue;
    if (typeof route.path === 'string') {
      if (route.path === path) return { route, params: [] };
      continue;
    }
    const m = route.path.exec(path);
    if (m) return { route, params: m.slice(1).map((x) => x ?? '') };
  }
  return undefined;
}
