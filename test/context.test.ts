import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { READ_CHARS, buildEngines, compactMessages, conversationSize, readSlice } from '../src/engines.ts';
import { builtin } from '../src/providers/builtin.ts';
import { classify } from '../src/providers/client.ts';
import { Registry } from '../src/providers/registry.ts';
import type { ChatMessage } from '../src/providers/types.ts';

const LLAMA_BODY = '{"code":500,"message":"Context size has been exceeded.","type":"server_error"}';
const GROQ_BODY = '{"error":{"message":"Request too large for model `openai/gpt-oss-120b` on tokens per minute (TPM): Limit 8000, Requested 12000","type":"tokens","code":"rate_limit_exceeded"}}';

describe('context-window errors are recognised', () => {
  test('a model saying the conversation does not fit is a context error, not a rejected request', () => {
    assert.equal(classify(400, `Engine protocol predict stream returned an error: ${LLAMA_BODY}`), 'context');
    assert.equal(classify(413, GROQ_BODY), 'context');
    assert.equal(classify(400, '{"error":{"code":"context_length_exceeded","message":"maximum context length is 8192 tokens"}}'), 'context');
    assert.equal(classify(400, '{"error":{"message":"prompt is too long: 250000 tokens > 200000 maximum"}}'), 'context');
  });
  test('other 400s, quota and rate limits keep their kind', () => {
    assert.equal(classify(400, '{"error":{"message":"invalid tool schema"}}'), 'bad_request');
    assert.equal(classify(402, 'PAYMENT_METHOD_REQUIRED'), 'quota');
    assert.equal(classify(429, '{"error":"slow down"}'), 'rate_limit');
  });
});

