import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { costUsd, priceFor, readOverrides } from '../src/pricing.ts';
import { builtin } from '../src/providers/builtin.ts';
import { Registry } from '../src/providers/registry.ts';
import { matchRoute, readBody } from '../src/http.ts';
import { appName, RequestJournal } from '../src/requests.ts';
import { completionBody, gatewayRoutes, lastUserText, routeModel, streamChunks } from '../src/routes/gateway.ts';

// Keep the developer's provider keys out of these tests.
for (const v of builtin.flatMap((b) => b.vars)) delete process.env[v];

// ───────── pure pieces ─────────

describe('pricing', () => {
  it('prices a known model by its longest prefix and makes unknown models free', () => {
    assert.deepEqual(priceFor('openai', 'gpt-4o-mini-2024-07-18'), [0.15, 0.6]);
    assert.equal(costUsd('openai', 'gpt-4o', 1_000_000, 1_000_000), 12.5);
    assert.equal(costUsd('openai', 'mystery-model', 1000, 1000), 0);
    assert.equal(costUsd('local', 'anything', 1000, 1000), 0);
  });

  it('reads overrides from pricing.json and skips bad entries', () => {
    const home = mkdtempSync(join(tmpdir(), 'ab-price-'));
    try {
      writeFileSync(join(home, 'pricing.json'), JSON.stringify({ 'my-model': { in: 1, out: 3 }, 'list-model': [2, 4], broken: 'x' }));
      const o = readOverrides(home);
      assert.equal(costUsd('groq', 'my-model', 1_000_000, 0, o), 1);
      assert.equal(costUsd('groq', 'list-model', 0, 1_000_000, o), 4);
      assert.equal(o.broken, undefined);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('routing and helpers', () => {
  const ids = ['groq', 'openai'];
  it('sends the default chain for auto and a provider id to that provider', () => {
    assert.deepEqual(routeModel('auto', ids), {});
    assert.deepEqual(routeModel('groq', ids), { only: 'groq' });
    assert.deepEqual(routeModel('groq/llama-3', ids), { only: 'groq', model: 'llama-3' });
    assert.deepEqual(routeModel('gpt-4o', ids), { model: 'gpt-4o' });
  });

  it('reads the caller name from the headers and cleans it', () => {
    assert.equal(appName({ 'x-vvd-app': 'revue-de-presse' }), 'revue-de-presse');
    assert.equal(appName({ 'x-autobots-app': 'photo metadata' }), 'photo metadata');
    assert.equal(appName({}), '?');
    assert.equal(appName({ 'x-vvd-app': '<script>' }), 'script');
  });

  it('takes the last user message, showing images as [image]', () => {
    assert.equal(lastUserText([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }]), 'a');
    assert.equal(
      lastUserText([{ role: 'user', content: [{ type: 'text', text: 'describe' }, { type: 'image_url' }] }]),
      'describe [image_url]',
    );
  });

  it('builds the OpenAI completion and stream shapes', () => {
    const body = completionBody({ id: 'x', created: 1, model: 'm', message: { role: 'assistant', content: 'hi' }, tokensIn: 3, tokensOut: 2 });
    assert.equal(body.object, 'chat.completion');
    assert.equal(body.choices[0]!.finish_reason, 'stop');
    assert.deepEqual(body.usage, { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });

    const tool = completionBody({ id: 'y', created: 1, model: 'm', message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', function: { name: 'f', arguments: '{}' } }] } });
    assert.equal(tool.choices[0]!.finish_reason, 'tool_calls');
    assert.equal((tool.choices[0]!.message as { tool_calls: { type: string }[] }).tool_calls[0]!.type, 'function');

    const chunks = streamChunks({ id: 'x', created: 1, model: 'm', message: { role: 'assistant', content: 'hi' }, tokensIn: 1, tokensOut: 1, includeUsage: true }) as { choices: unknown[]; usage?: unknown }[];
    assert.equal(chunks.length, 4); // role, content, finish, usage
    assert.ok(chunks[3]!.usage);
  });
});

describe('request journal', () => {
  it('records a request from start to done, keeps totals per app and day, and survives a restart', () => {
    const home = mkdtempSync(join(tmpdir(), 'ab-journal-'));
    try {
      const j = new RequestJournal(home);
      const events: string[] = [];
      j.on('change', (ev: { type: string }) => events.push(ev.type));
      const e = j.begin({ app: 'demo', model: 'gpt-4o', stream: false, tools: false, preview: 'hello' });
      assert.equal(j.activeList().length, 1);
      j.note(e.id, 'groq: rate_limit; trying next');
      const done = j.finish(e.id, { status: 'ok', provider: 'openai', usedModel: 'gpt-4o', tokensIn: 100, tokensOut: 50, costUsd: 0.001 });
      assert.equal(done?.status, 'ok');
      assert.equal(j.activeList().length, 0);
      assert.deepEqual(events, ['start', 'note', 'done']);
      assert.equal(j.totalsFor().day.apps.demo?.requests, 1);
      assert.equal(j.totalsFor().day.all.tokensIn, 100);

      const again = new RequestJournal(home);
      assert.equal(again.recent.length, 1);
      assert.equal(again.recent[0]!.provider, 'openai');
      assert.equal(again.totalsFor().day.apps.demo?.costUsd, 0.001);
      assert.ok(readFileSync(join(home, 'requests.jsonl'), 'utf8').includes('"usedModel":"gpt-4o"'));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

// ───────── the endpoint, against a fake upstream provider ─────────

describe('OpenAI-compatible endpoint', () => {
  let upstream: Server;
  let gw: Server;
  let base: string;
  let gwBase: string;
  let journal: RequestJournal;
  let home: string;

  before(async () => {
    upstream = createServer(async (req, res) => {
      await readBody(req).catch(() => ({}));
      if (req.url?.startsWith('/bad/')) {
        res.writeHead(500, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'boom' } }));
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'hello from good' } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }));
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    const port = (upstream.address() as { port: number }).port;
    base = `http://127.0.0.1:${port}`;

    home = mkdtempSync(join(tmpdir(), 'ab-gw-'));
    mkdirSync(join(home, 'plugins'));
    writeFileSync(join(home, 'plugins', 'bad.mjs'), `export default { id: 'bad', name: 'Bad', vars: [], keyless: true, baseUrl: '${base}/bad/v1', model: 'bad-model', priority: 1 };\n`);
    writeFileSync(join(home, 'plugins', 'good.mjs'), `export default { id: 'good', name: 'Good', vars: [], keyless: true, baseUrl: '${base}/good/v1', model: 'good-model', priority: 2 };\n`);
    const registry = new Registry(home, builtin.map((b) => b.id));
    await registry.load();
    journal = new RequestJournal(home);
    const routes = gatewayRoutes({ r: { registry }, cfg: { home }, requests: journal } as never);
    gw = createServer(async (req, res) => {
      try {
        const url = new URL(req.url ?? '/', 'http://x');
        const body = req.method === 'POST' ? await readBody(req, 16_000_000) : {};
        const hit = matchRoute(routes, req.method as 'GET' | 'POST', url.pathname);
        if (!hit) return void res.writeHead(404).end('{}');
        await hit.route.handle({ req, res, url, path: url.pathname, params: hit.params, body });
      } catch (e) {
        res.writeHead(500).end(String(e));
      }
    });
    await new Promise<void>((r) => gw.listen(0, '127.0.0.1', () => r()));
    gwBase = `http://127.0.0.1:${(gw.address() as { port: number }).port}`;
  });

  after(async () => {
    gw.closeAllConnections();
    upstream.closeAllConnections();
    await new Promise((r) => gw.close(r));
    await new Promise((r) => upstream.close(r));
    rmSync(home, { recursive: true, force: true });
  });

  const post = (path: string, payload: unknown, headers: Record<string, string> = {}) =>
    fetch(gwBase + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(payload) });

  it('answers a chat call, failing over from a broken provider, and logs the call with its app', async () => {
    // Cloud providers only answer at urgency 100 (the escalation rule): these fakes are not local.
    const res = await post('/v1/chat/completions', { model: 'auto', messages: [{ role: 'user', content: 'say hi' }] }, { 'x-vvd-app': 'revue-de-presse', 'x-vvd-urgency': '100' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('x-autobots-provider'), 'good');
    const body = (await res.json()) as { choices: { message: { content: string } }[]; usage: { prompt_tokens: number } };
    assert.equal(body.choices[0]!.message.content, 'hello from good');
    assert.equal(body.usage.prompt_tokens, 7);

    const last = journal.recent.at(-1)!;
    assert.equal(last.app, 'revue-de-presse');
    assert.equal(last.status, 'ok');
    assert.equal(last.provider, 'good');
    assert.equal(last.preview, 'say hi');
    assert.equal(last.tokensOut, 3);
    assert.deepEqual(last.attempts.map((x) => [x.provider, x.outcome]), [['bad', 'error'], ['good', 'ok']]);
  });

  it('a cloud provider is not used below the urgency threshold, and the refusal says why', async () => {
    const res = await post('/v1/chat/completions', { model: 'auto', messages: [{ role: 'user', content: 'say hi' }] });
    assert.equal(res.status, 503);
    const body = (await res.json()) as { error: { message: string } };
    assert.match(body.error.message, /urgency 100 \(this request: 0\)/);
  });

  it('answers a streamed call as SSE chunks ending in [DONE]', async () => {
    const res = await post('/v1/chat/completions', { model: 'auto', stream: true, messages: [{ role: 'user', content: 'x' }] }, { 'x-vvd-urgency': '100' });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/event-stream/);
    const text = await res.text();
    assert.ok(text.includes('"content":"hello from good"'));
    assert.ok(text.trimEnd().endsWith('data: [DONE]'));
  });

  it('rejects a call without a model or messages, in the OpenAI error shape', async () => {
    const res = await post('/v1/chat/completions', { messages: [] });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    assert.equal(body.error.code, 'missing_model');
    assert.ok(body.error.message.length > 0);
  });

  it('lists the models of the providers', async () => {
    const body = (await (await fetch(gwBase + '/v1/models')).json()) as { object: string; data: { id: string }[] };
    assert.equal(body.object, 'list');
    assert.ok(body.data.some((m) => m.id === 'good-model'));
  });

  it('streams a request to /api/requests/stream as it starts and finishes', async () => {
    const stream = await fetch(gwBase + '/api/requests/stream');
    assert.match(stream.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = stream.body!.getReader();
    const decoder = new TextDecoder();
    let seen = '';
    const readUntil = async (needle: string) => {
      while (!seen.includes(needle)) {
        const { value, done } = await reader.read();
        if (done) break;
        seen += decoder.decode(value, { stream: true });
      }
      return seen.includes(needle);
    };
    assert.ok(await readUntil('event: snapshot'));
    void post('/v1/chat/completions', { model: 'auto', messages: [{ role: 'user', content: 'live' }] }, { 'x-vvd-app': 'live-check' });
    assert.ok(await readUntil('event: start'));
    assert.ok(await readUntil('event: done'));
    assert.ok(seen.includes('"app":"live-check"'));
    await reader.cancel();
  });

  it('reports the day totals on /api/requests', async () => {
    const body = (await (await fetch(gwBase + '/api/requests')).json()) as { totals: { day: { apps: Record<string, { requests: number }> } } };
    assert.ok((body.totals.day.apps['revue-de-presse']?.requests ?? 0) >= 1);
  });
});


// ───────── concurrency: queueing, spreading, and a limit that adapts ─────────

describe('provider lanes', () => {
  let upstream: Server;
  let base: string;
  let home: string;
  let inFlight = 0;
  let maxInFlight = 0;
  const hits: Record<string, number> = {};

  before(async () => {
    upstream = createServer(async (req, res) => {
      await readBody(req).catch(() => ({}));
      const who = req.url?.split('/')[1] ?? '';
      hits[who] = (hits[who] ?? 0) + 1;
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 120));
      inFlight--;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: `from ${who}` } }] }));
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;
    home = mkdtempSync(join(tmpdir(), 'ab-lanes-'));
    mkdirSync(join(home, 'plugins'));
    writeFileSync(join(home, 'plugins', 'one.mjs'), `export default { id: 'one', name: 'One', vars: [], keyless: true, baseUrl: '${base}/one/v1', model: 'm', priority: 10 };\n`);
    writeFileSync(join(home, 'plugins', 'two.mjs'), `export default { id: 'two', name: 'Two', vars: [], keyless: true, baseUrl: '${base}/two/v1', model: 'm', priority: 10 };\n`);
  });

  after(async () => {
    upstream.closeAllConnections();
    await new Promise((r) => upstream.close(r));
    rmSync(home, { recursive: true, force: true });
  });

  const msg = [{ role: 'user', content: 'hi' }];

  it('queues calls beyond a provider limit instead of sending them together', async () => {
    const registry = new Registry(home, [...builtin.map((b) => b.id), 'two']);
    await registry.load();
    maxInFlight = 0;
    const ac = new AbortController();
    const calls = [1, 2, 3].map(() => registry.chat(msg, [], ac.signal));
    await Promise.all(calls);
    // "one" is a local-looking address, so its limit starts at 1. The first success lifts it to 2, so at most two overlap.
    assert.ok(maxInFlight <= 2, `saw ${maxInFlight} at once`);
    const lane = registry.lanesView().find((l) => l.id === 'one')!;
    assert.equal(lane.inFlight, 0);
    assert.equal(lane.waiting, 0);
  });

  it('spreads calls across providers when the first one is busy', async () => {
    const registry = new Registry(home, [...builtin.map((b) => b.id)]);
    await registry.load();
    for (const k of Object.keys(hits)) delete hits[k];
    const ac = new AbortController();
    await Promise.all([registry.chat(msg, [], ac.signal), registry.chat(msg, [], ac.signal)]);
    assert.equal(hits.one, 1);
    assert.equal(hits.two, 1);
  });

  it('grows a provider limit after enough successes', async () => {
    const registry = new Registry(home, [...builtin.map((b) => b.id), 'two']);
    await registry.load();
    const ac = new AbortController();
    assert.equal(registry.lanesView().find((l) => l.id === 'one'), undefined);
    await registry.chat(msg, [], ac.signal);
    // One success at a limit of 1 lifts it to 2.
    assert.equal(registry.lanesView().find((l) => l.id === 'one')!.limit, 2);
  });
});

// ───────── routing: free providers before paid ones ─────────

describe('routing cost order', () => {
  it('answers from a free provider before a paid one, even when the paid one has the better priority', async () => {
    const upstream = createServer(async (req, res) => {
      await readBody(req).catch(() => ({}));
      const who = req.url?.split('/')[1] ?? '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: who } }] }));
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    const base = `http://127.0.0.1:${(upstream.address() as { port: number }).port}`;
    const home = mkdtempSync(join(tmpdir(), 'ab-cost-'));
    try {
      mkdirSync(join(home, 'plugins'));
      // "openai" with a priced model: paid. "freeprov" has no price: free. The paid one has the lower priority number.
      writeFileSync(join(home, 'plugins', 'paid.mjs'), `export default { id: 'openai', name: 'Paid', vars: [], keyless: true, baseUrl: '${base}/paid/v1', model: 'gpt-4o', priority: 1 };\n`);
      writeFileSync(join(home, 'plugins', 'free.mjs'), `export default { id: 'freeprov', name: 'Free', vars: [], keyless: true, baseUrl: '${base}/free/v1', model: 'some-model', priority: 50 };\n`);
      const registry = new Registry(home, builtin.map((b) => b.id));
      await registry.load();
      const out = await registry.chat([{ role: 'user', content: 'hi' }], [], new AbortController().signal);
      assert.equal(out.provider, 'freeprov');
    } finally {
      upstream.closeAllConnections();
      await new Promise((r) => upstream.close(r));
      rmSync(home, { recursive: true, force: true });
    }
  });
});
