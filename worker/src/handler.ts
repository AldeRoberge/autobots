// The hosted, read-only copy of the autobots dashboard at https://<your-domain>/autobots (docs/hosting.md).
// The local runner pushes a snapshot of /api/state with a bearer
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

/** Public path prefix: the Worker's routes are <your-domain>/autobots and <your-domain>/autobots/*. */
export const BASE = "/autobots";
/** One stored state per computer ("state:<name>"), and the list of names under COMPUTERS_KEY. */
const STATE_PREFIX = "state:";
const COMPUTERS_KEY = "computers";
const MAX_COMPUTERS = 20;
const PUBLIC_ICONS = new Set(["/favicon.svg", "/icon.svg", "/apple-touch-icon.png", "/icon-192.png", "/icon-512.png"]);
/** A computer that has not pushed for this long is shown offline (it pushes at least every 5 minutes). */
export const ONLINE_MS = 15 * 60_000;
/** KV allows 25 MiB per value; the runner's state is far smaller. */
export const MAX_SNAPSHOT_BYTES = 8 * 1024 * 1024;
const MIN_INGEST_TOKEN = 32;
const NOTHING_PUSHED = "No snapshot has been pushed yet. Start autobots on your computer with publishing turned on.";
const READ_ONLY = "This is the hosted read-only copy. Make changes from the dashboard on your computer.";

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

// ---- rate limits (per isolate: a platform eviction resets them) -------------------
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
  const google = `<svg class="g" viewBox="0 0 48 48" aria-hidden="true"><path fill="#EA4335" d="M24 9.5c3.5 0 6.6 1.2 9.1 3.6l6.8-6.8C35.8 2.4 30.3 0 24 0 14.6 0 6.5 5.4 2.6 13.2l7.9 6.1C12.4 13.6 17.7 9.5 24 9.5z"/><path fill="#4285F4" d="M46.5 24.5c0-1.6-.1-3.1-.4-4.5H24v9h12.7c-.6 3-2.3 5.5-4.8 7.2l7.6 5.9c4.4-4.1 7-10.1 7-17.6z"/><path fill="#FBBC05" d="M10.5 28.7A14.5 14.5 0 0 1 9.5 24c0-1.6.3-3.2.8-4.7l-7.9-6.1A24 24 0 0 0 0 24c0 3.9.9 7.5 2.6 10.8l7.9-6.1z"/><path fill="#34A853" d="M24 48c6.5 0 11.9-2.1 15.9-5.8l-7.6-5.9c-2.1 1.4-4.9 2.3-8.3 2.3-6.3 0-11.6-4.1-13.5-9.8l-7.9 6.1C6.5 42.6 14.6 48 24 48z"/></svg>`;
  const action = signInHref ? `<a class="btn" href="${esc(signInHref)}">${google}<span>Sign in with Google</span></a>` : `<p class="muted">Sign-in is not set up on the server yet.</p>`;
  const logo = `<svg viewBox="0 0 16 16" width="34" height="34" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="10" height="8" rx="2"/><path d="M8 2v3"/><circle cx="6" cy="9" r=".7" fill="currentColor"/><circle cx="10" cy="9" r=".7" fill="currentColor"/></svg>`;
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>Autobots: sign in</title>
<link rel="icon" href="${esc(base)}/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="${esc(base)}/apple-touch-icon.png">
<meta name="apple-mobile-web-app-title" content="Autobots">
<link rel="stylesheet" href="${esc(base)}/locked.css">
<main class="card">
<div class="badge">${logo}</div>
<p class="brand">Autobots</p>
<h1>This dashboard is private</h1>
<p class="reason">${esc(reason)}</p>
${action}
<p class="foot">Private dashboard</p>
</main>
</html>`;
}

const LOCKED_CSS = `*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;font:15px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#e6edf3;
background:radial-gradient(900px 500px at 50% -10%,#1f6feb33,transparent 70%),radial-gradient(700px 400px at 90% 110%,#8957e51f,transparent 70%),#0d1117}
.card{width:100%;max-width:400px;padding:36px 32px 24px;text-align:center;border:1px solid #30363d;border-radius:16px;background:#161b22cc;
box-shadow:0 1px 0 #ffffff0d inset,0 24px 60px -20px #000c;animation:rise .45s ease-out both}
.badge{width:64px;height:64px;margin:0 auto 12px;display:grid;place-items:center;border-radius:16px;color:#58a6ff;background:linear-gradient(145deg,#1f6feb2e,#8957e52e);border:1px solid #58a6ff40}
.brand{margin:0 0 20px;font-size:13px;font-weight:700;letter-spacing:.18em;text-transform:uppercase;color:#58a6ff}
h1{font-size:22px;line-height:1.25;letter-spacing:-.01em;margin:0 0 8px}
.reason,.muted{margin:0 0 24px;color:#8d96a0}
.btn{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;padding:11px 16px;border-radius:10px;background:#fff;color:#1f2328;text-decoration:none;font-weight:600;border:1px solid #d0d7de;transition:transform .12s,box-shadow .12s}
.btn:hover{transform:translateY(-1px);box-shadow:0 8px 20px -8px #58a6ff80}
.btn:active{transform:none}
.btn:focus-visible{outline:2px solid #58a6ff;outline-offset:3px}
.g{width:18px;height:18px;flex:none}
.foot{display:flex;align-items:center;justify-content:center;gap:6px;margin:28px 0 0;padding-top:16px;border-top:1px solid #30363d;font-size:12px;color:#6e7681;letter-spacing:.04em;text-transform:uppercase}
@keyframes rise{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
@media (prefers-reduced-motion:reduce){.card{animation:none}.btn{transition:none}}
@media (prefers-color-scheme: light){
body{color:#1f2328;background:radial-gradient(900px 500px at 50% -10%,#0969da1f,transparent 70%),radial-gradient(700px 400px at 90% 110%,#8250df14,transparent 70%),#f6f8fa}
.card{background:#ffffffe6;border-color:#d0d7de;box-shadow:0 1px 0 #fff inset,0 24px 60px -24px #1f232833}
.badge{color:#0969da;border-color:#0969da40}.brand{color:#0969da}
.reason,.muted{color:#59636e}
.btn{box-shadow:0 1px 2px #1f23281a}
.btn:hover{box-shadow:0 8px 20px -8px #0969da80}
.foot{border-color:#d0d7de;color:#818b98}}`;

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
  // The brand page is a folder page: /brand goes to /brand/ so its relative links resolve.
  if (base && path === "/brand" && req.method === "GET") {
    return new Response(null, { status: 308, headers: { Location: `${BASE}/brand/${url.search}`, "Cache-Control": "no-store" } });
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
  // The home-screen icons are public too: iOS fetches the touch icon without the session, and the sign-in page links it.
  if (req.method === "GET" && PUBLIC_ICONS.has(path)) return env.ASSETS.fetch(new Request(new URL(path, url.origin)));
  if (req.method === "GET" && path === "/locked.css") {
    return new Response(LOCKED_CSS, { headers: { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "public, max-age=3600" } });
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
  const file = path === "/" ? "/index.html" : path.endsWith("/") ? `${path}index.html` : path;
  const res = await env.ASSETS.fetch(new Request(new URL(file, url.origin), { method: req.method }));
  const headers = new Headers(res.headers);
  headers.set("Cache-Control", "no-cache");
  if ((headers.get("content-type") ?? "").includes("text/html")) headers.set("Content-Security-Policy", PAGE_CSP);
  return new Response(res.body, { status: res.status, headers });
}
