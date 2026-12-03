import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry, matchModel } from '../src/providers/registry.ts';

// A stand-in provider that serves only `deepseek/deepseek-chat` and the default `house-model`.
let server: http.Server;
let base = '';
const tried: string[] = [];
const home = mkdtempSync(join(tmpdir(), 'heal-'));

before(async () => {
  process.env.OLLAMA_BASE_URL = '';
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const ok = { 'content-type': 'application/json' };
      if (req.url?.endsWith('/models')) return void res.writeHead(200, ok).end(JSON.stringify({ data: [{ id: 'deepseek/deepseek-chat-v2.5' }, { id: 'deepseek/deepseek-chat' }, { id: 'house-model' }] }));
      const model = (JSON.parse(body) as { model: string }).model;
      tried.push(model);
      if (model !== 'deepseek/deepseek-chat' && model !== 'house-model') {
        res.writeHead(400, { 'content-type': 'application/json' });
        return void res.end(JSON.stringify({ error: { message: `Invalid model id: ${model}` } }));
      }
      res.writeHead(200, ok).end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: `from ${model}` } }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
});
after(() => {
  server.closeAllConnections();
  server.close();
  rmSync(home, { recursive: true, force: true });
});

test('matchModel finds the catalog id for a bare model name', () => {
  assert.equal(matchModel('deepseek-chat', ['deepseek/deepseek-chat-v2.5', 'deepseek/deepseek-chat']), 'deepseek/deepseek-chat');
  assert.equal(matchModel('Qwen3', ['qwen3:free']), 'qwen3:free');
  assert.equal(matchModel('x', ['text-embed-x']), undefined);
});

test('an unknown model id is healed from the catalog, remembered, and never holds the provider', async () => {
  const reg = new Registry(home);
  await reg.load();
  const priv = reg as unknown as { entries: Map<string, { plugin: { baseUrl: string; model: string; keyless?: boolean; autoModel?: boolean; fallbackModels?: string[] } }> };
  const e = priv.entries.get('llm7')!;
  e.plugin.baseUrl = base;
  e.plugin.model = 'house-model';
  e.plugin.fallbackModels = [];
  const run = () => reg.chat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, () => {}, undefined, 'llm7', 'deepseek-chat');
  const a = await run();
  assert.equal(a.use?.model, 'deepseek/deepseek-chat');
  tried.length = 0;
  const b = await run();
  assert.equal(b.use?.model, 'deepseek/deepseek-chat');
  assert.deepEqual(tried, ['deepseek/deepseek-chat'], 'second call goes straight to the remembered id');
  assert.equal(reg.list().find((p) => p.id === 'llm7')!.health.holdUntil, undefined);
});

test('a model the catalog does not have falls back to the provider default without a hold', async () => {
  const reg = new Registry(home);
  await reg.load();
  const e = (reg as unknown as { entries: Map<string, { plugin: { baseUrl: string; model: string; fallbackModels?: string[] } }> }).entries.get('llm7')!;
  e.plugin.baseUrl = base;
  e.plugin.model = 'house-model';
  e.plugin.fallbackModels = [];
  const r = await reg.chat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, () => {}, undefined, 'llm7', 'no-such-thing');
  assert.equal(r.use?.model, 'house-model');
});
