// The hosted, read-only copy of the autobots dashboard at https://alderoberge.com/autobots.
// Same design as alderoberge/management (apps/worker): the local runner pushes a snapshot of /api/state with a bearer
// token, the Worker keeps the last one in KV, and only Google accounts in ALLOWED_EMAILS can read it. The UI files in
// ../ui are served as Worker static assets, behind the same sign-in. Nothing here can change the runner: every write
// route answers 403, so the hosted page is for looking only.
import {
  allowedEmails,
  finishGoogleSignIn,
  isConfigured,
  NotAllowedError,
  readSession,
  SESSION_COOKIE,
  sessionMaxAge,
  startGoogleSignIn,
  STATE_COOKIE,
  type AuthEnv,
  type Fetch,
} from "./auth.ts";

/** The two KV calls this Worker makes (kept local so the Worker needs no type package). */
export interface Kv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
}

export interface Env extends AuthEnv {
  SNAPSHOT: Kv;
  ASSETS: { fetch: (req: Request) => Promise<Response> };
  INGEST_TOKEN?: string;
}

/** Public path prefix: the Worker route is alderoberge.com/autobots, like /management, /home, /storage and /chess. */
export const BASE = "/autobots";
/** One stored state per computer ("state:<name>"), and the list of names under COMPUTERS_KEY. */
const STATE_PREFIX = "state:";
const COMPUTERS_KEY = "computers";
const MAX_COMPUTERS = 20;
/** A computer that has not pushed for this long is shown offline (it pushes at least every 5 minutes). */
export const ONLINE_MS = 15 * 60_000;
/** KV allows 25 MiB per value; the runner's state is far smaller. */
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MIN_INGEST_TOKEN = 32;
const NOTHING_PUSHED = "No snapshot has been pushed yet. Start autobots on your computer with publishing turned on.";
const READ_ONLY = "This is the read-only copy on alderoberge.com. Make changes from the dashboard on your computer.";

export const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
};

// The UI is plain files with no inline script, so 'self' is enough. Style attributes are set at runtime (bars, widths).
export const PAGE_CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const enc = new TextEncoder();

async function sha256(s: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(s)));
}

// Constant-time comparison of two secrets via their digests.
export async function secretsEqual(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= (x[i] as number) ^ (y[i] as number);
  return diff === 0;
}

function bearer(req: Request): string {
  const h = req.headers.get("authorization") ?? "";
  return h.startsWith("Bearer ") ? h.slice(7) : "";
}

function cookie(req: Request, name: string): string {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return "";
}

