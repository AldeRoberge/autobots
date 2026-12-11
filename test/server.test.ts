import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request, type IncomingHttpHeaders } from 'node:http';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { loadConfig, type Config } from '../src/config.ts';
import { Registry } from '../src/providers/registry.ts';
import { builtin } from '../src/providers/builtin.ts';
import { Runner } from '../src/runner.ts';
import { proofFor } from '../src/lan.ts';
import { startServer } from '../src/server.ts';
import { Log, Store } from '../src/store.ts';

// Keep the developer's own token and provider keys out of the fixtures.
delete process.env.AUTOBOTS_TOKEN;
for (const v of builtin.flatMap((b) => b.vars)) delete process.env[v];

type Json = any;
type Over = Parameters<typeof loadConfig>[1];

interface Harness {
  base: string;
  cfg: Config;
  runner: Runner;
  port: number;
  url: string;
  close?: () => Promise<void>;
}

const JSON_HEADERS = { 'x-autobots': '1', 'content-type': 'application/json' };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function git(cwd: string, args: string[]) {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
    },
  });
}

/** A roots dir holding one real git repo, `demo`, with one commit and no origin. */
function makeRoots(base: string): string {
  const root = join(base, 'roots');
  const demo = join(root, 'demo');
  mkdirSync(demo, { recursive: true });
  git(demo, ['init', '-b', 'main']);
  writeFileSync(join(demo, 'README.md'), '# demo\n');
  git(demo, ['add', 'README.md']);
  git(demo, ['commit', '-m', 'init']);
  return root;
}

async function harness(over: Over = {}, serve = true): Promise<Harness> {
  const base = mkdtempSync(join(tmpdir(), 'autobots-server-'));
  const root = makeRoots(base);
  // Keyless providers (a local model server, a public API) count as usable and would answer chat for real: keep the fixtures offline.
  const keyless = builtin.filter((b) => b.keyless).map((b) => b.id);
  const cfg = loadConfig(join(base, 'home'), { roots: [root], disabledProviders: keyless, ...over });
  // loadConfig treats port 0 as unset and falls back to the default, so set it here.
  cfg.port = 0;
  const store = new Store(cfg.home);
  const log = new Log(cfg.home);
  const registry = new Registry(cfg.home, cfg.disabledProviders);
  await registry.load();
  const runner = new Runner(cfg, store, log, registry);
  await runner.refresh();
  // Paused, so POST /api/tasks and the retry/approve endpoints never launch an engine.
  store.mutate((s) => void (s.paused = true));
  const h: Harness = { base, cfg, runner, port: 0, url: '' };
  if (serve) {
    const s = await startServer(runner);
    h.port = s.port;
    h.url = `http://127.0.0.1:${s.port}`;
    h.close = s.close;
  }
  return h;
}

async function teardown(h: Harness) {
  await h.close?.();
  h.runner.store.flush();
  try {
    rmSync(h.base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  } catch {
    /* git object files can be read-only on Windows; a leftover temp dir is harmless */
  }
}

/** Raw HTTP, so the Host header and path bytes are sent exactly as given. */
function raw(port: number, path: string, opts: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders; body: string }>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: opts.method ?? 'GET', headers: opts.headers }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (c: string) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('request timed out')));
    req.end(opts.body);
  });
}

const post = (url: string, path: string, body?: unknown, headers: Record<string, string> = JSON_HEADERS) =>
  fetch(url + path, {
    method: 'POST',
    headers,
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });

const getState = async (url: string): Promise<Json> => (await fetch(url + '/api/state')).json();

/** Open the SSE stream and collect every `event: state` frame in the background. */
async function openEvents(url: string) {
  const res = await fetch(url + '/api/events');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  const states: Json[] = [];
  let buf = '';
  const pump = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      buf += dec.decode(value, { stream: true });
      let i: number;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const frame = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = /^data: (.*)$/m.exec(frame);
        if (/^event: state$/m.test(frame) && data) states.push(JSON.parse(data[1]!));
      }
    }
  })().catch(() => {});
  const waitFor = async (pred: (s: Json[]) => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (!pred(states) && Date.now() < end) await sleep(50);
    return states;
  };
  const close = async () => {
    await reader.cancel().catch(() => {});
    await pump;
  };
  return { states, waitFor, close };
}

