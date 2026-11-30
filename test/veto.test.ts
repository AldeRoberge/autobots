import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { Council, vetoedMatch } from '../src/brain.ts';
import { loadConfig } from '../src/config.ts';
import { Ops } from '../src/ops.ts';
import { builtin } from '../src/providers/builtin.ts';
import { Registry } from '../src/providers/registry.ts';
import { IDEA_VETOED, Runner } from '../src/runner.ts';
import { startServer } from '../src/server.ts';
import { Log, Store } from '../src/store.ts';
import type { Idea, Repo, State } from '../src/types.ts';
import { cleanup, makeRepo, sandbox } from './kit.ts';
import { removeTemp, settle } from './teardown.ts';

delete process.env.AUTOBOTS_TOKEN;

const idea = (o: Partial<Idea> & Pick<Idea, 'id' | 'title'>): Idea => ({ repo: 'demo', prompt: `${o.title}.`, proposedBy: 'Power user', created: Date.now(), status: 'rejected', opinions: [], ...o });

/** A real runner (paused, so nothing runs) over one repo, `demo`, with its home in a temp dir. */
async function setup() {
  const base = mkdtempSync(join(tmpdir(), 'autobots-veto-'));
  const demo = join(base, 'roots', 'demo');
  mkdirSync(demo, { recursive: true });
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  for (const args of [['init', '-q', '-b', 'main'], ['add', 'README.md'], ['commit', '-q', '-m', 'init']]) {
    if (args[0] === 'add') writeFileSync(join(demo, 'README.md'), '# demo\n');
    execFileSync('git', args, { cwd: demo, env, stdio: 'ignore' });
  }
  const keyless = builtin.filter((b) => b.keyless).map((b) => b.id);
  const cfg = loadConfig(join(base, 'home'), { roots: [join(base, 'roots')], disabledProviders: keyless });
  cfg.port = 0;
  const store = new Store(cfg.home);
  const registry = new Registry(cfg.home, cfg.disabledProviders);
  await registry.load();
  const runner = new Runner(cfg, store, new Log(cfg.home), registry);
  await runner.refresh();
  store.mutate((s) => void (s.paused = true));
  /** A scout idea already picked into a task, as a scout pass leaves it. */
  const picked = (title: string, status: 'inbox' | 'queued' = 'queued') => {
    const i = idea({ id: `i-${title.replace(/\W+/g, '-')}`, title, status: 'picked' });
    const t = runner.add({ repo: 'demo', prompt: `${title}\n\n${i.prompt}`, priority: 3, source: 'scout', key: `scout:${i.id}`, status })!;
    store.mutate((s) => {
      s.ideas.unshift(i);
      i.taskId = t.id;
      t.ideaId = i.id;
    });
    return { i, t };
  };
  const done = async () => {
    await settle(runner);
    removeTemp(base);
  };
  return { cfg, store, runner, picked, done };
}

