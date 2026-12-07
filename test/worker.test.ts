import assert from 'node:assert/strict';
import { test } from 'node:test';
import { signToken, SESSION_COOKIE } from '../worker/src/auth.ts';
import { handle, type Env } from '../worker/src/handler.ts';
import { sanitize, startPublisher } from '../src/publish.ts';

const SECRET = 's'.repeat(40);
const INGEST = 'i'.repeat(40);
const ORIGIN = 'https://example.com';

function env(over: Partial<Env> = {}): Env & { kv: Map<string, string> } {
  const kv = new Map<string, string>();
  return {
    kv,
    SNAPSHOT: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => void kv.set(k, v) },
    ASSETS: { fetch: async (req) => new Response(`asset ${new URL(req.url).pathname}`, { headers: { 'content-type': new URL(req.url).pathname.endsWith('.html') ? 'text/html' : 'text/plain' } }) },
    INGEST_TOKEN: INGEST,
    GOOGLE_CLIENT_ID: 'cid',
    GOOGLE_CLIENT_SECRET: 'csecret',
    SESSION_SECRET: SECRET,
    ALLOWED_EMAILS: 'me@example.com',
    ...over,
  };
}
const session = async (email = 'me@example.com') => `${SESSION_COOKIE}=${await signToken(SECRET, { email }, 3600)}`;
const state = { now: 1, computer: { name: 'pc' }, tasks: [], repos: [], computers: [{ name: 'pc', self: true }] };
const get = (path: string, headers: Record<string, string> = {}) => new Request(ORIGIN + path, { headers });

test('worker: /autobots redirects to /autobots/ so relative UI paths resolve', async () => {
  const r = await handle(get('/autobots'), env());
  assert.equal(r.status, 308);
  assert.equal(r.headers.get('location'), '/autobots/');
});

test('worker: signed-out browsers get the sign-in page, API callers a 401 the UI understands', async () => {
  const e = env();
  const page = await handle(get('/autobots/', { accept: 'text/html' }), e);
  assert.equal(page.status, 401);
  assert.match(await page.text(), /\/autobots\/auth\/google/);
  const api = await handle(get('/autobots/api/state'), e);
  assert.equal(api.status, 401);
  assert.equal(api.headers.get('x-autobots-hosted'), '1');
  const other = await handle(get('/autobots/api/state', { cookie: await session('someone@else.com') }), e);
  assert.equal(other.status, 401);
});

