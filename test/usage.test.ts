import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Registry } from '../src/providers/registry.ts';
import { builtin } from '../src/providers/builtin.ts';
import { summarizeStats } from '../src/store.ts';
import { compact, estimateCallTokens, estimateSpend, estimateTokens, parseLimits } from '../src/usage.ts';
import type { ProviderStat } from '../src/types.ts';

const NOW = 1_000 * 86_400_000;
const call = (agoMs: number, extra: Partial<ProviderStat> = {}): ProviderStat => ({ t: NOW - agoMs, outcome: 'success', latencyMs: 100, ...extra });
const many = (n: number, agoMs: number, extra: Partial<ProviderStat> = {}) => Array.from({ length: n }, () => call(agoMs, extra));

describe('token estimates', () => {
  test('about four characters per token, rounded up', () => {
    assert.equal(estimateTokens(''), 0);
    assert.equal(estimateTokens('abcd'), 1);
    assert.equal(estimateTokens('abcde'), 2);
    assert.equal(estimateTokens('x'.repeat(4000)), 1000);
  });

  test('a call counts what was sent (messages and tools) in, and the reply out', () => {
    const t = estimateCallTokens([{ role: 'user', content: 'x'.repeat(400) }], [], { role: 'assistant', content: 'y'.repeat(80) });
    assert.equal(t.tokensIn, 100 + 4);
    assert.equal(t.tokensOut, 20);
    const withTools = estimateCallTokens([{ role: 'user', content: 'x'.repeat(400) }], [{ type: 'function', function: { name: 'read', parameters: {} } }], {
      role: 'assistant',
      content: null,
      tool_calls: [{ id: '1', function: { name: 'read', arguments: '{"path":"src/a.ts"}' } }],
    });
    assert.ok(withTools.tokensIn > t.tokensIn, 'tool schemas count as input');
    assert.ok(withTools.tokensOut >= 5, 'tool calls count as output');
  });
});

describe('parseLimits', () => {
  test('reads requests and tokens per minute and per day from the limits line', () => {
    assert.deepEqual(parseLimits(':free models: 20 req/min, 50 req/day'), { requestsPerMinute: 20, requestsPerDay: 50 });
    assert.deepEqual(parseLimits('free tier with no card, about 20 req/min and 20 req/day (no card linked)'), { requestsPerMinute: 20, requestsPerDay: 20 });
    assert.deepEqual(parseLimits('1,000 requests per day, 6k tokens/min'), { requestsPerDay: 1000, tokensPerMinute: 6000 });
    assert.deepEqual(parseLimits('free tier'), {});
    assert.deepEqual(parseLimits(undefined), {});
  });

  test('every hosted free built-in either reports a number or has one to estimate against', () => {
    for (const id of ['groq', 'cerebras', 'nvidia', 'gemini', 'mistral', 'openrouter', 'sambanova', 'llm7', 'modelscope', 'siliconflow', 'requesty']) {
      const p = builtin.find((b) => b.id === id)!;
      const hint = { ...parseLimits(p.limits), ...p.quota };
      assert.ok(Object.keys(hint).length > 0, `${id} has no numeric limit to estimate against`);
    }
  });
});

