import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildGraph } from '../src/graph.ts';
import type { RequestEntry } from '../src/requests.ts';

const NOW = new Date(2026, 11, 3, 12, 0, 0).getTime();

const entry = (over: Partial<RequestEntry>): RequestEntry => ({
  id: 'r', app: 'demo', model: 'auto', stream: false, tools: false, status: 'ok', startedAt: NOW - 1000,
  attempts: [], ...over,
});

describe('buildGraph (the Carte)', () => {
  it('counts today per caller and per provider, and marks failed attempts as retries', () => {
    const g = buildGraph({
      now: NOW,
      entries: [
        entry({ provider: 'good', costUsd: 0.5, tokensIn: 10, tokensOut: 5, attempts: [
          { provider: 'bad', model: 'm', outcome: 'error', startedAt: NOW, kind: 'rate_limit' },
          { provider: 'good', model: 'm', outcome: 'ok', startedAt: NOW },
        ] }),
        entry({ id: 'x', status: 'error', provider: 'good', costUsd: 0 }),
        entry({ id: 'y', app: 'other', provider: 'bad', startedAt: NOW - 1000 * 60 * 60 * 24 * 3 }), // not today
      ],
      active: [entry({ id: 'live', app: 'demo', attempts: [{ provider: 'bad', model: 'm', outcome: 'running', startedAt: NOW }] })],
      providers: [
        { id: 'good', name: 'Good', model: 'm', status: 'ok' },
        { id: 'bad', name: 'Bad', model: 'm', status: 'ok' },
        { id: 'idle', name: 'Idle', model: 'm', status: 'no-key' },
      ],
      lanes: [{ id: 'bad', inFlight: 1, waiting: 0, limit: 1, max: 2 }],
    });
    const demo = g.apps.find((a) => a.id === 'demo')!;
    assert.equal(demo.requests, 2);
    assert.equal(demo.running, 1);
    assert.equal(demo.costUsd, 0.5);
    assert.equal(g.apps.find((a) => a.id === 'other'), undefined);

    const edge = (p: string) => g.edges.find((e) => e.app === 'demo' && e.provider === p)!;
    assert.equal(edge('good').requests, 2);
    assert.equal(edge('good').ok, 1);
    assert.equal(edge('bad').failed, 1);
    assert.equal(edge('bad').running, 1);

    const bad = g.providers.find((p) => p.id === 'bad')!;
    assert.equal(bad.inFlight, 1);
    assert.equal(bad.errors, 1);
    // A provider with no key and no traffic is left off the map.
    assert.equal(g.providers.find((p) => p.id === 'idle'), undefined);
    assert.equal(g.totals.requests, 2);
  });
});
