import { execFile } from 'node:child_process';
import https from 'node:https';
import http from 'node:http';
import type { WindowUsage } from './accounts.ts';

/**
 * Google Antigravity's quota, read from the app itself.
 *
 * Antigravity has no public usage API. While the app is open, its language server answers on a local port and reports
 * the signed-in account's quota (the same numbers the app shows). Autobots finds that process, reads the port and the
 * CSRF token from its command line, and asks it over loopback. Nothing leaves the computer, and nothing is read when the
 * app is closed.
 *
 * Two answers are understood:
 * - RetrieveUserQuotaSummary (Antigravity 2.x): groups ("Gemini models", "Claude and GPT models") of buckets with a
 *   remaining fraction and a reset time, one per window (5-hour, weekly).
 * - GetUserStatus (older builds, and for the email and plan): per-model quotaInfo { remainingFraction, resetTime },
 *   grouped here into Gemini and the partner models, each judged by its most used model.
 * A remaining fraction missing next to a reset time means 0 left (protobuf JSON leaves zeros out).
 */

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec | null => (v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : null);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const ms = (v: unknown): number | null => {
  const s = str(v);
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
};
const pctUsed = (remaining: number | null) => (remaining == null ? null : Math.round(Math.min(100, Math.max(0, (1 - remaining) * 100)) * 10) / 10);

/** remainingFraction as a number, also in its oneof shape { case: "remainingFraction", value }. */
function remainingOf(x: Rec | null): number | null {
  if (!x) return null;
  const direct = num(x.remainingFraction);
  if (direct != null) return direct;
  const r = rec(x.remaining);
  if (r) return num(r.remainingFraction) ?? (r.case === 'remainingFraction' ? num(r.value) : null);
  return null;
}

/** "gemini-5h" → "5-hour", "3p-weekly" → "weekly"; the window kind from a bucket id or name. */
function windowKind(s: string): '5-hour' | 'weekly' | 'daily' | null {
  const k = s.toLowerCase();
  if (/(^|[^0-9])5\s*-?\s*h(our)?/.test(k)) return '5-hour';
  if (/week|7\s*-?\s*d/.test(k)) return 'weekly';
  if (/daily|day|24\s*-?\s*h/.test(k)) return 'daily';
  return null;
}
/** "Claude and GPT models" → "Claude and GPT". */
const family = (name: string) => name.replace(/\s+models?$/i, '').trim();

/** RetrieveUserQuotaSummary → one window per bucket, labelled "<family> · <window>". */
export function parseQuotaSummary(raw: unknown): WindowUsage[] {
  const o = rec(raw) ?? {};
  const groups = (Array.isArray(o.groups) ? o.groups : Array.isArray(rec(o.response)?.groups) ? (rec(o.response)!.groups as unknown[]) : []).map(rec).filter((g): g is Rec => !!g);
  const out: WindowUsage[] = [];
  for (const g of groups) {
    const fam = family(str(g.displayName) ?? str(g.name) ?? 'Models');
    for (const b of (Array.isArray(g.buckets) ? g.buckets : []).map(rec)) {
      if (!b) continue;
      const id = str(b.bucketId) ?? str(b.displayName) ?? '';
      const resetsAt = ms(b.resetTime);
      const remaining = remainingOf(b) ?? (resetsAt != null ? 0 : null);
      const kind = windowKind(id);
      out.push({ label: `${fam} · ${kind ?? (id || 'quota')}`, usedPercent: pctUsed(remaining), resetsAt });
    }
  }
  return out;
}

