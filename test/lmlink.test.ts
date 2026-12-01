import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { buildEngines } from '../src/engines.ts';
import { Registry } from '../src/providers/registry.ts';

// A stand-in for Bionic's local model API, which answers for every computer joined by LM Link: lists models and answers chats,
// recording what each request asked for so the test can check the model and headers that were sent.
let server: http.Server;
let base = '';
const seen: { url: string; model?: string; auth?: string }[] = [];

const VARS = ['LMLINK_BASE_URL', 'LMLINK_MODEL', 'BIONIC_BASE_URL', 'BIONIC_MODEL'];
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
        return void res.end(JSON.stringify({ data: [{ id: 'local-small' }, { id: 'qwen3-coder-30b' }] }));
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

function home(keys?: unknown): string {
  const h = mkdtempSync(join(tmpdir(), 'autobots-lmlink-'));
  homes.push(h);
  if (keys !== undefined) writeFileSync(join(h, 'keys.json'), JSON.stringify(keys));
  return h;
}

async function registry(keys?: unknown): Promise<Registry> {
  const reg = new Registry(home(keys));
  await reg.load();
  return reg;
}

const sig = () => new AbortController().signal;

test('lmlink defaults to Bionic\'s server and the 4090 model, with nothing to configure', async () => {
  const reg = await registry();
  const p = reg.usable().find((x) => x.id === 'lmlink');
  const b = reg.usable().find((x) => x.id === 'bionic');
  assert.ok(p && b, 'both providers are usable out of the box');
  assert.equal(p.baseUrl, b.baseUrl, 'same Bionic server as the bionic provider');
  assert.equal(p.baseUrl, 'http://localhost:1235/v1');
  assert.equal(p.model, 'qwen/qwen3.8-27b');
  assert.ok(!p.autoModel, 'never takes whatever model this computer has loaded');
  assert.ok(p.priority < b.priority, 'the 4090 is tried before the local model');
});

test('BIONIC_BASE_URL moves lmlink too; LMLINK_BASE_URL wins over it', async () => {
  process.env.BIONIC_BASE_URL = base;
  try {
    let reg = await registry();
    assert.equal(reg.usable().find((x) => x.id === 'lmlink')?.baseUrl, base);
    reg = await registry({ lmlink: { vars: { LMLINK_BASE_URL: 'http://127.0.0.1:9/v1' } } });
    assert.equal(reg.usable().find((x) => x.id === 'lmlink')?.baseUrl, 'http://127.0.0.1:9/v1');
  } finally {
    delete process.env.BIONIC_BASE_URL;
  }
});

test('chats through Bionic asking for the 4090 model, with no auth header', async () => {
  const reg = await registry({ lmlink: { vars: { LMLINK_BASE_URL: base } } });
  const { message, provider } = await reg.chat([{ role: 'user', content: 'hi' }], [], sig(), undefined, undefined, 'lmlink');
  assert.equal(provider, 'lmlink');
  assert.equal(message.content, 'from qwen/qwen3.8-27b');
  assert.deepEqual(seen, [{ url: '/v1/chat/completions', model: 'qwen/qwen3.8-27b' }]);
});

test('LMLINK_MODEL in the environment overrides keys.json and the default', async () => {
  process.env.LMLINK_MODEL = 'env-model';
  try {
    const reg = await registry({ lmlink: { vars: { LMLINK_BASE_URL: base, LMLINK_MODEL: 'file-model' } } });
    const { message } = await reg.chat([{ role: 'user', content: 'hi' }], [], sig(), undefined, undefined, 'lmlink');
    assert.equal(message.content, 'from env-model');
  } finally {
    delete process.env.LMLINK_MODEL;
  }
});

test('a model picked in the dashboard is used, from the list Bionic serves', async () => {
  const reg = await registry({ lmlink: { vars: { LMLINK_BASE_URL: base }, model: 'qwen3-coder-30b' } });
  assert.equal(reg.usable().find((x) => x.id === 'lmlink')?.model, 'qwen3-coder-30b');
  assert.deepEqual((await reg.models('lmlink')).models, ['local-small', 'qwen3-coder-30b']);
});

test('the lmlink engine is in the default order and is pinned to the lmlink provider', async () => {
  const cfg = loadConfig(home());
  assert.deepEqual(cfg.engines.order, ['claude', 'codex', 'antigravity', 'lmlink', 'bionic', 'api']);
  const engine = buildEngines(cfg, await registry({ lmlink: { vars: { LMLINK_BASE_URL: base } } })).get('lmlink');
  assert.equal(engine?.unavailable(), null);
  const off = buildEngines(cfg, await (async () => {
    const r = new Registry(home(), ['lmlink']);
    await r.load();
    return r;
  })()).get('lmlink');
  assert.match(off?.unavailable() ?? '', /disabled/);
});