test('worker: ingest needs the token, then signed-in readers get the state marked hosted', async () => {
  const e = env();
  const put = (token: string, body: unknown) => handle(new Request(ORIGIN + '/autobots/ingest', { method: 'PUT', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), e);
  assert.equal((await put('wrong'.repeat(10), state)).status, 401);
  assert.equal((await put(INGEST, { nope: 1 })).status, 400);
  const cookie = await session();
  assert.equal((await handle(get('/autobots/api/state', { cookie }), e)).status, 503);
  assert.equal((await put(INGEST, state)).status, 200);
  const r = await handle(get('/autobots/api/state', { cookie }), e);
  assert.equal(r.status, 200);
  const s = await r.json();
  assert.equal(s.hosted, true);
  assert.equal(typeof s.pushedAt, 'number');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('worker: every publishing computer shows up, with its tasks marked and its running branch', async () => {
  const e = env();
  const push = (body: unknown) => handle(new Request(ORIGIN + '/autobots/ingest', { method: 'PUT', headers: { authorization: `Bearer ${INGEST}` }, body: JSON.stringify(body) }), e);
  const running = (id: string, repo: string) => ({ id, title: 't', repo, branch: `autobots/${id}` });
  const pc = (name: string, taskId: string, repo: string) => ({
    now: 1,
    computer: { name, running: [running(taskId, repo)] },
    tasks: [{ id: taskId, repo, status: 'running' }],
    repos: [{ name: repo, open: 1 }, { name: 'shared', open: 1 }],
    activity: [{ t: 1, level: 'info', msg: 'hi' }],
    computers: [{ name, self: true, online: true, data: { name, running: [running(taskId, repo)] } }],
  });
  assert.equal((await push(pc('desk', 'a1', 'autobots'))).status, 200);
  assert.equal((await push(pc('laptop', 'b2', 'management'))).status, 200);
  assert.equal((await push(pc('desk', 'a1', 'autobots'))).status, 200); // a second push replaces, never duplicates
  const s = await (await handle(get('/autobots/api/state', { cookie: await session() }), e)).json();
  assert.deepEqual(s.computers.map((c: { name: string }) => c.name).sort(), ['desk', 'laptop']);
  assert.ok(s.computers.every((c: { online: boolean }) => c.online));
  assert.deepEqual(s.tasks.map((t: { id: string; computer: string }) => `${t.id}@${t.computer}`).sort(), ['a1@desk', 'b2@laptop']);
  assert.equal(s.repos.find((r: { name: string }) => r.name === 'shared').open, 2);
  assert.equal(s.computers.find((c: { name: string }) => c.name === 'laptop').data.running[0].branch, 'autobots/b2');
  assert.equal(s.computer.running.length, 2);
});

test('worker: a short INGEST_TOKEN never authorizes a push', async () => {
  const e = env({ INGEST_TOKEN: 'short' });
  const r = await handle(new Request(ORIGIN + '/autobots/ingest', { method: 'PUT', headers: { authorization: 'Bearer short' }, body: JSON.stringify(state) }), e);
  assert.equal(r.status, 401);
});

test('worker: every write is refused, other API routes say they are not hosted', async () => {
  const e = env();
  const cookie = await session();
  const post = await handle(new Request(ORIGIN + '/autobots/api/tasks', { method: 'POST', headers: { cookie }, body: '{}' }), e);
  assert.equal(post.status, 403);
  assert.match((await post.json()).error.message, /read-only/);
  assert.equal((await handle(get('/autobots/api/tasks/abc/log', { cookie }), e)).status, 404);
});

test('worker: UI files are served from assets after sign-in, with a CSP on the page', async () => {
  const e = env();
  const cookie = await session();
  const page = await handle(get('/autobots/', { cookie }), e);
  assert.equal(await page.text(), 'asset /index.html');
  assert.match(page.headers.get('content-security-policy') ?? '', /script-src 'self'/);
  assert.equal(await (await handle(get('/autobots/app.js', { cookie }), e)).text(), 'asset /app.js');
  // The favicon is public, so the sign-in page can show it.
  assert.equal((await handle(get('/autobots/favicon.svg'), e)).status, 200);
  // So are the home-screen icons: iOS fetches the touch icon without the session.
  for (const icon of ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png']) assert.equal(await (await handle(get(`/autobots/${icon}`), e)).text(), `asset /${icon}`);
});

test('worker: the bare workers.dev host redirects page reads to /autobots', async () => {
  const r = await handle(new Request('https://autobots-dashboard.x.workers.dev/api/state'), env());
  assert.equal(r.status, 308);
  assert.equal(r.headers.get('location'), 'https://autobots-dashboard.x.workers.dev/autobots/api/state');
});

test('publish: drops other computers\' addresses', () => {
  const s = sanitize({ computers: [{ name: 'a', url: 'http://192.168.1.2:4790' }] });
  assert.equal((s.computers as { url?: string }[])[0]!.url, undefined);
});

test('publish: off without url or token; pushes the state with the bearer token', async () => {
  assert.equal(startPublisher({ url: '', token: 't', minGapMs: 60_000 }, () => ({}), () => {}), null);
  const calls: { url: string; init: RequestInit }[] = [];
  const f = (async (url: string, init: RequestInit) => (calls.push({ url, init }), new Response('{}'))) as unknown as typeof fetch;
  const p = startPublisher({ url: 'https://example.com/autobots', token: 'tok', minGapMs: 60_000 }, () => state, () => {}, f)!;
  await new Promise((r) => setTimeout(r, 20));
  p.poke(); // within the gap: waits, does not push again now
  await new Promise((r) => setTimeout(r, 20));
  p.stop();
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, 'https://example.com/autobots/ingest');
  assert.equal(calls[0]!.init.method, 'PUT');
  assert.equal((calls[0]!.init.headers as Record<string, string>).authorization, 'Bearer tok');
  assert.ok(p.status().lastOkAt > 0);
});