const GEMINI = /gemini/i;
/** GetUserStatus → email, plan, credits, and one window per model family (the most used model in it decides). */
export function parseUserStatus(raw: unknown): { email: string | null; plan: string | null; windows: WindowUsage[]; credits: { available: number | null; monthly: number | null } } {
  const u = rec(rec(raw)?.userStatus) ?? rec(raw) ?? {};
  const plan = rec(u.planStatus);
  const info = rec(plan?.planInfo);
  const configs = (Array.isArray(rec(u.cascadeModelConfigData)?.clientModelConfigs) ? (rec(u.cascadeModelConfigData)!.clientModelConfigs as unknown[]) : []).map(rec).filter((c): c is Rec => !!c);
  const fams = new Map<string, WindowUsage>();
  for (const c of configs) {
    const q = rec(c.quotaInfo);
    if (!q) continue;
    const label = str(c.label) ?? str(rec(c.modelOrAlias)?.model) ?? '';
    const fam = GEMINI.test(label) ? 'Gemini' : 'Claude and GPT';
    const resetsAt = ms(q.resetTime);
    const used = pctUsed(remainingOf(q) ?? (resetsAt != null ? 0 : null));
    const prev = fams.get(fam);
    if (!prev || (used ?? -1) > (prev.usedPercent ?? -1)) fams.set(fam, { label: fam, usedPercent: used, resetsAt });
  }
  return {
    email: str(u.email),
    plan: str(info?.planName) ?? str(info?.teamsTier)?.replace(/^TEAMS_TIER_/, '').toLowerCase().replace(/^./, (c) => c.toUpperCase()) ?? null,
    windows: [...fams.values()],
    credits: { available: num(plan?.availablePromptCredits), monthly: num(info?.monthlyPromptCredits) },
  };
}

// ───────────────────────── finding the running app ─────────────────────────

export interface LanguageServer {
  pid: number;
  csrf: string;
  /** Ports the process listens on; the API is on one of them. */
  ports: number[];
}

/** Pulls `--csrf_token` and `--extension_server_port` out of a language server command line, when it is Antigravity's. */
export function parseCommandLine(cmd: string): { csrf: string; extensionPort: number | null } | null {
  if (!/language_server/i.test(cmd) || !/antigravity/i.test(cmd)) return null;
  const csrf = /--csrf_token[=\s]+["']?([\w-]+)/.exec(cmd)?.[1];
  if (!csrf) return null;
  const port = /--extension_server_port[=\s]+(\d+)/.exec(cmd)?.[1];
  return { csrf, extensionPort: port ? Number(port) : null };
}

/** `netstat -ano` (Windows), `lsof` (macOS, Linux) or `ss -ltnp` (Linux) output → the ports `pid` listens on. */
export function parseListeningPorts(out: string, pid: number): number[] {
  const ports = new Set<number>();
  for (const line of out.split(/\r?\n/)) {
    // netstat: "  TCP    127.0.0.1:53412    0.0.0.0:0    LISTENING    1234"
    let m = /^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i.exec(line);
    if (m && Number(m[2]) === pid) ports.add(Number(m[1]));
    // lsof: "language_ 1234 me 12u IPv4 0x... 0t0 TCP 127.0.0.1:53412 (LISTEN)"
    m = /^\S+\s+(\d+)\s.*TCP\s+\S*:(\d+)\s+\(LISTEN\)/.exec(line);
    if (m && Number(m[1]) === pid) ports.add(Number(m[2]));
    // ss: "LISTEN 0 4096 127.0.0.1:53412 0.0.0.0:* users:(("language_server",pid=1234,fd=12))"
    m = /LISTEN\s+\d+\s+\d+\s+\S*:(\d+)\s+.*pid=(\d+)/.exec(line);
    if (m && Number(m[2]) === pid) ports.add(Number(m[1]));
  }
  return [...ports].sort((a, b) => a - b);
}

function run(cmd: string, args: string[], timeout = 8000): Promise<string> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 * 1024 * 1024 }, (_e, stdout) => resolve(String(stdout ?? '')));
  });
}

