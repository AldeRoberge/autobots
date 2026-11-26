import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../src/config.ts';
import { buildEngines } from '../src/engines.ts';
import { Registry } from '../src/providers/registry.ts';

// A stand-in for LM Studio's server with an LM Link device attached: lists models and answers chats,
// recording what each request asked for so the test can check the model and token that were sent.
let server: http.Server;
let base = '';
const seen: { url: string; model?: string; auth?: string }[] = [];

const VARS = ['LMLINK_BASE_URL', 'LMLINK_MODEL', 'LMLINK_API_KEY'];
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

test('lmlink is built in, but stays off until LMLINK_MODEL names the 4090 model', async () => {
  const reg = await registry();
  const v = reg.list().find((p) => p.id === 'lmlink');
  assert.ok(v, 'lmlink provider is registered');
  assert.equal(v.health.status, 'no-key');
  assert.deepEqual(v.missing, ['LMLINK_MODEL']);
  assert.ok(!reg.usable().some((p) => p.id === 'lmlink'));
  assert.match(reg.unavailableFor('lmlink') ?? '', /needs LMLINK_MODEL/);
});

test('defaults to the local LM Studio server, which forwards to the linked device', async () => {
  const reg = await registry({ lmlink: { vars: { LMLINK_MODEL: 'qwen3-coder-30b' } } });
  const p = reg.usable().find((x) => x.id === 'lmlink');
  assert.ok(p);
  assert.equal(p.baseUrl, 'http://localhost:1234/v1');
  assert.equal(p.model, 'qwen3-coder-30b');
  assert.equal(p.key, '');
  assert.ok(!p.autoModel, 'never guesses the model from whatever is loaded locally');
});

test('chats with the configured model at the configured endpoint, sending the optional token', async () => {
  const reg = await registry({ lmlink: { vars: { LMLINK_BASE_URL: base, LMLINK_MODEL: 'qwen3-coder-30b', LMLINK_API_KEY: 'tok-123' } } });
  const { message, provider } = await reg.chat([{ role: 'user', content: 'hi' }], [], sig(), undefined, undefined, 'lmlink');
  assert.equal(provider, 'lmlink');
  assert.equal(message.content, 'from qwen3-coder-30b');
  assert.deepEqual(seen, [{ url: '/v1/chat/completions', model: 'qwen3-coder-30b', auth: 'Bearer tok-123' }]);
});

test('environment variables override keys.json, and no token means no auth header', async () => {
  process.env.LMLINK_BASE_URL = base;
  process.env.LMLINK_MODEL = 'env-model';
  try {
    const reg = await registry({ lmlink: { vars: { LMLINK_BASE_URL: 'http://nowhere.invalid/v1', LMLINK_MODEL: 'file-model' } } });
    const { message } = await reg.chat([{ role: 'user', content: 'hi' }], [], sig(), undefined, undefined, 'lmlink');
    assert.equal(message.content, 'from env-model');
    assert.equal(seen[0]?.auth, undefined);
  } finally {
    delete process.env.LMLINK_BASE_URL;
    delete process.env.LMLINK_MODEL;
  }
});

test('a model picked in the dashboard also turns it on', async () => {
  const reg = await registry({ lmlink: { vars: { LMLINK_BASE_URL: base }, model: 'qwen3-coder-30b' } });
  assert.ok(reg.usable().some((p) => p.id === 'lmlink'));
  assert.deepEqual((await reg.models('lmlink')).models, ['local-small', 'qwen3-coder-30b']);
});

test('the lmlink engine is in the default order and is pinned to the lmlink provider', async () => {
  const cfg = loadConfig(home());
  assert.deepEqual(cfg.engines.order, ['claude', 'codex', 'lmlink', 'bionic', 'api']);

  const off = buildEngines(cfg, await registry()).get('lmlink');
  assert.ok(off);
  assert.match(off.unavailable() ?? '', /needs LMLINK_MODEL/);

  const on = buildEngines(cfg, await registry({ lmlink: { vars: { LMLINK_BASE_URL: base, LMLINK_MODEL: 'qwen3-coder-30b' } } })).get('lmlink');
  assert.equal(on?.unavailable(), null);
});
