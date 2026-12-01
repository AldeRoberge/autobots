import { createReadStream, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join, normalize, sep } from 'node:path';
import { askAssistant, type ChatTurn } from './assistant.ts';
import { createGoal } from './brain.ts';
import { PROJECT_ROOT } from './config.ts';
import { GIT_OPS, emptyStatus, projectDetail, projectOp, projectStatus, type GitOp } from './projectstatus.ts';
import type { Runner } from './runner.ts';
import { STATS_CAP, summarizeStats } from './store.ts';
import { estimateSpend } from './usage.ts';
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
interface Summary {
  name: string;
  tickAt: number;
  startedAt: number;
  paused: boolean;
  running: { id: string; title: string; repo: string; phase?: string }[];
  queued: number;
  blocked: number;
  delivered24h: number;
  repos: number;
}

export function startServer(r: Runner): Promise<{ server: Server; port: number; close: () => Promise<void> }> {
  const { cfg, store } = r;
  if (cfg.host !== '127.0.0.1' && cfg.host !== 'localhost' && !cfg.token) return Promise.reject(new Error(`refusing to listen on ${cfg.host} without a token (set AUTOBOTS_TOKEN)`));
  const peerCfg = cfg.peers.map((p) => ({ ...p }));
  const peers = new Map<string, PeerInfo>(peerCfg.map((p) => [p.name, { name: p.name, url: p.url.replace(/\/$/, ''), online: false }]));
  const clients = new Set<ServerResponse>();
  const fails = new Map<string, { n: number; at: number }>();

  const delivered = (since: number) => store.state.tasks.filter((t) => t.status === 'delivered' && t.updated > since).length;
  const summary = (): Summary => ({
    name: cfg.name,
    tickAt: r.lastTickAt,
    startedAt: r.startedAt,
    paused: store.state.paused,
    running: store.state.tasks.filter((t) => t.status === 'running').map((t) => ({ id: t.id, title: t.title, repo: t.repo, ...(t.phase ? { phase: t.phase } : {}) })),
    queued: store.state.tasks.filter((t) => t.status === 'queued').length,
    blocked: store.state.tasks.filter((t) => t.status === 'blocked').length,
    delivered24h: delivered(now() - DAY),
    repos: r.repos.length,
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
    const trim = (t: Task) => ({ ...t, prompt: t.prompt.slice(0, 2500), attempts: t.attempts.map((a) => ({ ...a, detail: a.detail?.slice(0, 900) })) });
    return {
      now: t0,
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
      repos: r.repos.map((x) => ({ ranked: !!store.state.repoOrder?.includes(x.name), name: x.name, defaultBranch: x.defaultBranch, deliver: r.deliverFor(x), github: x.github, hasOrigin: x.hasOrigin, remote: x.remote, preview: !!cfg.repos[x.name]?.preview, deploy: !!x.deploy, open: store.state.tasks.filter((t) => t.repo === x.name && ['inbox', 'queued', 'running'].includes(t.status)).length, switches: r.projectSwitches(x.name), locked: lockedSwitches(x) })),
      engines: r.engineStatus(),
      providers: r.registry.list().map((p) => ({ ...p, stats: summarizeStats(store.state.providerStats?.[p.id], t0), spendEstimate: estimateSpend(p, store.state.providerStats?.[p.id], t0) })),
      pluginErrors: r.registry.loadErrors,
      activity: r.log.ring.slice(-120),
      computers: [{ name: cfg.name, self: true, online: true, seenAt: t0, data: summary() }, ...[...peers.values()].map((p) => ({ name: p.name, self: false, url: p.url, online: p.online, seenAt: p.seenAt, error: p.error, data: p.data }))],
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
    writeFileSync(f, JSON.stringify(file, null, 2) + '\n');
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
  // ── project status: read git for every project a few at a time, keep the result, serve it while it is re-read ──
  const STATUS_TTL = 20_000;
  let statusCache: { at: number; repos: Awaited<ReturnType<typeof projectStatus>>[] } | null = null;
  let statusJob: Promise<void> | null = null;
  let statusAsked = 0;
  const refreshStatus = (): Promise<void> => {
    statusJob ??= (async () => {
      const repos = [...r.repos];
      const out: Awaited<ReturnType<typeof projectStatus>>[] = new Array(repos.length);
      let next = 0;
      await Promise.all(Array.from({ length: Math.min(6, repos.length) }, async () => {
        while (next < repos.length) {
          const i = next++;
          out[i] = await projectStatus(repos[i]!).catch((e) => ({ ...emptyStatus(repos[i]!), error: String((e as Error).message) }));
        }
      }));
      statusCache = { at: now(), repos: out };
    })().finally(() => void (statusJob = null));
    return statusJob;
  };
  // Warm it shortly after start so the first visit to Projects is instant, then keep it fresh.
  const statusWarm = setTimeout(() => void refreshStatus(), 8000);
  const statusTimer = setInterval(() => (now() - statusAsked < 300_000 ? void refreshStatus() : 0), 60_000);

  // ── progress of bulk git actions: the browser polls it while the (long) POST is still running ──
  interface GitJob {
    id: string;
    op: GitOp;
    startedAt: number;
    endedAt?: number;
    items: { name: string; state: 'queued' | 'running' | 'ok' | 'failed'; step?: string; steps: { at: number; text: string }[]; startedAt?: number; endedAt?: number; detail?: string }[];
  }
  const gitJobs = new Map<string, GitJob>();

  /** Ask another computer's autobots to do something and hand back its answer, so one dashboard can drive them all. */
  const forward = async (computer: string, path: string, body?: Record<string, unknown>): Promise<unknown> => {
    const p = peerCfg.find((x) => x.name === computer);
    const info = peers.get(computer);
    if (!p || !info) throw new HttpError(404, 'no_such_peer', `no computer called "${computer}"`);
    const t = p.token || cfg.token;
    let res: Response;
    try {
      res = await fetch(info.url + path, {
        method: body ? 'POST' : 'GET',
        headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), 'x-autobots': '1', ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(body ? 600_000 : 120_000),
      });
    } catch (e) {
      throw new HttpError(502, 'peer_unreachable', `couldn't reach ${computer}: ${oneLine(String((e as Error).cause ?? (e as Error).message), 80)}`);
    }
    const j = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    if (res.status === 401) throw new HttpError(502, 'peer_token', `${computer} uses a different token`);
    if (!res.ok) throw new HttpError(res.status === 404 ? 502 : res.status, 'peer_error', `${computer}: ${j.error?.message || `HTTP ${res.status}`}${res.status === 400 && /op must be/.test(j.error?.message ?? '') ? ' (update autobots on that computer)' : ''}`);
    return j;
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
    const isStatic = !path.startsWith('/api/') && !path.startsWith('/evidence/');
    if (!isStatic && !authed(req)) throw new HttpError(401, 'auth_required', 'token required');
    if (req.method === 'POST' && req.headers['x-autobots'] !== '1') throw new HttpError(403, 'csrf', 'missing x-autobots header');

    if (req.method === 'GET') {
      if (path === '/api/state') return json(res, 200, view());
      if (path === '/api/summary') return json(res, 200, summary());
      const remote = url.searchParams.get('computer');
      if (path === '/api/repos/git/progress') {
        if (remote) {
          const q = new URLSearchParams(url.searchParams);
          q.delete('computer');
          return json(res, 200, await forward(remote, `${path}?${q}`));
        }
        const job = gitJobs.get(url.searchParams.get('id') ?? '');
        if (!job) throw new HttpError(404, 'no_such_job', 'no such action in progress');
        return json(res, 200, job);
      }
      if (remote && (path === '/api/repos/detail' || path === '/api/repos/status')) {
        const q = new URLSearchParams(url.searchParams);
        q.delete('computer');
        return json(res, 200, await forward(remote, `${path}${q.size ? '?' + q : ''}`));
      }
      if (path === '/api/repos/detail') {
        const name = url.searchParams.get('name') ?? '';
        const repo = r.repos.find((x) => x.name === name);
        if (!repo) throw new HttpError(404, 'no_project', `no project named "${name}"`);
        return json(res, 200, await projectDetail(repo));
      }
      if (path === '/api/repos/status') {
        statusAsked = now();
        // Answer from the cache at once; refresh behind it. ?fresh=1 waits for a new read (after an action, or Refresh).
        if (url.searchParams.get('fresh') === '1') await refreshStatus();
        else if (!statusCache || now() - statusCache.at > STATUS_TTL) void refreshStatus();
        const c = statusCache ?? { at: 0, repos: [] as Awaited<ReturnType<typeof projectStatus>>[] };
        const names = new Set(r.repos.map((x) => x.name));
        return json(res, 200, { at: c.at, refreshing: !!statusJob, repos: c.repos.filter((x) => names.has(x.name)) });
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
        if (typeof b.computer === 'string' && b.computer) {
          const { computer, ...rest } = b;
          return json(res, 200, await forward(computer, '/api/repos/git', rest));
        }
        const op = String(b.op ?? '') as GitOp;
        if (!GIT_OPS.includes(op)) throw new HttpError(400, 'bad_op', `op must be one of ${GIT_OPS.join(', ')}`);
        const message = String(b.message ?? '');
        if (op === 'commit' && !message.trim()) throw new HttpError(400, 'bad_message', 'a commit message is required');
        const names = Array.isArray(b.repos) ? b.repos.map(String) : [];
        if (!names.length || names.length > 100) throw new HttpError(400, 'bad_repos', 'repos must be a list of 1 to 100 project names');
        const picked = names.map((n) => r.repos.find((x) => x.name === n));
        const missing = names.filter((_, i) => !picked[i]);
        if (missing.length) throw new HttpError(404, 'no_project', `no project named "${missing[0]}"`);
        const results: Awaited<ReturnType<typeof projectOp>>[] = [];
        const jobId = typeof b.jobId === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(b.jobId) ? b.jobId : '';
        const job: GitJob | null = jobId ? { id: jobId, op, startedAt: now(), items: (picked as Repo[]).map((x) => ({ name: x.name, state: 'queued' as const, steps: [] })) } : null;
        if (job) {
          gitJobs.set(jobId, job);
          while (gitJobs.size > 20) gitJobs.delete(gitJobs.keys().next().value!);
        }
        const opts = { message, dirty: b.dirty === 'skip' ? ('skip' as const) : ('stash' as const), fix: b.fix === true, merge: b.merge === true };
        for (const [i, repo] of (picked as Repo[]).entries()) {
          const item = job?.items[i];
          if (item) {
            item.state = 'running';
            item.startedAt = now();
          }
          const out: Awaited<ReturnType<typeof projectOp>> = await projectOp(repo, op, {
            ...opts,
            step: (text) => {
              if (!item) return;
              item.step = text;
              item.steps.push({ at: now(), text });
            },
          }).catch((e) => ({ name: repo.name, ok: false, detail: `unexpected error: ${oneLine(String((e as Error).message), 200)}` }));
          // Local commits that conflicted were saved on a branch: queue a task that puts them back on top of the remote's code.
          if (out.saved) {
            const { branch, base, commits } = out.saved;
            const files = out.conflicts?.length ? ` The conflicts were in: ${out.conflicts.join(', ')}.` : '';
            const t = r.add({
              repo: repo.name,
              key: `reapply:${repo.name}:${branch}`,
              priority: 2,
              prompt: `Land local work that conflicted with ${base}.\n\nThe ${commits} commit${commits === 1 ? '' : 's'} on the local branch "${branch}" are not on ${base} and could not be put on it without conflicts.${files} Look at them with read-only git (git log ${base}..${branch}, git diff ${base}...${branch}) and make the same changes on top of the current code, resolving each conflict so both sides' intent is kept. Do not delete or weaken tests. If a change is already present or no longer applies, leave it out and say so in your report.`,
            });
            if (t) out.detail += ` Task queued to reapply them (${t.id}).`;
          }
          results.push(out);
          if (item) {
            item.state = out.ok ? 'ok' : 'failed';
            item.endedAt = now();
            item.detail = out.detail;
            delete item.step;
          }
        }
        if (job) job.endedAt = now();
        return json(res, 200, { op, results });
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
        peers.set(name, { name, url, online: true, seenAt: now(), data });
        savePeers();
        push();
        return json(res, 201, { ok: true, name });
      }
      if (path === '/api/peers/remove') {
        const name = String(b.name ?? '');
        const i = peerCfg.findIndex((p) => p.name === name);
        if (i < 0) throw new HttpError(404, 'no_such_peer', `no computer called "${name}"`);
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
      resolve({
        server,
        port,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(beat);
            clearInterval(peerTimer);
            clearInterval(statusTimer);
            clearTimeout(statusWarm);
            publisher?.stop();
            for (const c of clients) c.end();
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
