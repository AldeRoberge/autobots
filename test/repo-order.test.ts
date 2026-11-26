import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { builtin } from '../src/providers/builtin.ts';
import { Registry } from '../src/providers/registry.ts';
import { Runner } from '../src/runner.ts';
import { startServer } from '../src/server.ts';
import { Log, Store } from '../src/store.ts';
import { repoRank, sortByOrder } from '../src/util.ts';

delete process.env.AUTOBOTS_TOKEN;
type Json = any;

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, stdio: 'ignore', env: ENV });

/** A roots dir holding the given git repos, each with one commit and no origin. */
function makeRoots(base: string, names: string[]) {
  const root = join(base, 'roots');
  for (const n of names) {
    const d = join(root, n);
    mkdirSync(d, { recursive: true });
    git(d, 'init', '-b', 'main');
    writeFileSync(join(d, 'README.md'), `# ${n}\n`);
    git(d, 'add', 'README.md');
    git(d, 'commit', '-m', 'init');
  }
  return root;
}

async function boot(base: string, root: string) {
  const keyless = builtin.filter((b) => b.keyless).map((b) => b.id);
  const cfg = loadConfig(join(base, 'home'), { roots: [root], disabledProviders: keyless });
  cfg.port = 0;
  const store = new Store(cfg.home);
  const registry = new Registry(cfg.home, cfg.disabledProviders);
  await registry.load();
  const runner = new Runner(cfg, store, new Log(cfg.home), registry);
  await runner.refresh();
  store.mutate((s) => void (s.paused = true));
  return runner;
}

describe('sortByOrder and repoRank', () => {
  const items = ['alpha', 'beta', 'gamma', 'delta'].map((name) => ({ name }));
  it('keeps the given order when no manual order is set', () => {
    assert.deepEqual(sortByOrder(items, undefined).map((x) => x.name), ['alpha', 'beta', 'gamma', 'delta']);
    assert.deepEqual(sortByOrder(items, []).map((x) => x.name), ['alpha', 'beta', 'gamma', 'delta']);
  });
  it('puts placed projects first, in their order, and the rest after in their old order', () => {
    assert.deepEqual(sortByOrder(items, ['gamma', 'alpha']).map((x) => x.name), ['gamma', 'alpha', 'beta', 'delta']);
  });
  it('ranks unplaced projects after every placed one, all equal', () => {
    assert.equal(repoRank(['b', 'a'], 'b'), 0);
    assert.equal(repoRank(['b', 'a'], 'a'), 1);
    assert.equal(repoRank(['b', 'a'], 'z'), repoRank(undefined, 'y'));
    assert.ok(repoRank(['b', 'a'], 'z') > 1);
  });
});

describe('manual project order', () => {
  let base: string;
  let root: string;
  let runner: Runner;
  let url: string;
  let close: () => Promise<void>;
  const state = async (): Promise<Json> => (await fetch(url + '/api/state')).json();
  const order = (body: unknown) => fetch(url + '/api/repos/order', { method: 'POST', headers: { 'x-autobots': '1', 'content-type': 'application/json' }, body: JSON.stringify(body) });

  before(async () => {
    base = mkdtempSync(join(tmpdir(), 'autobots-order-'));
    root = makeRoots(base, ['alpha', 'beta', 'gamma']);
    runner = await boot(base, root);
    const s = await startServer(runner);
    url = `http://127.0.0.1:${s.port}`;
    close = s.close;
  });
  after(async () => {
    await close();
    runner.store.flush();
    rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('lists projects A to Z until an order is set', async () => {
    const s = await state();
    assert.equal(s.manualOrder, false);
    assert.deepEqual(s.repos.map((r: Json) => r.name), ['alpha', 'beta', 'gamma']);
    assert.ok(s.repos.every((r: Json) => r.ranked === false));
  });

  it('saves an order, lists projects in it, and drops names that are not projects', async () => {
    const res = await order({ order: ['gamma', 'nope', 'alpha', 'gamma'] });
    assert.equal(res.status, 200);
    assert.deepEqual((await res.json()).order, ['gamma', 'alpha']);
    const s = await state();
    assert.equal(s.manualOrder, true);
    assert.deepEqual(s.repos.map((r: Json) => r.name), ['gamma', 'alpha', 'beta']);
    assert.deepEqual(s.repos.map((r: Json) => r.ranked), [true, true, false]);
  });

  it('keeps the order across a restart', async () => {
    runner.store.flush();
    const again = await boot(base, root);
    assert.deepEqual(again.repos.map((r) => r.name), ['gamma', 'alpha', 'beta']);
    assert.deepEqual(again.store.state.repoOrder, ['gamma', 'alpha']);
  });

  it('keeps the place of a project that is missing from disk for now', async () => {
    renameSync(join(root, 'gamma'), join(base, 'gamma-away'));
    try {
      await runner.refresh();
      assert.deepEqual(runner.repos.map((r) => r.name), ['alpha', 'beta']);
      await order({ order: ['beta', 'alpha'] });
      assert.deepEqual(runner.store.state.repoOrder, ['beta', 'alpha', 'gamma']);
    } finally {
      renameSync(join(base, 'gamma-away'), join(root, 'gamma'));
      await runner.refresh();
    }
    assert.deepEqual(runner.repos.map((r) => r.name), ['beta', 'alpha', 'gamma']);
  });

  it('rejects a body that is not a list of names', async () => {
    for (const body of [{}, { order: 'alpha' }, { order: [1, 2] }]) {
      const res = await order(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal((await res.json()).error.code, 'bad_order');
    }
  });

  it('goes back to A to Z with null', async () => {
    const res = await order({ order: null });
    assert.deepEqual((await res.json()).order, []);
    const s = await state();
    assert.equal(s.manualOrder, false);
    assert.deepEqual(s.repos.map((r: Json) => r.name), ['alpha', 'beta', 'gamma']);
    assert.equal(runner.store.state.repoOrder, undefined);
  });
});
