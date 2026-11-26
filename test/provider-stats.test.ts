import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { STATS_CAP, Store, summarizeStats } from '../src/store.ts';
import { chat } from '../src/providers/client.ts';
import type { Resolved } from '../src/providers/types.ts';

const tmp = () => mkdtempSync(join(tmpdir(), 'ab-stats-'));

describe('provider stats log', () => {
  test('records entries per provider and caps each log', () => {
    const home = tmp();
    const store = new Store(home);
    for (let i = 0; i < STATS_CAP + 25; i++) store.recordStat('a', { t: i, outcome: 'success', latencyMs: 10 });
    store.recordStat('b', { t: 1, outcome: 'error', latencyMs: 5 });
    const a = store.state.providerStats!['a']!;
    assert.equal(a.length, STATS_CAP);
    assert.equal(a[0]!.t, 25, 'oldest entries are dropped');
    assert.equal(a.at(-1)!.t, STATS_CAP + 24);
    assert.equal(store.state.providerStats!['b']!.length, 1);
    store.flush();
    rmSync(home, { recursive: true, force: true });
  });

  test('summarizeStats totals and buckets', () => {
    const now = 100 * 3_600_000;
    const log = [
      { t: now - 10, outcome: 'success' as const, latencyMs: 100, tokensIn: 10, tokensOut: 5 },
      { t: now - 20, outcome: 'error' as const, latencyMs: 50 },
      { t: now - 30, outcome: 'timeout' as const, latencyMs: 120_000 },
      { t: now - 3_600_000 * 2, outcome: 'success' as const, latencyMs: 300 },
      { t: now - 3_600_000 * 99, outcome: 'success' as const, latencyMs: 1 }, // outside the 24h window
    ];
    const s = summarizeStats(log, now);
    assert.equal(s.total, 5);
    assert.equal(s.errors, 1);
    assert.equal(s.timeouts, 1);
    assert.equal(s.tokensIn, 10);
    assert.equal(s.tokensOut, 5);
    assert.equal(s.buckets.length, 24);
    assert.equal(s.buckets[23]!.n, 3);
    assert.equal(s.buckets[23]!.ok, 1);
    assert.equal(s.buckets[21]!.avgLatencyMs, 300);
    assert.equal(summarizeStats(undefined, now).successRate, null);
  });

  test('client reports token usage when the response has it', async () => {
    const srv = http.createServer((_q, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'hi' } }], usage: { prompt_tokens: 7, completion_tokens: 3 } }));
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const port = (srv.address() as { port: number }).port;
      const p: Resolved = { id: 't', name: 't', baseUrl: `http://127.0.0.1:${port}/v1`, model: 'm', key: 'k', priority: 1 };
      const usage: { tokensIn?: number; tokensOut?: number } = {};
      await chat(p, [{ role: 'user', content: 'x' }], [], new AbortController().signal, usage);
      assert.deepEqual(usage, { tokensIn: 7, tokensOut: 3 });
    } finally {
      srv.close();
    }
  });
});
