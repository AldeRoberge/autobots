import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { ChatStore, enginePrompt, listBackends, runTurn, trimHistory, type ChatEvent, type ChatHost, type ChatMessage } from '../src/chats.ts';
import { builtin } from '../src/providers/builtin.ts';
import { Registry } from '../src/providers/registry.ts';
import { loadConfig } from '../src/config.ts';
import { Runner } from '../src/runner.ts';
import { startServer } from '../src/server.ts';
import { Log, Store } from '../src/store.ts';

delete process.env.AUTOBOTS_TOKEN;

const msg = (role: 'user' | 'assistant', content: string, at = 1): ChatMessage => ({ id: String(at), role, content, at });
const tmp = () => mkdtempSync(join(tmpdir(), 'autobots-chats-'));
const rm = (d: string) => rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });

describe('chat history helpers', () => {
  it('keeps the newest turns that fit, starting on a user turn', () => {
    const log = [msg('user', 'a'.repeat(50)), msg('assistant', 'b'.repeat(50)), msg('user', 'c'.repeat(50)), msg('assistant', 'd'.repeat(50)), msg('user', 'e'.repeat(50))];
    const t = trimHistory(log, 160);
    assert.deepEqual(t.map((m) => m.content[0]), ['c', 'd', 'e']);
    assert.equal(trimHistory(log, 1).length, 1);
  });
  it('sends a lone message as it is and a conversation as a transcript', () => {
    assert.equal(enginePrompt('demo', [msg('user', 'hi')]), 'hi');
    const p = enginePrompt('demo', [msg('user', 'hi'), msg('assistant', 'hello'), msg('user', 'more')]);
    assert.match(p, /project "demo"/);
    assert.match(p, /User:\nhi\n\nAssistant:\nhello\n\nUser:\nmore\n\nAssistant:$/);
  });
});

describe('ChatStore', () => {
  it('creates a fork that copies earlier messages under new ids', () => {
    const home = tmp();
    try {
      const s = new ChatStore(home);
      const a = s.create({ repo: 'one', backend: 'engine:claude' });
      const m1 = msg('user', 'one', 5);
      s.append(a.id, m1);
      s.append(a.id, msg('assistant', 'two', 6));
      const f = s.create({ repo: 'one', backend: 'engine:claude', log: [m1] });
      assert.equal(f.log.length, 1);
      assert.equal(f.log[0]!.content, 'one');
      assert.notEqual(f.log[0]!.id, m1.id);
      assert.equal(s.get(a.id)!.log.length, 2);
    } finally {
      rm(home);
    }
  });

  it('persists chats, lists newest first, filters, and survives a restart', () => {
    const home = tmp();
    try {
      const s = new ChatStore(home);
      const a = s.create({ repo: 'one', backend: 'engine:claude' });
      const b = s.create({ repo: 'two', backend: 'provider:groq', model: 'm' });
      s.append(a.id, msg('user', 'fix the login bug please', Date.now() + 60_000));
      assert.equal(s.get(a.id)!.title, 'fix the login bug please');
      assert.deepEqual(s.list().map((c) => c.id), [a.id, b.id]);
      assert.deepEqual(s.list({ repo: 'two' }).map((c) => c.id), [b.id]);
      assert.deepEqual(s.list({ q: 'LOGIN' }).map((c) => c.id), [a.id]);
      s.update(b.id, { archived: true, title: 'Renamed' });
      assert.deepEqual(s.list().map((c) => c.id), [a.id]);
      assert.equal(s.list({ archived: true })[0]!.title, 'Renamed');
      const again = new ChatStore(home);
      assert.equal(again.get(a.id)!.log.length, 1);
      assert.equal(again.get(b.id)!.model, 'm');
      assert.ok(again.remove(a.id));
      assert.equal(new ChatStore(home).get(a.id), undefined);
    } finally {
      rm(home);
    }
  });
  it('skips a damaged chat file', () => {
    const home = tmp();
    try {
      mkdirSync(join(home, 'chats'));
      writeFileSync(join(home, 'chats', 'deadbeef.json'), '{nope');
      assert.deepEqual(new ChatStore(home).list(), []);
    } finally {
      rm(home);
    }
  });
});

