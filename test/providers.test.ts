import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { extractJson, extractList } from '../src/brain.ts';
import { tomlValue } from '../src/engines.ts';
import { builtin } from '../src/providers/builtin.ts';
import { chat, ping } from '../src/providers/client.ts';
import { Ops } from '../src/ops.ts';
import { Registry } from '../src/providers/registry.ts';
import { ProviderError, type Resolved } from '../src/providers/types.ts';
import { scanDiff } from '../src/attempt.ts';

// ───────────────────────── fake OpenAI-compatible server ─────────────────────────
// Scenario is the first path segment: /v1/<scenario>/chat/completions or /v1/<scenario>/models.

let server: http.Server;
let port = 0;

function send(res: http.ServerResponse, status: number, body: string, headers: Record<string, string> = {}) {
  res.writeHead(status, { 'content-type': 'application/json', ...headers });
  res.end(body);
}

function route(res: http.ServerResponse, scenario: string, kind: string) {
  switch (scenario) {
    case 'auth':
      return send(res, 401, '{"error":"invalid api key"}');
    case 'rate':
      return send(res, 429, '{"error":"slow down"}', { 'retry-after': '7' });
    case 'quota':
      return send(res, 429, '{"error":"You exceeded your current quota"}');
    case 'server':
      return send(res, 500, 'boom');
    case 'notfound':
      return send(res, 404, '{"error":"model not found"}');
    case 'hang':
      return; // never answers
    case 'parts':
      return send(res, 200, JSON.stringify({ choices: [{ message: { role: 'assistant', content: [{ type: 'thinking', thinking: '[0]' }, { type: 'text', text: '{"a":' }, { type: 'text', text: '1}' }] } }] }));
    case 'ok':
      return kind === 'models'
        ? send(res, 200, '{"data":[]}')
        : send(res, 200, JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'hi' } }] }));
    default:
      return send(res, 404, 'unknown scenario');
  }
}

function startServer(): Promise<http.Server> {
  return new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      const m = /^\/v1\/(\w+)\/(chat\/completions|models)$/.exec(req.url ?? '');
      req.resume();
      req.on('end', () => {
        if (!m) return send(res, 404, 'no route');
        route(res, m[1]!, m[2]!);
      });
    });
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}

const url = (scenario: string) => `http://127.0.0.1:${port}/v1/${scenario}`;
const resolved = (baseUrl: string): Resolved => ({ id: 't', name: 'T', baseUrl, model: 'm', key: 'k', priority: 1 });
const msgs = [{ role: 'user', content: 'hi' }];

async function providerError(p: Resolved, signal: AbortSignal = new AbortController().signal): Promise<ProviderError> {
  try {
    await chat(p, msgs, [], signal);
  } catch (e) {
    assert.ok(e instanceof ProviderError, `expected ProviderError, got ${String(e)}`);
    return e;
  }
  assert.fail('chat unexpectedly succeeded');
}

// ───────────────────────── temp homes and plugin files ─────────────────────────

const homes: string[] = [];
function makeHome(files: Record<string, string>, keys?: unknown): string {
  const home = mkdtempSync(join(tmpdir(), 'autobots-providers-'));
  homes.push(home);
  mkdirSync(join(home, 'plugins'));
  for (const [name, src] of Object.entries(files)) writeFileSync(join(home, 'plugins', name), src);
  if (keys !== undefined) writeFileSync(join(home, 'keys.json'), JSON.stringify(keys));
  return home;
}

function plugin(p: Record<string, unknown>): string {
  return `export default ${JSON.stringify(p)};\n`;
}

// Credentials come from env first; keep the test independent of the developer's shell.
const ENV = ['GROQ_API_KEY', 'CLOUDFLARE_AI_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'];
const savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

before(async () => {
  for (const k of ENV) delete process.env[k];
  server = await startServer();
  port = (server.address() as { port: number }).port;
});