describe('autobots server', () => {
  let h: Harness;
  before(async () => {
    h = await harness();
  });
  after(async () => {
    await teardown(h);
  });

  it('returns the complete prompt and every attempt log when full output is requested', async () => {
    const prompt = 'Detail modal request '.repeat(150);
    const task = h.runner.add({ repo: 'demo', prompt })!;
    h.runner.store.mutate(() => {
      task.attempts = [
        { n: 1, engine: 'test', startedAt: 1, endedAt: 2, outcome: 'engine-error' },
        { n: 2, engine: 'test', startedAt: 3 },
      ];
    });
    const runs = join(h.cfg.home, 'runs');
    mkdirSync(runs, { recursive: true });
    const latest = 'First line\n' + 'a'.repeat(30_000);
    writeFileSync(join(runs, `${task.id}-1.log`), 'First attempt');
    writeFileSync(join(runs, `${task.id}-2.log`), latest);
    const path = `${h.url}/api/tasks/${task.id}/log`;
    const full = await fetch(path + '?full=1');
    assert.equal(full.status, 200);
    const detail = (await full.json()) as Json;
    assert.equal(detail.task.prompt, task.prompt);
    assert.equal(detail.task.repo, 'demo');
    assert.deepEqual(detail.logs, [{ attempt: 1, text: 'First attempt' }, { attempt: 2, text: latest }]);
    assert.deepEqual(await (await fetch(path)).json(), { attempt: 2, text: latest.slice(-30_000) });
  });

  describe('provider model picker', () => {
    it('saves a chosen model, reports it in state, and clears it again', async () => {
      const set = await post(h.url, '/api/providers/groq/model', { model: 'my-model' });
      assert.equal(set.status, 200);
      assert.equal((await getState(h.url)).providers.find((p: Json) => p.id === 'groq').model, 'my-model');
      const cleared = await post(h.url, '/api/providers/groq/model', { model: '' });
      assert.equal(cleared.status, 200);
      assert.equal((await getState(h.url)).providers.find((p: Json) => p.id === 'groq').modelOverridden, undefined);
    });

    it('rejects a non-string model and an unknown provider', async () => {
      assert.equal((await post(h.url, '/api/providers/groq/model', { model: 5 })).status, 400);
      assert.equal((await post(h.url, '/api/providers/nope/model', { model: 'x' })).status, 400);
    });

    it('answers GET /models with a JSON error, not a missing route, when the provider has no key', async () => {
      const r = await fetch(h.url + '/api/providers/groq/models');
      assert.equal(r.status, 502);
      assert.equal(((await r.json()) as Json).error.code, 'models_unavailable');
    });
  });

  describe('project status table', () => {
    it('reports branch and local state for each project', async () => {
      const r = await fetch(h.url + '/api/repos/status?fresh=1');
      assert.equal(r.status, 200);
      const s = (await r.json()) as Json;
      const demo = s.repos.find((x: Json) => x.name === 'demo');
      assert.ok(demo, 'demo is listed');
      assert.equal(typeof demo.branch, 'string');
      assert.equal(typeof demo.changed, 'number');
      // After that, the same answer comes from the cache without waiting.
      const c = (await (await fetch(h.url + '/api/repos/status')).json()) as Json;
      assert.equal(c.at, s.at);
      assert.ok(c.repos.some((x: Json) => x.name === 'demo'));
    });

    it('refuses a bad operation, an empty list and an unknown project', async () => {
      assert.equal((await post(h.url, '/api/repos/git', { op: 'reset', repos: ['demo'] })).status, 400);
      assert.equal((await post(h.url, '/api/repos/git', { op: 'pull', repos: [] })).status, 400);
      assert.equal((await post(h.url, '/api/repos/git', { op: 'pull', repos: ['nope'] })).status, 404);
    });

    it('needs a message to commit, and lists details for a project', async () => {
      assert.equal((await post(h.url, '/api/repos/git', { op: 'commit', repos: ['demo'] })).status, 400);
      const d = (await (await fetch(h.url + '/api/repos/detail?name=demo')).json()) as Json;
      assert.ok(Array.isArray(d.files) && Array.isArray(d.recent));
      assert.equal((await fetch(h.url + '/api/repos/detail?name=nope')).status, 404);
    });

    it('runs an update in the background and reports it in the job', async () => {
      const r = await post(h.url, '/api/repos/git', { op: 'update', repos: ['demo'], fix: true, merge: true });
      assert.equal(r.status, 202);
      let job: Json = null;
      for (let i = 0; i < 100 && !job?.endedAt; i++) {
        await new Promise((ok) => setTimeout(ok, 50));
        job = ((await (await fetch(h.url + '/api/repos/git/job')).json()) as Json).job;
      }
      assert.equal(job.op, 'update', JSON.stringify(job));
      assert.equal(typeof job.endedAt, 'number');
      assert.equal(job.rows[0].name, 'demo');
      assert.equal(job.rows[0].state, 'failed');
      assert.equal(job.rows[0].step, 'no remote');
    });

    it('says why a project without a remote cannot pull', async () => {
      const r = await post(h.url, '/api/repos/git', { op: 'pull', repos: ['demo'] });
      assert.equal(r.status, 202);
      assert.equal(((await r.json()) as Json).job.rows[0].name, 'demo');
      let job: Json = null;
      for (let i = 0; i < 100 && !job?.endedAt; i++) {
        await new Promise((ok) => setTimeout(ok, 50));
        job = ((await (await fetch(h.url + '/api/repos/git/job')).json()) as Json).job;
      }
      assert.ok(job.endedAt, 'the job finishes');
      assert.equal(job.rows[0].state, 'failed');
      assert.equal(job.rows[0].step, 'no remote');
    });
  });

  describe('GET /api/state', () => {
    it('returns tasks, repos, engines, providers and this computer', async () => {
      const r = await fetch(h.url + '/api/state');
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-type') ?? '', /application\/json/);
      const s = await r.json();
      assert.ok(Array.isArray(s.tasks));
      assert.ok(s.repos.some((x: Json) => x.name === 'demo'), 'repo demo is discovered');
      assert.ok(Array.isArray(s.engines) && s.engines.length > 0);
      assert.ok(Array.isArray(s.providers));
      assert.equal(s.computers[0].self, true);
      assert.equal(s.computers[0].name, h.cfg.name);
      assert.equal(typeof s.computer.tickAt, 'number');
      assert.equal(s.computer.paused, true);
    });
  });

  describe('POST /api/tasks', () => {
    it('creates a queued task that shows up in state', async () => {
      const r = await post(h.url, '/api/tasks', { repo: 'demo', prompt: 'add a footer' });
      assert.equal(r.status, 201);
      const { id } = await r.json();
      assert.equal(typeof id, 'string');
      const t = (await getState(h.url)).tasks.find((x: Json) => x.id === id);
      assert.ok(t, 'task is in state');
      assert.equal(t.status, 'queued');
      assert.equal(t.repo, 'demo');
    });

    it('rejects an unknown repo with a JSON error envelope', async () => {
      const r = await post(h.url, '/api/tasks', { repo: 'nope', prompt: 'x' });
      assert.equal(r.status, 400);
      const body = await r.json();
      assert.equal(typeof body.error.code, 'string');
      assert.match(body.error.message, /unknown repo/);
    });

    it('rejects an empty prompt with 400', async () => {
      const r = await post(h.url, '/api/tasks', { repo: 'demo', prompt: '   ' });
      assert.equal(r.status, 400);
      assert.match((await r.json()).error.message, /description/);
    });

    it('rejects a POST without the x-autobots header with 403 csrf', async () => {
      const r = await post(h.url, '/api/tasks', { repo: 'demo', prompt: 'x' }, { 'content-type': 'application/json' });
      assert.equal(r.status, 403);
      assert.equal((await r.json()).error.code, 'csrf');
    });

    it('rejects invalid JSON with 400 bad_json', async () => {
      const r = await post(h.url, '/api/tasks', '{not json', JSON_HEADERS);
      assert.equal(r.status, 400);
      assert.equal((await r.json()).error.code, 'bad_json');
    });
  });

  describe('task actions', () => {
    const inbox = () => h.runner.add({ repo: 'demo', prompt: 'an inbox task', status: 'inbox' })!;

    it('approve moves inbox to queued', async () => {
      const t = inbox();
      const r = await post(h.url, `/api/tasks/${t.id}/approve`);
      assert.equal(r.status, 200);
      assert.equal(h.runner.store.find(t.id)?.status, 'queued');
    });

    it('cancel marks the task cancelled', async () => {
      const t = inbox();
      const r = await post(h.url, `/api/tasks/${t.id}/cancel`);
      assert.equal(r.status, 200);
      assert.equal(h.runner.store.find(t.id)?.status, 'cancelled');
    });

    it('retry requeues a cancelled task', async () => {
      const t = inbox();
      await post(h.url, `/api/tasks/${t.id}/cancel`);
      assert.equal(h.runner.store.find(t.id)?.status, 'cancelled');
      const r = await post(h.url, `/api/tasks/${t.id}/retry`);
      assert.equal(r.status, 200);
      assert.equal(h.runner.store.find(t.id)?.status, 'queued');
    });

    it('retry refuses an inbox task with 409 and leaves it alone', async () => {
      const t = inbox();
      const r = await post(h.url, `/api/tasks/${t.id}/retry`);
      assert.equal(r.status, 409);
      assert.equal(h.runner.store.find(t.id)?.status, 'inbox');
    });

    it('priority changes an open task and rejects bad values', async () => {
      const t = inbox();
      assert.equal((await post(h.url, `/api/tasks/${t.id}/priority`, { priority: 1 })).status, 200);
      assert.equal(h.runner.store.find(t.id)?.priority, 1);
      assert.equal((await post(h.url, `/api/tasks/${t.id}/priority`, { priority: 9 })).status, 400);
      assert.equal(h.runner.store.find(t.id)?.priority, 1);
    });

    it('priority refuses a cancelled task with 409', async () => {
      const t = inbox();
      await post(h.url, `/api/tasks/${t.id}/cancel`);
      assert.equal((await post(h.url, `/api/tasks/${t.id}/priority`, { priority: 3 })).status, 409);
    });

    it('apply retry_with_prompt rewrites the request and requeues a cancelled task', async () => {
      const t = inbox();
      await post(h.url, `/api/tasks/${t.id}/cancel`);
      const r = await post(h.url, `/api/tasks/${t.id}/apply`, { type: 'retry_with_prompt', prompt: 'a clearer request' });
      assert.equal(r.status, 200);
      const x = h.runner.store.find(t.id)!;
      assert.equal(x.status, 'queued');
      assert.equal(x.prompt, 'a clearer request');
      assert.equal(x.title, 'a clearer request');
    });

    it('apply refuses to retry a task that is not blocked or cancelled', async () => {
      const t = inbox();
      const r = await post(h.url, `/api/tasks/${t.id}/apply`, { type: 'retry_with_prompt', prompt: 'x' });
      assert.equal(r.status, 409);
      assert.equal(h.runner.store.find(t.id)?.status, 'inbox');
    });

    it('apply rejects an unknown action and an unknown engine', async () => {
      const t = inbox();
      await post(h.url, `/api/tasks/${t.id}/cancel`);
      assert.equal((await post(h.url, `/api/tasks/${t.id}/apply`, { type: 'rm_rf' })).status, 400);
      assert.equal((await post(h.url, `/api/tasks/${t.id}/apply`, { type: 'retry_with_engine', value: 'nope' })).status, 400);
    });

    it('chat without a question answers 400, and with no provider answers a JSON error', async () => {
      const t = inbox();
      assert.equal((await post(h.url, `/api/tasks/${t.id}/chat`, { messages: [] })).status, 400);
      const r = await post(h.url, `/api/tasks/${t.id}/chat`, { messages: [{ role: 'user', content: 'why?' }] });
      assert.ok([200, 502].includes(r.status));
      if (r.status === 502) assert.equal((await r.json()).error.code, 'assistant_failed');
    });

    it('returns 404 for an unknown task id', async () => {
      for (const action of ['approve', 'cancel', 'retry', 'chat', 'apply']) {
        const r = await post(h.url, `/api/tasks/doesnotexist/${action}`);
        assert.equal(r.status, 404, action);
        assert.equal((await r.json()).error.code, 'no_such_task');
      }
    });
  });

  describe('Host header guard', () => {
    it('answers 403 to a non-loopback Host header', async () => {
      const r = await raw(h.port, '/api/state', { headers: { host: 'evil.example' } });
      assert.equal(r.status, 403);
      assert.equal(JSON.parse(r.body).error.code, 'bad_host');
    });

    it('answers loopback Host headers', async () => {
      const r = await raw(h.port, '/api/state', { headers: { host: `localhost:${h.port}` } });
      assert.equal(r.status, 200);
    });
  });

  describe('path traversal', () => {
    it('does not serve files above the UI directory', async () => {
      const r = await raw(h.port, '/..%2f..%2fpackage.json');
      assert.equal(r.status, 404);
      assert.doesNotMatch(r.body, /"dependencies"|"scripts"/);
    });

    it('does not serve files above the evidence directory', async () => {
      const r = await raw(h.port, '/evidence/..%2f..%2fstate.json');
      assert.equal(r.status, 404);
      assert.doesNotMatch(r.body, /"tasks"/);
    });
  });

  describe('status, changelog and OpenAPI', () => {
    it('serves the status and changelog pages, and /api/health carries the build stamp', async () => {
      assert.equal((await raw(h.port, '/status/')).status, 200);
      assert.equal((await raw(h.port, '/changelog/')).status, 200);
      const health = JSON.parse((await raw(h.port, '/api/health')).body);
      assert.equal(typeof health.commit, 'string');
      assert.equal(typeof health.builtAt, 'string');
    });
    it('returns the changelog text and an OpenAPI description of the live routes', async () => {
      const log = JSON.parse((await raw(h.port, '/api/changelog')).body);
      assert.match(log.markdown, /^# Changelog/);
      const spec = JSON.parse((await raw(h.port, '/api/openapi.json')).body);
      assert.equal(spec.openapi, '3.1.0');
      assert.ok(spec.paths['/api/health'].get);
      assert.ok(spec.paths['/api/tasks/{p1}/log'].get);
      assert.ok(spec.paths['/api/tasks'].post.requestBody);
    });
  });

  describe('static UI', () => {
    it('serves index.html at /', async () => {
      const r = await raw(h.port, '/');
      assert.equal(r.status, 200);
      assert.match(String(r.headers['content-type']), /^text\/html/);
      assert.ok(r.body.includes('<title>Autobots'));
    });
    it('serves the brand page at /brand/, and sends /brand to it', async () => {
      const page = await raw(h.port, '/brand/');
      assert.equal(page.status, 200);
      assert.ok(page.body.includes('aria-label="autobots mark"'));
      const bare = await raw(h.port, '/brand');
      assert.equal(bare.status, 308);
      assert.equal(bare.headers.location, '/brand/');
    });
  });

  describe('SSE /api/events', () => {
    it('sends an initial state frame, then a new frame after a runner change', async () => {
      const ev = await openEvents(h.url);
      try {
        const first = await ev.waitFor((s) => s.length >= 1, 4000);
        assert.ok(first.length >= 1, 'initial state frame arrives');
        assert.equal(first[0].computers[0].self, true);
        const seen = first.length;
        const r = await post(h.url, '/api/runner', { paused: true });
        assert.equal(r.status, 200);
        const got = await ev.waitFor((s) => s.length > seen, 4000);
        assert.ok(got.length > seen, 'a new frame arrives after POST /api/runner');
        assert.equal(got.at(-1).computer.paused, true);
      } finally {
        await ev.close();
      }
    });
  });
});

describe('token auth', () => {
  let h: Harness;
  before(async () => {
    h = await harness({ token: 'secret-token' });
  });
  after(async () => {
    await teardown(h);
  });

  it('answers 401 to /api/state without a token', async () => {
    const r = await raw(h.port, '/api/state');
    assert.equal(r.status, 401);
    assert.equal(JSON.parse(r.body).error.code, 'auth_required');
  });

  it('answers 401 to a wrong bearer token', async () => {
    const r = await raw(h.port, '/api/state', { headers: { authorization: 'Bearer nope' } });
    assert.equal(r.status, 401);
  });

  it('accepts the right bearer token', async () => {
    const r = await raw(h.port, '/api/state', { headers: { authorization: 'Bearer secret-token' } });
    assert.equal(r.status, 200);
  });

  it('still accepts the old raw-token ab_token cookie, and swaps it for a session cookie', async () => {
    const r = await raw(h.port, '/api/state', { headers: { cookie: 'ab_token=secret-token' } });
    assert.equal(r.status, 200);
    const set = ([] as string[]).concat(r.headers['set-cookie'] ?? []);
    assert.ok(set.some((c) => /^ab_session=[\w-]+\.[\w-]+\.[\w-]+;/.test(c)), 'a session cookie is set');
    assert.ok(set.some((c) => /^ab_token=;.*Max-Age=0/.test(c)), 'the raw-token cookie is cleared');
  });

  it('answers 401 to a wrong ab_token cookie', async () => {
    const r = await raw(h.port, '/api/state', { headers: { cookie: 'ab_token=nope' } });
    assert.equal(r.status, 401);
  });

  it('login rejects a wrong token with 401', async () => {
    const r = await raw(h.port, '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'nope' }),
    });
    assert.equal(r.status, 401);
    assert.equal(JSON.parse(r.body).error.code, 'bad_token');
  });

  it('login with the right token sets an HttpOnly cookie with Max-Age', async () => {
    const r = await raw(h.port, '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'secret-token' }),
    });
    assert.equal(r.status, 200);
    const set = ([] as string[]).concat(r.headers['set-cookie'] ?? []);
    const session = set.find((c) => c.startsWith('ab_session='));
    assert.ok(session, 'a session cookie is set');
    assert.match(session, /Max-Age=31536000/);
    assert.match(session, /HttpOnly/);
    assert.match(session, /SameSite=Strict/);
    assert.ok(!set.join('\n').includes('secret-token'), 'the token itself never goes into a cookie');
  });

  it('the session cookie from login signs in, and a tampered one does not', async () => {
    const login = await raw(h.port, '/api/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'secret-token' }),
    });
    const pair = ([] as string[]).concat(login.headers['set-cookie'] ?? []).find((c) => c.startsWith('ab_session='))!.split(';')[0]!;
    const ok = await raw(h.port, '/api/state', { headers: { cookie: `other=1; ${pair}` } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers['set-cookie'], undefined, 'a session cookie is not re-issued');
    const bad = await raw(h.port, '/api/state', { headers: { cookie: pair.slice(0, -2) + (pair.endsWith('AA') ? 'BB' : 'AA') } });
    assert.equal(bad.status, 401);
  });
});