describe('read_file returns a part of a big file and says how to get the rest', () => {
  const lines = Array.from({ length: 1000 }, (_, i) => `line ${i + 1} ${'x'.repeat(40)}`);
  const text = lines.join('\n');

  test('a small file comes back whole, without a note', () => {
    assert.equal(readSlice('a\nb\nc'), 'a\nb\nc');
  });
  test('a big file comes back from its start, capped, with the offset to continue from', () => {
    const r = readSlice(text);
    assert.ok(r.startsWith('line 1 '));
    assert.ok(r.length < READ_CHARS + 200);
    const next = /offset=(\d+)/.exec(r)?.[1];
    assert.ok(next, r.slice(-120));
    // Continuing from the note's offset picks up at the very next line.
    assert.ok(readSlice(text, Number(next)).startsWith(`line ${next} `));
  });
  test('offset and limit pick an exact range', () => {
    const r = readSlice(text, 500, 3);
    assert.equal(r.split('\n').slice(0, 3).join('|'), [500, 501, 502].map((n) => `line ${n} ${'x'.repeat(40)}`).join('|'));
    assert.match(r, /\[lines 500-502 of 1000; call read_file again with offset=503/);
  });
  test('the last part has no "continue" hint, and a range past the end is explained', () => {
    assert.doesNotMatch(readSlice(text, 995), /offset=/);
    assert.match(readSlice(text, 5000), /past the end/);
  });
  test('one enormous line is cut instead of blowing the budget', () => {
    assert.ok(readSlice('y'.repeat(100_000)).length < READ_CHARS + 100);
  });
});

describe('compactMessages', () => {
  const call = (id: string, args: object): ChatMessage => ({ role: 'assistant', content: null, tool_calls: [{ id, function: { name: 'read_file', arguments: JSON.stringify(args) } }] });
  const result = (id: string, n: number): ChatMessage => ({ role: 'tool', tool_call_id: id, content: 'r'.repeat(n) });
  const convo = (): ChatMessage[] => [
    { role: 'system', content: 'SYSTEM PROMPT' },
    { role: 'user', content: 'the task' },
    ...[1, 2, 3, 4, 5, 6].flatMap((i): ChatMessage[] => [call(`c${i}`, { path: `f${i}.ts` }), result(`c${i}`, 10_000)]),
  ];

  test('a conversation that fits is returned untouched', () => {
    const m = convo();
    assert.equal(compactMessages(m, 1_000_000), m);
  });
  test('old tool output goes first, the newest stays whole, and every tool call keeps its answer', () => {
    const m = convo();
    const out = compactMessages(m, 30_000);
    assert.ok(conversationSize(out) <= 30_000, String(conversationSize(out)));
    assert.equal(out.length, m.length);
    assert.equal(out[0]!.content, 'SYSTEM PROMPT');
    assert.equal(out[1]!.content, 'the task');
    assert.match(out[3]!.content!, /left out to save context/);
    assert.equal(out.at(-1)!.content!.length, 10_000);
    out.forEach((x, i) => assert.equal(x.role, m[i]!.role));
    assert.equal(m[3]!.content!.length, 10_000, 'the input is not modified');
  });
  test('squeezing harder shrinks even the newest output and the task, but keeps the system prompt', () => {
    const m = convo();
    m[1] = { role: 'user', content: 'T'.repeat(50_000) };
    const out = compactMessages(m, 6_000);
    assert.ok(conversationSize(out) <= 8_000, String(conversationSize(out)));
    assert.equal(out[0]!.content, 'SYSTEM PROMPT');
    assert.ok(out[1]!.content!.startsWith('TTT'));
  });
  test('old big write_file arguments are slimmed but still say which file', () => {
    const m: ChatMessage[] = [
      { role: 'system', content: 's' },
      { role: 'user', content: 'u' },
      { role: 'assistant', content: null, tool_calls: [{ id: 'w', function: { name: 'write_file', arguments: JSON.stringify({ path: 'a/b.ts', content: 'c'.repeat(20_000) }) } }] },
      result('w', 10),
      call('x1', { path: 'q' }),
      result('x1', 10),
      call('x2', { path: 'q' }),
      result('x2', 10),
      call('x3', { path: 'q' }),
      result('x3', 10),
    ];
    const out = compactMessages(m, 5_000);
    const args = JSON.parse(out[2]!.tool_calls![0]!.function.arguments) as { path: string; content?: string };
    assert.equal(args.path, 'a/b.ts');
    assert.equal(args.content, undefined);
  });
});

// ───────────────────────── fake provider that rejects what does not fit ─────────────────────────

let server: http.Server;
let port = 0;
let limit = 0; // request body size above which the fake says "Context size has been exceeded"
const seen: { size: number; tools: number; rejected: boolean }[] = [];

before(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const scenario = /^\/v1\/(\w+)\//.exec(req.url ?? '')?.[1];
      const reply = (status: number, b: string) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(b);
      };
      if (scenario === 'quota') return reply(402, '{"error":"PAYMENT_METHOD_REQUIRED"}');
      if (scenario === 'toobig') return reply(400, LLAMA_BODY);
      const messages = (JSON.parse(body) as { messages: ChatMessage[] }).messages;
      const tools = messages.filter((m) => m.role === 'tool').length;
      const rejected = body.length > limit;
      seen.push({ size: body.length, tools, rejected });
      if (rejected) return reply(400, `Engine protocol predict stream returned an error: ${LLAMA_BODY}`);
      const toolCall = (name: string, args: object) => reply(200, JSON.stringify({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: `t${tools}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] } }] }));
      if (tools < 4) return toolCall('read_file', { path: 'big.txt', offset: String(1 + tools * 100), limit: '100' });
      if (tools === 4) return toolCall('write_file', { path: 'out.txt', content: 'done' });
      return toolCall('finish', { summary: 'ok' });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  port = (server.address() as { port: number }).port;
});

const dirs: string[] = [];
after(() => {
  server?.closeAllConnections();
  server?.close();
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

// The built-in keyless providers (LM Studio, bionic, ...) would be tried for real: switch them all off.
const offline = builtin.map((p) => p.id);

function home(providers: { id: string; scenario: string; priority: number }[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'ab-ctx-'));
  dirs.push(dir);
  mkdirSync(join(dir, 'plugins'));
  for (const p of providers) {
    writeFileSync(join(dir, 'plugins', `${p.id}.mjs`), `export default ${JSON.stringify({ id: p.id, name: p.id, vars: [], keyless: true, baseUrl: `http://127.0.0.1:${port}/v1/${p.scenario}`, model: 'm', priority: p.priority })};\n`);
  }
  return dir;
}

describe('registry: a conversation that is too big is not a broken provider', () => {
  test('no hold, no failure count, and the size error wins over a later provider that is merely out of credit', async () => {
    const dir = home([
      { id: 'small', scenario: 'toobig', priority: 1 },
      { id: 'broke', scenario: 'quota', priority: 2 },
    ]);
    const reg = new Registry(dir, offline);
    await reg.load();
    const notes: string[] = [];
    await assert.rejects(
      reg.chat([{ role: 'user', content: 'hi' }], [], new AbortController().signal, (s) => notes.push(s)),
      (e: Error & { kind?: string }) => e.kind === 'context',
    );
    const small = reg.list().find((p) => p.id === 'small')!;
    assert.notEqual(small.health.status, 'error');
    assert.equal(small.health.holdUntil, undefined);
    assert.ok(reg.usable().some((p) => p.id === 'small'), 'still usable for the next, smaller request');
    assert.ok(notes.some((n) => /^small: conversation too big/.test(n)), notes.join(' | '));
    assert.ok(reg.list().find((p) => p.id === 'broke')!.health.holdUntil, 'the provider out of credit is still held');
  });
});

describe('api engine recovers from "Context size has been exceeded"', () => {
  test('it trims earlier output and carries on, instead of failing the task', async () => {
    seen.length = 0;
    limit = 22_000;
    const dir = home([{ id: 'local', scenario: 'ok', priority: 1 }]);
    const repo = join(dir, 'repo');
    mkdirSync(repo);
    // 100-line parts of ~9 KB each: four reads are far over the fake's limit.
    writeFileSync(join(repo, 'big.txt'), Array.from({ length: 500 }, (_, i) => `${i + 1} ${'z'.repeat(85)}`).join('\n'));
    const reg = new Registry(dir, offline);
    await reg.load();
    const cfg = loadConfig(join(dir, 'cfg'), { roots: [repo] });
    const engine = buildEngines(cfg, reg).get('api')!;
    const log: string[] = [];
    const r = await engine.run({ cwd: repo, prompt: 'append a line', timeoutMs: 30_000, signal: new AbortController().signal, onData: (s) => log.push(s) });

    assert.equal(r.ok, true, `${r.out}\n${log.join('')}`);
    assert.equal(r.limitUntil, undefined);
    assert.equal(readFileSync(join(repo, 'out.txt'), 'utf8'), 'done');
    assert.ok(seen.some((s) => s.rejected), 'the fake must have rejected an oversized request');
    assert.ok(log.join('').includes('context window exceeded: trimmed earlier output'), log.join(''));
    // The log shows how full the window is, so a run that is filling it can be seen.
    assert.match(log.join(''), /→ read_file big\.txt @1\+100  \[context ~\d+\.\dk tokens\]/);
    assert.match(log.join(''), /context compacted: ~[\d.]+k tokens → ~[\d.]+k tokens \(limit ~[\d.]+k tokens\)/);
    assert.match(log.join(''), /context window exceeded: trimmed earlier output \(~[\d.]+k tokens → ~[\d.]+k tokens\) and retrying/);
    // The retry after the trim was accepted and the run did not start over.
    const lastRejected = seen.map((s) => s.rejected).lastIndexOf(true);
    assert.equal(seen[lastRejected + 1]!.rejected, false);
    assert.equal(seen.at(-1)!.tools, 5);
  });

  test('when nothing more can be trimmed it says the task does not fit, without pausing the engine', async () => {
    seen.length = 0;
    limit = 500; // smaller than the system prompt plus tool definitions
    const dir = home([{ id: 'local', scenario: 'ok', priority: 1 }]);
    const repo = join(dir, 'repo');
    mkdirSync(repo);
    const reg = new Registry(dir, offline);
    await reg.load();
    const cfg = loadConfig(join(dir, 'cfg'), { roots: [repo] });
    const r = await buildEngines(cfg, reg).get('api')!.run({ cwd: repo, prompt: 'x', timeoutMs: 30_000, signal: new AbortController().signal, onData: () => {} });
    assert.equal(r.ok, false);
    assert.match(r.out, /no longer fits any provider's context window/);
    assert.equal(r.limitUntil, undefined);
    assert.ok(seen.length < 10, `should give up quickly, made ${seen.length} requests`);
  });
});
