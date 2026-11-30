import { createHmac, timingSafeEqual } from 'node:crypto';

// The dashboard's sign-in cookie. POST /api/login trades the shared token for a signed session value, so the
// token itself never sits in the browser. Same HS256 token shape as worker/src/auth.ts, signed with a key derived
// from the token: changing the token signs every browser out.

export const SESSION_COOKIE = 'ab_session';
/** Older versions stored the raw token in this cookie. Still accepted, and swapped for a session on first use. */
export const LEGACY_COOKIE = 'ab_token';
/** A year, as before: there is no sign-in flow beyond typing the token once. */
export const SESSION_SECONDS = 365 * 24 * 60 * 60;

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');
const keyFor = (token: string) => createHmac('sha256', token).update('autobots-session-v1').digest();
const sign = (token: string, data: string) => createHmac('sha256', keyFor(token)).update(data).digest();

/** A signed session value for the cookie, valid for `ttlSeconds` from `nowMs`. */
export function signSession(token: string, nowMs = Date.now(), ttlSeconds = SESSION_SECONDS): string {
  const iat = Math.floor(nowMs / 1000);
  const head = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ sub: 'autobots', iat, exp: iat + ttlSeconds }));
  return `${head}.${body}.${b64url(sign(token, `${head}.${body}`))}`;
}

/** True for a session value signed with this token that has not expired. Never throws on bad input. */
export function sessionOk(token: string, value: string, nowMs = Date.now()): boolean {
  if (!token || !value) return false;
  try {
    const [head, body, sig, extra] = value.split('.');
    if (!head || !body || !sig || extra !== undefined) return false;
    const want = sign(token, `${head}.${body}`);
    const got = Buffer.from(sig, 'base64url');
    if (got.length !== want.length || !timingSafeEqual(got, want)) return false;
    if ((JSON.parse(Buffer.from(head, 'base64url').toString('utf8')) as { alg?: unknown }).alg !== 'HS256') return false;
    const claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as { exp?: unknown };
    return typeof claims.exp === 'number' && claims.exp * 1000 > nowMs;
  } catch {
    return false;
  }
}

/** Set-Cookie value carrying a fresh session. */
export const sessionCookie = (token: string, nowMs = Date.now()) => `${SESSION_COOKIE}=${signSession(token, nowMs)}; Path=/; Max-Age=${SESSION_SECONDS}; HttpOnly; SameSite=Strict`;
/** Set-Cookie value that removes the old raw-token cookie. */
export const clearLegacyCookie = () => `${LEGACY_COOKIE}=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict`;

/** The value of cookie `name` in a Cookie header, URI-decoded, or undefined. */
export function readCookie(header: string | undefined, name: string): string | undefined {
  const raw = new RegExp(`(?:^|; )${name}=([^;]+)`).exec(header ?? '')?.[1];
  if (raw === undefined) return undefined;
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
