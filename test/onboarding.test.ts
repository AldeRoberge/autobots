import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { loadConfig, saveConfigKeys, type Config } from '../src/config.ts';
import { scanForRepos, suggestRoots } from '../src/discover.ts';
import { onboardingStatus, Scans, validateRoots } from '../src/onboarding.ts';
import { builtin } from '../src/providers/builtin.ts';
import { Registry } from '../src/providers/registry.ts';
import { Runner } from '../src/runner.ts';
import { startServer } from '../src/server.ts';
import { Log, Store } from '../src/store.ts';

delete process.env.AUTOBOTS_TOKEN;

const tmp = (): string => mkdtempSync(join(tmpdir(), 'autobots-onb-'));
const dirs: string[] = [];
const fresh = () => {
  const d = tmp();
  dirs.push(d);
  return d;
};
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
/** A folder that looks like a clone to the scanner (no git binary needed). */
const fakeClone = (path: string, as: 'dir' | 'file' = 'dir') => {
  mkdirSync(path, { recursive: true });
  if (as === 'dir') mkdirSync(join(path, '.git'));
  else writeFileSync(join(path, '.git'), 'gitdir: ../elsewhere\n');
};

describe('scanForRepos', () => {
  it('finds clones at any depth up to the limit, including worktree .git files', async () => {
    const root = fresh();
    fakeClone(join(root, 'a'));
    fakeClone(join(root, 'group', 'b'));
    fakeClone(join(root, 'group', 'deep', 'c'), 'file');
    fakeClone(join(root, 'x', 'y', 'z', 'too-deep'));
    const shallow = await scanForRepos([root], { maxDepth: 3 });
    assert.deepEqual([...shallow.repos].sort(), [join(root, 'a'), join(root, 'group', 'b'), join(root, 'group', 'deep', 'c')].sort());
    const deep = await scanForRepos([root], { maxDepth: 5 });
    assert.equal(deep.repos.length, 4);
    assert.equal(deep.truncated, false);
  });

  it('skips build folders and dot folders, and does not search inside a clone', async () => {
    const root = fresh();
    fakeClone(join(root, 'node_modules', 'pkg'));
    fakeClone(join(root, '.cache', 'thing'));
    fakeClone(join(root, 'app'));
    fakeClone(join(root, 'app', 'packages', 'nested'));
    const { repos } = await scanForRepos([root]);
    assert.deepEqual(repos, [join(root, 'app')]);
  });

  it('reports a start folder that is itself a clone, and ignores missing folders', async () => {
    const root = fresh();
    fakeClone(root);
    const { repos } = await scanForRepos([root, join(root, 'does-not-exist')]);
    assert.deepEqual(repos, [root]);
  });

  it('stops at the repo cap and says so', async () => {
    const root = fresh();
    for (const n of ['a', 'b', 'c', 'd']) fakeClone(join(root, n));
    const r = await scanForRepos([root], { maxRepos: 2 });
    assert.equal(r.repos.length, 2);
    assert.equal(r.truncated, true);
  });

  it('can be aborted', async () => {
    const root = fresh();
    fakeClone(join(root, 'a'));
    const ctl = new AbortController();
    ctl.abort();
    const r = await scanForRepos([root], { signal: ctl.signal });
    assert.deepEqual(r.repos, []);
    assert.equal(r.truncated, true);
  });

  it('does not follow symlinked folders', async (t) => {
    const root = fresh();
    const target = fresh();
    fakeClone(join(target, 'real'));
    try {
      symlinkSync(target, join(root, 'link'), 'junction');
    } catch {
      return t.skip('cannot create symlinks here');
    }
    assert.deepEqual((await scanForRepos([root])).repos, []);
  });
});

describe('suggestRoots', () => {
  it('groups clones by parent folder, biggest group first', () => {
    const s = suggestRoots([join('/a', 'one'), join('/b', 'x'), join('/b', 'y'), join('/b', 'z'), join('/a', 'two')]);
    assert.deepEqual(s.map((x) => [x.count, x.sample]), [[3, ['x', 'y', 'z']], [2, ['one', 'two']]]);
    assert.equal(s[0]!.dir, join('/b'));
  });
});