describe('estimateSpend', () => {
  test('counts calls against the tightest published limit and labels it as an estimate', () => {
    const log = [...many(40, 3_600_000), ...many(5, 20_000), call(2 * 86_400_000)]; // the 2-day-old call is outside the day
    const e = estimateSpend({ limits: ':free models: 20 req/min, 50 req/day' }, log, NOW);
    assert.equal(e.estimated, true);
    // Day: 45 of 50 used (10% left) is tighter than minute: 5 of 20 used (75% left).
    assert.equal(e.windows[0]!.label, 'requests per day');
    assert.equal(e.windows[0]!.used, 45);
    assert.equal(e.pct, 10);
    assert.equal(e.text, '~10% left · ~5 of 50 requests per day (est.)');
    assert.match(e.tip, /^Estimate|\nEstimate/m);
    assert.match(e.tip, /not counted/);
  });

  test('structured hints override and add to the limits line', () => {
    const e = estimateSpend({ limits: '10 req/day', quota: { requestsPerDay: 1000, tokensPerDay: 10_000 } }, many(2, 1000, { tokensIn: 4000, tokensOut: 1000 }), NOW);
    assert.equal(e.windows.length, 2);
    assert.equal(e.windows[0]!.label, 'tokens per day');
    assert.equal(e.text, '~0% left · ~0 of 10k tokens per day (est.)');
  });

  test('never goes below zero or above 100', () => {
    assert.equal(estimateSpend({ quota: { requestsPerDay: 3 } }, many(9, 1000), NOW).pct, 0);
    const fresh = estimateSpend({ quota: { requestsPerDay: 250 } }, [], NOW);
    assert.equal(fresh.pct, 100);
    assert.equal(fresh.text, '~100% left · ~250 of 250 requests per day (est.)');
  });

  test('marks estimated tokens with ~ and says how they were worked out', () => {
    const e = estimateSpend({ quota: { tokensPerDay: 100_000 } }, many(3, 1000, { tokensIn: 9000, tokensOut: 1000, tokensEst: true }), NOW);
    assert.equal(e.text, '~70% left · ~70k of 100k tokens per day (est.)');
    assert.match(e.tip, /used ~30k/);
    assert.match(e.tip, /4 characters per token/);
  });

  test('with no numeric limit, shows what was used instead of "unknown"', () => {
    const e = estimateSpend({ limits: 'free daily neuron allowance' }, many(12, 1000, { tokensIn: 1000, tokensOut: 200, tokensEst: true }), NOW);
    assert.equal(e.pct, null);
    assert.equal(e.text, '~14k tokens (est.) · 12 calls in 24 h · no published limit');
    assert.doesNotMatch(e.text, /unknown/);
    assert.match(e.tip, /free daily neuron allowance/);
  });

  test('measured tokens are shown as they are, without ~ or (est.)', () => {
    const e = estimateSpend({ limits: 'paid, cheap' }, many(2, 1000, { tokensIn: 500, tokensOut: 100 }), NOW);
    assert.equal(e.text, '1.2k tokens · 2 calls in 24 h · no published limit');
  });

  test('local providers say there is no limit', () => {
    assert.equal(estimateSpend({ limits: 'none (your hardware)' }, [], NOW).text, 'no limit (your hardware) · nothing sent in 24 h');
    assert.equal(estimateSpend({ limits: 'none (your 4090)' }, many(1, 1000, { tokensIn: 30, tokensOut: 10, tokensEst: true }), NOW).text, 'no limit (your 4090) · ~40 tokens (est.) · 1 call in 24 h');
  });

  test('old log entries without token counts do not show as "~0 tokens"', () => {
    assert.equal(estimateSpend({}, many(3, 1000), NOW).text, '3 calls in 24 h · no published limit');
  });

  test('compact keeps numbers short', () => {
    assert.deepEqual([compact(999), compact(1234), compact(14_400), compact(1_500_000)], ['999', '1.2k', '14k', '1.5M']);
  });
});

describe('summarizeStats tokensEst', () => {
  test('counts how many tokens were estimated', () => {
    const s = summarizeStats([call(10, { tokensIn: 100, tokensOut: 20 }), call(20, { tokensIn: 40, tokensOut: 10, tokensEst: true })], NOW);
    assert.equal(s.tokensIn + s.tokensOut, 170);
    assert.equal(s.tokensEst, 50);
  });
});

// The registry records estimated tokens when the reply has no usage field, and keeps reported ones.
describe('registry records token estimates', () => {
  let server: http.Server;
  let port = 0;
  const homes: string[] = [];
  before(async () => {
    server = http.createServer((q, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      const reported = q.url!.includes('/reported/');
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'z'.repeat(40) } }], ...(reported ? { usage: { prompt_tokens: 7, completion_tokens: 3 } } : {}) }));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as { port: number }).port;
  });
  after(() => {
    server.close();
    for (const h of homes) rmSync(h, { recursive: true, force: true });
  });

  const run = async (scenario: string) => {
    const home = mkdtempSync(join(tmpdir(), 'autobots-usage-'));
    homes.push(home);
    mkdirSync(join(home, 'plugins'));
    writeFileSync(join(home, 'plugins', 'f.mjs'), `export default ${JSON.stringify({ id: 'fake', name: 'Fake', vars: [], keyless: true, baseUrl: `http://127.0.0.1:${port}/v1/${scenario}`, model: 'm', priority: 1 })};\n`);
    const reg = new Registry(home);
    await reg.load();
    const stats: ProviderStat[] = [];
    reg.onStat = (_id, s) => stats.push(s);
    await reg.chat([{ role: 'user', content: 'x'.repeat(400) }], [], new AbortController().signal, () => {}, undefined, 'fake');
    return stats[0]!;
  };

  test('no usage in the reply: estimated and marked', async () => {
    const s = await run('silent');
    assert.equal(s.tokensEst, true);
    assert.equal(s.tokensIn, 104);
    assert.equal(s.tokensOut, 10);
  });

  test('usage in the reply: kept as reported, not marked', async () => {
    const s = await run('reported');
    assert.equal(s.tokensEst, undefined);
    assert.equal(s.tokensIn, 7);
    assert.equal(s.tokensOut, 3);
  });
});

test('on a tie, the daily allowance is shown rather than the per-minute one', () => {
  assert.equal(estimateSpend({ limits: '20 req/min, 50 req/day' }, [], NOW).text, '~100% left · ~50 of 50 requests per day (est.)');
});
