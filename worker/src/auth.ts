// Google sign-in for the hosted dashboard. Copied from alderoberge/management (apps/worker/src/auth.ts), which follows
// alderoberge/storage (apps/api/src/auth.ts). Only addresses in ALLOWED_EMAILS get a session.
// Dependency-free on purpose: HS256 sessions and RS256 Google identity tokens use WebCrypto only.
// With any of the four settings missing, sign-in is closed, never open.

export interface AuthEnv {
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  SESSION_SECRET?: string;
  ALLOWED_EMAILS?: string;
}

export const SESSION_COOKIE = "autobots_session";
export const STATE_COOKIE = "autobots_oauth";
// Sessions are stateless and cannot be revoked one by one, so a copied cookie lives this long. A choice, not a measured limit.
export const SESSION_DAYS = 7;
export const sessionMaxAge = SESSION_DAYS * 24 * 60 * 60;

const GOOGLE = {
  authorize: "https://accounts.google.com/o/oauth2/v2/auth",
  token: "https://oauth2.googleapis.com/token",
  jwks: "https://www.googleapis.com/oauth2/v3/certs",
  issuers: ["https://accounts.google.com", "accounts.google.com"],
};

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

export class NotAllowedError extends Error {}

const enc = new TextEncoder();
const dec = new TextDecoder();

export function b64urlEncode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function b64urlDecode(s: string): Uint8Array<ArrayBuffer> {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0)) as Uint8Array<ArrayBuffer>;
}

const randomToken = (): string => b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));

async function sha256b64url(text: string): Promise<string> {
  return b64urlEncode(new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(text))));
}

// ---- HS256 tokens (state and session) -----------------------------------------------------------

async function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

export async function signToken(secret: string, claims: Record<string, unknown>, ttlSeconds: number, nowMs = Date.now()): Promise<string> {
  const iat = Math.floor(nowMs / 1000);
  const head = b64urlEncode(enc.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const body = b64urlEncode(enc.encode(JSON.stringify({ ...claims, iat, exp: iat + ttlSeconds })));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), enc.encode(`${head}.${body}`));
  return `${head}.${body}.${b64urlEncode(new Uint8Array(sig))}`;
}

// Returns the claims of a valid, unexpired token, or null. Never throws on bad input.
export async function verifyToken(secret: string, token: string, nowMs = Date.now()): Promise<Record<string, unknown> | null> {
  try {
    const [head, body, sig, extra] = token.split(".");
    if (!head || !body || !sig || extra !== undefined) return null;
    if ((JSON.parse(dec.decode(b64urlDecode(head))) as { alg?: string }).alg !== "HS256") return null;
    const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), b64urlDecode(sig), enc.encode(`${head}.${body}`));
    if (!ok) return null;
    const claims = JSON.parse(dec.decode(b64urlDecode(body))) as Record<string, unknown>;
    if (typeof claims.exp !== "number" || claims.exp * 1000 <= nowMs) return null;
    return claims;
  } catch {
    return null;
  }
}

// ---- Settings ---------------------------------------------------------------------------------

export function allowedEmails(env: AuthEnv): string[] {
  return (env.ALLOWED_EMAILS ?? "").split(",").map((e) => e.trim().toLowerCase()).filter(Boolean);
}

// A short SESSION_SECRET could be guessed offline from any captured token, so it counts as not set.
export const MIN_SESSION_SECRET = 32;

export function isConfigured(env: AuthEnv): boolean {
  return Boolean(
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET && (env.SESSION_SECRET?.length ?? 0) >= MIN_SESSION_SECRET && allowedEmails(env).length > 0,
  );
}

// `base` is "/management" on the public host, "" on workers.dev.
export const redirectUri = (origin: string, base: string): string => `${origin}${base}/auth/callback`;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);

/**
 * The local agent origin a successful sign-in may return to (`http://127.0.0.1:4780`).
 * Only plain http, an explicit port, and a loopback host. No path, userinfo, query, or hash,
 * so the handoff cannot be pointed at another site.
 */
export function loopbackReturnOrigin(raw: string | null): string | null {
  if (!raw || raw.length > 200) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || url.username || url.password || url.search || url.hash) return null;
  if (url.pathname !== "/" && url.pathname !== "") return null;
  if (!url.port || !LOOPBACK_HOSTS.has(url.hostname)) return null;
  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return url.origin;
}

// ---- Sign-in ----------------------------------------------------------------------------------

// Returns where to send the browser, plus the one-time state value to keep in a short-lived cookie.
// The callback requires the cookie to match, so a link someone else started cannot sign you in.
// `ret`, when it is a loopback origin, is sealed into that state so the callback can hand a push
// token back to the local agent that started the sign-in.
export async function startGoogleSignIn(env: AuthEnv, origin: string, base: string, ret: string | null = null, machineId: string | null = null): Promise<{ location: string; state: string }> {
  if (!isConfigured(env)) throw new Error("Google sign-in is not configured");
  const verifier = randomToken();
  const nonce = randomToken();
  const back = loopbackReturnOrigin(ret);
  const state = await signToken(env.SESSION_SECRET!, { verifier, nonce, ...(back ? { ret: back } : {}), ...(back && machineId && /^[a-z0-9._-]{1,64}$/.test(machineId) ? { mid: machineId } : {}) }, 600);
  const params = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID!,
    redirect_uri: redirectUri(origin, base),
    response_type: "code",
    scope: "openid email",
    prompt: "select_account",
    state,
    nonce,
    code_challenge: await sha256b64url(verifier),
    code_challenge_method: "S256",
  });
  return { location: `${GOOGLE.authorize}?${params}`, state };
}