after(() => {
  for (const k of ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  server?.closeAllConnections();
  server?.close();
  for (const h of homes) rmSync(h, { recursive: true, force: true });
});

// ───────────────────────── (1) plugin loading ─────────────────────────

describe('registry.load plugin discovery', () => {
  test('loads valid plugins and records broken ones without throwing', async () => {
    const home = makeHome({
      'test.mjs': plugin({ id: 'fake', name: 'Fake', vars: [], keyless: true, baseUrl: url('ok'), model: 'm', priority: 1 }),
      'second.mjs': plugin({ id: 'fake2', name: 'Fake 2', vars: [], keyless: true, baseUrl: url('ok'), model: 'm', priority: 2 }),
      'broken.mjs': 'export default {\n', // syntax error
      'shape.mjs': plugin({ id: 'Bad Id!', name: 'x', baseUrl: 'x', model: 'x', vars: [] }), // invalid id
    });
    const reg = new Registry(home);
    await reg.load();

    const plugins = reg.list().filter((p) => p.source === 'plugin').map((p) => p.id).sort();
    assert.deepEqual(plugins, ['fake', 'fake2']);
    assert.deepEqual(reg.loadErrors.map((e) => e.file).sort(), ['broken.mjs', 'shape.mjs']);
    assert.ok(reg.loadErrors.every((e) => e.message.length > 0));
  });
});

// ───────────────────────── (2) error classification ─────────────────────────

describe('provider HTTP errors', () => {
  test('401 -> auth', async () => {
    const e = await providerError(resolved(url('auth')));
    assert.equal(e.kind, 'auth');
    assert.equal(e.status, 401);
  });

  test('429 with Retry-After: 7 -> rate_limit with retryAfterMs 7000', async () => {
    const e = await providerError(resolved(url('rate')));
    assert.equal(e.kind, 'rate_limit');
    assert.equal(e.status, 429);
    assert.equal(e.retryAfterMs, 7000);
  });

  test('429 whose body mentions quota -> quota', async () => {
    const e = await providerError(resolved(url('quota')));
    assert.equal(e.kind, 'quota');
    assert.equal(e.status, 429);
  });

  test('500 -> server', async () => {
    const e = await providerError(resolved(url('server')));
    assert.equal(e.kind, 'server');
    assert.equal(e.status, 500);
  });

  test('404 -> bad_request', async () => {
    const e = await providerError(resolved(url('notfound')));
    assert.equal(e.kind, 'bad_request');
    assert.equal(e.status, 404);
  });

  test('hung server with an aborted signal -> aborted', async () => {
    const ac = new AbortController();
    const pending = providerError(resolved(url('hang')), ac.signal);
    setTimeout(() => ac.abort(), 50);
    const e = await pending;
    assert.equal(e.kind, 'aborted');
    assert.equal(e.failover, false);
  });

  test('refused connection -> network', async () => {
    const tmp = http.createServer();
    await new Promise<void>((r) => tmp.listen(0, '127.0.0.1', () => r()));
    const deadPort = (tmp.address() as { port: number }).port;
    await new Promise<void>((r) => tmp.close(() => r()));
    const e = await providerError(resolved(`http://127.0.0.1:${deadPort}/v1`));
    assert.equal(e.kind, 'network');
    assert.equal(e.message, `connection refused at 127.0.0.1:${deadPort}`);
  });

  test('content sent as a list of parts arrives as one string', async () => {
    const m = await chat(resolved(url('parts')), msgs, [], new AbortController().signal);
    assert.equal(m.content, '{"a":1}');
  });

  test('successful chat returns the assistant message', async () => {
    const m = await chat(resolved(url('ok')), msgs, [], new AbortController().signal);
    assert.equal(m.content, 'hi');
  });

  test('ping succeeds on /models 200 and classifies a 401', async () => {
    await ping(resolved(url('ok')), new AbortController().signal);
    try {
      await ping(resolved(url('auth')), new AbortController().signal);
      assert.fail('ping should have thrown');
    } catch (e) {
      assert.ok(e instanceof ProviderError);
      assert.equal(e.kind, 'auth');
    }
  });
});

// ───────────────────────── (3) failover and health ─────────────────────────

describe('registry.chat failover', () => {
  test('429 from fake fails over to fake2, and fake is held afterwards', async () => {
    const home = makeHome({
      'test.mjs': plugin({ id: 'fake', name: 'Fake', vars: [], keyless: true, baseUrl: url('rate'), model: 'm', priority: 1 }),
      'second.mjs': plugin({ id: 'fake2', name: 'Fake 2', vars: [], keyless: true, baseUrl: url('ok'), model: 'm', priority: 2 }),
    });
    const reg = new Registry(home);
    await reg.load();

    const notes: string[] = [];
    const out = await reg.chat(msgs, [], new AbortController().signal, (s) => notes.push(s));
    assert.equal(out.provider, 'fake2');
    assert.equal(out.message.content, 'hi');
    assert.ok(notes.some((n) => n.startsWith('fake: rate_limit')), `notes: ${notes.join(' | ')}`);

    const list = reg.list();
    const fake = list.find((p) => p.id === 'fake')!;
    assert.equal(fake.health.status, 'error');
    assert.equal(fake.health.lastError?.kind, 'rate_limit');
    assert.ok((fake.health.holdUntil ?? 0) > Date.now(), 'fake should be held');

    assert.equal(list.find((p) => p.id === 'fake2')!.health.status, 'ok');

    const usable = reg.usable().map((r) => r.id);
    assert.ok(!usable.includes('fake'), 'held provider must not be usable');
    assert.ok(usable.includes('fake2'));
  });
});

describe('registry calls on the Activity page', () => {
  test('a model call is listed while it waits, nested under the work that asked, and ends with who answered', async () => {
    const home = makeHome({
      'test.mjs': plugin({ id: 'fake', name: 'Fake', vars: [], keyless: true, baseUrl: url('rate'), model: 'm', priority: 1 }),
      'second.mjs': plugin({ id: 'fake2', name: 'Fake 2', vars: [], keyless: true, baseUrl: url('ok'), model: 'm', priority: 2 }),
    });
    const reg = new Registry(home);
    await reg.load();
    const ops = (reg.ops = new Ops());
    const steps: string[] = [];
    ops.on('change', () => {
      const call = ops.list().find((o) => o.kind === 'provider');
      if (call && steps.at(-1) !== call.step) steps.push(call.step);
    });
    await ops.run({ kind: 'scout', title: 'Scout for ideas', project: 'Hexalt', step: 'proposing' }, async (scout) => {
      await reg.chat(msgs, [], new AbortController().signal);
      const [done] = ops.recent();
      assert.equal(done!.kind, 'provider');
      assert.equal(done!.parent, scout.id);
      assert.equal(done!.project, 'Hexalt');
      assert.equal(done!.outcome, 'ok');
      assert.equal(done!.note, 'answered by fake2');
    });
    assert.equal(steps[0], 'waiting for Fake (m)');
    assert.ok(steps.some((s) => s.startsWith('fake: rate_limit')), steps.join(' | '));
    assert.ok(steps.includes('waiting for Fake 2 (m)'), steps.join(' | '));
  });

  test('a call that hangs stays listed until it is aborted, then ends as cancelled', async () => {
    const home = makeHome({ 'test.mjs': plugin({ id: 'slow', name: 'Slow', vars: [], keyless: true, baseUrl: url('hang'), model: 'm', priority: 1 }) });
    const reg = new Registry(home, builtin.map((b) => b.id));
    await reg.load();
    const ops = (reg.ops = new Ops());
    const ac = new AbortController();
    const call = reg.chat(msgs, [], ac.signal).catch((e) => e);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(ops.list().map((o) => [o.kind, o.step]), [['provider', 'waiting for Slow (m)']]);
    ac.abort();
    await call;
    assert.deepEqual(ops.list(), []);
    assert.equal(ops.recent()[0]!.outcome, 'cancelled');
  });

  test('a probe is listed with the providers it still waits for', async () => {
    const home = makeHome({ 'test.mjs': plugin({ id: 'okp', name: 'Okay', vars: [], keyless: true, baseUrl: url('ok'), model: 'm', priority: 1 }) });
    const reg = new Registry(home, builtin.map((b) => b.id));
    await reg.load();
    const ops = (reg.ops = new Ops());
    const seen: string[] = [];
    ops.on('change', () => seen.push(...ops.list().map((o) => `${o.title}: ${o.step}`)));
    await reg.probe();
    assert.equal(seen[0], 'Check the model providers: waiting for Okay');
    assert.equal(ops.recent()[0]!.kind, 'probe');
  });
});

// ───────────────────────── (4) credentials and disabled providers ─────────────────────────

describe('credentials', () => {
  test('groq is no-key until keys.json provides GROQ_API_KEY', async () => {
    const home = makeHome({});
    const reg = new Registry(home);
    await reg.load();

    const groq = reg.list().find((p) => p.id === 'groq')!;
    assert.equal(groq.health.status, 'no-key');
    assert.deepEqual(groq.missing, ['GROQ_API_KEY']);
    assert.ok(!reg.usable().some((r) => r.id === 'groq'));

    writeFileSync(join(home, 'keys.json'), JSON.stringify({ groq: { vars: { GROQ_API_KEY: 'x' } } }));
    await reg.load();

    const after = reg.list().find((p) => p.id === 'groq')!;
    assert.notEqual(after.health.status, 'no-key');
    assert.deepEqual(after.missing, []);
    assert.equal(reg.usable().find((r) => r.id === 'groq')?.key, 'x');
  });

  test('cloudflare baseUrl placeholder is filled from keys.json vars', async () => {
    const home = makeHome({}, { cloudflare: { vars: { CLOUDFLARE_AI_TOKEN: 't', CLOUDFLARE_ACCOUNT_ID: 'acc1' } } });
    const reg = new Registry(home);
    await reg.load();
    const cf = reg.usable().find((r) => r.id === 'cloudflare');
    assert.equal(cf?.baseUrl, 'https://api.cloudflare.com/client/v4/accounts/acc1/ai/v1');
    assert.equal(cf?.key, 't');
  });

  test('gemini also takes GOOGLE_API_KEY, the name Google SDKs use', async () => {
    const home = makeHome({}, { gemini: { vars: { GOOGLE_API_KEY: 'g-key' } } });
    const reg = new Registry(home);
    await reg.load();
    const gem = reg.list().find((p) => p.id === 'gemini')!;
    assert.deepEqual(gem.missing, []);
    assert.equal(reg.usable().find((r) => r.id === 'gemini')?.key, 'g-key');
  });

  test('gemini with no key still names GEMINI_API_KEY as missing', async () => {
    const home = makeHome({});
    const reg = new Registry(home);
    await reg.load();
    assert.deepEqual(reg.list().find((p) => p.id === 'gemini')!.missing, ['GEMINI_API_KEY']);
  });

  test('disabled providers report disabled and are not usable', async () => {
    const home = makeHome({}, { groq: { vars: { GROQ_API_KEY: 'x' } } });
    const reg = new Registry(home, ['groq']);
    await reg.load();
    assert.equal(reg.list().find((p) => p.id === 'groq')!.health.status, 'disabled');
    assert.ok(!reg.usable().some((r) => r.id === 'groq'));
  });
});

// ───────────────────────── (5) probe ─────────────────────────

describe('registry.probe', () => {
  test('marks a provider ok with latency when /models answers 200', async () => {
    const home = makeHome({
      'test.mjs': plugin({ id: 'fake', name: 'Fake', vars: [], keyless: true, baseUrl: url('ok'), model: 'm', priority: 1 }),
    });
    const reg = new Registry(home);
    await reg.load();
    await reg.probe('fake');
    const h = reg.list().find((p) => p.id === 'fake')!.health;
    assert.equal(h.status, 'ok');
    assert.equal(typeof h.latencyMs, 'number');
    assert.ok(h.latencyMs! >= 0);
    assert.ok(h.lastOkAt !== undefined);
  });

  test('marks a provider error when /models answers 401', async () => {
    const home = makeHome({
      'test.mjs': plugin({ id: 'fake', name: 'Fake', vars: [], keyless: true, baseUrl: url('auth'), model: 'm', priority: 1 }),
    });
    const reg = new Registry(home);
    await reg.load();
    await reg.probe('fake');
    const h = reg.list().find((p) => p.id === 'fake')!.health;
    assert.equal(h.status, 'error');
    assert.equal(h.lastError?.kind, 'auth');
  });
});

// ───────────────────────── (6) extractJson ─────────────────────────

describe('extractJson', () => {
  test('reads JSON inside prose and a ```json fence', () => {
    const v = extractJson<{ a: number; b: number[] }>('Sure, here it is:\n```json\n{"a":1,"b":[2]}\n```\nLet me know.');
    assert.deepEqual(v, { a: 1, b: [2] });
  });

  test('ignores trailing text after the JSON value', () => {
    assert.deepEqual(extractJson('{"x":1} hope this helps {not json}'), { x: 1 });
    assert.deepEqual(extractJson('Result: [1,2,3] and that is all.'), [1, 2, 3]);
  });

  test('throws when there is no JSON', () => {
    assert.throws(() => extractJson('no structured data here'), /no JSON/);
  });

  test('throws when the JSON does not parse', () => {
    assert.throws(() => extractJson('{"a":'), /did not parse/);
  });

  test('skips prose in brackets and <think> blocks', () => {
    assert.deepEqual(extractJson('Proposal [0] is fine: {"applies":false,"reason":"x"}'), { applies: false, reason: 'x' });
    assert.deepEqual(extractJson('<think>maybe {"applies":true}</think>{"applies":false}'), { applies: false });
  });

  test('reads content sent as a list of parts instead of a string', () => {
    assert.deepEqual(extractJson([{ type: 'reasoning', text: '[1]' }, { type: 'text', text: '{"a":1}' }]), { a: 1 });
  });
});

// The scouts' review step crashed with "extractJson is not a function or its return value is not iterable"
// whenever a model wrapped its list in an object. Every shape a model picks must come back as a list.
describe('extractList', () => {
  const row = { i: 0, value: 7, risk: 2, effort: 3, comment: 'uses [brackets] and "quotes" {x}' };
  test('a bare list, in prose or a fence', () => {
    assert.deepEqual(extractList(`Scores for #0 and [1]:\n\`\`\`json\n${JSON.stringify([row])}\n\`\`\``, 'reviews'), [row]);
  });
  test('a list under the expected key or any single list field', () => {
    assert.deepEqual(extractList(JSON.stringify({ reviews: [row] }), 'reviews'), [row]);
    assert.deepEqual(extractList(JSON.stringify({ scores: [row] }), 'reviews'), [row]);
    assert.deepEqual(extractList('{"ideas":[]}', 'ideas'), []);
    assert.deepEqual(extractList('[]', 'ideas'), []);
  });
  test('one object, or several objects in a row', () => {
    assert.deepEqual(extractList(JSON.stringify(row), 'reviews'), [row]);
    assert.deepEqual(extractList('{"i":0}\n{"i":1}', 'reviews'), [{ i: 0 }, { i: 1 }]);
  });
  test('throws a clear error when there is nothing usable', () => {
    assert.throws(() => extractList('no structured data here'), /no JSON/);
    assert.throws(() => extractList('[1,2] {"a":'), /did not parse/);
  });
});

// codex.cmd runs through cmd.exe on Windows, which strips double quotes: the MCP overrides must not rely on them.
describe('tomlValue', () => {
  test('writes Windows paths as literal strings, without double quotes', () => {
    const v = tomlValue(['C:\\Users\\me\\autobots\\src\\cli.ts', 'mcp', '--home', 'C:\\Users\\me\\data']);
    assert.equal(v, "['C:\\Users\\me\\autobots\\src\\cli.ts','mcp','--home','C:\\Users\\me\\data']");
    assert.ok(!v.includes('"'));
  });
  test('tables, and strings a literal string cannot hold', () => {
    assert.equal(tomlValue({ TOKEN: 'a', 'x.y': "it's" }), `{TOKEN='a','x.y'="it's"}`);
  });
});

// ───────────────────────── (7) scanDiff ─────────────────────────

const diff = (...lines: string[]) => lines.join('\n');
const HEADER = ['diff --git a/f.ts b/f.ts', '--- a/f.ts', '+++ b/f.ts', '@@ -1 +1 @@'];

describe('scanDiff', () => {
  test('flags an added AWS access key', () => {
    const r = scanDiff(diff(...HEADER, '+const k = "AKIAABCDEFGHIJKLMNOP";'));
    assert.match(r ?? '', /secret/);
  });

  test('flags an added private key header', () => {
    const r = scanDiff(diff(...HEADER, '+-----BEGIN RSA PRIVATE KEY-----'));
    assert.match(r ?? '', /secret/);
  });

  test('flags an added gsk_ key', () => {
    const r = scanDiff(diff(...HEADER, `+const k = "gsk_${'a'.repeat(40)}";`));
    assert.match(r ?? '', /secret/);
  });

  test('flags added merge conflict markers', () => {
    assert.match(scanDiff(diff(...HEADER, '+<<<<<<< HEAD')) ?? '', /conflict markers/);
    assert.match(scanDiff(diff(...HEADER, '+>>>>>>> origin/main')) ?? '', /conflict markers/);
  });

  test('ignores secrets and markers on removed lines', () => {
    const d = diff(...HEADER, '-const k = "AKIAABCDEFGHIJKLMNOP";', '-<<<<<<< HEAD', '+const ok = 1;');
    assert.equal(scanDiff(d), null);
  });

  test('ignores context lines and the +++ file header', () => {
    const d = diff('diff --git a/x b/x', '--- a/x', '+++ b/AKIAABCDEFGHIJKLMNOP', '@@ -1 +1 @@', ' const k = "AKIAABCDEFGHIJKLMNOP";');
    assert.equal(scanDiff(d), null);
  });

  test('returns null for a clean diff', () => {
    assert.equal(scanDiff(diff(...HEADER, '-const a = 1;', '+const a = 2;')), null);
  });

  test('an added line whose content starts with "++" is still scanned', { todo: 'scanDiff skips any line starting with +++ as a header' }, () => {
    const r = scanDiff(diff(...HEADER, '+++const k = "AKIAABCDEFGHIJKLMNOP";'));
    assert.match(r ?? '', /secret/);
  });
});

test('readError turns a provider JSON error into a message, code and link', async () => {
  const { readError } = await import('../src/providers/client.ts');
  const e = readError('{"error":{"balance_units":0,"billing_portal_url":"https://cloud.sambanova.ai/plans/billing","code":"PAYMENT_METHOD_REQUIRED","message":"A payment method is required to use this model."}}');
  assert.equal(e.message, 'A payment method is required to use this model.');
  assert.equal(e.code, 'PAYMENT_METHOD_REQUIRED');
  assert.equal(e.link, 'https://cloud.sambanova.ai/plans/billing');
  assert.equal(readError('plain text').message, 'plain text');
});

test('readQuota reads x-ratelimit headers', async () => {
  const { readQuota } = await import('../src/providers/client.ts');
  const q = readQuota(new Headers({ 'x-ratelimit-limit-requests': '30', 'x-ratelimit-remaining-requests': '12', 'x-ratelimit-reset-requests': '1m30s', 'x-ratelimit-limit-tokens': '6000', 'x-ratelimit-remaining-tokens': '5000' }), 1000);
  assert.equal(q.length, 2);
  assert.deepEqual(q[0], { label: 'requests per minute', remaining: 12, limit: 30, resetAt: 91000 });
  assert.equal(readQuota(new Headers({})).length, 0);
});

test('built-in providers: unique ids; Ollama is local and needs no key; Hugging Face needs HF_TOKEN', async () => {
  const { builtin } = await import('../src/providers/builtin.ts');
  assert.equal(new Set(builtin.map((p) => p.id)).size, builtin.length);
  const by = (id: string) => builtin.find((p) => p.id === id)!;
  for (const id of ['ollama']) {
    assert.equal(by(id).keyless, true);
    assert.equal(by(id).autoModel, true);
    assert.match(by(id).baseUrl, /^http:\/\/localhost:/);
  }
  assert.deepEqual(by('huggingface').vars, ['HF_TOKEN']);
});
