import { existsSync, statSync } from 'node:fs';
import { timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { join, normalize, sep } from 'node:path';
import { PROJECT_ROOT } from './config.ts';
import { postNews, statusWatcher, webhookUrl } from './webhook.ts';
import { HttpError, json, matchRoute, readBody, readRaw, sendFile, type Route } from './http.ts';
import { isNonce, proofFor } from './lan.ts';
import { onboardingStatus, Scans } from './onboarding.ts';
import { Peers } from './peers.ts';
import { StatusCache } from './projectstatus.ts';
import { deployFromTasks, projectView } from './projects.ts';
import type { Runner } from './runner.ts';
import { clearLegacyCookie, LEGACY_COOKIE, readCookie, SESSION_COOKIE, sessionCookie, sessionOk } from './session.ts';
import { summarizeStats } from './store.ts';
import { estimateSpend } from './usage.ts';
import { buildStats } from './stats.ts';
import { buildHistory } from './providerhistory.ts';
import { installView } from './installer.ts';
import { buildSpendReport, readLimits } from './spend.ts';
import { readHistory, trends } from './history.ts';
import { subscriptionsView } from './usagemail.ts';
import { stageAverages } from './progress.ts';
import { startPublisher } from './publish.ts';
import type { Task } from './types.ts';
import { now } from './util.ts';
import { buildSummary, deliveryStats, lockedSwitches, rollup, trimTask, visibleIdeas, type Summary } from './views.ts';
import type { ServerCtx } from './routes/context.ts';
import { ChatStore } from './chats.ts';
import { chatRoutes } from './routes/chat.ts';
import { gatewayRoutes } from './routes/gateway.ts';
import { RequestJournal } from './requests.ts';
import { Budgets } from './budgets.ts';
import { Credits } from './credits.ts';
import { buildOpenApi } from './openapi.ts';
import { appVersion } from './health.ts';
import { coreRoutes } from './routes/core.ts';
import { fileRoutes } from './routes/files.ts';
import { taskRoutes } from './routes/tasks.ts';
import { repoRoutes } from './routes/repos.ts';
import { accountRoutes } from './routes/accounts.ts';
import { onboardingRoutes } from './routes/onboarding.ts';
import { peerRoutes } from './routes/peers.ts';

export { HttpError } from './http.ts';
export type { Summary } from './views.ts';

const UI = join(PROJECT_ROOT, 'ui');
const LOOPBACK_NAMES = ['127.0.0.1', 'localhost', '[::1]'];

/** The full state a browser renders (GET /api/state and every /api/events frame). */
export type StateView = ReturnType<ReturnType<typeof makeView>>;

/** Builds the /api/state view from the runner, out of the pure pieces in views.ts. */
function makeView(r: Runner, summary: () => Summary, peers: Peers) {
  const { cfg, store } = r;
  return () => {
    const t0 = now();
    const tasks = store.state.tasks;
    return {
      now: t0,
      /** Where autobots runs from, so the connection help can show the exact command that starts it again. */
      launch: { dir: PROJECT_ROOT, os: process.platform },
      computer: { ...summary(), waiting: r.queueStatus(), scouting: store.state.scouting, concurrency: cfg.concurrency, ci: r.ciGh, scanAt: r.lastScanAt, home: undefined },
      stats: deliveryStats(tasks, t0),
      tasks: tasks.map(trimTask),
      /** Average duration of each stage, from finished attempts on this computer (drives the ETAs). */
      timing: stageAverages(tasks.flatMap((t) => t.attempts)),
      goals: store.state.goals.slice(0, 30).map((g) => rollup(g, tasks)),
      // The newest 40 ideas, plus every idea you vetoed (however old), so each one can be restored.
      ideas: visibleIdeas(store.state.ideas),
      scouts: r.council.live(),
      /** true once you set a project order by hand; `repos` is listed in that order (A to Z otherwise). */
      manualOrder: !!store.state.repoOrder?.length,
      repos: r.repos.map((x) => ({ ranked: !!store.state.repoOrder?.includes(x.name), name: x.name, defaultBranch: x.defaultBranch, deliver: r.deliverFor(x), github: x.github, hasOrigin: x.hasOrigin, remote: x.remote, preview: !!cfg.repos[x.name]?.preview, deploy: !!x.deploy, open: tasks.filter((t) => t.repo === x.name && ['inbox', 'queued', 'running'].includes(t.status)).length, switches: r.projectSwitches(x.name), locked: lockedSwitches(x, cfg.repos[x.name]), view: projectView({ repo: x, facts: r.facts.get(x.name), local: deployFromTasks(tasks, x.name), ghProblem: x.github ? r.facts.ghProblem() : undefined }) })),
      /** When the Projects table's GitHub facts were last read, and whether a pass is running now. */
      facts: { at: r.facts.lastPassAt || null, busy: r.facts.busy },
      engines: r.engineStatus(),
      /** First-run setup: what is ready and what is missing (the Setup tab and the "finish setup" banner). */
      onboarding: onboardingStatus(r),
      /** "Install now" jobs of this session, by engine name. */
      installs: installView(),
      /** The Statistics tab: quality over 7-day windows, tokens per day, engines ranked. */
      charts: buildStats(tasks, store.state.providerStats, t0),
      /** The Providers tab overview: per-provider reliability, speed and volume by day, last 30 days. */
      providerHistory: buildHistory(store.state.providerDaily, t0, 30, store.state.providerStats),
      /** Subscription accounts behind the engines (Claude, Codex, Cursor, manual entries) and the monthly spend caps. */
      accounts: r.accounts?.list() ?? [],
      /** Usage trends from data/history.json. Every one is an estimate. */
      trends: trends(readHistory(cfg.home)),
      /** The Subscriptions tab: every Claude, Codex, Cursor and Antigravity subscription, what is left, the pace and when it runs out (all projections are marked). */
      subscriptions: subscriptionsView(cfg.home, r.accounts?.list() ?? [], t0),
      spend: buildSpendReport(r.accounts?.list() ?? [], readLimits(cfg.home), t0),
      providers: r.registry.list().map((p) => ({ ...p, stats: summarizeStats(store.state.providerStats?.[p.id], t0), spendEstimate: estimateSpend(p, store.state.providerStats?.[p.id], t0) })),
      pluginErrors: r.registry.loadErrors,
      activity: r.log.ring.slice(-120),
      /** Every operation in flight right now (nested ones follow their parent), and the last ones that finished. */
      ops: r.ops.list(),
      opsDone: r.ops.recent(),
      computers: [{ name: cfg.name, self: true, online: true, seenAt: t0, data: summary() }, ...peers.list()],
      /** Computers heard on the network that could not be added by themselves (still announcing in the last minute). */
      nearby: peers.nearbyList(t0),
      /** Whether this computer announces itself and looks for others; false says why in `why`. */
      finding: peers.finding(),
    };
  };
}

export function startServer(r: Runner): Promise<{ server: Server; port: number; close: () => Promise<void> }> {
  const { cfg, store } = r;
  if (cfg.host !== '127.0.0.1' && cfg.host !== 'localhost' && !cfg.token) return Promise.reject(new Error(`refusing to listen on ${cfg.host} without a token (set AUTOBOTS_TOKEN)`));
  const clients = new Set<ServerResponse>();
  const fails = new Map<string, { n: number; at: number }>();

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

  // ── other computers: polled for their /api/summary, and found on the network once the server listens ──
  const peers = new Peers(cfg, r.log, push);
  const summary = (): Summary => buildSummary({ name: cfg.name, tickAt: r.lastTickAt, startedAt: r.startedAt, paused: store.state.paused, tasks: store.state.tasks, repos: r.repos, machine: r.machine.get(), scouts: r.council.live() }, now());
  const view = makeView(r, summary, peers);
  // ── every project's git status for the Projects table: answered from a cache, read again behind it ──
  const status = new StatusCache(() => r.repos);
  status.start();

  // ── the hosted read-only copy (docs/hosting.md) (off unless publish.url and publish.token are set) ──
  const publisher = startPublisher(cfg.publish, view, (msg) => r.log.add(msg.includes('could not') ? 'warn' : 'info', msg));
  if (publisher) r.log.add('info', `publishing a read-only copy to ${cfg.publish.url}`);
  const changed = () => {
    push();
    publisher?.poke();
  };
  // ── optional webhook: told when a task finishes, fails or needs you (off unless notifyWebhook is set) ──
  const hook = webhookUrl(cfg.notifyWebhook);
  const watch = statusWatcher();
  watch(store.state.tasks); // learn where things stand, so a restart announces nothing
  const tell = () => {
    if (hook) for (const n of watch(store.state.tasks)) void postNews(hook, n, (m) => r.log.add('warn', m));
  };
  store.on('change', tell);
  store.on('change', changed);
  r.facts.on('change', changed);
  r.log.on('activity', changed);
  r.ops.on('change', changed);
  const beat = setInterval(() => {
    push();
    for (const c of clients) c.write(': keepalive\n\n');
  }, 5000);

  const need = (id: string): Task => {
    const t = store.find(id);
    if (!t) throw new HttpError(404, 'no_such_task', `no task matches "${id}"`);
    return t;
  };
  const chats = new ChatStore(cfg.home);
  // Tell open dashboards a chat changed (the IDE sidebar refetches); coalescing is not needed, changes are rare.
  chats.onChange = (c) => {
    const frame = `event: chat\ndata: ${JSON.stringify(c)}\n\n`;
    for (const cl of clients) cl.write(frame);
  };
  const requests = new RequestJournal(cfg.home);
  const budgets = new Budgets(join(cfg.home, 'budgets.json'));
  const credits = new Credits(join(cfg.home, 'credits.json'));
  const ctx: ServerCtx = { r, cfg, store, push, view, summary, need, clients, scans: new Scans(), peers, status, chats, requests, budgets, credits };
  const routes: Route[] = [...coreRoutes(ctx), ...taskRoutes(ctx), ...repoRoutes(ctx), ...accountRoutes(ctx), ...onboardingRoutes(ctx), ...peerRoutes(ctx), ...chatRoutes(ctx), ...gatewayRoutes(ctx), ...fileRoutes(ctx)];
  // The API description is built from the table above (src/openapi.ts).
  routes.push({ method: 'GET', path: '/api/openapi.json', handle: ({ res }) => json(res, 200, buildOpenApi(routes, appVersion())) });

  // ── auth: one shared token. A browser trades it once (POST /api/login) for a signed session cookie that lasts a year. ──
  const tokenOk = (given: string) => {
    const a = Buffer.from(given);
    const b = Buffer.from(cfg.token);
    return a.length === b.length && timingSafeEqual(a, b);
  };
  /** How this request is signed in: a bearer token, a session cookie, the old raw-token cookie, or not at all. */
  const authOf = (req: IncomingMessage): 'open' | 'bearer' | 'session' | 'legacy' | null => {
    if (!cfg.token) return 'open';
    const bearer = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    if (bearer && tokenOk(bearer)) return 'bearer';
    if (sessionOk(cfg.token, readCookie(req.headers.cookie, SESSION_COOKIE) ?? '')) return 'session';
    const legacy = readCookie(req.headers.cookie, LEGACY_COOKIE);
    if (legacy && tokenOk(legacy)) return 'legacy';
    return null;
  };

  async function login(req: IncomingMessage, res: ServerResponse) {
    const ip = req.socket.remoteAddress ?? '?';
    const f = fails.get(ip);
    if (f && f.n >= 5 && now() - f.at < 600_000) throw new HttpError(429, 'too_many', 'too many wrong tokens; wait 10 minutes');
    const b = await readBody(req);
    if (!cfg.token || !tokenOk(String(b.token ?? ''))) {
      fails.set(ip, { n: (f && now() - f.at < 600_000 ? f.n : 0) + 1, at: now() });
      throw new HttpError(401, 'bad_token', 'that token is not right');
    }
    fails.delete(ip);
    json(res, 200, { ok: true }, { 'set-cookie': [sessionCookie(cfg.token), clearLegacyCookie()] });
  }

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? '/', 'http://x');
    const path = url.pathname;
    // DNS-rebinding guard: a loopback-only server answers only to loopback names.
    const host = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (LOOPBACK_NAMES.includes(cfg.host) && !LOOPBACK_NAMES.includes(host)) throw new HttpError(403, 'bad_host', 'unexpected Host header');
    if (path === '/api/login' && req.method === 'POST') return login(req, res);
    // Open on purpose: it proves this computer knows the token (HMAC of a nonce) without revealing it, so a computer found on the network can be vetted before it is sent the token.
    if (path === '/api/hello' && req.method === 'GET') {
      const nonce = url.searchParams.get('nonce') ?? '';
      if (!cfg.token || !isNonce(nonce)) throw new HttpError(404, 'not_found', 'no route for GET /api/hello');
      return json(res, 200, { proof: proofFor(cfg.token, nonce), name: cfg.name });
    }
    // /v1 is the OpenAI-compatible API: called by SDKs and tools, so it needs the bearer token but not the browser's x-autobots header.
    // The provider passthroughs (/anthropic, /gemini, /openai) and the /ai/v1 alias are called by SDKs too.
    const sdkPath = /^\/(v1|ai\/v1|anthropic|gemini|openai)(\/|$)/.test(path);
    const isApi = path.startsWith('/api/') || sdkPath;
    const isStatic = !isApi && !path.startsWith('/evidence/');
    if (!isStatic) {
      const how = authOf(req);
      if (!how) throw new HttpError(401, 'auth_required', 'token required');
      // A browser signed in by an older version holds the raw token: swap it for a session cookie.
      if (how === 'legacy') res.setHeader('set-cookie', [sessionCookie(cfg.token), clearLegacyCookie()]);
    }
    const openai = sdkPath;
    if (req.method === 'POST' && !openai && req.headers['x-autobots'] !== '1') throw new HttpError(403, 'csrf', 'missing x-autobots header');

    if (req.method !== 'GET' && req.method !== 'POST') throw new HttpError(404, 'not_found', `no route for ${req.method} ${path}`);
    // A chat request can carry a whole conversation (and images): allow more than the 200 KB used elsewhere.
    // SDK paths keep the raw bytes (multipart image uploads, passthroughs) and also parse JSON when they can.
    let body: Record<string, unknown> = {};
    let raw: Buffer | undefined;
    if (req.method === 'POST' && openai) {
      const bytes = await readRaw(req, 16_000_000);
      raw = bytes;
      try { const v: unknown = bytes.length ? JSON.parse(bytes.toString('utf8')) : {}; if (v && typeof v === 'object' && !Array.isArray(v)) body = v as Record<string, unknown>; } catch { /* not JSON: the route reads raw */ }
    } else if (req.method === 'POST') body = await readBody(req, 200_000);
    const hit = matchRoute(routes, req.method, path);
    if (hit) return void (await hit.route.handle({ req, res, url, path, params: hit.params, body, raw }));
    if (req.method === 'POST' || path.startsWith('/api/')) throw new HttpError(404, 'not_found', `no route for ${req.method} ${path}`);
    // Everything else is the dashboard itself.
    const rel = path === '/' ? 'index.html' : path.slice(1);
    const f = normalize(join(UI, rel));
    if (!f.startsWith(UI + sep) || !existsSync(f)) throw new HttpError(404, 'not_found', `no route for GET ${path}`);
    // A folder page (/brand/) is its index.html; /brand goes to /brand/ so the page's relative links resolve.
    if (statSync(f).isDirectory()) {
      if (!path.endsWith('/')) return void res.writeHead(308, { Location: `${path}/${url.search}` }).end();
      return sendFile(res, join(f, 'index.html'));
    }
    if (!statSync(f).isFile()) throw new HttpError(404, 'not_found', `no route for GET ${path}`);
    sendFile(res, f);
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      const he = e instanceof HttpError ? e : new HttpError(e?.message?.startsWith?.('unknown repo') || e?.message?.includes('needs') || e?.message?.startsWith?.('say what') || e?.message?.startsWith?.('cannot plan') ? 400 : 500, 'error', String(e?.message ?? e));
      if (res.headersSent) return res.end();
      json(res, he.status, { error: { code: he.code, message: he.message } });
    });
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(cfg.port, cfg.host, () => {
      const addr = server.address();
      const port = typeof addr === 'object' && addr ? addr.port : cfg.port;
      peers.startDiscovery(port);
      resolve({
        server,
        port,
        close: () =>
          new Promise<void>((done) => {
            clearInterval(beat);
            peers.stop();
            status.stop();
            r.facts.off('change', changed);
            store.off('change', tell);
            store.off('change', changed);
            r.log.off('activity', changed);
            r.ops.off('change', changed);
            publisher?.stop();
            for (const c of clients) c.end();
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