describe('startServer refuses an open bind without a token', () => {
  it('rejects when host is 0.0.0.0 and no token is set', async () => {
    const h = await harness({ host: '0.0.0.0', token: '' }, false);
    // startServer starts its heartbeat interval before it validates the bind, and the
    // refusal path never clears it. Record the timers so the test can clear them.
    const realSetInterval = globalThis.setInterval;
    const made: NodeJS.Timeout[] = [];
    globalThis.setInterval = ((...args: Parameters<typeof setInterval>) => {
      const t = realSetInterval(...args);
      made.push(t);
      return t;
    }) as typeof setInterval;
    try {
      await assert.rejects(startServer(h.runner), /refusing to listen on 0\.0\.0\.0 without a token/);
    } finally {
      globalThis.setInterval = realSetInterval;
      for (const t of made) clearInterval(t);
      await teardown(h);
    }
  });
});

describe('peers', () => {
  it('shows a peer computer as online with its summary, and offline with a bad token', async () => {
    const b = await harness({ token: 'secret-token', name: 'bee' });
    const a = await harness({
      name: 'ay',
      peers: [
        { name: 'b', url: `http://127.0.0.1:${b.port}`, token: 'secret-token' },
        { name: 'c', url: `http://127.0.0.1:${b.port}`, token: 'wrong-token' },
      ],
    });
    try {
      let good: Json;
      let bad: Json;
      const end = Date.now() + 6000;
      while (Date.now() < end) {
        const comps: Json[] = (await getState(a.url)).computers;
        good = comps.find((c) => c.name === 'b');
        bad = comps.find((c) => c.name === 'c');
        if (good?.online && bad && !bad.online) break;
        await sleep(200);
      }
      assert.ok(good, 'peer b is listed');
      assert.equal(good.online, true);
      assert.equal(good.self, false);
      assert.equal(good.data.name, 'bee');
      assert.ok(bad, 'peer c is listed');
      assert.equal(bad.online, false);
      assert.match(bad.error, /(wrong or missing|different) token/);
    } finally {
      await teardown(a);
      await teardown(b);
    }
  });
});

