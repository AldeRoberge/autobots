import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { DEFAULT_LOCAL, LocalGate, isLocalUrl, loadOf, readLocalLimits, type LocalLimits } from '../src/providers/localgate.ts';
import { Registry } from '../src/providers/registry.ts';
import { builtin } from '../src/providers/builtin.ts';

const fast: LocalLimits = { ...DEFAULT_LOCAL, gapMs: 0, busyGapMs: 0 };
const stats = (cpu: number | null, memPct: number) => ({ cpu: { model: 'x', cores: 8, usagePercent: cpu, load1: null }, memory: { totalBytes: 100, usedBytes: memPct } });
const never = new AbortController().signal;
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));

describe('isLocalUrl', () => {
  it('is true only for this computer', () => {
    for (const u of ['http://localhost:11434/v1', 'http://127.0.0.1:1235/v1', 'http://[::1]:8080/v1']) assert.equal(isLocalUrl(u), true, u);
    for (const u of ['https://api.groq.com/openai/v1', 'http://192.168.1.20:11434/v1', 'http://localhost.evil.com/v1', 'not a url']) assert.equal(isLocalUrl(u), false, u);
  });
});

describe('loadOf', () => {
  it('is fine without a reading, and without a first CPU figure', () => {
    assert.equal(loadOf(null, DEFAULT_LOCAL).level, 'ok');
    assert.equal(loadOf(stats(null, 10), DEFAULT_LOCAL).level, 'ok');
  });
  it('names what is high', () => {
    assert.deepEqual(loadOf(stats(40, 50), DEFAULT_LOCAL), { level: 'ok', reason: '' });
    assert.equal(loadOf(stats(75, 50), DEFAULT_LOCAL).level, 'busy');
    assert.deepEqual(loadOf(stats(93, 97), DEFAULT_LOCAL), { level: 'overloaded', reason: 'CPU 93%, memory 97%' });
  });
});