describe('saveConfigKeys', () => {
  it('merges into config.json and keeps what the user wrote', () => {
    const home = fresh();
    writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 5000, peers: [{ name: 'pc', url: 'http://x' }], repos: { demo: { ignore: true } } }));
    saveConfigKeys(home, { roots: [home] });
    const file = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
    assert.equal(file.port, 5000);
    assert.deepEqual(file.repos, { demo: { ignore: true } });
    assert.deepEqual(file.roots, [home]);
    const cfg = loadConfig(home);
    assert.equal(cfg.rootsChosen, true);
    assert.deepEqual(cfg.roots, [home]);
    assert.equal(cfg.peers.length, 1);
  });

  it('creates the file when there is none, and leaves no temp file behind', () => {
    const home = join(fresh(), 'new-home');
    saveConfigKeys(home, { onboarding: { done: true, at: '2026-01-01T00:00:00.000Z' } });
    const cfg = loadConfig(home);
    assert.equal(cfg.onboarding.done, true);
    assert.equal(cfg.rootsChosen, false);
    assert.throws(() => readFileSync(join(home, 'config.json.tmp')));
  });

  it('refuses to overwrite a config.json that is not valid JSON', () => {
    const home = fresh();
    writeFileSync(join(home, 'config.json'), '{ not json');
    assert.throws(() => saveConfigKeys(home, { roots: [home] }), /not valid JSON/);
    assert.equal(readFileSync(join(home, 'config.json'), 'utf8'), '{ not json');
  });

  it('defaults: setup not done, roots not chosen', () => {
    const cfg = loadConfig(fresh());
    assert.deepEqual(cfg.onboarding, { done: false, at: '' });
    assert.equal(cfg.rootsChosen, false);
  });
});

describe('validateRoots', () => {
  it('accepts existing folders, resolves them and drops duplicates', () => {
    const d = fresh();
    assert.deepEqual(validateRoots([d, `${d}${process.platform === 'win32' ? '\\' : '/'}`, ` ${d} `]), [d]);
  });
  it('rejects empty lists, non-strings, files and missing folders', () => {
    const d = fresh();
    writeFileSync(join(d, 'f.txt'), 'x');
    assert.throws(() => validateRoots([]), /at least one/);
    assert.throws(() => validateRoots('nope'), /at least one/);
    assert.throws(() => validateRoots([42]), /must be a path/);
    assert.throws(() => validateRoots([join(d, 'f.txt')]), /not a folder/);
    assert.throws(() => validateRoots([join(d, 'missing')]), /not a folder/);
  });
});

describe('Scans', () => {
  it('runs a folder scan in the background and reports suggestions', async () => {
    const root = fresh();
    fakeClone(join(root, 'p', 'one'));
    fakeClone(join(root, 'p', 'two'));
    const scans = new Scans();
    const job = scans.start('folder', { path: root });
    for (let i = 0; i < 100 && scans.view(job.id)?.state === 'running'; i++) await new Promise((r) => setTimeout(r, 20));
    const done = scans.view(job.id)!;
    assert.equal(done.state, 'done');
    assert.equal(done.repos.length, 2);
    assert.deepEqual(done.suggestions.map((s) => [s.dir, s.count]), [[join(root, 'p'), 2]]);
    assert.equal(scans.view(job.id + 99), null, 'a stale id gets nothing');
  });
  it('rejects a folder that does not exist', () => {
    assert.throws(() => new Scans().start('folder', { path: join(fresh(), 'nope') }), /not a folder/);
    assert.throws(() => new Scans().start('folder', { path: '' }), /not a folder/);
  });
});

// ── a local "provider" that accepts one key, so key tests never touch the network ──
let fake: Server;
let fakePort = 0;
before(async () => {
  fake = createServer((req, res) => {
    const ok = req.headers.authorization === 'Bearer good-key';
    res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' });
    res.end(ok ? '{"data":[]}' : '{"error":{"message":"bad key"}}');
  });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
  fakePort = (fake.address() as { port: number }).port;
});
after(() => new Promise<void>((r) => fake.close(() => r())));

interface Rig {
  cfg: Config;
  runner: Runner;
  url: string;
  home: string;
  roots: string;
  close: () => Promise<void>;
}
async function rig(opts: { roots?: string[]; done?: boolean } = {}): Promise<Rig> {
  const base = fresh();
  const roots = join(base, 'code');
  mkdirSync(roots, { recursive: true });
  const home = join(base, 'home');
  mkdirSync(join(home, 'plugins'), { recursive: true });
  writeFileSync(join(home, 'plugins', 'fake.mjs'), `export default { id: 'fake', name: 'Fake AI', baseUrl: 'http://127.0.0.1:${fakePort}', model: 'm', vars: ['FAKE_API_KEY'] };\n`);
  const keyless = builtin.filter((b) => b.keyless).map((b) => b.id);
  // Every built-in provider is off: the fixture has exactly one, offline provider.
  const cfg = loadConfig(home, { roots: opts.roots ?? [roots], disabledProviders: [...keyless, ...builtin.map((b) => b.id)] });
  cfg.port = 0;
  if (opts.done) cfg.onboarding = { done: true, at: 'x' };
  const store = new Store(cfg.home);
  store.mutate((s) => void (s.paused = true));
  const registry = new Registry(cfg.home, cfg.disabledProviders);
  await registry.load();
  const runner = new Runner(cfg, store, new Log(cfg.home), registry);
  await runner.refresh();
  const srv = await startServer(runner);
  return { cfg, runner, url: `http://127.0.0.1:${srv.port}`, home, roots, close: async () => { await srv.close(); store.flush(); } };
}
const H = { 'x-autobots': '1', 'content-type': 'application/json' };
const post = (r: Rig, path: string, body: unknown) => fetch(r.url + path, { method: 'POST', headers: H, body: JSON.stringify(body) });
const get = (r: Rig, path: string) => fetch(r.url + path);