describe('runTurn', () => {
  const host = (over: Partial<ChatHost> = {}): ChatHost => ({
    engines: [{ name: 'fake', ready: true, run: async (o) => { o.onData('hel'); o.onData('lo'); return { ok: true, out: `echo: ${o.prompt}` }; } }, { name: 'down', ready: false, reason: 'not installed', run: async () => ({ ok: false, out: '' }) }],
    providers: [{ id: 'pro', name: 'Pro', model: 'big', ready: true, reason: null }],
    chat: async (m, _s, _n, _p, model) => ({ text: `got ${m.length} (${model ?? 'default'})` }),
    repoPath: () => tmpdir(),
    ...over,
  });
  const turn = async (s: ChatStore, h: ChatHost, id: string, text: string) => {
    const ev: ChatEvent[] = [];
    await runTurn(s, h, id, text, (e) => ev.push(e));
    return ev;
  };

  it('answers with an engine, streams, saves both messages and frees the chat', async () => {
    const home = tmp();
    try {
      const s = new ChatStore(home);
      const c = s.create({ repo: 'demo', backend: 'engine:fake' });
      const ev = await turn(s, host(), c.id, 'hi there');
      assert.deepEqual(ev.map((e) => e.type), ['start', 'trying', 'delta', 'delta', 'message', 'done']);
      const got = s.get(c.id)!;
      assert.deepEqual(got.log.map((m) => m.role), ['user', 'assistant']);
      assert.equal(got.log[1]!.content, 'echo: hi there');
      assert.equal(got.log[1]!.backend, 'engine:fake');
      assert.equal(got.busy, false);
      const ev2 = await turn(s, host(), c.id, 'again');
      assert.match((ev2.find((e) => e.type === 'message') as { message: ChatMessage }).message.content, /Assistant:$/);
    } finally {
      rm(home);
    }
  });

  it('auto falls back to the next ready backend when one fails, and says so', async () => {
    const home = tmp();
    try {
      const s = new ChatStore(home);
      const c = s.create({ repo: 'demo', backend: 'auto' });
      const broken = { name: 'broken', ready: true, run: async (o: { onData: (s: string) => void }) => { o.onData('partial'); return { ok: false, out: 'no provider' }; } };
      const h = host({ engines: [broken, ...host().engines], order: ['broken', 'fake'] });
      const ev = await turn(s, h, c.id, 'hi');
      assert.deepEqual(ev.map((e) => e.type), ['start', 'trying', 'delta', 'note', 'note', 'reset', 'trying', 'delta', 'delta', 'message', 'done']);
      const m = s.get(c.id)!.log[1]!;
      assert.equal(m.backend, 'engine:fake');
      assert.equal(m.error, undefined);
      assert.equal(m.content, 'echo: hi');
      // every backend failing gives one error that lists each reason
      const dead = host({ engines: [broken], providers: [], order: ['broken'] });
      const c2 = s.create({ repo: 'demo', backend: 'auto' });
      await turn(s, dead, c2.id, 'x');
      const e = s.get(c2.id)!.log[1]!;
      assert.equal(e.error, true);
      assert.match(e.content, /Auto tried 1 backend/);
      assert.match(e.content, /broken: no provider/);
    } finally {
      rm(home);
    }
  });

  it('answers with a provider and the chosen model, and can switch backend mid-chat', async () => {
    const home = tmp();
    try {
      const s = new ChatStore(home);
      const c = s.create({ repo: 'demo', backend: 'provider:pro', model: 'small' });
      await turn(s, host(), c.id, 'q');
      assert.equal(s.get(c.id)!.log[1]!.content, 'got 2 (small)');
      s.update(c.id, { backend: 'engine:fake', model: '' });
      await turn(s, host(), c.id, 'q2');
      assert.equal(s.get(c.id)!.log[3]!.backend, 'engine:fake');
    } finally {
      rm(home);
    }
  });

  it('turns failures into a saved error message', async () => {
    const home = tmp();
    try {
      const s = new ChatStore(home);
      const down = s.create({ repo: 'demo', backend: 'engine:down' });
      const ev = await turn(s, host(), down.id, 'x');
      assert.ok(ev.some((e) => e.type === 'error'));
      assert.equal(s.get(down.id)!.log[1]!.error, true);
      assert.match(s.get(down.id)!.log[1]!.content, /not installed/);
      const gone = s.create({ repo: 'demo', backend: 'engine:fake' });
      await turn(s, host({ repoPath: () => undefined }), gone.id, 'x');
      assert.match(s.get(gone.id)!.log[1]!.content, /no longer here/);
      const boom = s.create({ repo: 'demo', backend: 'provider:pro' });
      await turn(s, host({ chat: async () => { throw new Error('rate limited'); } }), boom.id, 'x');
      assert.equal(s.get(boom.id)!.log[1]!.content, 'rate limited');
    } finally {
      rm(home);
    }
  });

  it('stop keeps what was written and refuses a second turn while busy', async () => {
    const home = tmp();
    try {
      const s = new ChatStore(home);
      const c = s.create({ repo: 'demo', backend: 'engine:fake' });
      const slow = host({ engines: [{ name: 'fake', ready: true, run: (o) => new Promise((res) => { o.onData('partial'); o.signal.addEventListener('abort', () => res({ ok: false, out: '', aborted: true })); }) }] });
      const p = turn(s, slow, c.id, 'go');
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(s.get(c.id)!.busy, true);
      assert.deepEqual(await turn(s, slow, c.id, 'second'), []);
      assert.ok(s.stop(c.id));
      await p;
      assert.match(s.get(c.id)!.log[1]!.content, /\(stopped\)/);
      assert.equal(s.get(c.id)!.busy, false);
    } finally {
      rm(home);
    }
  });

  it('lists engines and providers as backends', () => {
    const b = listBackends(host());
    assert.deepEqual(b.map((x) => x.id), ['engine:fake', 'engine:down', 'provider:pro']);
    assert.equal(b[1]!.reason, 'not installed');
    assert.equal(b[2]!.canEdit, false);
  });
});

