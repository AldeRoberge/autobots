import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { builtin } from '../src/providers/builtin.ts';
import { Registry } from '../src/providers/registry.ts';

// The hosted providers added together: each id, its key variable, its OpenAI-compatible base URL and default model.
const HOSTED = [
  { id: 'ollamacloud', key: 'OLLAMA_API_KEY', baseUrl: 'https://ollama.com/v1', model: 'glm-5.2' },
  { id: 'modelscope', key: 'MODELSCOPE_API_KEY', baseUrl: 'https://api-inference.modelscope.ai/v1', model: 'Qwen/Qwen3.5-397B-A17B' },
  { id: 'siliconflow', key: 'SILICONFLOW_API_KEY', baseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen3-8B' },
  { id: 'requesty', key: 'REQUESTY_API_KEY', baseUrl: 'https://router.requesty.ai/v1', model: 'nvidia/nemotron-3-ultra-550b-a55b' },
  { id: 'meganova', key: 'MEGANOVA_API_KEY', baseUrl: 'https://api.meganova.ai/v1', model: 'mistralai/Mistral-Small-3.2-24B-Instruct-2506' },
  { id: 'pollinations', key: 'POLLINATIONS_API_KEY', baseUrl: 'https://gen.pollinations.ai/v1', model: 'qwen-coder' },
];

// A stand-in OpenAI-compatible server that records the model and auth header of each request.
let server: http.Server;
let base = '';
const seen: { url: string; model?: string; auth?: string }[] = [];

const VARS = [...HOSTED.map((h) => h.key), 'OLLAMA_BASE_URL', 'OLLAMA_MODEL', 'MODELSCOPE_BASE_URL', 'SILICONFLOW_BASE_URL'];
const savedEnv = Object.fromEntries(VARS.map((k) => [k, process.env[k]]));
const homes: string[] = [];

before(async () => {
  for (const k of VARS) delete process.env[k];
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'application/json' });
      const auth = req.headers.authorization;
      if (req.url?.endsWith('/models')) {
        seen.push({ url: req.url, ...(auth ? { auth } : {}) });
        return void res.end(JSON.stringify({ data: [{ id: 'nomic-embed-text' }, { id: 'qwen3-coder:30b' }] }));
      }
      const model = (JSON.parse(body) as { model: string }).model;
      seen.push({ url: req.url ?? '', model, ...(auth ? { auth } : {}) });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: `from ${model}` } }] }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
});

beforeEach(() => (seen.length = 0));

after(() => {
  for (const k of VARS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  server.closeAllConnections();
  server.close();
  for (const h of homes) rmSync(h, { recursive: true, force: true });
});

async function registry(keys?: unknown): Promise<Registry> {
  const h = mkdtempSync(join(tmpdir(), 'autobots-providers-'));
  homes.push(h);
  if (keys !== undefined) writeFileSync(join(h, 'keys.json'), JSON.stringify(keys));
  const reg = new Registry(h);
  await reg.load();
  return reg;
}

const sig = () => new AbortController().signal;

test('each hosted provider waits for its key, then uses its documented endpoint and default model', async () => {
  let reg = await registry();
  for (const h of HOSTED) {
    const p = reg.list().find((x) => x.id === h.id);
    assert.ok(p, `${h.id} is built in`);
    assert.equal(p.health.status, 'no-key', `${h.id} needs a key`);
    assert.deepEqual(p.missing, [h.key]);
  }
  reg = await registry(Object.fromEntries(HOSTED.map((h) => [h.id, { vars: { [h.key]: `k-${h.id}` } }])));
  for (const h of HOSTED) {
    const r = reg.usable().find((x) => x.id === h.id);
    assert.ok(r, `${h.id} is usable once its key is set`);
    assert.equal(r.baseUrl, h.baseUrl);
    assert.equal(r.model, h.model);
    assert.equal(r.key, `k-${h.id}`);
    assert.ok(!r.autoModel, `${h.id} is pinned to a model, not whatever is listed first`);
  }
});

test('new providers keep keys out of code and fit the plugin contract', () => {
  const ids = builtin.map((b) => b.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const h of HOSTED) {
    const p = builtin.find((b) => b.id === h.id)!;
    assert.ok(/^[a-z0-9_-]+$/.test(p.id));
    assert.ok(!p.keyless && p.vars.length === 1, `${h.id} reads one key variable`);
    assert.match(p.baseUrl, /^https:\/\//, `${h.id} is called over HTTPS`);
    assert.ok(!p.headers && !p.extraBody, `${h.id} sends nothing beyond the key`);
    assert.match(p.signup ?? '', /^https:\/\//, `${h.id} says where to get a key`);
    assert.ok(!p.fallbackModels?.includes(p.model), `${h.id} does not list its default model as a fallback`);
  }
});

test('the region of ModelScope and SiliconFlow is one setting away', async () => {
  const reg = await registry({
    modelscope: { vars: { MODELSCOPE_API_KEY: 'k', MODELSCOPE_BASE_URL: 'https://api-inference.modelscope.cn/v1' } },
    siliconflow: { vars: { SILICONFLOW_API_KEY: 'k', SILICONFLOW_BASE_URL: 'https://api.siliconflow.com/v1' } },
  });
  assert.equal(reg.usable().find((x) => x.id === 'modelscope')?.baseUrl, 'https://api-inference.modelscope.cn/v1');
  assert.equal(reg.usable().find((x) => x.id === 'siliconflow')?.baseUrl, 'https://api.siliconflow.com/v1');
});

test('a hosted provider sends its key as a bearer token to /chat/completions', async () => {
  const reg = await registry({ modelscope: { vars: { MODELSCOPE_API_KEY: 'ms-secret', MODELSCOPE_BASE_URL: base } } });
  const { message, provider } = await reg.chat([{ role: 'user', content: 'hi' }], [], sig(), undefined, undefined, 'modelscope');
  assert.equal(provider, 'modelscope');
  assert.equal(message.content, 'from Qwen/Qwen3.5-397B-A17B');
  assert.deepEqual(seen, [{ url: '/v1/chat/completions', model: 'Qwen/Qwen3.5-397B-A17B', auth: 'Bearer ms-secret' }]);
});

test('local Ollama needs no key and uses the model it has loaded, skipping embedding models', async () => {
  let reg = await registry();
  const p = reg.usable().find((x) => x.id === 'ollama');
  assert.ok(p, 'usable out of the box');
  assert.equal(p.baseUrl, 'http://localhost:11434/v1');
  assert.ok(p.autoModel);

  reg = await registry({ ollama: { vars: { OLLAMA_BASE_URL: base } } });
  const { message } = await reg.chat([{ role: 'user', content: 'hi' }], [], sig(), undefined, undefined, 'ollama');
  assert.equal(message.content, 'from qwen3-coder:30b');
  assert.ok(seen.every((s) => !s.auth), 'no auth header to a local server');
});

test('OLLAMA_MODEL pins the local model', async () => {
  process.env.OLLAMA_MODEL = 'llama3.3:70b';
  try {
    const reg = await registry({ ollama: { vars: { OLLAMA_BASE_URL: base } } });
    const r = reg.usable().find((x) => x.id === 'ollama');
    assert.equal(r?.model, 'llama3.3:70b');
    assert.ok(!r?.autoModel);
  } finally {
    delete process.env.OLLAMA_MODEL;
  }
});
