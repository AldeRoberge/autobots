import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { chat, detectModel } from '../src/providers/client.ts';
import type { Resolved } from '../src/providers/types.ts';

// A local OpenAI-compatible server that lists models and echoes back the model each chat request asked for.
let server: http.Server;
let base = '';

before(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    if (req.url?.endsWith('/models')) return void res.end(JSON.stringify({ data: [{ id: 'text-embedding-nomic' }, { id: 'loaded-model-a' }] }));
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: (JSON.parse(body) as { model: string }).model } }] })));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
});
after(() => server.close());

const prov = (extra: Partial<Resolved> = {}): Resolved => ({ id: 'bionic', name: 'Bionic', baseUrl: base, model: 'configured-model', key: '', priority: 10, ...extra });

test('detectModel picks the first non-embedding model the server lists', async () => {
  assert.equal(await detectModel(prov(), new AbortController().signal), 'loaded-model-a');
});

test('autoModel sends the detected model; without it the configured model is used', async () => {
  const sig = new AbortController().signal;
  assert.equal((await chat(prov({ autoModel: true }), [], [], sig)).content, 'loaded-model-a');
  assert.equal((await chat(prov(), [], [], sig)).content, 'configured-model');
});

test('detectModel falls back to the configured model when the server is unreachable', async () => {
  const dead = prov({ baseUrl: 'http://127.0.0.1:1/v1', model: 'configured-model' });
  assert.equal(await detectModel(dead, new AbortController().signal), 'configured-model');
});