describe('onboardingStatus', () => {
  it('says setup is needed for an empty install, and not once it is done', async () => {
    const a = await rig();
    try {
      const v = onboardingStatus(a.runner);
      assert.equal(v.needs, true);
      assert.equal(v.steps.find((s) => s.id === 'folders')!.status, 'todo');
      assert.equal(v.repos, 0);
    } finally {
      await a.close();
    }
    const b = await rig({ done: true });
    try {
      assert.equal(onboardingStatus(b.runner).needs, false);
    } finally {
      await b.close();
    }
  });
});

describe('onboarding routes', () => {
  it('GET /api/onboarding and /api/state carry the checklist', async () => {
    const r = await rig();
    try {
      const o = (await (await get(r, '/api/onboarding')).json()) as any;
      assert.equal(o.needs, true);
      assert.deepEqual(o.steps.map((s: any) => s.id), ['basics', 'folders', 'engines', 'providers', 'accounts', 'firstTask']);
      const st = (await (await get(r, '/api/state')).json()) as any;
      assert.equal(st.onboarding.needs, true);
    } finally {
      await r.close();
    }
  });

  it('POST roots saves to config.json, applies at once and rescans', async () => {
    const r = await rig();
    try {
      const other = fresh();
      fakeClone(join(other, 'proj'));
      // fakeClone is not a real repo (no commit), so discoverRepos skips it: the answer is 0 projects but the folder is saved.
      const res = await post(r, '/api/onboarding/roots', { roots: [other] });
      assert.equal(res.status, 200);
      assert.deepEqual(((await res.json()) as any).roots, [other]);
      assert.deepEqual(r.cfg.roots, [other]);
      assert.deepEqual(JSON.parse(readFileSync(join(r.home, 'config.json'), 'utf8')).roots, [other]);
      assert.equal(((await (await get(r, '/api/onboarding')).json()) as any).rootsChosen, true);
    } finally {
      await r.close();
    }
  });

  it('POST roots rejects missing folders and empty lists, and changes nothing', async () => {
    const r = await rig();
    try {
      const before = [...r.cfg.roots];
      for (const roots of [[join(r.roots, 'nope')], [], 'x']) {
        const res = await post(r, '/api/onboarding/roots', { roots });
        assert.equal(res.status, 400);
        assert.equal(((await res.json()) as any).error.code, 'bad_roots');
      }
      assert.deepEqual(r.cfg.roots, before);
    } finally {
      await r.close();
    }
  });

  it('scan job: start, poll, finish', async () => {
    const r = await rig();
    try {
      fakeClone(join(r.roots, 'g', 'one'));
      fakeClone(join(r.roots, 'g', 'two'));
      const start = await post(r, '/api/onboarding/scan', { mode: 'folder', path: r.roots });
      assert.equal(start.status, 202);
      const { id } = (await start.json()) as any;
      let scan: any;
      for (let i = 0; i < 100; i++) {
        scan = ((await (await get(r, `/api/onboarding/scan?id=${id}`)).json()) as any).scan;
        if (scan?.state !== 'running') break;
        await new Promise((x) => setTimeout(x, 20));
      }
      assert.equal(scan.state, 'done');
      assert.equal(scan.repos.length, 2);
      assert.equal(scan.suggestions[0].count, 2);
      assert.equal(((await (await get(r, '/api/onboarding/scan?id=999')).json()) as any).scan, null);
    } finally {
      await r.close();
    }
  });

  it('scan rejects a bad mode and a bad folder', async () => {
    const r = await rig();
    try {
      assert.equal((await post(r, '/api/onboarding/scan', { mode: 'everything' })).status, 400);
      assert.equal((await post(r, '/api/onboarding/scan', { mode: 'folder', path: join(r.roots, 'nope') })).status, 400);
    } finally {
      await r.close();
    }
  });

  it('POST done is remembered in config.json', async () => {
    const r = await rig();
    try {
      assert.equal((await post(r, '/api/onboarding/done', {})).status, 200);
      assert.equal(loadConfig(r.home).onboarding.done, true);
      assert.equal(((await (await get(r, '/api/onboarding')).json()) as any).done, true);
    } finally {
      await r.close();
    }
  });

  it('POST requires the x-autobots header', async () => {
    const r = await rig();
    try {
      const res = await fetch(`${r.url}/api/onboarding/done`, { method: 'POST', body: '{}' });
      assert.equal(res.status, 403);
    } finally {
      await r.close();
    }
  });
});