describe('steering a linked computer', () => {
  it('lists its tasks and forwards allowed actions with its token, and nothing else', async () => {
    const b = await harness({ token: 'secret-token', name: 'bee' });
    const a = await harness({ name: 'ay', peers: [{ name: 'b', url: `http://127.0.0.1:${b.port}`, token: 'secret-token' }] });
    try {
      const repo: string = (await (await fetch(`${b.url}/api/state`, { headers: { authorization: 'Bearer secret-token' } })).json() as Json).repos[0].name;
      // The feed is token protected like every other route.
      assert.equal((await fetch(`${b.url}/api/peer/feed`)).status, 401);
      let peer: Json;
      for (const end = Date.now() + 6000; Date.now() < end; await sleep(200)) {
        peer = (await getState(a.url)).computers.find((c: Json) => c.name === 'b');
        if (peer?.feed) break;
      }
      assert.deepEqual(peer.feed.repos, [repo]);
      // Queue a task on b from a's dashboard.
      const made = await post(a.url, '/api/peers/act', { name: 'b', path: '/api/tasks', body: { repo, prompt: 'add a readme badge' } });
      assert.equal(made.status, 201);
      const id: string = ((await made.json()) as Json).id;
      assert.ok(b.runner.store.state.tasks.some((t) => t.id === id), 'the task exists on b, not on a');
      assert.ok(!a.runner.store.state.tasks.some((t) => t.id === id));
      let task: Json;
      for (const end = Date.now() + 6000; Date.now() < end; await sleep(200)) {
        task = (await getState(a.url)).computers.find((c: Json) => c.name === 'b').feed.tasks.find((t: Json) => t.id === id);
        if (task) break;
      }
      assert.ok(task.actions.includes('cancel'));
      // Cancel it from a.
      assert.equal((await post(a.url, '/api/peers/act', { name: 'b', path: `/api/tasks/${id}/cancel` })).status, 200);
      assert.equal(b.runner.store.state.tasks.find((t) => t.id === id)!.status, 'cancelled');
      // Only the listed paths go through; unknown computers are refused.
      const deny = await post(a.url, '/api/peers/act', { name: 'b', path: '/api/peers/remove', body: { name: 'x' } });
      assert.equal(deny.status, 400);
      assert.equal(((await deny.json()) as Json).error.code, 'not_forwardable');
      assert.equal((await post(a.url, '/api/peers/act', { name: 'nope', path: '/api/runner', body: { paused: true } })).status, 404);
      // Errors from the other computer come back as they are.
      assert.equal((await post(a.url, '/api/peers/act', { name: 'b', path: '/api/tasks/zzzz/cancel' })).status, 404);
    } finally {
      await teardown(a);
      await teardown(b);
    }
  });
});