const json = (body: unknown, status = 200, extra: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store", ...extra } });

/** Errors in the shape the UI's api() helper reads: { error: { code, message } }. */
const apiError = (status: number, code: string, message: string): Response => json({ error: { code, message } }, status, { "X-Autobots-Hosted": "1" });

// ---- rate limits (per isolate, like management: a platform eviction resets them) -------------------
const LIMITS: Record<string, number> = { auth: 20, ingest: 30 };
const hits = new Map<string, { n: number; at: number }>();
function overRateLimit(req: Request, bucket: string, nowMs = Date.now()): boolean {
  const ip = req.headers.get("cf-connecting-ip") ?? "local";
  const key = `${bucket}:${ip}`;
  const h = hits.get(key);
  if (!h || nowMs - h.at > 60_000) {
    hits.set(key, { n: 1, at: nowMs });
    if (hits.size > 5000) hits.clear();
    return false;
  }
  h.n++;
  return h.n > (LIMITS[bucket] ?? 60);
}

// ---- the locked page --------------------------------------------------------------------------------
const SIGNIN_MESSAGES: Record<string, string> = {
  not_allowed: "That Google account is not on the approved list.",
  failed: "Sign-in did not work. Please try again.",
  unconfigured: "Sign-in is not set up on the server yet.",
};

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function renderLockedPage(reason: string, signInHref: string | null, base: string): string {
  const action = signInHref ? `<p><a class="btn" href="${esc(signInHref)}">Sign in with Google</a></p>` : `<p class="muted">Sign-in is not set up on the server yet.</p>`;
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>Autobots: sign in</title>
<link rel="icon" href="${esc(base)}/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="${esc(base)}/locked.css">
<main class="card">
<h1>This dashboard is private</h1>
<p>${esc(reason)}</p>
${action}
</main>
</html>`;
}

const LOCKED_CSS = `body{margin:0;min-height:100vh;display:grid;place-items:center;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:#0d1117;color:#e6edf3}
@media (prefers-color-scheme: light){body{background:#f6f8fa;color:#1f2328}.card{background:#fff!important;border-color:#d0d7de!important}}
.card{max-width:420px;margin:24px;padding:28px;border:1px solid #30363d;border-radius:12px;background:#161b22}
h1{font-size:20px;margin:0 0 8px}.muted{opacity:.7}
.btn{display:inline-block;padding:8px 16px;border-radius:8px;background:#238636;color:#fff;text-decoration:none;font-weight:600}`;

function locked(req: Request, env: Env, base: string, reason = "Nothing to see without signing in."): Response {
  if (!(req.headers.get("accept") ?? "").includes("text/html")) return apiError(401, "signin", "Sign in again: open the page to continue.");
  const href = isConfigured(env) ? `${base}/auth/google` : null;
  return new Response(renderLockedPage(reason, href, base), {
    status: 401,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Content-Security-Policy": PAGE_CSP },
  });
}

// ---- the snapshot ---------------------------------------------------------------------------------
/** The minimum a pushed value must have to be shown by the UI. Everything else is taken as pushed. */
export function isState(v: unknown): v is Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const s = v as Record<string, unknown>;
  return typeof s.now === "number" && !!s.computer && typeof s.computer === "object" && Array.isArray(s.tasks) && Array.isArray(s.repos);
}

type State = Record<string, unknown> & { computer: Record<string, unknown>; tasks: Record<string, unknown>[]; repos: Record<string, unknown>[]; pushedAt: number; activity?: { t: number }[]; ideas?: unknown[]; goals?: unknown[]; computers?: Record<string, unknown>[] };

/** The computer's display name from a pushed state, limited to a safe key. */
export function computerName(s: Record<string, unknown>): string {
  const n = (s.computer as Record<string, unknown> | undefined)?.name;
  return typeof n === "string" ? n.trim().slice(0, 64) : "";
}

async function computerNames(env: Env): Promise<string[]> {
  try {
    const v = JSON.parse((await env.SNAPSHOT.get(COMPUTERS_KEY)) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/**
 * One dashboard over every computer that publishes: all their tasks (each marked with its computer), all their
 * projects, and one card per computer with what it is running. Settings-like parts (providers, engines, ideas,
 * goals) come from the computer that pushed last.
 */
export function mergeStates(states: State[], nowMs: number): Record<string, unknown> {
  const sorted = [...states].sort((a, b) => b.pushedAt - a.pushedAt);
  const latest = sorted[0]!;
  const names = (s: State) => computerName(s);
  const tasks = sorted.flatMap((s) => s.tasks.map((t) => ({ ...t, computer: names(s) })));
  const repos = new Map<string, Record<string, unknown>>();
  for (const s of sorted) {
    for (const r of s.repos) {
      const key = String(r.name);
      const prev = repos.get(key);
      repos.set(key, prev ? { ...prev, open: Number(prev.open ?? 0) + Number(r.open ?? 0) } : { ...r });
    }
  }
  const computers = sorted.map((s) => {
    const online = nowMs - s.pushedAt < ONLINE_MS;
    // The pushing computer's own summary is the first entry of its computers list.
    const self = (s.computers ?? []).find((c) => c.self) ?? {};
    return { name: names(s), self: false, online, seenAt: s.pushedAt, data: (self as Record<string, unknown>).data ?? s.computer, ...(online ? {} : { error: "not publishing" }) };
  });
  const activity = sorted.flatMap((s) => (s.activity ?? []).map((a) => ({ ...a, msg: sorted.length > 1 ? `[${names(s)}] ${(a as { msg?: string }).msg ?? ""}` : (a as { msg?: string }).msg }))).sort((a, b) => a.t - b.t).slice(-200);
  // Newest values win, but a part only an older push has (say, a computer on an older version) is kept.
  const base = Object.assign({}, ...[...sorted].reverse()) as State;
  return {
    ...base,
    hosted: true,
    pushedAt: latest.pushedAt,
    computer: { ...latest.computer, name: sorted.length > 1 ? `${sorted.length} computers` : latest.computer.name, running: sorted.flatMap((s) => (Array.isArray(s.computer.running) ? (s.computer.running as unknown[]) : [])) },
    tasks,
    repos: [...repos.values()],
    computers,
    activity,
  };
}

async function ingestAllowed(req: Request, env: Env): Promise<boolean> {
  const token = bearer(req);
  if (!token || token.length > 512) return false;
  // A short shared token could be guessed, so it does not authorize ingest.
  return !!env.INGEST_TOKEN && env.INGEST_TOKEN.length >= MIN_INGEST_TOKEN && (await secretsEqual(token, env.INGEST_TOKEN));
}

// ---- routing ----------------------------------------------------------------------------------------
export async function handle(req: Request, env: Env, f: Fetch = fetch): Promise<Response> {
  const res = await route(req, env, f);
  const headers = new Headers(res.headers);
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) if (!headers.has(name)) headers.set(name, value);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

async function route(req: Request, env: Env, f: Fetch): Promise<Response> {
  const url = new URL(req.url);
  const base = url.pathname === BASE || url.pathname.startsWith(BASE + "/") ? BASE : "";
  const path = base ? url.pathname.slice(BASE.length) || "/" : url.pathname;

  // The bare workers.dev host serves nothing to browsers: a GET there goes to the prefixed app.
  if (!base && req.method === "GET" && !path.startsWith("/auth/")) {
    return new Response(null, { status: 308, headers: { Location: `${url.origin}${BASE}${url.pathname === "/" ? "/" : url.pathname}${url.search}`, "Cache-Control": "no-store" } });
  }
  // The UI uses relative URLs, so the page must be opened as /autobots/ (with the slash).
  if (base && url.pathname === BASE && req.method === "GET") {
    return new Response(null, { status: 308, headers: { Location: `${BASE}/${url.search}`, "Cache-Control": "no-store" } });
  }

  if (path.startsWith("/auth/") && overRateLimit(req, "auth")) return new Response("too many requests", { status: 429, headers: { "Retry-After": "60" } });
  if (path === "/ingest" && overRateLimit(req, "ingest")) return new Response("too many requests", { status: 429, headers: { "Retry-After": "60" } });

  // The local runner pushes its state here (src/publish.ts).
  if (path === "/ingest") {
    if (req.method !== "PUT") return new Response("method not allowed", { status: 405 });
    if (!(await ingestAllowed(req, env))) return new Response("unauthorized", { status: 401 });
    const text = await req.text();
    if (enc.encode(text).length > MAX_SNAPSHOT_BYTES) return new Response("too large", { status: 413 });
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return new Response("bad json", { status: 400 });
    }
    if (!isState(parsed)) return new Response("bad snapshot", { status: 400 });
    const name = computerName(parsed);
    if (!name) return new Response("bad snapshot: computer.name", { status: 400 });
    const names = await computerNames(env);
    if (!names.includes(name)) {
      if (names.length >= MAX_COMPUTERS) return new Response("too many computers", { status: 409 });
      await env.SNAPSHOT.put(COMPUTERS_KEY, JSON.stringify([...names, name]));
    }
    // The Worker stamps the push time itself, so the page can say how old each computer's copy is.
    await env.SNAPSHOT.put(STATE_PREFIX + name, JSON.stringify({ ...parsed, pushedAt: Date.now() }));
    return json({ ok: true });
  }

  const cookiePath = base || "/";
  const secure = url.protocol === "https:" ? "; Secure" : "";
  const toPage = (signin?: string, extra: string[] = []): Response => {
    const headers = new Headers({ Location: `${base}/${signin ? `?signin=${signin}` : ""}`, "Cache-Control": "no-store" });
    for (const c of extra) headers.append("Set-Cookie", c);
    return new Response(null, { status: 302, headers });
  };
  const clearState = `${STATE_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=${cookiePath}; Max-Age=0`;

  if (path === "/auth/google") {
    if (req.method !== "GET") return new Response("method not allowed", { status: 405 });
    if (!isConfigured(env)) return toPage("unconfigured");
    const { location, state } = await startGoogleSignIn(env, url.origin, base);
    const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
    headers.append("Set-Cookie", `${STATE_COOKIE}=${state}; HttpOnly${secure}; SameSite=Lax; Path=${cookiePath}; Max-Age=600`);
    return new Response(null, { status: 302, headers });
  }
  if (path === "/auth/callback") {
    if (req.method !== "GET") return new Response("method not allowed", { status: 405 });
    try {
      const finished = await finishGoogleSignIn(env, url, base, cookie(req, STATE_COOKIE), f);
      return toPage(undefined, [`${SESSION_COOKIE}=${finished.token}; HttpOnly${secure}; SameSite=Lax; Path=${cookiePath}; Max-Age=${sessionMaxAge}`, clearState]);
    } catch (error) {
      if (error instanceof NotAllowedError) return toPage("not_allowed", [clearState]);
      console.error("sign-in failed", error instanceof Error ? error.message : "unknown error");
      return toPage("failed", [clearState]);
    }
  }
  if (path === "/auth/logout") {
    if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
    const origin = req.headers.get("origin");
    if (!origin || origin !== url.origin) return json({ error: "bad_origin" }, 403);
    return json({ ok: true }, 200, { "Set-Cookie": `${SESSION_COOKIE}=; HttpOnly${secure}; SameSite=Lax; Path=${cookiePath}; Max-Age=0` });
  }

  // Public: browsers ask for these before any session exists.
  if (req.method === "GET" && (path === "/favicon.svg" || path === "/locked.css")) {
    if (path === "/locked.css") return new Response(LOCKED_CSS, { headers: { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
    return env.ASSETS.fetch(new Request(new URL("/favicon.svg", url.origin)));
  }

  const email = await readSession(env, cookie(req, SESSION_COOKIE));
  if (!email || !allowedEmails(env).includes(email.toLowerCase())) {
    const reason = SIGNIN_MESSAGES[url.searchParams.get("signin") ?? ""];
    return locked(req, env, base, reason);
  }

  // Every write the UI can make (new task, pause, retry, ...) is refused here.
  if (req.method !== "GET" && req.method !== "HEAD") {
    if (path.startsWith("/api/")) return apiError(403, "read_only", READ_ONLY);
    return new Response("method not allowed", { status: 405 });
  }

  if (path === "/api/state") {
    const states: State[] = [];
    for (const name of await computerNames(env)) {
      const raw = await env.SNAPSHOT.get(STATE_PREFIX + name);
      if (raw) {
        try {
          states.push(JSON.parse(raw) as State);
        } catch {
          /* a broken entry is skipped; the next push replaces it */
        }
      }
    }
    if (!states.length) return apiError(503, "no_snapshot", NOTHING_PUSHED);
    return new Response(JSON.stringify(mergeStates(states, Date.now())), { headers: { "Content-Type": "application/json", "Cache-Control": "no-store", "X-Autobots-Hosted": "1" } });
  }
  if (path.startsWith("/api/") || path.startsWith("/evidence/")) return apiError(404, "not_hosted", "Not available on the hosted copy. Open the dashboard on your computer for logs and live details.");

  // The UI files (../ui), served from Worker assets.
  const file = path === "/" ? "/index.html" : path;
  const res = await env.ASSETS.fetch(new Request(new URL(file, url.origin), { method: req.method }));
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-cache");
  if ((headers.get("content-type") ?? "").includes("text/html")) headers.set("Content-Security-Policy", PAGE_CSP);
  return new Response(res.body, { status: res.status, headers });
}