describe('chat HTTP API', () => {
  let base = '';
  let url = '';
  let close: () => Promise<void>;
  let runner: Runner;
  const H = { 'x-autobots': '1', 'content-type': 'application/json' };
  const post = async (path: string, body: unknown = {}) => {
    const r = await fetch(url + path, { method: 'POST', headers: H, body: JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };
  const get = async (path: string) => (await fetch(url + path)).json() as Promise<any>;

  before(async () => {
    base = tmp();
    const demo = join(base, 'roots', 'demo');
    mkdirSync(demo, { recursive: true });
    const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
    writeFileSync(join(demo, 'README.md'), '# demo\n');
    for (const a of [['init', '-b', 'main'], ['add', 'README.md'], ['commit', '-m', 'init']]) execFileSync('git', a, { cwd: demo, stdio: 'ignore', env });
    // A custom engine that answers from stdin: node -e "...".
    const script = join(base, 'echo.mjs');
    writeFileSync(script, "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write('echo: '+s.trim()));");
    const keyless = builtin.filter((b) => b.keyless).map((b) => b.id);
    const cfg = loadConfig(join(base, 'home'), { roots: [join(base, 'roots')], disabledProviders: keyless, engines: { order: ['echo'], custom: { echo: { command: process.execPath, args: [script] } } } });
    cfg.port = 0;
    const store = new Store(cfg.home);
    const registry = new Registry(cfg.home, cfg.disabledProviders);
    await registry.load();
    runner = new Runner(cfg, store, new Log(cfg.home), registry);
    await runner.refresh();
    store.mutate((s) => void (s.paused = true));
    const s = await startServer(runner);
    url = `http://127.0.0.1:${s.port}`;
    close = s.close;
  });
  after(async () => {
    await close();
    runner.store.flush();
    rm(base);
  });

  it('creates a chat, streams an answer from an engine, and resumes it', async () => {
    const backends = (await get('/api/chat/backends')).backends;
    assert.equal(backends.find((b: any) => b.id === 'engine:echo').ready, true);
    const created = JSON.parse((await post('/api/chat/sessions', { repo: 'demo' })).text);
    assert.equal(created.backend, 'auto');
    const sent = await post(`/api/chat/sessions/${created.id}/send`, { text: 'hello world' });
    assert.equal(sent.status, 200);
    const frames = sent.text.split('\n\n').filter(Boolean).map((f) => JSON.parse(f.replace(/^data: /, '')));
    assert.equal(frames[0].type, 'start');
    assert.equal(frames.at(-1).type, 'done');
    assert.equal(frames.find((f: any) => f.type === 'message').message.content, 'echo: hello world');
    const full = await get(`/api/chat/sessions/${created.id}`);
    assert.equal(full.title, 'hello world');
    assert.equal(full.log.length, 2);
    const projects = (await get('/api/chat/projects')).projects;
    assert.equal(projects[0].name, 'demo');
    assert.equal(projects[0].recent[0].id, created.id);
    assert.equal((await get('/api/chat/sessions?repo=demo')).sessions.length, 1);
    const renamed = JSON.parse((await post(`/api/chat/sessions/${created.id}`, { title: 'Login work' })).text);
    assert.equal(renamed.title, 'Login work');
    assert.equal(JSON.parse((await post(`/api/chat/sessions/${created.id}/delete`)).text).ok, true);
    assert.equal((await fetch(`${url}/api/chat/sessions/${created.id}`)).status, 404);
  });

  it('rejects bad input', async () => {
    assert.equal((await post('/api/chat/sessions', { repo: 'nope' })).status, 400);
    assert.equal((await post('/api/chat/sessions', { repo: 'demo', backend: 'engine:nope' })).status, 400);
    const c = JSON.parse((await post('/api/chat/sessions', { repo: 'demo' })).text);
    assert.equal((await post(`/api/chat/sessions/${c.id}/send`, { text: '  ' })).status, 400);
    assert.equal((await post('/api/chat/sessions/00000000/send', { text: 'x' })).status, 404);
  });
});