describe('projects on a linked computer', () => {
  it('reads its project status and details, and refuses an unknown computer', async () => {
    const b = await harness({ token: 'secret-token', name: 'bee' });
    const a = await harness({ name: 'ay', peers: [{ name: 'b', url: `http://127.0.0.1:${b.port}`, token: 'secret-token' }] });
    try {
      const repo: string = b.runner.repos[0]!.name;
      const st = (await (await fetch(`${a.url}/api/repos/status?fresh=1&computer=b`)).json()) as Json;
      assert.ok(st.repos.some((x: Json) => x.name === repo), JSON.stringify(st));
      const d = (await (await fetch(`${a.url}/api/repos/detail?name=${encodeURIComponent(repo)}&computer=b`)).json()) as Json;
      assert.ok(Array.isArray(d.files));
      assert.equal((await fetch(`${a.url}/api/repos/status?computer=nope`)).status, 404);
      assert.equal((await post(a.url, '/api/repos/git', { op: 'fetch', repos: [repo], computer: 'nope' })).status, 404);
    } finally {
      await teardown(a);
      await teardown(b);
    }
  });
});

describe('finding computers', () => {
  it('proves it knows the token without needing one, and gives nothing to a bad request', async () => {
    const h = await harness({ token: 'secret-token', name: 'bee' });
    try {
      const nonce = 'ab'.repeat(8);
      const ok: Json = await (await fetch(`${h.url}/api/hello?nonce=${nonce}`)).json();
      assert.equal(ok.name, 'bee');
      assert.equal(ok.proof, proofFor('secret-token', nonce));
      assert.ok(!JSON.stringify(ok).includes('secret-token'));
      assert.equal((await fetch(`${h.url}/api/hello?nonce=nothex!`)).status, 404);
      assert.equal((await fetch(`${h.url}/api/hello`)).status, 404);
    } finally {
      await teardown(h);
    }
  });
  const stateOf = async (h: Harness): Promise<Json> => (await fetch(h.url + '/api/state', { headers: { authorization: `Bearer ${h.cfg.token}` } })).json();
  it('adds a computer that announces itself with the same token, and only that one', { skip: !Object.values(networkInterfaces()).some((l) => l?.some((a) => a.family === 'IPv4' && !a.internal)) && 'no network interface' }, async () => {
    const a = await harness({ token: 'shared', name: 'ay', host: '0.0.0.0' });
    const b = await harness({ token: 'shared', name: 'bee', host: '0.0.0.0' });
    const c = await harness({ token: 'other', name: 'sea', host: '0.0.0.0' });
    try {
      let comps: Json[] = [];
      const end = Date.now() + 15_000;
      while (Date.now() < end) {
        comps = (await stateOf(a)).computers;
        if (comps.some((x) => x.name === 'bee' && x.online)) break;
        await sleep(300);
      }
      const bee = comps.find((x) => x.name === 'bee');
      assert.ok(bee?.online, 'bee is found without anyone typing an address');
      assert.equal(comps.filter((x) => x.name === 'bee').length, 1, 'found once, not once per network adapter');
      assert.ok(!comps.some((x) => x.name === 'sea'), 'a computer with another token is not added');
      const st: Json = await stateOf(a);
      assert.ok(st.nearby.some((n: Json) => n.name === 'sea' && n.why === 'token'), 'it is offered with its token instead');
    } finally {
      await teardown(a);
      await teardown(b);
      await teardown(c);
    }
  });
  it('says why it is not looking when only this computer can reach it', async () => {
    const h = await harness();
    try {
      const s: Json = await getState(h.url);
      assert.equal(s.finding.on, false);
      assert.match(s.finding.why, /loopback|token/);
      assert.deepEqual(s.nearby, []);
    } finally {
      await teardown(h);
    }
  });
});

