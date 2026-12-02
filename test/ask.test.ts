import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ask, askTools, buildContext, raceChat, relevantTasks, type AskEvent, type UiAction } from '../src/ask.ts';
import { calculate, formatNumber, htmlText, parseDuckDuckGo, privateHost, readWebPage } from '../src/asktools.ts';
import { failureReason, networkReason } from '../src/providers/explain.ts';
import { ProviderError, type ChatMessage, type Resolved } from '../src/providers/types.ts';
import type { Registry } from '../src/providers/registry.ts';
import type { Task } from '../src/types.ts';

test('calculate: precedence, powers, functions, constants and separators', () => {
  assert.equal(calculate('1 + 2 * 3'), 7);
  assert.equal(calculate('(1 + 2) * 3'), 9);
  assert.equal(calculate('2 ^ 3 ^ 2'), 512);
  assert.equal(calculate('-2^2'), -4);
  assert.equal(calculate('2**10'), 1024);
  assert.equal(calculate('10 % 4'), 2);
  assert.equal(calculate('sqrt(16) + abs(-3)'), 7);
  assert.equal(calculate('round(pi, 2)'), 3.14);
  assert.equal(calculate('max(1, 5, 3)'), 5);
  assert.equal(calculate('log(1000)'), 3);
  assert.equal(calculate('log(8, 2)'), 3);
  assert.equal(calculate('1,250 * 2'), 2500);
  assert.equal(calculate('1_000 / 8'), 125);
  assert.equal(calculate('3 × 4 ÷ 2'), 6);
  assert.equal(calculate('1.5e3'), 1500);
  assert.equal(formatNumber(calculate('0.1 + 0.2')), '0.3');
  assert.throws(() => calculate('process.exit()'), /unknown name|unexpected/);
  assert.throws(() => calculate('2 +'), /ended early/);
  assert.throws(() => calculate('foo(1)'), /unknown function/);
  assert.throws(() => calculate('(1'), /expected "\)"/);
});

test('privateHost keeps the assistant off this computer and its network', () => {
  for (const h of ['localhost', '127.0.0.1', '10.1.2.3', '192.168.1.20', '172.20.0.1', '169.254.169.254', '[::1]', 'fd00::1', 'desktop', 'nas.local', '100.100.1.1']) assert.ok(privateHost(h), h);
  for (const h of ['example.com', '8.8.8.8', 'github.com', '172.32.0.1']) assert.ok(!privateHost(h), h);
});

test('readWebPage refuses local addresses and other schemes', async () => {
  const s = new AbortController().signal;
  await assert.rejects(readWebPage('http://127.0.0.1:4790/api/state', s), /local network/);
  await assert.rejects(readWebPage('file:///etc/passwd', s), /only http/);
  await assert.rejects(readWebPage('not a url', s), /not a URL/);
});

test('parseDuckDuckGo reads results and unwraps redirect links, skipping ads', () => {
  const html = `
    <div class="result"><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=x">Example <b>A</b></a>
    <a class="result__snippet" href="x">First &amp; best</a></div>
    <div class="result"><a class="result__a" href="https://duckduckgo.com/y.js?ad=1">Ad</a><a class="result__snippet" href="x">ad</a></div>
    <div class="result"><a class="result__a" href="https://b.org/">B</a><a class="result__snippet" href="y">second</a></div>`;
  assert.deepEqual(parseDuckDuckGo(html), [
    { title: 'Example A', url: 'https://example.com/a', snippet: 'First & best' },
    { title: 'B', url: 'https://b.org/', snippet: 'second' },
  ]);
});