/** Every running Antigravity language server, with its token and ports. Empty when the app is closed. */
export async function findLanguageServers(platform = process.platform): Promise<LanguageServer[]> {
  const procs: { pid: number; cmd: string }[] = [];
  if (platform === 'win32') {
    const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Get-CimInstance Win32_Process -Filter \"Name like 'language_server%'\" | ForEach-Object { \"$($_.ProcessId)`t$($_.CommandLine)\" }"]);
    for (const line of out.split(/\r?\n/)) {
      const m = /^(\d+)\t(.*)$/.exec(line.trim());
      if (m) procs.push({ pid: Number(m[1]), cmd: m[2]! });
    }
  } else {
    const out = await run('ps', ['-ax', '-o', 'pid=,command=']);
    for (const line of out.split('\n')) {
      const m = /^\s*(\d+)\s+(.*)$/.exec(line);
      if (m && /language_server/i.test(m[2]!)) procs.push({ pid: Number(m[1]), cmd: m[2]! });
    }
  }
  const found: LanguageServer[] = [];
  for (const p of procs) {
    const c = parseCommandLine(p.cmd);
    if (!c) continue;
    const listing = platform === 'win32' ? await run('netstat', ['-ano', '-p', 'tcp']) : (await run('lsof', ['-nP', '-iTCP', '-sTCP:LISTEN', '-a', '-p', String(p.pid)])) || (await run('ss', ['-ltnp']));
    const ports = parseListeningPorts(listing, p.pid);
    if (c.extensionPort && !ports.includes(c.extensionPort)) ports.push(c.extensionPort);
    found.push({ pid: p.pid, csrf: c.csrf, ports });
  }
  return found;
}

const SERVICE = '/exa.language_server_pb.LanguageServerService/';
const BODY = JSON.stringify({ metadata: { ideName: 'antigravity', extensionName: 'antigravity', locale: 'en' } });

/**
 * One Connect-protocol call to the local language server. Loopback only: its certificate is self-signed, so it is not
 * checked, which is safe for 127.0.0.1 and never used for anything else.
 */
export function callLocal(port: number, method: string, csrf: string, secure: boolean, timeout = 4000): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const opts = { host: '127.0.0.1', port, path: SERVICE + method, method: 'POST', timeout, headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1', 'X-Codeium-Csrf-Token': csrf, 'Content-Length': Buffer.byteLength(BODY) } };
    const req = secure ? https.request({ ...opts, rejectUnauthorized: false }) : http.request(opts);
    req.on('response', (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        if ((res.statusCode ?? 0) >= 400) return reject(new Error(`HTTP ${res.statusCode}`));
        try {
          resolve(JSON.parse(data));
        } catch {
          reject(new Error('not JSON'));
        }
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(BODY);
  });
}

export interface AntigravityUsage {
  email: string | null;
  plan: string | null;
  windows: WindowUsage[];
}

/** Reads the quota from the running app, or null when it is not open. Remembers the port that answered. */
export async function readAntigravity(find: () => Promise<LanguageServer[]> = () => findLanguageServers(), call: typeof callLocal = callLocal): Promise<AntigravityUsage | null> {
  const servers = await find();
  if (!servers.length) return null;
  let lastErr: unknown = null;
  for (const s of servers) {
    for (const port of s.ports) {
      for (const secure of [true, false]) {
        let status: ReturnType<typeof parseUserStatus> | null = null;
        try {
          status = parseUserStatus(await call(port, 'GetUserStatus', s.csrf, secure));
        } catch (e) {
          lastErr = e;
          continue;
        }
        let windows: WindowUsage[] = [];
        try {
          windows = parseQuotaSummary(await call(port, 'RetrieveUserQuotaSummary', s.csrf, secure));
        } catch {
          /* older builds: the per-model numbers from GetUserStatus */
        }
        return { email: status.email, plan: status.plan, windows: windows.length ? windows : status.windows };
      }
    }
  }
  throw new Error(`Antigravity is open but its quota could not be read (${(lastErr as Error)?.message ?? 'no port answered'})`);
}
