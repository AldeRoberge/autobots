import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AntigravityUsage } from './antigravity.ts';
import { recordHistory, transitions, type Alert } from './history.ts';

/**
 * Usage of the AI subscriptions behind the CLI engines (Claude, Codex) and of Cursor and Antigravity.
 *
 * Where the numbers come from, per account:
 * - `cli`: the access token the `claude` / `codex` CLI already saved on this computer. Read only, and used only
 *   while it is still valid: autobots never refreshes it, because a refresh would rotate the CLI's own token.
 * - `api`: an account you signed in with `node src/cli.ts signin claude|codex` (saved in data/tokens.json).
 * - `scraped`: Cursor, from the Cookie header you put in CURSOR_COOKIE.
 * - Cursor accounts added in the dashboard keep their cookie in data/tokens.json too (source `api`).
 * - `local`: Antigravity, read from the app's own language server while it is open (it has no public usage API).
 * - `manual`: entries you keep in data/manual.json, for anything else, optionally with `spendUsd`.
 *
 * An engine whose every account is at 100% of a window is paused until the window resets (see engineQuota).
 */

export type AccountProvider = 'claude' | 'codex' | 'cursor' | 'antigravity' | 'openai';
export type AccountSource = 'cli' | 'api' | 'scraped' | 'local' | 'manual';

export interface WindowUsage {
  /** "5-hour", "7-day", "Primary", "Secondary", "Billing cycle", or a manual label. */
  label: string;
  /** 0..100, null when the provider did not report one. */
  usedPercent: number | null;
  /** Epoch ms of the next reset, null when unknown or the window has not started. */
  resetsAt: number | null;
}

export interface AccountSnapshot {
  /** "claude:cli", "claude:0", "codex:cli", "cursor", or the id of a manual entry. */
  id: string;
  provider: AccountProvider;
  label: string;
  plan: string | null;
  status: 'ok' | 'auth-required' | 'error';
  error: string | null;
  windows: WindowUsage[];
  fetchedAt: number | null;
  source: AccountSource;
  /** Spend this month in USD, when known (manual entries only for now). */
  spendUsd?: number | null;
  /** Manual entry older than a window reset that already passed: the number describes the previous window. */
  stale?: boolean;
}

// ───────────────────────── defensive JSON helpers ─────────────────────────

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
/** ISO strings, epoch seconds (Codex) or epoch ms, to epoch ms. */
export function toMs(v: unknown): number | null {
  const n = num(v);
  if (n != null) return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
  const s = str(v);
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}
const pct = (v: number | null) => (v == null ? null : Math.round(Math.min(100, Math.max(0, v)) * 10) / 10);
const title = (v: string | null) => (v ? v.charAt(0).toUpperCase() + v.slice(1) : null);

// ───────────────────────── parsers (pure) ─────────────────────────

/** api.anthropic.com/api/oauth/usage: { five_hour: { utilization, resets_at }, seven_day: {...}, seven_day_opus?: {...} }. */
export function parseClaudeUsage(raw: unknown): WindowUsage[] {
  const o = rec(raw) ?? {};
  const out: WindowUsage[] = [];
  for (const [key, label] of [['five_hour', '5-hour'], ['seven_day', '7-day'], ['seven_day_opus', '7-day Opus']] as const) {
    const w = rec(o[key]);
    if (!w) {
      if (key !== 'seven_day_opus') out.push({ label, usedPercent: null, resetsAt: null });
      continue;
    }
    out.push({ label, usedPercent: pct(num(w.utilization)), resetsAt: toMs(w.resets_at) });
  }
  return out;
}