test('htmlText drops scripts and tags and keeps the title', () => {
  const t = htmlText('<html><head><title>Hi &amp; bye</title><style>x{}</style></head><body><script>evil()</script><p>One</p><p>Two <b>three</b></p></body></html>');
  assert.match(t, /^# Hi & bye/);
  assert.match(t, /One\nTwo three/);
  assert.doesNotMatch(t, /evil|x\{\}/);
});

const mk = (id: string, over: Partial<Task> = {}): Task => ({ id, key: id, repo: 'Chess', title: `task ${id}`, prompt: '', priority: 2, source: 'manual', status: 'delivered', attempts: [], created: 1, updated: 1, blockedCount: 0, ...over });

test('relevantTasks ranks by words in the question, ids, and what is running or blocked', () => {
  const tasks = [mk('t1', { title: 'Fix the login button', repo: 'Website' }), mk('t2', { title: 'Speed up board rendering' }), mk('abc12345', { title: 'Other' }), mk('t4', { status: 'blocked', title: 'unrelated' })];
  const r = relevantTasks(tasks, 'why is the login button broken?', 2);
  assert.equal(r[0]!.id, 't1');
  assert.equal(relevantTasks(tasks, 'what happened to abc12345', 1)[0]!.id, 'abc12345');
});

test('buildContext lists computers, projects, tasks, code and what the user is looking at', () => {
  const ctx = buildContext({
    snapshot: {
      computers: [{ name: 'desk', self: true, online: true, data: { running: [{ id: 't9', title: 'Do it', repo: 'Chess', engine: 'claude', step: 'Repo checks' }], queued: 2, blocked: 1, delivered24h: 3, repos: 4 } }, { name: '4090', online: false, error: 'timeout' }],
      repos: [{ name: 'Chess', defaultBranch: 'main', open: 2, switches: { ideas: false, goals: true } }],
      providers: [{ id: 'groq', name: 'Groq', model: 'llama', health: { status: 'ok', latencyMs: 300 } }],
      activity: [{ t: 0, level: 'info', msg: 'started' }],
    },
    tasks: [mk('t1', { title: 'Board speed' })],
    question: 'board speed',
    codeHits: [{ repo: 'Chess', path: 'src/board.ts', start: 1, end: 9, text: 'export function draw() {}' }],
    computer: 'desk',
    page: { view: 'projects' },
    now: 1000,
  });
  for (const s of ['desk (this computer): online', 'agent on t9', '4090: offline (timeout)', 'Chess (default branch main', 'switched off: ideas', 't1 [delivered] Chess: Board speed', 'groq (llama) ok', 'Chess/src/board.ts:1-9', 'the "projects" view']) assert.ok(ctx.includes(s), `missing: ${s}\n${ctx}`);
});

test('highlight_ui records what to show; bad views are refused', async () => {
  const ui: UiAction[] = [];
  const tools = askTools({ tasks: () => [], code: [] }, ui, new AbortController().signal);
  const hl = tools.find((t) => t.name === 'highlight_ui')!;
  await hl.run({ view: 'Providers', text: 'Groq', note: 'here' });
  assert.deepEqual(ui, [{ view: 'providers', text: 'Groq', note: 'here' }]);
  assert.throws(() => hl.run({ view: 'nowhere' }), /unknown view/);
  assert.throws(() => hl.run({}), /give a view/);
  assert.equal(await tools.find((t) => t.name === 'calculate')!.run({ expression: '6*7' }), '6*7 = 42');
  assert.match(String(await tools.find((t) => t.name === 'list_tasks')!.run({})), /no matching tasks/);
});

// A registry stand-in: each provider answers after its own delay, optionally calling a tool first.
type Script = { delay: number; fail?: boolean; tool?: { name: string; args: Record<string, unknown> }; text: string };
function fakeRegistry(scripts: Record<string, Script>) {
  const calls: { id: string; messages: ChatMessage[]; tools: number }[] = [];
  const usable = Object.keys(scripts).map((id, i) => ({ id, name: id.toUpperCase(), model: `${id}-model`, priority: i, baseUrl: '', key: '' }) as Resolved);
  const reg = {
    usable: () => usable,
    unavailable: () => (usable.length ? null : 'no provider has a key'),
    async chat(messages: ChatMessage[], tools: unknown[], signal: AbortSignal, _n?: unknown, _p?: unknown, only?: string) {
      const id = only!;
      calls.push({ id, messages, tools: tools.length });
      const s = scripts[id]!;
      const merge = messages[0]!.content!.startsWith('You are merging');
      await new Promise<void>((res, rej) => {
        const t = setTimeout(res, merge ? 5 : s.delay);
        signal.addEventListener('abort', () => (clearTimeout(t), rej(new ProviderError('aborted', id, 'aborted'))), { once: true });
      });
      if (s.fail) throw new ProviderError('server', id, 'HTTP 500: boom');
      if (merge) return { message: { role: 'assistant', content: `merged by ${id}` }, provider: id };
      const usedTool = messages.some((m) => m.role === 'tool');
      if (s.tool && !usedTool) return { message: { role: 'assistant', content: null, tool_calls: [{ id: 'c1', function: { name: s.tool.name, arguments: JSON.stringify(s.tool.args) } }] }, provider: id };
      return { message: { role: 'assistant', content: `<think>hmm</think>${s.text}` }, provider: id };
    },
  };
  return { reg: reg as unknown as Registry, calls };
}
const env = (reg: Registry) => ({ registry: reg, tools: [], snapshot: {}, tasks: [mk('t1')], computer: 'desk', codeHits: () => [] });
const run = async (reg: Registry, mode: 'fast' | 'smart', fanout = 3, graceMs?: number) => {
  const ev: AskEvent[] = [];
  await ask(env(reg), [{ role: 'user', content: 'what is up?' }], { mode, fanout, signal: new AbortController().signal, ...(graceMs !== undefined ? { graceMs } : {}) }, (e) => ev.push(e));
  return ev;
};

test('smart mode: fastest answer first, a failure reported, then one merged answer', async () => {
  const { reg } = fakeRegistry({ a: { delay: 60, text: 'slow answer' }, b: { delay: 10, text: 'quick answer', tool: { name: 'calculate', args: { expression: '2+2' } } }, c: { delay: 5, fail: true, text: '' } });
  const ev = await run(reg, 'smart');
  const types = ev.map((e) => e.type);
  assert.equal(types[0], 'plan');
  const answers = ev.filter((e) => e.type === 'answer') as Extract<AskEvent, { type: 'answer' }>[];
  assert.deepEqual(answers.map((a) => [a.provider, a.first, a.text]), [['b', true, 'quick answer'], ['a', false, 'slow answer']]);
  assert.ok(ev.some((e) => e.type === 'step' && e.provider === 'b' && /calculate 2\+2/.test(e.text)));
  assert.ok(ev.some((e) => e.type === 'fail' && e.provider === 'c'));
  const merged = ev.find((e) => e.type === 'merged') as Extract<AskEvent, { type: 'merged' }>;
  assert.equal(merged.text, 'merged by b', 'the first to answer merges');
  assert.equal(types.at(-1), 'done');
});

test('fast mode stops at the first answer and does not merge', async () => {
  const { reg } = fakeRegistry({ a: { delay: 200, text: 'slow' }, b: { delay: 5, text: 'fast' } });
  const t0 = Date.now();
  const ev = await run(reg, 'fast', 2);
  assert.ok(Date.now() - t0 < 150, 'did not wait for the slow model');
  assert.deepEqual(ev.filter((e) => e.type === 'answer').map((e) => (e as { text: string }).text), ['fast']);
  assert.ok(!ev.some((e) => e.type === 'merged' || e.type === 'merging'));
});

test('a slow model does not hold the answer past the grace period', async () => {
  const { reg } = fakeRegistry({ a: { delay: 5, text: 'one' }, b: { delay: 5_000, text: 'never' } });
  const t0 = Date.now();
  const ev = await run(reg, 'smart', 2, 30);
  assert.ok(Date.now() - t0 < 1000);
  assert.ok(!ev.some((e) => e.type === 'merging'), 'one answer: nothing to merge');
});

test('every model failing ends with a clear error; no providers says so', async () => {
  let { reg } = fakeRegistry({ a: { delay: 1, fail: true, text: '' } });
  let ev = await run(reg, 'smart');
  assert.ok(ev.some((e) => e.type === 'error' && /none of the models/.test(e.message)));
  ({ reg } = fakeRegistry({}));
  ev = await run(reg, 'smart');
  assert.ok(ev.some((e) => e.type === 'error' && /no provider/.test(e.message)));
});

test('raceChat returns the first good answer and stops the rest', async () => {
  const { reg } = fakeRegistry({ a: { delay: 300, text: 'slow' }, b: { delay: 5, fail: true, text: '' }, c: { delay: 20, text: 'win' } });
  const t0 = Date.now();
  const r = await raceChat(reg, [{ role: 'user', content: 'hi' }], 3, new AbortController().signal);
  assert.equal(r.provider, 'c');
  assert.match(r.message.content!, /win/);
  assert.ok(Date.now() - t0 < 250);
});

test('raceChat: when every provider fails, the error names each one and why, without keys', async () => {
  const usable = [
    { id: 'bionic', name: 'Bionic', model: 'm', priority: 0, baseUrl: 'http://localhost:1235/v1', key: '' },
    { id: 'groq', name: 'Groq', model: 'm', priority: 1, baseUrl: '', key: 'gsk_live_supersecretvalue123' },
    { id: 'cerebras', name: 'Cerebras', model: 'm', priority: 2, baseUrl: '', key: 'csk-anothersecret456789' },
  ] as Resolved[];
  // What Node really throws when localhost resolves to ::1 and 127.0.0.1 and neither listens: an AggregateError with no message.
  const refused = new AggregateError([Object.assign(new Error('connect ECONNREFUSED ::1:1235'), { code: 'ECONNREFUSED' }), Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1235'), { code: 'ECONNREFUSED' })], '');
  Object.assign(refused, { code: 'ECONNREFUSED' });
  const fails: Record<string, ProviderError> = {
    bionic: new ProviderError('network', 'bionic', networkReason(Object.assign(new TypeError('fetch failed'), { cause: refused }), 'http://localhost:1235/v1/chat/completions')),
    groq: new ProviderError('rate_limit', 'groq', 'HTTP 429: Rate limit reached for model', { status: 429, retryAfterMs: 40_000 }),
    cerebras: new ProviderError('auth', 'cerebras', 'HTTP 401: Invalid API key csk-anothersecret456789'),
  };
  const reg = {
    usable: () => usable,
    unavailable: () => null,
    async chat(_m: ChatMessage[], _t: unknown[], _s: AbortSignal, _n?: unknown, _p?: unknown, only?: string) {
      throw fails[only!]!;
    },
  } as unknown as Registry;
  const err = await raceChat(reg, [{ role: 'user', content: 'hi' }], 3, new AbortController().signal).then(
    () => assert.fail('should have thrown'),
    (e: unknown) => e as ProviderError,
  );
  assert.ok(err instanceof ProviderError);
  assert.doesNotMatch(err.message, /AggregateError/);
  assert.equal(
    err.message,
    'Bionic: unreachable (connection refused at localhost:1235); Groq: rate limited, retry in 40s (HTTP 429: Rate limit reached for model); Cerebras: key rejected (HTTP 401: Invalid API key •••)',
  );
  for (const k of usable) if (k.key) assert.ok(!err.message.includes(k.key), 'no key in the message');
});

test('failureReason: a missing key, a timeout and a plain error read clearly', () => {
  assert.equal(failureReason(new ProviderError('auth', 'x', "add this provider's key first")), "no key (add this provider's key first)");
  assert.equal(failureReason(new ProviderError('timeout', 'x', 'no answer in 60s')), 'timed out (no answer in 60s)');
  assert.equal(failureReason(new Error('Bearer abcdefghijklmnopqrstuvwxyz was refused')), 'Bearer ••• was refused');
  assert.equal(networkReason(Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND api.example.dev'), { code: 'ENOTFOUND' }) }), 'https://user:pw@api.example.dev/v1?key=secret'), 'host not found at api.example.dev');
});