describe('readLocalLimits', () => {
  it('uses the defaults for nothing or nonsense, and clamps the rest', () => {
    assert.deepEqual(readLocalLimits(undefined), DEFAULT_LOCAL);
    assert.deepEqual(readLocalLimits({ concurrency: 'lots', cpuPercent: NaN }), DEFAULT_LOCAL);
    assert.equal(readLocalLimits({ concurrency: 99 }).concurrency, 8);
    assert.equal(readLocalLimits({ concurrency: 0 }).concurrency, 1);
    assert.equal(readLocalLimits({ gapSeconds: 2, maxWaitMinutes: 1, spill: false }).maxWaitMs, 60_000);
    assert.equal(readLocalLimits({ spill: false }).spill, false);
  });
  it('is part of the config', () => {
    const home = mkdtempSync(join(tmpdir(), 'ab-cfg-'));
    try {
      writeFileSync(join(home, 'config.json'), JSON.stringify({ localModels: { concurrency: 2, gapSeconds: 3 } }));
      const c = loadConfig(home).localModels;
      assert.equal(c.concurrency, 2);
      assert.equal(c.gapMs, 3000);
      assert.equal(loadConfig(mkdtempSync(join(tmpdir(), 'ab-cfg-'))).localModels.concurrency, 1);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('LocalGate', () => {
  it('runs one call at a time, in the order they asked', async () => {
    const g = new LocalGate(fast);
    const order: number[] = [];
    const run = async (n: number) => {
      const done = await g.acquire('p', never);
      order.push(n);
      await tick(20);
      done();
    };
    await Promise.all([run(1), run(2), run(3)]);
    assert.deepEqual(order, [1, 2, 3]);
    assert.deepEqual([g.view().inFlight, g.view().waiting], [0, 0]);
  });

  it('lets more through when the concurrency is raised', async () => {
    const g = new LocalGate({ ...fast, concurrency: 2 });
    const a = await g.acquire('p', never);
    const b = await g.acquire('p', never);
    assert.equal(g.view().inFlight, 2);
    assert.equal(g.wouldWait(), true);
    a();
    b();
  });

  it('holds a call while the computer is overloaded, and goes on when it calms down', async () => {
    let s = stats(97, 50);
    const g = new LocalGate(fast, () => s);
    const heard: string[] = [];
    let started = false;
    const p = g.acquire('p', never, (w) => heard.push(w)).then((d) => ((started = true), d));
    await tick(100);
    assert.equal(started, false);
    assert.match(heard[0] ?? '', /heavy load \(CPU 97%\)/);
    assert.equal(g.wouldWait(), true);
    s = stats(20, 50);
    (await p)();
    assert.equal(started, true);
  });

  it('goes ahead after the longest wait so a task never hangs for ever', async () => {
    const g = new LocalGate({ ...fast, maxWaitMs: 60 }, () => stats(99, 99));
    const t0 = Date.now();
    (await g.acquire('p', never))();
    assert.ok(Date.now() - t0 < 5000);
  });

  it('rests between calls', async () => {
    const g = new LocalGate({ ...fast, gapMs: 150 });
    (await g.acquire('p', never))();
    const t0 = Date.now();
    (await g.acquire('p', never))();
    assert.ok(Date.now() - t0 >= 120, `waited ${Date.now() - t0} ms`);
  });

  it('leaves the line when its call is cancelled', async () => {
    const g = new LocalGate(fast);
    const first = await g.acquire('p', never);
    const ac = new AbortController();
    const waiting = g.acquire('p', ac.signal);
    await tick(20);
    assert.equal(g.view().waiting, 1);
    ac.abort();
    await assert.rejects(waiting, (e: Error & { kind?: string }) => e.kind === 'aborted');
    assert.equal(g.view().waiting, 0);
    first();
    (await g.acquire('p', never))();
  });
});

describe('local queue in the registry', () => {
  const realFetch = globalThis.fetch;
  let home = '';
  afterEach(() => {
    globalThis.fetch = realFetch;
    rmSync(home, { recursive: true, force: true });
  });

  /** A registry with a local server and a free and a paid hosted one, all answered by a stub, never the network. */
  async function setup() {
    home = mkdtempSync(join(tmpdir(), 'ab-spill-'));
    mkdirSync(join(home, 'plugins'));
    const plugin = (id: string, url: string, model: string, priority: number) =>
      writeFileSync(join(home, 'plugins', id + '.mjs'), `export default { id: '${id}', name: '${id}', vars: [], keyless: true, baseUrl: '${url}', model: '${model}', priority: ${priority} };\n`);
    plugin('mine', 'http://127.0.0.1:9/v1', 'local-m', 10);
    plugin('free', 'https://free.example/v1', 'free-m', 50);
    plugin('paid', 'https://paid.example/v1', 'fancy', 20);
    writeFileSync(join(home, 'pricing.json'), JSON.stringify({ fancy: [5, 15] }));
    const hits: string[] = [];
    let hold: Promise<void> = Promise.resolve();
    globalThis.fetch = (async (url: string | URL | Request) => {
      const who = String(url).includes('127.0.0.1') ? 'mine' : String(url).includes('free.') ? 'free' : 'paid';
      hits.push(who);
      if (who === 'mine') await hold;
      return new Response(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'from ' + who } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
    }) as typeof fetch;
    const reg = new Registry(home, builtin.map((b) => b.id));
    await reg.load();
    return { reg, hits, holdLocal: () => { let open!: () => void; hold = new Promise<void>((r) => (open = r)); return open; } };
  }
  const text = [{ role: 'user', content: 'hi' }];

  it('sends a call to a free hosted provider while the local one is busy, never to a paid one', async () => {
    const { reg, hits, holdLocal } = await setup();
    const open = holdLocal();
    const first = reg.chat(text, [], never);
    await tick(50);
    assert.equal(reg.localView().inFlight, 1);
    const second = await reg.chat(text, [], never);
    assert.equal(second.provider, 'free');
    open();
    assert.equal((await first).provider, 'mine');
    assert.deepEqual([...new Set(hits)].sort(), ['free', 'mine']);
  });

  it('keeps the call local when spilling is off, and queues it', async () => {
    const { reg, hits, holdLocal } = await setup();
    reg.configureLocal({ ...fast, spill: false });
    const open = holdLocal();
    const first = reg.chat(text, [], never);
    await tick(50);
    const second = reg.chat(text, [], never);
    await tick(80);
    assert.equal(reg.localView().waiting, 1);
    open();
    assert.equal((await Promise.all([first, second])).every((r) => r.provider === 'mine'), true);
    assert.equal(hits.includes('free'), false);
  });

  it('keeps a call with an image local, and a call pinned to one provider on it', async () => {
    const { reg, hits, holdLocal } = await setup();
    const open = holdLocal();
    const first = reg.chat(text, [], never);
    await tick(50);
    const withImage = [{ role: 'user', content: [{ type: 'text', text: 'what is this' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }] as never;
    const img = reg.chat(withImage, [], never);
    const pinned = reg.chat(text, [], never, undefined, undefined, 'mine');
    await tick(80);
    assert.equal(reg.localView().waiting, 2);
    open();
    const done = await Promise.all([first, img, pinned]);
    assert.deepEqual(done.map((r) => r.provider), ['mine', 'mine', 'mine']);
    assert.equal(hits.includes('free'), false);
    assert.equal(hits.includes('paid'), false);
  });

  it('falls back to the local server when the hosted ones fail', async () => {
    const { reg, hits, holdLocal } = await setup();
    const real = globalThis.fetch;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => (String(url).includes('free.') ? new Response('{"error":{"message":"down"}}', { status: 500 }) : real(url, init))) as typeof fetch;
    const open = holdLocal();
    const first = reg.chat(text, [], never);
    await tick(50);
    const second = reg.chat(text, [], never);
    await tick(80);
    open();
    assert.equal((await second).provider, 'mine');
    await first;
    assert.equal(hits.includes('paid'), false);
  });
});