/** chatgpt.com/backend-api/wham/usage: { plan_type, rate_limit: { primary_window: { used_percent, reset_at }, secondary_window } }. */
export function parseCodexUsage(raw: unknown): { windows: WindowUsage[]; plan: string | null } {
  const o = rec(raw) ?? {};
  const rl = rec(o.rate_limit) ?? {};
  const windows = ([['primary_window', '5-hour'], ['secondary_window', 'Weekly']] as const).map(([key, label]) => {
    const w = rec(rl[key]);
    return w ? { label, usedPercent: pct(num(w.used_percent) ?? num(w.utilization)), resetsAt: toMs(w.reset_at) } : { label, usedPercent: null, resetsAt: null };
  });
  return { windows, plan: title(str(o.plan_type)) };
}

/** cursor.com/api/usage-summary: a ready percent when offered, otherwise cents used over cents allowed. */
export function parseCursorUsage(raw: unknown): { windows: WindowUsage[]; plan: string | null } {
  const o = rec(raw) ?? {};
  let p = num(o.serverPercentUsed);
  if (p == null) {
    const used = num(o.planUsedCents);
    const limit = num(o.planLimitCents);
    if (used != null && limit != null && limit > 0) p = (used / limit) * 100;
  }
  return { windows: [{ label: 'Billing cycle', usedPercent: pct(p), resetsAt: toMs(o.billingCycleEnd) }], plan: title(str(o.plan) ?? str(o.subscriptionType) ?? str(o.planName)) };
}

const PROVIDERS: AccountProvider[] = ['claude', 'codex', 'cursor', 'antigravity', 'openai'];
export function providerOf(id: string): AccountProvider {
  const p = id.split(/[:_\s-]/)[0]!.toLowerCase() as AccountProvider;
  return PROVIDERS.includes(p) ? p : 'antigravity';
}

/**
 * data/manual.json, for accounts with no usage API. `provider` is optional: by default it is the start of the id ("claude-bill" is claude).
 *   [{ "id": "antigravity", "label": "Antigravity", "plan": "Pro", "updatedAt": "2026-11-21T10:00:00Z", "spendUsd": 20,
 *      "windows": [{ "label": "Weekly", "usedPercent": 40, "resetsAt": "2026-11-25T00:00:00Z" }] }]
 */
export function parseManualAccounts(raw: unknown, now = Date.now()): AccountSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const out: AccountSnapshot[] = [];
  for (const item of raw) {
    const r = rec(item);
    const id = str(r?.id);
    if (!r || !id) continue;
    const windows = (Array.isArray(r.windows) ? r.windows : []).flatMap((w): WindowUsage[] => {
      const x = rec(w);
      const label = str(x?.label);
      return x && label ? [{ label, usedPercent: pct(num(x.usedPercent)), resetsAt: toMs(x.resetsAt) }] : [];
    });
    const fetchedAt = toMs(r.updatedAt);
    const spend = num(r.spendUsd);
    out.push({
      id,
      provider: PROVIDERS.includes(str(r.provider)?.toLowerCase() as AccountProvider) ? (str(r.provider)!.toLowerCase() as AccountProvider) : providerOf(id),
      label: str(r.label) ?? id,
      plan: str(r.plan),
      status: 'ok',
      error: null,
      windows,
      fetchedAt,
      source: 'manual',
      ...(spend != null && spend >= 0 ? { spendUsd: spend } : {}),
      stale: fetchedAt != null && windows.some((w) => w.resetsAt != null && fetchedAt < w.resetsAt && now >= w.resetsAt),
    });
  }
  return out;
}

