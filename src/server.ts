import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { askFor, type Ask } from './needs.ts';
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join, normalize, sep } from 'node:path';
import { askAssistant, type ChatTurn } from './assistant.ts';
import { ask, codeHitsFor, codeTools, type AskEvent, type AskTurn } from './ask.ts';
import { createGoal, intakeTask, type IntakeAnswer } from './brain.ts';
import { routeText } from './route.ts';
import { draftCommitMessage, draftCommitMessages } from './commitmsg.ts';
import { PROJECT_ROOT } from './config.ts';
import { isNonce, newNonce, proofFor, proofOk, startDiscovery, type Discovery, type Found } from './lan.ts';
import { gitJobBusy, gitJobView, moveOrigin, projectDetail, projectOp, projectStatus, startGitJob, type GitOp } from './projectstatus.ts';
import type { MachineStats } from './machine.ts';
import type { Runner } from './runner.ts';
import { STATS_CAP, summarizeStats } from './store.ts';
import { estimateSpend } from './usage.ts';
import { REFRESH_GAP_MS, deployFromTasks, projectView } from './projects.ts';
import { buildStats } from './stats.ts';
import { buildHistory } from './providerhistory.ts';
import { installBusy, installView, startInstall } from './installer.ts';
import { applyRoots, markDone, onboardingStatus, Scans, validateRoots } from './onboarding.ts';
import { branchesView } from './branches.ts';
import { buildSpendReport, parseLimits, readLimits, writeLimits } from './spend.ts';
import { readHistory, trends } from './history.ts';
import { stageAverages } from './progress.ts';
import { startPublisher } from './publish.ts';
import type { Goal, ProjectSwitch, Repo, Task } from './types.ts';
import { PROJECT_SWITCHES, now, oneLine } from './util.ts';

const UI = join(PROJECT_ROOT, 'ui');
const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png' };
const DAY = 86_400_000;

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

interface PeerInfo {
  name: string;
  url: string;
  online: boolean;
  seenAt?: number;
  error?: string;
  data?: Summary;
}
/**
 * One agent at work under a computer's orchestrator (its runner): a coding engine on a task, in that task's own
 * worktree and branch. Every field after `phase` is optional so summaries from older peers still read.
 */
interface AgentSummary {
  id: string;
  title: string;
  repo: string;
  phase?: string;
  /** Engine running the attempt, e.g. "claude". */
  engine?: string;
  /** The worktree branch the agent commits to, e.g. "autobots/t-12". */
  branch: string;
  /** The project's default branch the work starts from and lands on. */
  base?: string;
  attempt?: number;
  startedAt?: number;
  /** Label of the stage running now ("Run engine", "Repo checks", ...). */
  step?: string;
  /** Stages finished and total, for a progress bar. */
  done?: number;
  steps?: number;
  source?: string;
}
/** What an orchestrator reports up: work that ended recently, and work that is stuck on you. */
interface ReportItem {
  id: string;
  title: string;
  repo: string;
  status: string;
  at: number;
  note?: string;
  /** For a blocked task: what you need to do about it, and why. */
  ask?: Ask;
  branch?: string;
  how?: string;
  prUrl?: string;
}
interface Summary {
  name: string;
  tickAt: number;
  startedAt: number;
  paused: boolean;
  running: AgentSummary[];
  queued: number;
  blocked: number;
  delivered24h: number;
  repos: number;
  /** CPU, memory, disk, GPUs and runners. Absent from peers on an older version. */
  machine?: MachineStats | null;
  /** Scout agents (the idea council), only while a pass is running. */
  scouts?: { repo: string; stage: string; since: number; agents: { name: string; state: string; doing: string; since: number; provider?: string }[] };
  /** Blocked tasks, newest first (at most 5). */
  needsYou?: ReportItem[];
  /** Tasks that finished in the last 24 hours, newest first (at most 6). */
  reports?: ReportItem[];
}