describe('orchestrator summary', () => {
  it('reports each agent with its project, engine, branch and stage, plus what needs you and what finished', async () => {
    const h = await harness();
    try {
      const t0 = Date.now();
      const base = { key: '', prompt: 'p', priority: 2 as const, source: 'manual' as const, blockedCount: 0, created: t0, updated: t0 };
      h.runner.store.mutate((s) => {
        s.tasks.push(
          { ...base, id: 'run1', key: 'k1', repo: 'demo', title: 'Working', status: 'running', phase: 'engine is editing', attempts: [{ n: 1, engine: 'claude', startedAt: t0, steps: [{ key: 'worktree', label: 'Worktree', state: 'done' }, { key: 'engine:claude', label: 'Run engine', state: 'running' }, { key: 'verify', label: 'Repo checks', state: 'pending' }] }] },
          { ...base, id: 'blk1', key: 'k2', repo: 'demo', title: 'Stuck', status: 'blocked', note: 'checks failed', attempts: [] },
          { ...base, id: 'del1', key: 'k3', repo: 'demo', title: 'Done', status: 'delivered', attempts: [{ n: 1, engine: 'claude', startedAt: t0, outcome: 'delivered', delivered: 'pr', branch: 'autobots/del1', prUrl: 'https://example.invalid/pr/1' }] },
        );
      });
      const sum: Json = await (await fetch(h.url + '/api/summary')).json();
      const a = sum.running.find((x: Json) => x.id === 'run1');
      assert.equal(a.repo, 'demo');
      assert.equal(a.engine, 'claude');
      assert.equal(a.branch, 'autobots/run1');
      assert.equal(a.base, 'main');
      assert.equal(a.step, 'Run engine');
      assert.deepEqual([a.done, a.steps], [1, 3]);
      assert.deepEqual(sum.needsYou.map((x: Json) => x.id), ['blk1']);
      assert.equal(sum.needsYou[0].note, 'checks failed');
      assert.equal(sum.needsYou[0].ask.to, 'look at the failing checks');
      const d = sum.reports.find((x: Json) => x.id === 'del1');
      assert.equal(d.how, 'pr');
      assert.equal(d.branch, 'autobots/del1');
      // The same report reaches every dashboard (and the hosted copy) through `computers`.
      const self = (await getState(h.url)).computers.find((c: Json) => c.self);
      assert.equal(self.data.running[0].branch, 'autobots/run1');
    } finally {
      await teardown(h);
    }
  });
});

