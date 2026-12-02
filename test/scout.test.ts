import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { Council } from '../src/brain.ts';
import { Ops } from '../src/ops.ts';
import type { Runner } from '../src/runner.ts';
import type { Idea, Repo, State } from '../src/types.ts';
import { cleanup, makeRepo, sandbox } from './kit.ts';

// A scout reported "proposed 2 ideas for Hexalt" while the Ideas tab still showed "Hexalt (0)":
// ideas were only saved once every persona had replied, so one slow persona hid the others' ideas.
describe('scouts', () => {
  test("a persona's ideas show up as soon as it replies, even while another persona is still working", { timeout: 30_000 }, async () => {
    const sb = sandbox();
    try {
      const t = makeRepo(sb, 'Hexalt', { 'README.md': '# Hexalt\nA hex strategy game.' });
      const repo = { name: 'Hexalt', path: t.path, defaultBranch: 'main', hasOrigin: false } as unknown as Repo;

      const other: Idea = { id: 'old', repo: 'chess', title: 'Show captured pieces', prompt: 'p', proposedBy: 'UX designer', created: 1, status: 'picked', opinions: [] };
      const state = { ideas: [other], tasks: [] } as unknown as State;
      let release!: () => void;
      const slow = new Promise<void>((res) => (release = res));
      const idea = (title: string) => ({ title, prompt: `${title} in the game screen.`, why: 'players see more' });
      const r = {
        store: { state, mutate: (fn: (s: State) => void) => fn(state) },
        ops: new Ops(),
        log: { add: () => {} },
        cfg: { scout: { autoQueue: false } },
        add: () => ({ id: 'task1' }),
        registry: {
          chat: async (msgs: { content: string }[], _tools: unknown, _signal: unknown, _x: unknown, prefer: number) => {
            const reply = (content: string) => ({ message: { content }, provider: 'fake' });
            if (msgs[0]!.content.includes('reviewing proposed changes')) return reply('[{"i":0,"value":7,"risk":2,"effort":3,"comment":"good"},{"i":1,"value":6,"risk":2,"effort":3,"comment":"ok"},{"i":2,"value":5,"risk":2,"effort":3,"comment":"ok"},{"i":3,"value":5,"risk":2,"effort":3,"comment":"ok"}]');
            if (prefer === 0) await slow; // the Product thinker takes its time
            const n = prefer + 1;
            return reply(JSON.stringify({ ideas: [idea(`Add hint button ${n}`), idea(`Add undo shortcut ${n}`)] }));
          },
        },
      } as unknown as Runner;

      const council = new Council(r);
      const done = council.scout(repo);
      const hexalt = () => state.ideas.filter((i) => i.repo === 'Hexalt'); // the Ideas tab's filter
      for (let i = 0; i < 200 && hexalt().length < 4; i++) await new Promise((res) => setTimeout(res, 10));

      assert.equal(hexalt().length, 4, 'UX designer and Power user ideas are listed while the Product thinker is still working');
      assert.deepEqual(new Set(hexalt().map((i) => i.proposedBy)), new Set(['UX designer', 'Power user']));
      assert.ok(council.live().agents.some((a) => a.name === 'Product thinker' && a.state === 'working'));
      assert.ok(state.ideas.includes(other), "other projects' ideas are untouched");

      release();
      const picked = await done;
      assert.equal(hexalt().length, 6);
      assert.ok(picked && hexalt().includes(picked));
      assert.equal(hexalt().filter((i) => i.status === 'picked').length, 1);
      assert.ok(state.ideas.includes(other));
    } finally {
      cleanup(sb);
    }
  });
});