describe('vetoed ideas', () => {
  test('a title that repeats a vetoed one matches it; different ideas do not', () => {
    const vetoed = [{ title: 'Add undo shortcut' }, { title: 'Dark mode' }];
    assert.equal(vetoedMatch('Add undo shortcut', vetoed)?.title, 'Add undo shortcut');
    assert.equal(vetoedMatch('Add an Undo keyboard shortcut', vetoed)?.title, 'Add undo shortcut');
    assert.equal(vetoedMatch('Add undo shortcuts', vetoed)?.title, 'Add undo shortcut');
    assert.equal(vetoedMatch('Let users switch to dark mode in settings', vetoed)?.title, 'Dark mode');
    assert.equal(vetoedMatch('Show captured pieces', vetoed), undefined);
    assert.equal(vetoedMatch('Add hint button', vetoed), undefined);
    assert.equal(vetoedMatch('Add hint button 2', [{ title: 'Add hint button 1' }]), undefined, 'two numbered siblings are different ideas');
  });

  test('scouts are told about vetoes, a repeat of a vetoed idea is refused, and an idea vetoed mid-debate is never picked', { timeout: 30_000 }, async () => {
    const sb = sandbox();
    try {
      const t = makeRepo(sb, 'Hexalt', { 'README.md': '# Hexalt\nA hex strategy game.' });
      const repo = { name: 'Hexalt', path: t.path, defaultBranch: 'main', hasOrigin: false } as unknown as Repo;
      const old = idea({ id: 'old', repo: 'Hexalt', title: 'Add undo shortcut', vetoed: { at: 1 } });
      const state = { ideas: [old], tasks: [] } as unknown as State;
      const prompts: string[] = [];
      const added: string[] = [];
      const r = {
        store: { state, mutate: (fn: (s: State) => void) => fn(state) },
        log: { add: () => {} },
        ops: new Ops(),
        cfg: { scout: { autoQueue: false } },
        add: (n: { prompt: string }) => (added.push(n.prompt), { id: `task${added.length}` }),
        registry: {
          chat: async (msgs: { content: string }[], _tools: unknown, _signal: unknown, _x: unknown, prefer: number) => {
            const reply = (content: string) => ({ message: { content }, provider: 'fake' });
            if (msgs[0]!.content.includes('reviewing proposed changes')) {
              // You veto the best idea while the scouts are still reviewing it.
              const best = state.ideas.find((i) => i.title === 'Show threatened tiles');
              if (best && !best.vetoed) best.vetoed = { at: Date.now() };
              return reply('[{"i":0,"value":9,"risk":1,"effort":2,"comment":"great"},{"i":1,"value":7,"risk":2,"effort":3,"comment":"good"}]');
            }
            prompts.push(msgs[1]!.content);
            const ideas = prefer === 0 ? [{ title: 'Add an undo keyboard shortcut', prompt: 'Ctrl+Z undoes the last move.' }] : prefer === 1 ? [{ title: 'Show threatened tiles', prompt: 'Tint tiles under attack.' }] : [{ title: 'Show move count', prompt: 'Count moves in the header.' }];
            return reply(JSON.stringify({ ideas }));
          },
        },
      } as unknown as Runner;

      const picked = await new Council(r).scout(repo);

      assert.ok(prompts.length === 3 && prompts.every((p) => /Vetoed by the project's owner[^\n]*Add undo shortcut/.test(p)), 'every scout is told what you vetoed');
      const repeat = state.ideas.find((i) => i.title === 'Add an undo keyboard shortcut')!;
      assert.equal(repeat.status, 'rejected');
      assert.ok(repeat.opinions.some((o) => o.agent === 'Your veto' && o.text.includes('Add undo shortcut')));
      assert.equal(picked?.title, 'Show move count', 'the idea vetoed during the debate lost, even with the best score');
      assert.equal(added.length, 1);
      assert.ok(!added.some((p) => p.includes('threatened')), 'no task was made from a vetoed idea');
    } finally {
      cleanup(sb);
    }
  });

  test('a veto cancels the idea task, blocks retries, survives a restart, and Restore puts the task back', async () => {
    const h = await setup();
    try {
      const { i, t } = h.picked('Show move hints', 'queued');
      assert.equal(h.runner.vetoIdea(i), 'cancelled');
      assert.equal(t.status, 'cancelled');
      assert.equal(t.note, IDEA_VETOED);
      assert.equal(i.vetoed?.task, 'queued');
      assert.equal(h.runner.retryable(t), false, 'a vetoed idea never turns back into a task by retrying it');
      h.runner.retry(t);
      assert.equal(t.status, 'cancelled');

      // Saved in data/state.json: a fresh Store (a restart) still has the veto.
      h.store.flush();
      const again = new Store(h.cfg.home).state.ideas.find((x) => x.id === i.id)!;
      assert.equal(again.vetoed?.task, 'queued');

      assert.equal(h.runner.restoreIdea(i), 'restored');
      assert.equal(i.vetoed, undefined);
      assert.equal(t.status, 'queued');
      assert.equal(t.note, undefined);
      assert.equal(h.runner.restoreIdea(i), 'none', 'restoring twice changes nothing');
    } finally {
      await h.done();
    }
  });

  test('an inbox task comes back to the inbox; a delivered task is left alone', async () => {
    const h = await setup();
    try {
      const a = h.picked('Show move hints', 'inbox');
      h.runner.vetoIdea(a.i);
      h.runner.restoreIdea(a.i);
      assert.equal(a.t.status, 'inbox');

      const b = h.picked('Show captured pieces');
      h.store.mutate(() => void (b.t.status = 'delivered'));
      assert.equal(h.runner.vetoIdea(b.i), 'kept');
      assert.equal(b.t.status, 'delivered');
      assert.equal(h.runner.restoreIdea(b.i), 'none');
      assert.equal(b.t.status, 'delivered');
    } finally {
      await h.done();
    }
  });

  test('POST /api/ideas/:id/veto and /restore, and every vetoed idea is in the state, however old', async () => {
    const h = await setup();
    const s = await startServer(h.runner);
    const url = `http://127.0.0.1:${s.port}`;
    const post = (p: string) => fetch(url + p, { method: 'POST', headers: { 'x-autobots': '1', 'content-type': 'application/json' }, body: '{}' });
    const state = async () => (await (await fetch(url + '/api/state')).json()) as { ideas: Idea[]; tasks: { id: string; status: string }[] };
    try {
      const { i, t } = h.picked('Show move hints');
      // 50 newer ideas push it past the 40 the dashboard lists.
      h.store.mutate((st) => void st.ideas.unshift(...Array.from({ length: 50 }, (_, n) => idea({ id: `n${n}`, title: `Newer idea ${n}` }))));
      assert.ok(!(await state()).ideas.some((x) => x.id === i.id));

      const v = await post(`/api/ideas/${i.id}/veto`);
      assert.equal(v.status, 200);
      assert.equal(((await v.json()) as { task: string }).task, 'cancelled');
      let st = await state();
      assert.ok(st.ideas.find((x) => x.id === i.id)?.vetoed, 'a vetoed idea is always listed, so it can be restored');
      assert.equal(st.tasks.find((x) => x.id === t.id)?.status, 'cancelled');
      assert.equal((await post(`/api/ideas/${i.id}/veto`)).status, 409);
      assert.equal((await post(`/api/tasks/${t.id}/retry`)).status, 409);
      assert.equal((await post('/api/ideas/nope/veto')).status, 404);

      const r = await post(`/api/ideas/${i.id}/restore`);
      assert.equal(r.status, 200);
      assert.equal(((await r.json()) as { task: string }).task, 'restored');
      st = await state();
      assert.ok(!st.ideas.some((x) => x.id === i.id && x.vetoed));
      assert.equal(st.tasks.find((x) => x.id === t.id)?.status, 'queued');
      assert.equal((await post(`/api/ideas/${i.id}/restore`)).status, 409);
    } finally {
      await s.close();
      await h.done();
    }
  });
});