/** The decoded payload of a JWT, without checking its signature (only used to read our own token's claims). */
export function jwtPayload(token: string): Rec | null {
  const part = token.split('.')[1];
  if (!part) return null;
  try {
    return rec(JSON.parse(Buffer.from(part.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')));
  } catch {
    return null;
  }
}

// ───────────────────────── provider calls ─────────────────────────

export type Fetch = typeof fetch;

export const CLAUDE_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
export const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const CLAUDE_TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';
const CODEX_TOKEN_URL = 'https://auth.openai.com/oauth/token';

async function getJson(f: Fetch, url: string, headers: Record<string, string>, who: string): Promise<unknown> {
  const res = await f(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (res.status === 401 || res.status === 403) throw new Error(`${who}_unauthorized`);
  if (!res.ok) throw new Error(`${who} usage request failed (HTTP ${res.status})`);
  return res.json();
}

export async function fetchClaude(f: Fetch, accessToken: string): Promise<{ windows: WindowUsage[]; email: string | null; plan: string | null }> {
  const auth = { Authorization: `Bearer ${accessToken}`, 'anthropic-beta': 'oauth-2025-04-20' };
  const windows = parseClaudeUsage(await getJson(f, 'https://api.anthropic.com/api/oauth/usage', auth, 'claude'));
  // Best effort: the profile only labels the card.
  let email: string | null = null;
  let plan: string | null = null;
  try {
    const p = rec(await getJson(f, 'https://api.anthropic.com/api/oauth/profile', auth, 'claude'));
    email = str(rec(p?.account)?.email) ?? str(p?.email);
    const raw = (str(rec(p?.organization)?.organization_type) ?? str(rec(p?.organization)?.org_type) ?? str(rec(p?.account)?.plan) ?? '').toLowerCase();
    plan = raw.includes('max') ? 'Max' : raw.includes('pro') ? 'Pro' : raw.includes('team') ? 'Team' : raw.includes('enterprise') ? 'Enterprise' : null;
  } catch {
    /* label stays generic */
  }
  return { windows, email, plan };
}

export async function fetchCodex(f: Fetch, accessToken: string): Promise<{ windows: WindowUsage[]; email: string | null; plan: string | null }> {
  const claims = jwtPayload(accessToken);
  const accountId = str(rec(claims?.['https://api.openai.com/auth'])?.chatgpt_account_id);
  if (!accountId) throw new Error('codex access token has no ChatGPT account id');
  const u = parseCodexUsage(await getJson(f, 'https://chatgpt.com/backend-api/wham/usage', { Authorization: `Bearer ${accessToken}`, 'ChatGPT-Account-Id': accountId, 'User-Agent': 'autobots' }, 'codex'));
  return { ...u, email: str(rec(claims?.['https://api.openai.com/profile'])?.email) ?? str(claims?.email) };
}

export async function fetchCursor(f: Fetch, cookie: string): Promise<{ windows: WindowUsage[]; email: string | null; plan: string | null }> {
  const headers = { Cookie: cookie, Accept: 'application/json', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36' };
  const u = parseCursorUsage(await getJson(f, 'https://cursor.com/api/usage-summary', headers, 'cursor'));
  let email: string | null = null;
  try {
    email = str(rec(await getJson(f, 'https://cursor.com/api/auth/me', headers, 'cursor'))?.email);
  } catch {
    /* label stays generic */
  }
  return { ...u, email };
}

export interface StoredToken {
  refreshToken: string;
  accessToken?: string;
  expiresAt?: number;
}
/** A Cursor account is a signed-in cursor.com Cookie header; there is no refresh token. */
export interface StoredCursor {
  cookie: string;
  label?: string;
}
export interface TokenFile {
  claude: StoredToken[];
  codex: StoredToken[];
  cursor: StoredCursor[];
}

async function refreshToken(f: Fetch, provider: 'claude' | 'codex', refresh: string): Promise<StoredToken> {
  const body = new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refresh, client_id: provider === 'claude' ? CLAUDE_CLIENT_ID : CODEX_CLIENT_ID });
  const res = await f(provider === 'claude' ? CLAUDE_TOKEN_URL : CODEX_TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body.toString(), signal: AbortSignal.timeout(15_000) });
  const j = rec(await res.json().catch(() => null));
  const accessToken = str(j?.access_token);
  if (!res.ok || !accessToken) throw new Error(`${provider}_unauthorized`);
  return { accessToken, refreshToken: str(j?.refresh_token) ?? refresh, expiresAt: Date.now() + (num(j?.expires_in) ?? 3600) * 1000 };
}

export function readTokens(file: string): TokenFile {
  try {
    const o = rec(JSON.parse(readFileSync(file, 'utf8'))) ?? {};
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((t): t is StoredToken => typeof rec(t)?.refreshToken === 'string') : []);
    const cursor = (Array.isArray(o.cursor) ? o.cursor : []).flatMap((c): StoredCursor[] => {
      const cookie = str(rec(c)?.cookie);
      const label = str(rec(c)?.label);
      return cookie ? [{ cookie, ...(label ? { label } : {}) }] : [];
    });
    return { claude: list(o.claude), codex: list(o.codex), cursor };
  } catch {
    return { claude: [], codex: [], cursor: [] };
  }
}

/** Written through a temp file and owner-only where the OS honours modes, so a crash never leaves half a token file. */
export function writeTokens(file: string, t: TokenFile) {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(t, null, 2), { mode: 0o600 });
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

/** The token the `claude` CLI saved (Windows and Linux; macOS keeps it in the keychain, which is not read). */
export function claudeCliToken(home = homedir()): { accessToken: string; expiresAt: number | null; plan: string | null } | null {
  try {
    const o = rec(rec(JSON.parse(readFileSync(join(home, '.claude', '.credentials.json'), 'utf8')))?.claudeAiOauth);
    const accessToken = str(o?.accessToken);
    return accessToken ? { accessToken, expiresAt: toMs(o?.expiresAt), plan: title(str(o?.subscriptionType)) } : null;
  } catch {
    return null;
  }
}

/** The token the `codex` CLI saved in ~/.codex/auth.json (CODEX_HOME when set). Its expiry is read from the JWT. */
export function codexCliToken(home = homedir()): { accessToken: string; expiresAt: number | null } | null {
  try {
    const dir = process.env.CODEX_HOME || join(home, '.codex');
    const o = rec(rec(JSON.parse(readFileSync(join(dir, 'auth.json'), 'utf8')))?.tokens);
    const accessToken = str(o?.access_token);
    return accessToken ? { accessToken, expiresAt: toMs(jwtPayload(accessToken)?.exp) } : null;
  } catch {
    return null;
  }
}

// ───────────────────────── the watcher ─────────────────────────

export interface AccountsOptions {
  /** Where tokens.json and manual.json live (the autobots home). */
  home: string;
  fetch?: Fetch;
  /** Home folder the CLIs keep their credentials in. */
  userHome?: string;
  env?: NodeJS.ProcessEnv;
  pollMs?: number;
  now?: () => number;
  onChange?: () => void;
  /** Told when a window crosses 90%, reaches 100% or resets. */
  onAlert?: (a: Alert) => void;
  /** Opens the sign-in page in a browser (the CLI passes its own opener). The URL is also returned to the caller. */
  openUrl?: (url: string) => void;
  /** Reads Antigravity's quota from the running app (null when it is closed). The CLI passes readAntigravity; off when AUTOBOTS_ANTIGRAVITY=off. */
  antigravity?: () => Promise<AntigravityUsage | null>;
}

const MAX_BACKOFF = 30 * 60_000;

export function friendlyError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (m.endsWith('_unauthorized')) return 'Signed out or token expired. Sign in again.';
  if (/fetch failed|network|timeout|aborted/i.test(m)) return 'Network error. Will retry.';
  return m;
}