describe('POST /api/ask (Ask AI)', () => {
  it('refuses an empty question and streams a clear error when no provider can answer', async () => {
    // Every provider off, so nothing is called for real even where keys are set.
    const h = await harness({ disabledProviders: builtin.map((b) => b.id) });
    try {
      const bad = await post(h.url, '/api/ask', { messages: [{ role: 'user', content: '  ' }] });
      assert.equal(bad.status, 400);
      const res = await post(h.url, '/api/ask', { messages: [{ role: 'user', content: 'what is running?' }], mode: 'smart' });
      assert.equal(res.status, 200);
      assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
      const events = (await res.text()).split('\n\n').filter(Boolean).map((f) => JSON.parse(f.replace(/^data: /, '')) as { type: string; message?: string });
      assert.deepEqual(events.map((e) => e.type), ['error', 'done']);
      assert.match(events[0]!.message!, /provider/);
    } finally {
      await teardown(h);
    }
  });
});

describe('POST /api/engines/install (Install now)', () => {
  it('refuses unknown engines and engines it cannot install, and shows installable on the state', async () => {
    const fake = { command: 'node', args: ['-e', ''] };
    const h = await harness({ engines: { order: ['mine'], custom: { mine: fake } } });
    try {
      assert.equal((await post(h.url, '/api/engines/install', { engine: 'nope' })).status, 404);
      // A ready engine (node is on PATH) and a custom command autobots does not know how to install: both refused.
      assert.equal((await post(h.url, '/api/engines/install', { engine: 'mine' })).status, 409);
      assert.equal((await post(h.url, '/api/engines/install', { engine: 'api' })).status, 409);
      assert.equal((await post(h.url, '/api/engines/install', { engine: 'mine' }, { 'content-type': 'application/json' })).status, 403);
      const s = await getState(h.url);
      assert.equal(s.engines.find((e: Json) => e.name === 'mine').installable, false);
      assert.deepEqual(s.installs, {});
    } finally {
      await teardown(h);
    }
  });
});