describe('provider keys', () => {
  it('saves a key to keys.json, tests it, and never returns it', async () => {
    const r = await rig();
    try {
      const bad = await post(r, '/api/providers/fake/key', { var: 'FAKE_API_KEY', value: 'wrong-key' });
      const badBody = JSON.stringify(await bad.json());
      assert.equal(bad.status, 200);
      assert.match(badBody, /"status":"error"/);
      assert.ok(!badBody.includes('wrong-key'));
      const good = (await (await post(r, '/api/providers/fake/key', { var: 'FAKE_API_KEY', value: ' good-key ' })).json()) as any;
      assert.equal(good.health.status, 'ok');
      assert.deepEqual(good.missing, []);
      assert.deepEqual(JSON.parse(readFileSync(join(r.home, 'keys.json'), 'utf8')), { fake: { vars: { FAKE_API_KEY: 'good-key' } } });
      const state = JSON.stringify(await (await get(r, '/api/state')).json());
      assert.ok(!state.includes('good-key') && !state.includes('wrong-key'), 'the key never appears in the state');
      const ob = ((await (await get(r, '/api/onboarding')).json()) as any).steps.find((s: any) => s.id === 'providers');
      assert.equal(ob.status, 'ok');
    } finally {
      await r.close();
    }
  });

  it('an empty value removes the key and keeps the rest of keys.json', async () => {
    const r = await rig();
    try {
      writeFileSync(join(r.home, 'keys.json'), JSON.stringify({ other: { model: 'm1' } }));
      r.runner.registry.setKey('fake', 'FAKE_API_KEY', 'good-key');
      assert.equal(r.runner.registry.list().find((p) => p.id === 'fake')!.missing.length, 0);
      const res = await post(r, '/api/providers/fake/key', { var: 'FAKE_API_KEY', value: '' });
      assert.equal(res.status, 200);
      assert.deepEqual(((await res.json()) as any).missing, ['FAKE_API_KEY']);
      assert.deepEqual(JSON.parse(readFileSync(join(r.home, 'keys.json'), 'utf8')), { other: { model: 'm1' } });
    } finally {
      await r.close();
    }
  });

  it('rejects an unknown provider, an unknown variable and a multi-line value', async () => {
    const r = await rig();
    try {
      assert.equal((await post(r, '/api/providers/nope/key', { var: 'X', value: 'y' })).status, 400);
      assert.equal((await post(r, '/api/providers/fake/key', { var: 'NOT_A_VAR', value: 'y' })).status, 400);
      assert.equal((await post(r, '/api/providers/fake/key', { var: 'FAKE_API_KEY', value: 'a\nb' })).status, 400);
      assert.equal((await post(r, '/api/providers/fake/key', { var: 'FAKE_API_KEY' })).status, 400);
      assert.throws(() => readFileSync(join(r.home, 'keys.json')), 'nothing was written');
    } finally {
      await r.close();
    }
  });
});

describe('Registry.setKey', () => {
  it('works without a server and survives a reload', async () => {
    const home = fresh();
    const reg = new Registry(home, []);
    await reg.load();
    const p = builtin.find((b) => !b.keyless && b.vars.length === 1)!;
    const saved = p.vars.map((v) => [v, process.env[v]] as const);
    for (const v of p.vars) delete process.env[v];
    try {
      assert.equal(reg.list().find((x) => x.id === p.id)!.health.status, 'no-key');
      reg.setKey(p.id, p.vars[0]!, 'abc123');
      assert.equal(reg.list().find((x) => x.id === p.id)!.missing.length, 0);
      const again = new Registry(home, []);
      await again.load();
      assert.equal(again.list().find((x) => x.id === p.id)!.missing.length, 0);
    } finally {
      for (const [v, val] of saved) if (val !== undefined) process.env[v] = val;
    }
  });
});