export function startServer(r: Runner): Promise<{ server: Server; port: number; close: () => Promise<void> }> {
  const { cfg, store } = r;
  if (cfg.host !== '127.0.0.1' && cfg.host !== 'localhost' && !cfg.token) return Promise.reject(new Error(`refusing to listen on ${cfg.host} without a token (set AUTOBOTS_TOKEN)`));
  const scans = new Scans();
  const peerCfg = cfg.peers.map((p) => ({ ...p }));
  const peers = new Map<string, PeerInfo>(peerCfg.map((p) => [p.name, { name: p.name, url: p.url.replace(/\/$/, ''), online: false }]));
  const clients = new Set<ServerResponse>();
  const fails = new Map<string, { n: number; at: number }>();

  const agentOf = (t: Task): AgentSummary => {
    const a = t.attempts.at(-1);
    const steps = a?.steps ?? [];
    const cur = steps.find((x) => x.state === 'running' && !x.sub) ?? steps.find((x) => x.state === 'running');
    const repo = r.repos.find((x) => x.name === t.repo);
    return {
      id: t.id,
      title: t.title,
      repo: t.repo,
      ...(t.phase ? { phase: t.phase } : {}),
      branch: a?.branch || `autobots/${t.id}`,
      ...(a ? { engine: a.engine, attempt: a.n, startedAt: a.startedAt } : {}),
      ...(repo ? { base: repo.defaultBranch } : {}),
      ...(cur ? { step: cur.label } : {}),
      ...(steps.length ? { done: steps.filter((x) => !x.sub && ['done', 'skipped'].includes(x.state)).length, steps: steps.filter((x) => !x.sub).length } : {}),
      source: t.source,
    };
  };
  const reportOf = (t: Task): ReportItem => {
    const a = [...t.attempts].reverse().find((x) => x.outcome === 'delivered') ?? t.attempts.at(-1);
    const note = t.note || a?.reason;
    const ask = askFor(t);
    return {
      id: t.id,
      title: t.title,
      repo: t.repo,
      status: t.merged ? 'merged' : t.status,
      at: t.updated,
      ...(note ? { note: oneLine(note, 140) } : {}),
      ...(ask ? { ask: { to: oneLine(ask.to, 120), why: oneLine(ask.why, 280) } } : {}),
      ...(a?.branch ? { branch: a.branch } : {}),
      ...(a?.delivered ? { how: a.delivered } : {}),
      ...(a?.prUrl ? { prUrl: a.prUrl } : {}),
    };
  };
  const scoutsOf = (): Pick<Summary, 'scouts'> => {
    const sc = r.council.live();
    if (!sc.repo) return {};
    return { scouts: { repo: sc.repo, stage: sc.stage, since: sc.since, agents: sc.agents.map((x) => ({ name: x.name, state: x.state, doing: oneLine(x.doing, 120), since: x.since, ...(x.provider ? { provider: x.provider } : {}) })) } };
  };
  const delivered = (since: number) => store.state.tasks.filter((t) => t.status === 'delivered' && t.updated > since).length;
  const summary = (): Summary => ({
    name: cfg.name,
    tickAt: r.lastTickAt,
    startedAt: r.startedAt,
    paused: store.state.paused,
    running: store.state.tasks.filter((t) => t.status === 'running').map(agentOf),
    queued: store.state.tasks.filter((t) => t.status === 'queued').length,
    blocked: store.state.tasks.filter((t) => t.status === 'blocked').length,
    delivered24h: delivered(now() - DAY),
    repos: r.repos.length,
    machine: r.machine.get(),
    ...scoutsOf(),
    needsYou: store.state.tasks.filter((t) => t.status === 'blocked').sort((a, b) => b.updated - a.updated).slice(0, 5).map(reportOf),
    reports: store.state.tasks.filter((t) => (t.status === 'delivered' || t.status === 'cancelled') && t.updated > now() - DAY).sort((a, b) => b.updated - a.updated).slice(0, 6).map(reportOf),
  });

  const rollup = (g: Goal) => {
    const tasks = g.items.map((i) => (i.taskId ? store.state.tasks.find((t) => t.id === i.taskId) : undefined));
    const planned = g.items.filter((i) => i.state === 'task').length;
    const done = tasks.filter((t) => t?.status === 'delivered').length;
    const open = tasks.some((t) => t && ['inbox', 'queued', 'running'].includes(t.status));
    const stuck = tasks.some((t) => t?.status === 'blocked');
    const status = g.status === 'failed' ? 'failed' : g.items.some((i) => i.state === 'planning') ? 'planning' : open ? 'active' : stuck ? 'attention' : 'done';
    return { ...g, status, planned, done };
  };

  /** Switches the config file decides for a project, with why: the Projects tab shows them greyed out. */
  const lockedSwitches = (x: Repo): Partial<Record<ProjectSwitch, string>> => ({
    ...(cfg.repos[x.name]?.scout === false ? { ideas: 'Turned off in the config file (scout: false)' } : {}),
    ...(!x.github ? { ci: 'Needs a GitHub origin to read CI' } : !x.ci ? { ci: 'CI checks are off in the config file' } : {}),
  });

  const view = () => {
    const t0 = now();
    const days: number[] = Array(14).fill(0);
    for (const t of store.state.tasks) if (t.status === 'delivered') {
      const d = Math.floor((t0 - t.updated) / DAY);
      if (d >= 0 && d < 14) days[13 - d]!++;
    }
    const trim = (t: Task) => ({ ...t, ...(t.status === 'blocked' ? { ask: askFor(t) } : {}), prompt: t.prompt.slice(0, 2500), attempts: t.attempts.map((a) => ({ ...a, detail: a.detail?.slice(0, 900) })) });
    return {
      now: t0,
      /** Where autobots runs from, so the connection help can show the exact command that starts it again. */
      launch: { dir: PROJECT_ROOT, os: process.platform },
      computer: { ...summary(), waiting: r.queueStatus(), scouting: store.state.scouting, concurrency: cfg.concurrency, ci: r.ciGh, scanAt: r.lastScanAt, home: undefined },
      stats: { delivered24h: delivered(t0 - DAY), delivered7d: delivered(t0 - 7 * DAY), days, attempts24h: store.state.tasks.reduce((n, t) => n + t.attempts.filter((a) => (a.endedAt ?? 0) > t0 - DAY).length, 0) },
      tasks: store.state.tasks.map(trim),
      /** Average duration of each stage, from finished attempts on this computer (drives the ETAs). */
      timing: stageAverages(store.state.tasks.flatMap((t) => t.attempts)),
      goals: store.state.goals.slice(0, 30).map(rollup),
      // The newest 40 ideas, plus every idea you vetoed (however old), so each one can be restored.
      ideas: [...store.state.ideas.filter((i) => !i.vetoed).slice(0, 40), ...store.state.ideas.filter((i) => i.vetoed)],
      scouts: r.council.live(),
      /** true once you set a project order by hand; `repos` is listed in that order (A to Z otherwise). */
      manualOrder: !!store.state.repoOrder?.length,
      repos: r.repos.map((x) => ({ ranked: !!store.state.repoOrder?.includes(x.name), name: x.name, defaultBranch: x.defaultBranch, deliver: r.deliverFor(x), github: x.github, hasOrigin: x.hasOrigin, remote: x.remote, preview: !!cfg.repos[x.name]?.preview, deploy: !!x.deploy, open: store.state.tasks.filter((t) => t.repo === x.name && ['inbox', 'queued', 'running'].includes(t.status)).length, switches: r.projectSwitches(x.name), locked: lockedSwitches(x), view: projectView({ repo: x, facts: r.facts.get(x.name), local: deployFromTasks(store.state.tasks, x.name), ghProblem: x.github ? r.facts.ghProblem() : undefined }) })),
      /** When the Projects table's GitHub facts were last read, and whether a pass is running now. */
      facts: { at: r.facts.lastPassAt || null, busy: r.facts.busy },
      engines: r.engineStatus(),
      /** First-run setup: what is ready and what is missing (the Setup tab and the "finish setup" banner). */
      onboarding: onboardingStatus(r),
      /** "Install now" jobs of this session, by engine name. */
      installs: installView(),
      /** The Statistics tab: quality over 7-day windows, tokens per day, engines ranked. */
      charts: buildStats(store.state.tasks, store.state.providerStats, t0),
      /** The Providers tab overview: per-provider reliability, speed and volume by day, last 30 days. */
      providerHistory: buildHistory(store.state.providerDaily, t0, 30, store.state.providerStats),
      /** Subscription accounts behind the engines (Claude, Codex, Cursor, manual entries) and the monthly spend caps. */
      accounts: r.accounts?.list() ?? [],
      /** Usage trends from data/history.json. Every one is an estimate. */
      trends: trends(readHistory(cfg.home)),
      spend: buildSpendReport(r.accounts?.list() ?? [], readLimits(cfg.home), t0),
      providers: r.registry.list().map((p) => ({ ...p, stats: summarizeStats(store.state.providerStats?.[p.id], t0), spendEstimate: estimateSpend(p, store.state.providerStats?.[p.id], t0) })),
      pluginErrors: r.registry.loadErrors,
      activity: r.log.ring.slice(-120),
      computers: [{ name: cfg.name, self: true, online: true, seenAt: t0, data: summary() }, ...[...peers.values()].map((p) => ({ name: p.name, self: false, url: p.url, online: p.online, seenAt: p.seenAt, error: p.error, data: p.data }))],
      /** Computers heard on the network that could not be added by themselves (still announcing in the last minute). */
      nearby: [...nearby.entries()].filter(([, n]) => t0 - n.at < 60_000 && !peers.has(n.name)).map(([url, n]) => ({ url, ...n })),
      /** Whether this computer announces itself and looks for others; false says why in `why`. */
      finding: discovering ? { on: true } : { on: false, why: !cfg.discovery ? 'off in the config file' : !cfg.token ? 'needs a token' : 'only this computer can reach it (host is loopback)' },
    };
  };

  // ── push to browsers: coalesced, so a busy runner costs at most 4 frames/s ──
  let pending = false;
  const push = () => {
    if (pending || !clients.size) return;
    pending = true;
    setTimeout(() => {
      pending = false;
      const frame = `event: state\ndata: ${JSON.stringify(view())}\n\n`;
      for (const c of clients) c.write(frame);
    }, 250);
  };
  // ── the read-only copy at alderoberge.com/autobots (off unless publish.url and publish.token are set) ──
  const publisher = startPublisher(cfg.publish, view, (msg) => r.log.add(msg.includes('could not') ? 'warn' : 'info', msg));
  if (publisher) r.log.add('info', `publishing a read-only copy to ${cfg.publish.url}`);
  const changed = () => {
    push();
    publisher?.poke();
  };
  store.on('change', changed);
  r.facts.on('change', changed);
  r.log.on('activity', changed);
  const beat = setInterval(() => {
    push();
    for (const c of clients) c.write(': keepalive\n\n');
  }, 5000);

  // ── other computers: poll their /api/summary with the shared token ──
  const fetchSummary = async (url: string, token?: string) => {
    const t = token || cfg.token;
    const res = await fetch(url + '/api/summary', { headers: t ? { authorization: `Bearer ${t}` } : {}, signal: AbortSignal.timeout(4000) });
    if (res.status === 401) throw new Error('that computer uses a different token');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as Summary;
  };
  const savePeers = () => {
    const f = join(cfg.home, 'config.json');
    let file: Record<string, unknown> = {};
    try {
      if (existsSync(f)) file = JSON.parse(readFileSync(f, 'utf8'));
    } catch {
      throw new HttpError(500, 'config_unreadable', 'config.json is not valid JSON, so the list of computers could not be saved');
    }
    file.peers = peerCfg;
    file.ignoredPeers = [...ignored];
    writeFileSync(f, JSON.stringify(file, null, 2) + '\n');
  };

  // ── finding computers by themselves (see lan.ts): added once they prove they know the same token ──
  const LOOPBACK = ['127.0.0.1', 'localhost', '[::1]', '::1'];
  let discovery: Discovery | undefined;
  let discovering = false;
  const ignored = new Set(cfg.ignoredPeers);
  const nearby = new Map<string, { name: string; ip: string; port: number; why: 'token' | 'unreachable'; at: number }>();
  const lastTry = new Map<string, number>();
  const joining = new Set<string>();
  const joiningIds = new Set<string>();
  const joinedIds = new Map<string, string>();
  /** Asks a computer to prove it knows our token. Resolves false for a different token; rejects when it cannot be reached. */
  const sameToken = async (url: string): Promise<boolean> => {
    const nonce = newNonce();
    const res = await fetch(`${url}/api/hello?nonce=${nonce}`, { signal: AbortSignal.timeout(3000) });
    if (!res.ok) return false; // an older autobots has no /api/hello: it can still be added by typing its address
    const j = (await res.json().catch(() => ({}))) as { proof?: unknown };
    return proofOk(cfg.token, nonce, j.proof);
  };
  const onFound = async ({ beacon, ip }: Found) => {
    const url = `http://${ip.includes(':') ? `[${ip}]` : ip}:${beacon.port}`;
    const known = [...peers.values()].find((p) => p.url === url);
    if (known) {
      nearby.delete(url);
      return;
    }
    // One computer announces from every network adapter it has: act on the first address that works, once.
    if (ignored.has(beacon.name) || joining.has(url) || joiningIds.has(beacon.id) || peers.get(joinedIds.get(beacon.id) ?? '')?.online || now() - (lastTry.get(url) ?? 0) < 30_000) return;
    // Same name as a computer we already list, listed offline: it moved to a new address, so follow it.
    const moved = peers.get(joinedIds.get(beacon.id) ?? '') ?? [...peers.values()].find((p) => p.name === beacon.name && !p.online);
    if (!moved && [...peers.values()].some((p) => p.name === beacon.name && p.online)) return;
    joining.add(url);
    joiningIds.add(beacon.id);
    lastTry.set(url, now());
    try {
      if (!(await sameToken(url))) {
        nearby.set(url, { name: beacon.name, ip, port: beacon.port, why: 'token', at: now() });
        push();
        return;
      }
      const data = await fetchSummary(url);
      nearby.delete(url);
      if (moved) {
        joinedIds.set(beacon.id, moved.name);
        moved.url = url;
        const c = peerCfg.find((x) => x.name === moved.name);
        if (c) c.url = url;
        savePeers();
        r.log.add('info', `${moved.name} is now at ${url}`);
        void pollPeers();
        return;
      }
      let name = data.name || beacon.name || ip;
      for (let i = 2; peers.has(name); i++) name = `${data.name || 'computer'} ${i}`;
      joinedIds.set(beacon.id, name);
      peerCfg.push({ name, url, auto: true });
      peers.set(name, { name, url, online: true, seenAt: now(), data });
      savePeers();
      r.log.add('info', `found ${name} on the network and added it`);
      push();
    } catch {
      nearby.set(url, { name: beacon.name, ip, port: beacon.port, why: 'unreachable', at: now() });
      push();
    } finally {
      joining.delete(url);
      joiningIds.delete(beacon.id);
    }
  };
  /** "192.168.1.20", "desktop:4790" or a full URL → a base URL (port defaults to 4790). */
  const peerUrl = (raw: string) => {
    let a = raw.trim();
    if (!a) throw new HttpError(400, 'bad_peer', "type the other computer's address, e.g. 192.168.1.20");
    if (!/^https?:\/\//i.test(a)) a = 'http://' + a;
    let u: URL;
    try {
      u = new URL(a);
    } catch {
      throw new HttpError(400, 'bad_peer', `"${raw}" doesn't look like an address`);
    }
    if (!u.port && u.protocol === 'http:' && !/^http:\/\/[^/]+:\d+/i.test(a)) u.port = '4790';
    return u.origin;
  };
  const pollPeers = async () => {
    await Promise.all(
      peerCfg.map(async (p) => {
        const info = peers.get(p.name);
        if (!info) return;
        try {
          info.data = await fetchSummary(info.url, p.token);
          info.online = true;
          info.seenAt = now();
          delete info.error;
        } catch (e) {
          info.online = false;
          info.error = oneLine(String((e as Error).cause ?? (e as Error).message), 80);
        }
      }),
    );
    push();
  };
  const peerTimer = setInterval(() => void pollPeers(), 5000);
  if (peerCfg.length) void pollPeers();

  // ── auth: one shared token, stored once in a long-lived cookie. No sign-in flow, no expiry. ──
  const tokenOk = (given: string) => {
    const a = Buffer.from(given);
    const b = Buffer.from(cfg.token);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  const authed = (req: IncomingMessage) => {
    if (!cfg.token) return true;
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const cookie = /(?:^|; )ab_token=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
    return [bearer, cookie && decodeURIComponent(cookie)].some((v) => v && tokenOk(v));
  };

  const json = (res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra });
    res.end(JSON.stringify(body));
  };
  const readBody = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    let s = '';
    for await (const c of req) {
      s += c;
      if (s.length > 200_000) throw new HttpError(413, 'too_large', 'request body too large');
    }
    try {
      const v: unknown = s ? JSON.parse(s) : {};
      if (v === null || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
      return v as Record<string, unknown>;
    } catch {
      throw new HttpError(400, 'bad_json', 'request body must be valid JSON holding an object, e.g. {"repo": "name", "prompt": "..."}');
    }
  };
  const need = (id: string): Task => {
    const t = store.find(id);
    if (!t) throw new HttpError(404, 'no_such_task', `no task matches "${id}"`);
    return t;
  };
  const file = (res: ServerResponse, path: string, cache = 'no-cache') => {
    const ext = path.slice(path.lastIndexOf('.'));
    res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream', 'cache-control': cache });
    createReadStream(path).pipe(res);
  };

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    // DNS-rebinding guard: a loopback-only server answers only to loopback names.
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (['127.0.0.1', 'localhost', '[::1]'].includes(cfg.host) || cfg.host === '127.0.0.1') {
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) throw new HttpError(403, 'bad_host', 'unexpected Host header');
    }
    if (path === '/api/login' && req.method === 'POST') {
      const ip = req.socket.remoteAddress ?? '?';
      const f = fails.get(ip);
      if (f && f.n >= 5 && now() - f.at < 600_000) throw new HttpError(429, 'too_many', 'too many wrong tokens; wait 10 minutes');
      const b = await readBody(req);
      if (!cfg.token || !tokenOk(String(b.token ?? ''))) {
        fails.set(ip, { n: (f && now() - f.at < 600_000 ? f.n : 0) + 1, at: now() });
        throw new HttpError(401, 'bad_token', 'that token is not right');
      }
      fails.delete(ip);
      return json(res, 200, { ok: true }, { 'set-cookie': `ab_token=${encodeURIComponent(cfg.token)}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict` });
    }
    // Open on purpose: it proves this computer knows the token (HMAC of a nonce) without revealing it, so a computer found on the network can be vetted before it is sent the token.
    if (path === '/api/hello' && req.method === 'GET') {
      const nonce = url.searchParams.get('nonce') ?? '';
      if (!cfg.token || !isNonce(nonce)) throw new HttpError(404, 'not_found', 'no route for GET /api/hello');
      return json(res, 200, { proof: proofFor(cfg.token, nonce), name: cfg.name });
    }
    const isStatic = !path.startsWith('/api/') && !path.startsWith('/evidence/');
    if (!isStatic && !authed(req)) throw new HttpError(401, 'auth_required', 'token required');
    if (req.method === 'POST' && req.headers['x-autobots'] !== '1') throw new HttpError(403, 'csrf', 'missing x-autobots header');

    if (req.method === 'GET') {
      if (path === '/api/state') return json(res, 200, view());
      if (path === '/api/summary') return json(res, 200, summary());
      if (path === '/api/repos/detail') {
        const name = url.searchParams.get('name') ?? '';
        const repo = r.repos.find((x) => x.name === name);
        if (!repo) throw new HttpError(404, 'no_project', `no project named "${name}"`);
        return json(res, 200, await projectDetail(repo));
      }
      if (path === '/api/branches') {
        const name = url.searchParams.get('repo') ?? '';
        const repo = r.repos.find((x) => x.name === name);
        if (!repo) throw new HttpError(404, 'no_project', `no project named "${name}"`);
        const limit = Math.min(1000, Math.max(20, Number(url.searchParams.get('limit')) || 200));
        const v = await branchesView(repo, store.state.tasks, r.log.ring, limit);
        return json(res, 200, url.searchParams.get('since') === v.sig ? { sig: v.sig, same: true } : v);
      }
      if (path === '/api/repos/git/job') return json(res, 200, { job: gitJobView(), now: now() });
      if (path === '/api/onboarding') return json(res, 200, onboardingStatus(r));
      if (path === '/api/onboarding/scan') {
        const id = url.searchParams.get('id');
        return json(res, 200, { scan: scans.view(id ? Number(id) : undefined) });
      }
      if (path === '/api/repos/status') {
        const list = await Promise.all(r.repos.map((x) => projectStatus(x)));
        return json(res, 200, { at: now(), repos: list });
      }
      const pm = /^\/api\/providers\/([\w-]+)\/models$/.exec(path);
      if (pm) {
        try {
          return json(res, 200, await r.registry.models(pm[1]!));
        } catch (e) {
          throw new HttpError(502, 'models_unavailable', `could not list models: ${(e as Error).message}`);
        }
      }
      const ps = /^\/api\/providers\/([\w-]+)\/stats$/.exec(path);
      if (ps) {
        const log = store.state.providerStats?.[ps[1]!] ?? [];
        return json(res, 200, { id: ps[1], cap: STATS_CAP, log, summary: summarizeStats(log, now()) });
      }
      if (path === '/api/events') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        res.write(`retry: 2000\nevent: state\ndata: ${JSON.stringify(view())}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      const m = /^\/api\/tasks\/([^/]+)\/log$/.exec(path);
      if (m) {
        const t = need(m[1]!);
        const n = t.attempts.at(-1)?.n ?? 1;
        const f = join(cfg.home, 'runs', `${t.id}-${n}.log`);
        const text = existsSync(f) ? readFileSync(f, 'utf8') : '';
        return json(res, 200, { attempt: n, text: text.slice(-30_000) });
      }
      const ev = /^\/evidence\/([\w.-]+\.png)$/.exec(path);
      if (ev) {
        const f = normalize(join(cfg.home, 'evidence', ev[1]!));
        if (!f.startsWith(join(cfg.home, 'evidence') + sep) || !existsSync(f)) throw new HttpError(404, 'not_found', 'no such screenshot');
        return file(res, f, 'public, max-age=86400');
      }
      if (path.startsWith('/api/')) throw new HttpError(404, 'not_found', `no route for GET ${path}`);
      const rel = path === '/' ? 'index.html' : path.slice(1);
      const f = normalize(join(UI, rel));
      if (!f.startsWith(UI + sep) || !existsSync(f) || !statSync(f).isFile()) throw new HttpError(404, 'not_found', `no route for GET ${path}`);
      return file(res, f);
    }

    if (req.method === 'POST') {
      const b = await readBody(req);
      if (path === '/api/tasks') {
        const prio = Number(b.priority ?? 2);
        const t = r.add({ repo: String(b.repo ?? ''), prompt: String(b.prompt ?? ''), priority: ([1, 2, 3].includes(prio) ? prio : 2) as 1 | 2 | 3, ...(b.engine ? { engine: String(b.engine) } : {}) });
        void r.tick();
        return json(res, 201, { id: t?.id });
      }
      // Which project is this sentence about? Answers from the words alone, so the command box needs no project picked first.
      if (path === '/api/route') return json(res, 200, routeText(String(b.text ?? ''), r.repos.map((x) => x.name)));
      if (path === '/api/intake') {
        const repo = String(b.repo ?? '');
        if (!r.repos.some((x) => x.name === repo)) throw new HttpError(404, 'not_found', `no project named "${repo}"`);
        const answers = (Array.isArray(b.answers) ? b.answers : []).filter((x): x is IntakeAnswer => !!x && typeof x.q === 'string' && typeof x.a === 'string');
        let out;
        try {
          out = await intakeTask(r, { repo, text: String(b.text ?? ''), answers, skip: b.skip === true }, AbortSignal.timeout(60_000));
        } catch (e) {
          throw new HttpError(400, 'bad_request', oneLine(String((e as Error).message), 200));
        }
        if ('id' in out) void r.tick();
        return json(res, 'id' in out ? 201 : 200, out);
      }
      if (path === '/api/goals') {
        const g = createGoal(r, String(b.text ?? ''));
        return json(res, 201, { id: g.id });
      }
      let m = /^\/api\/tasks\/([^/]+)\/(approve|cancel|retry)$/.exec(path);
      if (m) {
        const t = need(m[1]!);
        if (m[2] === 'approve') r.approve(t);
        else if (m[2] === 'cancel') r.cancel(t);
        else {
          if (!r.retryable(t)) throw new HttpError(409, 'not_retryable', r.ideaOf(t)?.vetoed ? 'you vetoed the idea this task came from; restore the idea on the Ideas tab first' : r.repos.some((x) => x.name === t.repo) ? `this task is ${t.status}; only blocked or cancelled tasks can be retried` : `${t.repo} is no longer on disk or is ignored, so its tasks cannot be retried`);
          r.retry(t);
        }
        return json(res, 200, { ok: true });
      }
      m = /^\/api\/tasks\/([^/]+)\/(merge|deploy)$/.exec(path);
      if (m) {
        const t = need(m[1]!);
        if (m[2] === 'deploy') {
          try {
            r.redeploy(t);
          } catch (e) {
            throw new HttpError(409, 'not_deployable', String((e as Error).message));
          }
          push();
          return json(res, 202, { ok: true });
        }
        if (!r.mergeable(t)) throw new HttpError(409, 'not_mergeable', t.merged ? 'this task is already merged' : `this task is ${t.status} with nothing waiting on a branch or pull request`);
        // Merging rebases and re-runs the checks, which can take minutes: answer now, report through the state stream.
        void r.merge(t);
        push();
        return json(res, 202, { ok: true });
      }
      // An AI (or you) fixed the task outside autobots, from a copied prompt. Look for the commit or pull request carrying
      // "Autobots-Task: <id>" now, run the repo's checks on it and close the task. Answers at once; the result arrives with the state.
      m = /^\/api\/tasks\/([^/]+)\/done$/.exec(path);
      if (m) {
        const t = need(m[1]!);
        if (t.status === 'running') throw new HttpError(409, 'running', 'autobots is working on this task right now; report it again once that attempt ends');
        // The commit may come in the body or the query string (?commit=<sha>), which is easier to type in any shell.
        const given = String(b.commit ?? url.searchParams.get('commit') ?? '').trim();
        const commit = /^[\w./-]{4,200}$/.test(given) && !given.startsWith('-') ? given : undefined;
        const note = String(b.note ?? url.searchParams.get('note') ?? '').trim();
        void r.reportDone(t, { ...(commit ? { commit } : {}), ...(note ? { note } : {}) }).then(() => push());
        push();
        return json(res, 202, { ok: true, task: t.id, message: `autobots is looking for the fix of "${t.title}" and will run the repo's checks on it` });
      }
      m = /^\/api\/ideas\/([^/]+)\/(veto|restore)$/.exec(path);
      if (m) {
        const idea = store.state.ideas.find((i) => i.id === m![1]);
        if (!idea) throw new HttpError(404, 'no_idea', `no idea with id "${m[1]}"`);
        if (m[2] === 'veto') {
          if (idea.vetoed) throw new HttpError(409, 'already_vetoed', 'this idea is already vetoed');
          const task = r.vetoIdea(idea);
          push();
          return json(res, 200, { ok: true, vetoed: idea.vetoed, task });
        }
        if (!idea.vetoed) throw new HttpError(409, 'not_vetoed', 'this idea is not vetoed');
        const task = r.restoreIdea(idea);
        push();
        return json(res, 200, { ok: true, task });
      }
      if (path === '/api/inbox/approve') {
        const repo = b.repo ? String(b.repo) : '';
        let n = 0;
        for (const t of store.state.tasks) if (t.status === 'inbox' && (!repo || t.repo === repo)) (r.approve(t), n++);
        void r.tick();
        push();
        return json(res, 200, { ok: true, approved: n });
      }
      m = /^\/api\/tasks\/([^/]+)\/priority$/.exec(path);
      if (m) {
        const t = need(m[1]!);
        const priority = Number(b.priority);
        if (![1, 2, 3].includes(priority)) throw new HttpError(400, 'bad_priority', 'priority must be 1 (high), 2 (normal) or 3 (low)');
        if (!r.setPriority(t, priority as 1 | 2 | 3)) throw new HttpError(409, 'not_open', `this task is ${t.status}, so its priority cannot change`);
        push();
        return json(res, 200, { ok: true, priority });
      }
      m = /^\/api\/tasks\/([^/]+)\/chat$/.exec(path);
      if (m) {
        const t = need(m[1]!);
        const turns = (Array.isArray(b.messages) ? b.messages : []).filter((x): x is ChatTurn => !!x && (x.role === 'user' || x.role === 'assistant') && typeof x.content === 'string');
        try {
          return json(res, 200, await askAssistant(r, t, turns, AbortSignal.timeout(60_000)));
        } catch (e) {
          if (e instanceof HttpError) throw e;
          const msg = String((e as Error).message);
          throw new HttpError(/^say what/.test(msg) ? 400 : 502, 'assistant_failed', /^say what/.test(msg) ? msg : `the assistant could not answer: ${oneLine(msg, 200)}`);
        }
      }
      if (path === '/api/ask') {
        const turns = (Array.isArray(b.messages) ? b.messages : []).filter((x): x is AskTurn => !!x && (x.role === 'user' || x.role === 'assistant') && typeof x.content === 'string');
        if (turns.at(-1)?.role !== 'user' || !turns.at(-1)!.content.trim()) throw new HttpError(400, 'bad_question', 'say what you want to ask');
        const mode = b.mode === 'fast' ? 'fast' : 'smart';
        const fanout = Math.min(5, Math.max(1, Number(b.fanout) || 3));
        const pg = b.page && typeof b.page === 'object' ? (b.page as Record<string, unknown>) : {};
        const page = Object.fromEntries((['view', 'project', 'task'] as const).filter((k) => typeof pg[k] === 'string' && pg[k]).map((k) => [k, oneLine(String(pg[k]), 120)]));
        // Server-sent events over this POST: the page shows each answer the moment it lands.
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
        const ac = new AbortController();
        res.on('close', () => ac.abort());
        const emit = (e: AskEvent) => {
          if (!res.writableEnded) res.write(`data: ${JSON.stringify(e)}\n\n`);
        };
        try {
          await ask(
            { registry: r.registry, runner: r, tools: codeTools(r), snapshot: view(), tasks: store.state.tasks, computer: cfg.name, codeHits: codeHitsFor(r) },
            turns,
            { mode, fanout, page, signal: AbortSignal.any([ac.signal, AbortSignal.timeout(150_000)]) },
            emit,
          );
        } catch (e) {
          emit({ type: 'error', message: oneLine(String((e as Error)?.message ?? e), 200) });
          emit({ type: 'done', ms: 0 });
        }
        return res.end();
      }
      m = /^\/api\/tasks\/([^/]+)\/apply$/.exec(path);
      if (m) {
        const t = need(m[1]!);
        const type = String(b.type ?? '');
        const value = String(b.value ?? '');
        const retryable = r.retryable(t);
        if (type === 'retry_with_prompt' || type === 'retry_with_engine' || type === 'retry') {
          if (!retryable) throw new HttpError(409, 'not_retryable', `this task is ${t.status}, so it cannot be retried`);
          if (type === 'retry_with_prompt' && !String(b.prompt ?? '').trim()) throw new HttpError(400, 'bad_action', 'the new request is empty');
          if (type === 'retry_with_engine' && !r.engines.has(value)) throw new HttpError(400, 'bad_action', `unknown engine "${value}"`);
          r.retryWith(t, { ...(type === 'retry_with_prompt' ? { prompt: String(b.prompt) } : {}), ...(type === 'retry_with_engine' ? { engine: value } : {}) });
        } else if (type === 'approve') r.approve(t);
        else if (type === 'cancel') r.cancel(t);
        else if (type === 'probe_provider') await r.registry.probe(value);
        else if (type === 'resume_runner') {
          store.mutate((s) => void (s.paused = false));
          void r.tick();
        } else throw new HttpError(400, 'bad_action', `unknown action "${type}"`);
        push();
        return json(res, 200, { ok: true });
      }
      if (path === '/api/runner') {
        store.mutate((s) => void (s.paused = !!b.paused));
        if (!b.paused) void r.tick();
        return json(res, 200, { paused: store.state.paused });
      }
      if (path === '/api/repos/order') {
        const o = b.order;
        if (o !== null && (!Array.isArray(o) || o.some((x) => typeof x !== 'string'))) throw new HttpError(400, 'bad_order', 'order must be a list of project names, top first, or null to go back to A to Z');
        const order = r.setRepoOrder(o ?? []);
        push();
        return json(res, 200, { order, repos: r.repos.map((x) => x.name) });
      }
      if (path === '/api/repos/git') {
        const op = String(b.op ?? '') as GitOp;
        if (!['fetch', 'pull', 'push', 'commit'].includes(op)) throw new HttpError(400, 'bad_op', 'op must be fetch, pull, push or commit');
        const names = Array.isArray(b.repos) ? b.repos.map(String) : [];
        // One message for every project, or `messages`: each project's own (a project with none is committed only if it has nothing to commit).
        const each = b.messages && typeof b.messages === 'object' && !Array.isArray(b.messages) ? (b.messages as Record<string, unknown>) : null;
        const message: string | Record<string, string> = each ? Object.fromEntries(names.map((n) => [n, String(each[n] ?? b.message ?? '')])) : String(b.message ?? '');
        if (op === 'commit' && !(typeof message === 'string' ? message : Object.values(message).join('')).trim()) throw new HttpError(400, 'bad_message', 'a commit message is required');
        if (!names.length || names.length > 100) throw new HttpError(400, 'bad_repos', 'repos must be a list of 1 to 100 project names');
        const picked = names.map((n) => r.repos.find((x) => x.name === n));
        const missing = names.filter((_, i) => !picked[i]);
        if (missing.length) throw new HttpError(404, 'no_project', `no project named "${missing[0]}"`);
        if (gitJobBusy()) throw new HttpError(409, 'busy', 'a bulk operation is already running, wait for it to finish');
        // Runs in the background: the table polls /api/repos/git/job to show each project's step, progress and time left.
        return json(res, 202, { op, job: startGitJob(picked as Repo[], op, message) });
      }
      if (path === '/api/repos/commit-message') {
        // A draft for the Commit dialog: the model reads what changed and writes the message. Nothing is staged or committed.
        const names = Array.isArray(b.repos) ? b.repos.map(String) : [];
        if (!names.length || names.length > 100) throw new HttpError(400, 'bad_repos', 'repos must be a list of 1 to 100 project names');
        const picked = names.map((n) => r.repos.find((x) => x.name === n));
        const missing = names.filter((_, i) => !picked[i]);
        if (missing.length) throw new HttpError(404, 'no_project', `no project named "${missing[0]}"`);
        try {
          return json(res, 200, await draftCommitMessage(r.registry, picked as Repo[], AbortSignal.timeout(45_000)));
        } catch (e) {
          throw new HttpError(502, 'draft_failed', `could not write a message: ${oneLine(String((e as Error).message), 200)}`);
        }
      }
      if (path === '/api/repos/commit-messages') {
        // One draft per project for the Commit dialog, each from that project's own changes. Nothing is staged or committed.
        const names = Array.isArray(b.repos) ? b.repos.map(String) : [];
        if (!names.length || names.length > 100) throw new HttpError(400, 'bad_repos', 'repos must be a list of 1 to 100 project names');
        const picked = names.map((n) => r.repos.find((x) => x.name === n));
        const missing = names.filter((_, i) => !picked[i]);
        if (missing.length) throw new HttpError(404, 'no_project', `no project named "${missing[0]}"`);
        try {
          return json(res, 200, await draftCommitMessages(r.registry, picked as Repo[], AbortSignal.timeout(60_000)));
        } catch (e) {
          throw new HttpError(502, 'draft_failed', `could not write the messages: ${oneLine(String((e as Error).message), 200)}`);
        }
      }
      if (path === '/api/repos/origin') {
        // Follow a repository that was moved to an organization or renamed: origin is pointed at its new address.
        const repo = r.repos.find((x) => x.name === String(b.repo ?? ''));
        if (!repo) throw new HttpError(404, 'no_project', `no project named "${String(b.repo ?? '')}"`);
        if (gitJobBusy()) throw new HttpError(409, 'busy', 'a bulk operation is already running, wait for it to finish');
        try {
          const moved = await moveOrigin(repo);
          r.log.add('info', `${repo.name}: origin now ${moved.to} (was ${moved.from})`);
          await r.refresh();
          // Optionally bring this clone's unpushed commits along: a plain push of the current branch, never forced.
          // The move is already done if it fails (for example when the new repository is archived).
          const pushed = b.push === true ? await projectOp(r.repos.find((x) => x.name === repo.name) ?? repo, 'push').catch((e) => ({ name: repo.name, ok: false, detail: (e as Error).message })) : null;
          push();
          return json(res, 200, { ...moved, ...(pushed ? { push: { ok: pushed.ok, detail: pushed.detail } } : {}) });
        } catch (e) {
          throw new HttpError(409, 'move_failed', (e as Error).message);
        }
      }
      if (path === '/api/repos/switch') {
        const name = String(b.repo ?? '');
        const key = String(b.key ?? '') as ProjectSwitch;
        if (!PROJECT_SWITCHES.includes(key)) throw new HttpError(400, 'bad_switch', `switch must be one of ${PROJECT_SWITCHES.join(', ')}`);
        if (typeof b.on !== 'boolean') throw new HttpError(400, 'bad_switch', 'on must be true or false');
        if (!r.repos.some((x) => x.name === name)) throw new HttpError(404, 'no_project', `no project named "${name}"`);
        const switches = r.setProjectSwitch(name, key, b.on);
        push();
        return json(res, 200, { repo: name, switches });
      }
      if (path === '/api/repos/facts') {
        // Read every project's CI, deployment and pull requests again now. A pass already running is joined.
        if (!r.facts.busy && now() - r.facts.lastPassAt < REFRESH_GAP_MS) throw new HttpError(429, 'too_soon', 'the projects were just checked; try again in a few seconds');
        const pass = r.facts.refresh(r.repos);
        push();
        void pass.then(push, () => undefined);
        return json(res, 202, { ok: true });
      }
      if (path === '/api/engines/install') {
        const name = String(b.engine ?? '');
        const engine = r.engines.get(name);
        if (!engine) throw new HttpError(404, 'no_engine', `no engine named "${name}"`);
        if (!r.engineStatus().find((e) => e.name === name)?.installable) throw new HttpError(409, 'not_installable', process.platform === 'win32' ? `${name} is already installed, or autobots does not know how to install it` : 'Install now only works on Windows; install the tool yourself');
        if (installBusy()) throw new HttpError(409, 'busy', 'another install is already running, wait for it to finish');
        const job = startInstall(name, engine.command, (j) => {
          if (j.state !== 'running') {
            r.log.add(j.state === 'done' ? 'info' : 'warn', j.state === 'done' ? `${j.label} installed` : `${j.label} install failed: ${j.message}`);
            // The engine is ready now: let waiting tasks start.
            if (j.state === 'done') void r.tick();
          }
          push();
        });
        push();
        return json(res, 202, { job });
      }
      if (path === '/api/orchestrate') {
        const { decisions, suggested } = await r.orchestrate();
        push();
        return json(res, 200, { decisions, suggested });
      }
      if (path === '/api/accounts/refresh') {
        await r.accounts?.poll();
        push();
        return json(res, 200, { accounts: r.accounts?.list() ?? [] });
      }
      if (path === '/api/accounts/signin') {
        const provider = String(b.provider ?? '');
        if (provider !== 'claude' && provider !== 'codex') throw new HttpError(400, 'bad_provider', 'provider must be "claude" or "codex"');
        if (!r.accounts) throw new HttpError(409, 'no_accounts', 'account tracking is not running');
        let started;
        try {
          started = await r.accounts.beginSignIn(provider);
        } catch (e) {
          throw new HttpError(409, 'signin_failed', String((e as Error).message));
        }
        started.done.then(
          () => r.log.add('info', `${provider} account added`),
          (e) => r.log.add('warn', `${provider} sign-in failed: ${(e as Error).message}`),
        );
        return json(res, 202, { url: started.url });
      }
      if (path === '/api/accounts/cursor') {
        if (!r.accounts) throw new HttpError(409, 'no_accounts', 'account tracking is not running');
        try {
          const who = await r.accounts.addCursor(String(b.cookie ?? ''));
          r.log.add('info', `cursor account added: ${who}`);
          push();
          return json(res, 201, { ok: true, label: who });
        } catch (e) {
          throw new HttpError(400, 'bad_cookie', String((e as Error).message));
        }
      }
      if (path === '/api/accounts/remove') {
        if (!r.accounts) throw new HttpError(409, 'no_accounts', 'account tracking is not running');
        try {
          await r.accounts.remove(String(b.id ?? ''));
          push();
          return json(res, 200, { ok: true });
        } catch (e) {
          throw new HttpError(400, 'bad_account', String((e as Error).message));
        }
      }
      if (path === '/api/limits') {
        const caps = b.monthlyUsd;
        if (!caps || typeof caps !== 'object' || Array.isArray(caps) || Object.values(caps).some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0)) throw new HttpError(400, 'bad_limits', 'monthlyUsd must map provider names (or "total") to amounts in USD, e.g. {"total": 100, "claude": 50}');
        if (b.warnPercent !== undefined && (typeof b.warnPercent !== 'number' || b.warnPercent <= 0 || b.warnPercent > 100)) throw new HttpError(400, 'bad_limits', 'warnPercent must be between 1 and 100');
        const limits = parseLimits({ monthlyUsd: caps, warnPercent: b.warnPercent ?? readLimits(cfg.home).warnPercent });
        writeLimits(cfg.home, limits);
        r.log.add('info', `spend caps set: ${Object.entries(limits.monthlyUsd).map(([k, v]) => `${k} $${v}`).join(', ') || 'none'}`);
        push();
        return json(res, 200, limits);
      }
      if (path === '/api/scout') {
        store.mutate((s) => void (s.scouting = !!b.on));
        return json(res, 200, { scouting: store.state.scouting });
      }
      if (path === '/api/peers') {
        const url = peerUrl(String(b.url ?? ''));
        const token = String(b.token ?? '').trim();
        if ([...peers.values()].some((p) => p.url === url)) throw new HttpError(409, 'dup_peer', 'that computer is already in the list');
        let data: Summary;
        try {
          data = await fetchSummary(url, token);
        } catch (e) {
          const why = String((e as Error).cause ?? (e as Error).message);
          throw new HttpError(400, 'peer_unreachable', /different token/.test(why) ? why : `couldn't reach ${url}. Is autobots running there (listening on the network), and are both computers on the same network?`);
        }
        let name = String(b.name ?? '').trim() || data.name || new URL(url).hostname;
        for (let i = 2; peers.has(name); i++) name = `${data.name || 'computer'} ${i}`;
        peerCfg.push({ name, url, ...(token ? { token } : {}) });
        ignored.delete(name);
        if (data.name) ignored.delete(data.name);
        nearby.delete(url);
        peers.set(name, { name, url, online: true, seenAt: now(), data });
        savePeers();
        push();
        return json(res, 201, { ok: true, name });
      }
      if (path === '/api/peers/remove') {
        const name = String(b.name ?? '');
        const i = peerCfg.findIndex((p) => p.name === name);
        if (i < 0) throw new HttpError(404, 'no_such_peer', `no computer called "${name}"`);
        // Remember it, or the next announcement from that computer would add it straight back.
        ignored.add(name);
        const was = peers.get(name)?.data?.name;
        if (was) ignored.add(was);
        peerCfg.splice(i, 1);
        peers.delete(name);
        savePeers();
        push();
        return json(res, 200, { ok: true });
      }
      m = /^\/api\/providers\/([\w-]+)\/model$/.exec(path);
      if (m) {
        if (typeof b.model !== 'string') throw new HttpError(400, 'bad_model', 'send {"model": "id"}, or an empty string to go back to the default');
        try {
          r.registry.setModel(m[1]!, b.model);
        } catch (e) {
          throw new HttpError(400, 'bad_model', (e as Error).message);
        }
        push();
        return json(res, 200, { ok: true });
      }
      if (path === '/api/onboarding/scan') {
        const mode = String(b.mode ?? 'common');
        if (mode !== 'common' && mode !== 'folder' && mode !== 'drive') throw new HttpError(400, 'bad_mode', 'mode must be "common", "folder" or "drive"');
        try {
          const job = scans.start(mode, { path: String(b.path ?? ''), roots: cfg.roots, onChange: push });
          return json(res, 202, { id: job.id });
        } catch (e) {
          throw new HttpError(400, 'bad_path', (e as Error).message);
        }
      }
      if (path === '/api/onboarding/scan/cancel') {
        scans.cancel();
        return json(res, 200, { ok: true });
      }
      if (path === '/api/onboarding/roots') {
        let roots: string[];
        try {
          roots = validateRoots(b.roots);
        } catch (e) {
          throw new HttpError(400, 'bad_roots', (e as Error).message);
        }
        let repos: number;
        try {
          repos = await applyRoots(r, roots);
        } catch (e) {
          throw new HttpError(500, 'save_failed', (e as Error).message);
        }
        r.log.add('info', `project folders set: ${roots.join(', ')} (${repos} projects)`);
        push();
        return json(res, 200, { roots, repos });
      }
      if (path === '/api/onboarding/done') {
        try {
          markDone(r);
        } catch (e) {
          throw new HttpError(500, 'save_failed', (e as Error).message);
        }
        push();
        return json(res, 200, { ok: true });
      }
      m = /^\/api\/providers\/([\w-]+)\/key$/.exec(path);
      if (m) {
        if (typeof b.var !== 'string' || typeof b.value !== 'string') throw new HttpError(400, 'bad_key', 'send {"var": "NAME", "value": "the key"}, or an empty value to remove it');
        try {
          r.registry.setKey(m[1]!, b.var, b.value);
        } catch (e) {
          throw new HttpError(400, 'bad_key', (e as Error).message);
        }
        r.log.add('info', `${m[1]}: ${b.value.trim() ? `${b.var} saved` : `${b.var} removed`}`); // never the value
        // Test what was just saved, so the answer is "works" or why not, not just "saved".
        if (b.value.trim()) await r.registry.probe(m[1]);
        push();
        void r.tick();
        const p = r.registry.list().find((x) => x.id === m![1]);
        return json(res, 200, { ok: true, health: p?.health ?? null, missing: p?.missing ?? [] });
      }
      m = /^\/api\/providers\/([\w-]+)\/probe$/.exec(path);
      if (m) {
        await r.registry.probe(m[1]);
        push();
        // Return the measured result so the UI can say whether the provider actually works.
        const p = r.registry.list().find((x) => x.id === m[1]);
        return json(res, 200, { ok: true, health: p?.health ?? null });
      }
    }
    throw new HttpError(404, 'not_found', `no route for ${req.method} ${path}`);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      const he = e instanceof HttpError ? e : new HttpError(e?.message?.startsWith?.('unknown repo') || e?.message?.includes('needs') || e?.message?.startsWith?.('say what') || e?.message?.startsWith?.('cannot plan') ? 400 : 500, 'error', String(e?.message ?? e));
      if (res.headersSent) return res.end();
      json(res, he.status, { error: { code: he.code, message: he.message } });
    });
  });

  return new Promise((resolve, reject) => {
    if (cfg.host !== '127.0.0.1' && cfg.host !== 'localhost' && !cfg.token) return reject(new Error(`refusing to listen on ${cfg.host} without a token (set AUTOBOTS_TOKEN)`));
    server.once('error', reject);
    server.listen(cfg.port, cfg.host, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : cfg.port;
      if (cfg.discovery && cfg.token && !LOOPBACK.includes(cfg.host)) {
        discovery = startDiscovery({ name: cfg.name, httpPort: port, onFound: (f) => void onFound(f), onError: (m) => {
            discovering = false;
            r.log.add('warn', m);
          } });
        discovering = true;
      }
      resolve({
        server,
        port,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(beat);
            clearInterval(peerTimer);
            r.facts.off('change', changed);
            discovery?.stop();
            publisher?.stop();
            for (const c of clients) c.end();
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