describe('subscriptions routes', () => {
  let hx: Harness;
  before(async () => (hx = await harness()));
  after(() => teardown(hx));

  it('saves the expected accounts and email settings, shows them as gaps, and never sends the SMTP password', async () => {
    let r = await post(hx.url, '/api/subscriptions/expected', { emails: ['A@example.com', 'b@example.com', 'a@example.com'] });
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).expected, [{ provider: 'claude', email: 'a@example.com' }, { provider: 'claude', email: 'b@example.com' }]);
    assert.equal((await post(hx.url, '/api/subscriptions/expected', { expected: [{ provider: 'myspace', email: 'a@example.com' }] })).status, 400);
    r = await post(hx.url, '/api/subscriptions/expected', { expected: [{ provider: 'claude', email: 'A@example.com' }, { provider: 'claude', email: 'b@example.com' }, { provider: 'cursor', email: 'a@example.com' }] });
    assert.equal(r.status, 200);
    assert.deepEqual((await r.json()).expected.map((e: Json) => `${e.provider}|${e.email}`), ['claude|a@example.com', 'claude|b@example.com', 'cursor|a@example.com']);
    assert.equal((await post(hx.url, '/api/subscriptions/expected', { emails: ['not an email'] })).status, 400);
    assert.equal((await post(hx.url, '/api/subscriptions/email', { to: 'x@example.com, y@example.com' })).status, 400);
    r = await post(hx.url, '/api/subscriptions/email', { to: 'me@example.com', thresholds: [90, 50], digest: 'weekly' });
    assert.equal(r.status, 200);
    r = await post(hx.url, '/api/subscriptions/smtp', { host: 'smtp.example.com', port: 465, security: 'tls', user: 'me@example.com', pass: 's3cret-pass', from: 'me@example.com' });
    assert.equal(r.status, 200);
    // An empty password keeps the saved one.
    assert.equal((await post(hx.url, '/api/subscriptions/smtp', { host: 'smtp.example.com', port: 465, user: 'me@example.com', pass: '', from: 'me@example.com' })).status, 200);
    const res = await fetch(hx.url + '/api/state');
    const text = await res.text();
    assert.ok(!text.includes('s3cret-pass'), 'the SMTP password must never reach a browser');
    const s = JSON.parse(text).subscriptions;
    assert.deepEqual(s.subscriptions.map((x: Json) => [x.provider, x.email, x.state]), [['claude', 'a@example.com', 'not-linked'], ['claude', 'b@example.com', 'not-linked'], ['cursor', 'a@example.com', 'not-linked']]);
    assert.equal(s.fleet.level, 'no-data');
    assert.deepEqual(s.email.thresholds, [50, 90]);
    assert.equal(s.email.digest, 'weekly');
    assert.equal(s.email.smtp.configured, true);
    assert.equal(s.email.smtp.hasPassword, true);
    assert.ok(s.gaps.some((g: Json) => g.kind === 'not-linked' && g.email === 'a@example.com'));
  });
});