/** Polls every account and keeps the latest snapshot of each. Failed polls keep the last good numbers, marked as errors. */
export class Accounts {
  private latest = new Map<string, AccountSnapshot>();
  private fails = new Map<string, { n: number; at: number }>();
  private timer?: NodeJS.Timeout;
  private polling?: Promise<void>;
  private seen: AccountSnapshot[] = [];
  /** Antigravity answered once: when the app is closed later, its last numbers stay, marked as not current. */
  private antigravitySeen = false;
  readonly tokensFile: string;
  readonly manualFile: string;
  private readonly f: Fetch;
  private readonly env: NodeJS.ProcessEnv;
  private readonly now: () => number;
  private readonly o: AccountsOptions;
  constructor(o: AccountsOptions) {
    this.o = o;
    this.tokensFile = join(o.home, 'tokens.json');
    this.manualFile = join(o.home, 'manual.json');
    this.f = o.fetch ?? fetch;
    this.env = o.env ?? process.env;
    this.now = o.now ?? Date.now;
  }

  start() {
    if (this.timer) return;
    void this.poll();
    this.timer = setInterval(() => void this.poll(), this.o.pollMs ?? 5 * 60_000);
    this.timer.unref();
  }
  stop() {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Every account, live ones first, then manual entries (read fresh, so edits show without a restart). */
  list(): AccountSnapshot[] {
    // The same login added twice (say the CLI's and one signed in from the dashboard) counts once: the first one wins.
    const seen = new Set<string>();
    const live = [...this.latest.values()].filter((a) => {
      if (!a.label.includes('@')) return true;
      const key = `${a.provider}|${a.label.toLowerCase()}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return [...live, ...this.manual()];
  }

  private signing = new Set<string>();
  /**
   * Starts a browser sign-in for another Claude or ChatGPT account. Resolves with the page to open as soon as it is
   * ready; the account is saved and polled once the sign-in finishes, and `done` settles then.
   */
  beginSignIn(provider: 'claude' | 'codex'): Promise<{ url: string; done: Promise<void> }> {
    if (this.signing.has(provider)) return Promise.reject(new Error(`a ${provider} sign-in is already waiting for the browser. Finish it, or wait 5 minutes for it to time out`));
    this.signing.add(provider);
    return new Promise((resolve, reject) => {
      // signIn() shows the page before it returns its promise, so `done` is not assigned yet when `show` runs:
      // hand it over once this tick ends, never from inside `show` itself.
      let done: Promise<void> | undefined;
      const show = (url: string) => {
        this.o.openUrl?.(url);
        queueMicrotask(() => resolve({ url, done: done! }));
      };
      done = signIn(provider, this.o.home, show, this.f)
        .then(async () => {
          await this.poll();
          this.o.onChange?.();
        })
        .finally(() => this.signing.delete(provider));
      // Before the page was shown the caller gets the error; after that it reads `done` (rejecting a settled promise is a no-op).
      done.catch((e) => reject(e));
    });
  }

  /** Adds a Cursor account from a signed-in cursor.com Cookie header. Checked first, so a bad paste is never saved. */
  async addCursor(cookie: string): Promise<string> {
    const c = cookie.trim().replace(/^cookie:\s*/i, '');
    if (!c) throw new Error('paste the Cookie header of a signed-in cursor.com request');
    let u;
    try {
      u = await fetchCursor(this.f, c);
    } catch (e) {
      throw new Error(`Cursor did not accept that cookie (${friendlyError(e)}). Copy the Cookie header from a request to cursor.com while signed in.`);
    }
    const t = readTokens(this.tokensFile);
    t.cursor.push({ cookie: c, ...(u.email ? { label: u.email } : {}) });
    writeTokens(this.tokensFile, t);
    await this.poll();
    return u.email ?? 'Cursor';
  }

  /** Forgets an account added from the dashboard ("claude:1", "codex:0", "cursor:0"). The CLIs' own accounts are not ours to remove. */
  async remove(id: string): Promise<void> {
    const m = /^(claude|codex|cursor):(\d+)$/.exec(id);
    if (!m) throw new Error('only accounts added here can be removed. Sign out of the CLI itself to drop its account');
    const provider = m[1] as 'claude' | 'codex' | 'cursor';
    const t = readTokens(this.tokensFile);
    const list: unknown[] = t[provider];
    const i = Number(m[2]);
    if (i >= list.length) throw new Error('that account is already removed');
    list.splice(i, 1);
    writeTokens(this.tokensFile, t);
    this.fails.clear(); // slots shift down: a failure backoff would sit on the wrong account
    await this.poll();
  }
  manual(): AccountSnapshot[] {
    try {
      return parseManualAccounts(JSON.parse(readFileSync(this.manualFile, 'utf8')), this.now());
    } catch {
      return [];
    }
  }

  poll(): Promise<void> {
    this.polling ??= this.pollOnce().finally(() => (this.polling = undefined));
    return this.polling;
  }

  private async pollOnce() {
    const targets: { id: string; provider: AccountProvider; source: AccountSource; run: () => Promise<Partial<AccountSnapshot>> }[] = [];
    const home = this.o.userHome ?? homedir();
    const cc = claudeCliToken(home);
    if (cc) {
      targets.push({
        id: 'claude:cli', provider: 'claude', source: 'cli',
        run: async () => {
          if (cc.expiresAt != null && cc.expiresAt <= this.now()) throw new Error('The claude CLI token has expired. Run claude once to refresh it.');
          const u = await fetchClaude(this.f, cc.accessToken);
          return { windows: u.windows, label: u.email ?? 'Claude (CLI)', plan: u.plan ?? cc.plan };
        },
      });
    }
    const cx = codexCliToken(home);
    if (cx) {
      targets.push({
        id: 'codex:cli', provider: 'codex', source: 'cli',
        run: async () => {
          if (cx.expiresAt != null && cx.expiresAt <= this.now()) throw new Error('The codex CLI token has expired. Run codex once to refresh it.');
          const u = await fetchCodex(this.f, cx.accessToken);
          return { windows: u.windows, label: u.email ?? 'Codex (CLI)', plan: u.plan };
        },
      });
    }
    const tokens = readTokens(this.tokensFile);
    for (const provider of ['claude', 'codex'] as const) {
      tokens[provider].forEach((_, i) => {
        targets.push({
          id: `${provider}:${i}`, provider, source: 'api',
          run: async () => {
            let t = tokens[provider][i]!;
            if (!t.accessToken || (t.expiresAt ?? 0) < this.now() + 60_000) {
              t = await refreshToken(this.f, provider, t.refreshToken);
              const fresh = readTokens(this.tokensFile);
              if (fresh[provider][i]) {
                fresh[provider][i] = t;
                writeTokens(this.tokensFile, fresh);
              }
            }
            const u = provider === 'claude' ? await fetchClaude(this.f, t.accessToken!) : await fetchCodex(this.f, t.accessToken!);
            return { windows: u.windows, label: u.email ?? `${provider === 'claude' ? 'Claude' : 'Codex'} ${i + 1}`, plan: u.plan };
          },
        });
      });
    }
    tokens.cursor.forEach((c, i) => {
      targets.push({
        id: `cursor:${i}`, provider: 'cursor', source: 'api',
        run: async () => {
          const u = await fetchCursor(this.f, c.cookie);
          return { windows: u.windows, label: u.email ?? c.label ?? `Cursor ${i + 1}`, plan: u.plan };
        },
      });
    });
    const cookie = this.env.CURSOR_COOKIE?.trim();
    if (cookie) {
      targets.push({
        id: 'cursor', provider: 'cursor', source: 'scraped',
        run: async () => {
          const u = await fetchCursor(this.f, cookie);
          return { windows: u.windows, label: u.email ?? 'Cursor', plan: u.plan };
        },
      });
    }

    const probe = this.env.AUTOBOTS_ANTIGRAVITY === 'off' ? undefined : this.o.antigravity;
    if (probe) {
      const got = await probe().catch((e: unknown) => (e instanceof Error ? e : new Error(String(e))));
      if (got) this.antigravitySeen = true;
      if (got || this.antigravitySeen) {
        targets.push({
          id: 'antigravity:local', provider: 'antigravity', source: 'local',
          run: async () => {
            if (got instanceof Error) throw got;
            if (!got) throw new Error('Antigravity is closed, so its quota cannot be read. Open it to update these numbers.');
            return { windows: got.windows, label: got.email ?? 'Antigravity', plan: got.plan };
          },
        });
      }
    }

    const ids = new Set(targets.map((t) => t.id));
    for (const id of [...this.latest.keys()]) if (!ids.has(id)) this.latest.delete(id);
    let changed = false;
    await Promise.all(
      targets.map(async (t) => {
        const fail = this.fails.get(t.id);
        if (fail && t.source !== 'local' && this.now() - fail.at < Math.min(MAX_BACKOFF, 60_000 * 2 ** Math.min(fail.n, 8))) return;
        const base: AccountSnapshot = { id: t.id, provider: t.provider, label: t.id, plan: null, status: 'ok', error: null, windows: [], fetchedAt: this.now(), source: t.source };
        try {
          const got = await t.run();
          this.latest.set(t.id, { ...base, ...got });
          this.fails.delete(t.id);
        } catch (e) {
          const prev = this.latest.get(t.id);
          const auth = /_unauthorized$|expired/.test((e as Error)?.message ?? '');
          this.latest.set(t.id, { ...(prev ?? base), status: auth ? 'auth-required' : 'error', error: friendlyError(e) });
          this.fails.set(t.id, { n: (fail?.n ?? 0) + 1, at: this.now() });
        }
        changed = true;
      }),
    );
    if (changed) {
      const now = this.list();
      for (const a of transitions(this.seen, now, this.now())) this.o.onAlert?.(a);
      this.seen = now;
      try {
        recordHistory(this.o.home, now, this.now());
      } catch {
        // history is a convenience: polling goes on without it
      }
      this.o.onChange?.();
    }
  }
}

/** Which accounts an engine draws on. Custom and API engines have no account to watch. */
export const ENGINE_ACCOUNTS: Record<string, AccountProvider[]> = { claude: ['claude'], codex: ['codex', 'openai'], antigravity: ['antigravity'] };

export interface Quota {
  state: 'ok' | 'low' | 'exhausted';
  /** Plain words for the dashboard and the "waiting for an engine" note. */
  reason?: string;
  /** When the engine has quota again: the earliest reset that frees an account. */
  until?: number;
}

/**
 * How much an engine has left, from its accounts' latest numbers. The engine runs on whichever account the CLI is
 * signed in to, so the best account decides: exhausted only when every account with numbers is at 100% of some
 * window. Accounts with errors or no numbers are not counted; with none left, the engine is "ok" (its own error
 * will tell if it is out).
 */
export function engineQuota(engine: string, accounts: AccountSnapshot[], now = Date.now()): Quota {
  const want = ENGINE_ACCOUNTS[engine];
  if (!want) return { state: 'ok' };
  const live = accounts.filter((a) => want.includes(a.provider) && a.status === 'ok' && !a.stale && a.windows.some((w) => w.usedPercent != null));
  if (!live.length) return { state: 'ok' };
  // A window whose reset time has passed is fresh again, whatever the last poll said.
  const used = (w: WindowUsage) => (w.resetsAt != null && w.resetsAt <= now ? 0 : (w.usedPercent ?? 0));
  const worst = live.map((a) => {
    const full = a.windows.filter((w) => used(w) >= 100);
    return { a, max: Math.max(0, ...a.windows.map(used)), until: full.length ? Math.max(...full.map((w) => w.resetsAt ?? Infinity)) : undefined, full };
  });
  const best = worst.reduce((x, y) => (y.max < x.max ? y : x));
  if (best.max >= 100) {
    const until = Math.min(...worst.map((w) => w.until ?? Infinity));
    const which = best.full.map((w) => w.label).join(' and ');
    return { state: 'exhausted', reason: `${live.length === 1 ? best.a.label : `all ${live.length} accounts`} used 100% of the ${which} limit`, ...(Number.isFinite(until) ? { until } : {}) };
  }
  if (best.max >= 90) return { state: 'low', reason: `${Math.round(best.max)}% of the account limit used` };
  return { state: 'ok' };
}

// ───────────────────────── one-time sign-in ─────────────────────────

export function newPkce() {
  const verifier = randomBytes(32).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url'), state: randomBytes(32).toString('base64url') };
}

/** Validate a callback request against the expected path and state. */
export function parseCallback(reqUrl: string, path: string, state: string): string {
  const u = new URL(reqUrl, 'http://localhost');
  if (u.pathname !== path) throw new Error('wrong_path');
  const err = u.searchParams.get('error');
  if (err) throw new Error(`provider_error:${err}`);
  const code = u.searchParams.get('code');
  if (!code || !u.searchParams.get('state')) throw new Error('missing_code');
  if (u.searchParams.get('state') !== state) throw new Error('state_mismatch');
  return code;
}

function waitForCode(port: number, path: string, state: string, timeoutMs = 5 * 60_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      try {
        const code = parseCallback(req.url ?? '/', path, state);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end('<h3>Signed in. You can close this tab.</h3>');
        clearTimeout(timer);
        srv.close();
        resolve(code);
      } catch (e) {
        const m = (e as Error).message;
        res.writeHead(m === 'wrong_path' ? 404 : 400).end(m);
        if (m !== 'wrong_path') {
          clearTimeout(timer);
          srv.close();
          reject(e);
        }
      }
    });
    const timer = setTimeout(() => (srv.close(), reject(new Error('sign-in timed out'))), timeoutMs);
    srv.on('error', reject);
    srv.listen(port, '127.0.0.1');
  });
}

/**
 * Sign in to a Claude or ChatGPT (Codex) account in the browser, with the same OAuth client the CLI uses, and add it
 * to data/tokens.json. `open` receives the URL to show. Returns the slot it was saved in.
 */
export async function signIn(provider: 'claude' | 'codex', home: string, open: (url: string) => void, f: Fetch = fetch): Promise<number> {
  const file = join(home, 'tokens.json');
  const slot = readTokens(file)[provider].length;
  const pk = newPkce();
  const port = provider === 'claude' ? 43210 + slot : 1455;
  const path = provider === 'claude' ? '/callback' : '/auth/callback';
  const redirect = `http://localhost:${port}${path}`;
  const q = new URLSearchParams(
    provider === 'claude'
      ? { response_type: 'code', client_id: CLAUDE_CLIENT_ID, redirect_uri: redirect, scope: 'user:profile user:inference user:sessions:claude_code', code_challenge: pk.challenge, code_challenge_method: 'S256', state: pk.state }
      : { response_type: 'code', client_id: CODEX_CLIENT_ID, redirect_uri: redirect, scope: 'openid profile email offline_access', code_challenge: pk.challenge, code_challenge_method: 'S256', state: pk.state, id_token_add_organizations: 'true', codex_cli_simplified_flow: 'true' },
  );
  const waiting = waitForCode(port, path, pk.state);
  open(`${provider === 'claude' ? 'https://claude.ai/oauth/authorize' : 'https://auth.openai.com/oauth/authorize'}?${q}`);
  const code = await waiting;
  const body: Record<string, string> = { grant_type: 'authorization_code', code, redirect_uri: redirect, client_id: provider === 'claude' ? CLAUDE_CLIENT_ID : CODEX_CLIENT_ID, code_verifier: pk.verifier };
  if (provider === 'claude') body.state = pk.state;
  const res = await f(provider === 'claude' ? CLAUDE_TOKEN_URL : CODEX_TOKEN_URL, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  const j = rec(await res.json().catch(() => null));
  const accessToken = str(j?.access_token);
  const refresh = str(j?.refresh_token);
  if (!res.ok || !accessToken || !refresh) throw new Error(`sign-in failed (HTTP ${res.status})`);
  const t = readTokens(file);
  t[provider].push({ accessToken, refreshToken: refresh, expiresAt: Date.now() + (num(j?.expires_in) ?? 3600) * 1000 });
  writeTokens(file, t);
  return t[provider].length - 1;
}