interface Jwk extends JsonWebKey {
  kid?: string;
}

async function verifyGoogleIdToken(idToken: string, clientId: string, f: Fetch, nowMs: number): Promise<Record<string, unknown>> {
  const [head, body, sig, extra] = idToken.split(".");
  if (!head || !body || !sig || extra !== undefined) throw new Error("Malformed identity token");
  const header = JSON.parse(dec.decode(b64urlDecode(head))) as { alg?: string; kid?: string };
  if (header.alg !== "RS256" || !header.kid) throw new Error("Unexpected identity token algorithm");
  const res = await f(GOOGLE.jwks);
  if (!res.ok) throw new Error("Could not load Google's signing keys");
  const jwk = ((await res.json()) as { keys?: Jwk[] }).keys?.find((k) => k.kid === header.kid);
  if (!jwk) throw new Error("Identity token signed by an unknown key");
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64urlDecode(sig), enc.encode(`${head}.${body}`));
  if (!ok) throw new Error("Identity token signature is invalid");
  const claims = JSON.parse(dec.decode(b64urlDecode(body))) as Record<string, unknown>;
  if (typeof claims.iss !== "string" || !GOOGLE.issuers.includes(claims.iss)) throw new Error("Identity token issuer is wrong");
  const aud = claims.aud;
  if (!(aud === clientId || (Array.isArray(aud) && aud.includes(clientId)))) throw new Error("Identity token is for another app");
  // OIDC: with several audiences, the authorized party must be us.
  if (Array.isArray(aud) && aud.length > 1 && claims.azp !== clientId) throw new Error("Identity token was issued to another party");
  if (typeof claims.exp !== "number" || claims.exp * 1000 <= nowMs) throw new Error("Identity token expired");
  return claims;
}

// Completes the callback. Returns the session token, or throws NotAllowedError for a verified Google
// account that is not on the list (so the page can say so instead of "failed").
export async function finishGoogleSignIn(
  env: AuthEnv,
  url: URL,
  base: string,
  stateCookie: string,
  f: Fetch = fetch,
  nowMs = Date.now(),
): Promise<{ token: string; email: string; ret: string | null; mid: string | null }> {
  if (!isConfigured(env)) throw new Error("Google sign-in is not configured");
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) throw new Error("Sign-in did not return an authorization code");
  if (!stateCookie || stateCookie !== state) throw new Error("Sign-in was not started in this browser");
  const claims = await verifyToken(env.SESSION_SECRET!, state, nowMs);
  if (!claims || typeof claims.verifier !== "string" || typeof claims.nonce !== "string") throw new Error("Bad or expired sign-in state");

  const tokenRes = await f(GOOGLE.token, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID!,
      client_secret: env.GOOGLE_CLIENT_SECRET!,
      code,
      grant_type: "authorization_code",
      redirect_uri: redirectUri(url.origin, base),
      code_verifier: claims.verifier,
    }),
  });
  if (!tokenRes.ok) throw new Error("Google rejected the authorization code");
  const idToken = ((await tokenRes.json()) as { id_token?: string }).id_token;
  if (!idToken) throw new Error("Google did not return an identity token");

  const identity = await verifyGoogleIdToken(idToken, env.GOOGLE_CLIENT_ID!, f, nowMs);
  if (identity.nonce !== claims.nonce) throw new Error("Sign-in nonce did not match");
  const email = identity.email;
  if (typeof email !== "string" || identity.email_verified !== true) throw new Error("Google did not share a verified email address");
  if (!allowedEmails(env).includes(email.toLowerCase())) throw new NotAllowedError(email);

  const ret = typeof claims.ret === "string" ? loopbackReturnOrigin(claims.ret) : null;
  const mid = ret && typeof claims.mid === "string" && /^[a-z0-9._-]{1,64}$/.test(claims.mid) ? claims.mid : null;
  return { token: await signToken(env.SESSION_SECRET!, { email }, sessionMaxAge, nowMs), email, ret, mid };
}

// The signed-in address for a session cookie, or null. The allowlist is re-checked on every request,
// so removing an address takes effect immediately.
export async function readSession(env: AuthEnv, token: string): Promise<string | null> {
  if (!token || !isConfigured(env)) return null;
  const claims = await verifyToken(env.SESSION_SECRET!, token);
  if (!claims || typeof claims.email !== "string") return null;
  return allowedEmails(env).includes(claims.email.toLowerCase()) ? claims.email : null;
}
