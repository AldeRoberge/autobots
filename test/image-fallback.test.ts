import assert from 'node:assert/strict';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, describe, it } from 'node:test';
import { imageRoute } from '../src/passthrough.ts';
import type { Registry } from '../src/providers/registry.ts';

// /ai/v1/images/generations: OpenAI first, then xAI. A limit, a bad key or an outage moves on to the next provider; the
// last provider's answer is final. Fake upstreams only, no network.

type Seen = { name: string; auth?: string; path: string; body: string };
let seen: Seen[] = [];
let answers: Record<string, (res: ServerResponse) => void> = {};
let openaiBase = '';
let xaiBase = '';
let proxyBase = '';
let streamingProxyBase = '';
const servers: Server[] = [];

const ok = (name: string) => (res: ServerResponse) => {
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ data: [{ url: `from-${name}` }] }));
};
const fail = (status: number, message: string) => (res: ServerResponse) => {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ error: { message } }));
};

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => (data += c));
    req.on('end', () => resolve(data));
  });
}

function listen(server: Server): Promise<string> {
  servers.push(server);
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}

/** A port nothing listens on: connecting to it is refused at once. */
async function closedPort(): Promise<string> {
  const s = createServer();
  const base = await listen(s);
  await new Promise((r) => s.close(r));
  servers.splice(servers.indexOf(s), 1);
  return base;
}

function upstream(name: string): Server {
  return createServer(async (req, res) => {
    const body = await readBody(req);
    seen.push({ name, auth: req.headers.authorization, path: req.url ?? '', body });
    (answers[name] ?? ok(name))(res);
  });
}

const registry = {
  usable: () => [
    { id: 'openai', key: 'k-openai', baseUrl: `${openaiBase}/v1` },
    { id: 'xai', key: 'k-xai', baseUrl: `${xaiBase}/v1` },
  ],
} as unknown as Registry;

before(async () => {
  openaiUp = await listen(upstream('openai'));
  openaiBase = openaiUp;
  xaiBase = await listen(upstream('xai'));
  const proxy = createServer(async (req, res) => {
    const body = await readBody(req);
    await imageRoute(req, res, registry, 'generations', body);
  });
  proxyBase = await listen(proxy);
  // A route that does not buffer the body: only the first provider can be tried.
  streamingProxyBase = await listen(createServer(async (req, res) => {
    await imageRoute(req, res, registry, 'generations');
  }));
});

after(() => {
  for (const s of servers) s.close();
});

let openaiUp = '';
beforeEach(() => {
  seen = [];
  answers = {};
  openaiBase = openaiUp; // a test may point OpenAI at a dead port; the next one starts from the live upstream
});

const generate = (base = proxyBase) =>
  fetch(`${base}/ai/v1/images/generations`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'un phare', n: 1 }) });

describe('image generation fallback', () => {
  it('OpenAI answers, xAI is never called', async () => {
    const r = await generate();
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { data: [{ url: 'from-openai' }] });
    assert.deepEqual(seen.map((s) => s.name), ['openai']);
    assert.equal(seen[0]!.auth, 'Bearer k-openai');
    assert.equal(seen[0]!.path, '/v1/images/generations');
  });

  it('a rate limit from OpenAI moves to xAI with xAI\'s own key', async () => {
    answers.openai = fail(429, 'slow down');
    const r = await generate();
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { data: [{ url: 'from-xai' }] });
    assert.deepEqual(seen.map((s) => s.name), ['openai', 'xai']);
    assert.equal(seen[1]!.auth, 'Bearer k-xai');
  });

  it('an unreachable OpenAI moves to xAI', async () => {
    openaiBase = await closedPort();
    const r = await generate();
    assert.equal(r.status, 200);
    assert.deepEqual(seen.map((s) => s.name), ['xai']);
  });

  it('when every provider fails, the last answer is relayed as it is', async () => {
    answers.openai = fail(500, 'openai down');
    answers.xai = fail(503, 'xai overloaded');
    const r = await generate();
    assert.equal(r.status, 503);
    assert.deepEqual(await r.json(), { error: { message: 'xai overloaded' } });
  });

  it('a client error is final: no other provider is tried', async () => {
    answers.openai = fail(400, 'bad prompt');
    const r = await generate();
    assert.equal(r.status, 400);
    assert.deepEqual(seen.map((s) => s.name), ['openai']);
  });

  it('without a buffered body only the first provider is tried', async () => {
    answers.openai = fail(429, 'slow down');
    const r = await generate(streamingProxyBase);
    assert.equal(r.status, 429);
    assert.deepEqual(seen.map((s) => s.name), ['openai']);
  });
});
