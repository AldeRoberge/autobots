import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ScoutLive } from '../src/brain.ts';
import type { Attempt, Goal, Task } from '../src/types.ts';
import { DAY } from '../src/util.ts';
import { agentOf, buildSummary, deliveredByDay, deliveryStats, lockedSwitches, reportOf, rollup, scoutsOf, trimTask, visibleIdeas } from '../src/views.ts';

const T0 = Date.UTC(2026, 5, 15, 12);
let seq = 0;
const task = (over: Partial<Task> = {}): Task => ({
  id: `t${++seq}`,
  key: `k${seq}`,
  repo: 'demo',
  title: `task ${seq}`,
  prompt: 'do it',
  priority: 2,
  source: 'manual',
  status: 'queued',
  attempts: [],
  created: T0 - DAY,
  updated: T0 - 1000,
  blockedCount: 0,
  ...over,
});
const attempt = (over: Partial<Attempt> = {}): Attempt => ({ n: 1, engine: 'claude', startedAt: T0 - 60_000, ...over });
const idle: ScoutLive = { repo: null, stage: 'idle', since: 0, agents: [] };
const repos = [{ name: 'demo', defaultBranch: 'main' }];

describe('agentOf', () => {
  it('reports the running stage, progress over top-level steps, engine and base branch', () => {
    const t = task({
      status: 'running',
      phase: 'verify',
      attempts: [
        attempt({
          n: 2,
          branch: 'autobots/x',
          steps: [
            { key: 'a', label: 'Run engine', state: 'done' },
            { key: 'b', label: 'Install', state: 'running', sub: true },
            { key: 'c', label: 'Repo checks', state: 'running' },
            { key: 'd', label: 'Deliver', state: 'pending' },
          ],
        }),
      ],
    });
    assert.deepEqual(agentOf(t, repos), { id: t.id, title: t.title, repo: 'demo', phase: 'verify', branch: 'autobots/x', engine: 'claude', attempt: 2, startedAt: T0 - 60_000, base: 'main', step: 'Repo checks', done: 1, steps: 3, source: 'manual' });
  });

  it('falls back to the default worktree branch and leaves out what it does not know', () => {
    const t = task({ status: 'running', repo: 'gone' });
    assert.deepEqual(agentOf(t, repos), { id: t.id, title: t.title, repo: 'gone', branch: `autobots/${t.id}`, source: 'manual' });
  });
});

describe('reportOf', () => {
  it('prefers the delivered attempt and says merged once merged', () => {
    const t = task({
      status: 'delivered',
      merged: { commit: 'abc', at: T0, branch: 'main', by: 'you', how: 'merge' },
      attempts: [attempt({ n: 1, outcome: 'delivered', branch: 'b1', delivered: 'pr', prUrl: 'https://x/pr/1' }), attempt({ n: 2, outcome: 'no-change', reason: 'later failure', branch: 'b2' })],
    });
    const r = reportOf(t);
    assert.equal(r.status, 'merged');
    assert.equal(r.branch, 'b1');
    assert.equal(r.how, 'pr');
    assert.equal(r.prUrl, 'https://x/pr/1');
    assert.equal(r.ask, undefined);
  });

  it('gives a blocked task an ask and a one-line note', () => {
    const r = reportOf(task({ status: 'blocked', note: 'needs   a\nkey', attempts: [attempt({ reason: 'needs a key' })] }));
    assert.equal(r.note, 'needs a key');
    assert.ok(r.ask?.to && r.ask.why, 'blocked tasks say what you need to do');
  });
});

describe('scoutsOf', () => {
  it('is empty while idle and trims what each agent is doing', () => {
    assert.deepEqual(scoutsOf(idle), {});
    const live: ScoutLive = { repo: 'demo', stage: 'reading', since: 5, agents: [{ name: 'Ana', state: 'working', doing: 'x'.repeat(200), since: 6, provider: 'p' }] };
    const s = scoutsOf(live).scouts!;
    assert.equal(s.repo, 'demo');
    assert.equal(s.agents[0]!.doing.length, 120);
    assert.equal(s.agents[0]!.provider, 'p');
  });
});

describe('buildSummary', () => {
  it('counts tasks by status, keeps the newest 5 blocked and the last day of finished work', () => {
    const tasks = [
      task({ status: 'running' }),
      task({ status: 'queued' }),
      task({ status: 'queued' }),
      ...Array.from({ length: 7 }, (_, i) => task({ status: 'blocked', updated: T0 - i * 1000 })),
      task({ status: 'delivered', updated: T0 - 1000 }),
      task({ status: 'cancelled', updated: T0 - 2000 }),
      task({ status: 'delivered', updated: T0 - 2 * DAY }),
    ];
    const s = buildSummary({ name: 'pc', tickAt: 1, startedAt: 2, paused: false, tasks, repos, machine: null, scouts: idle }, T0);
    assert.equal(s.name, 'pc');
    assert.equal(s.running.length, 1);
    assert.equal(s.queued, 2);
    assert.equal(s.blocked, 7);
    assert.equal(s.delivered24h, 1);
    assert.equal(s.repos, 1);
    assert.equal(s.needsYou!.length, 5);
    assert.deepEqual(s.needsYou!.map((x) => x.at), [T0, T0 - 1000, T0 - 2000, T0 - 3000, T0 - 4000]);
    assert.deepEqual(s.reports!.map((x) => x.status), ['delivered', 'cancelled']);
    assert.equal('scouts' in s, false);
  });
});

describe('rollup', () => {
  const goal = (items: Goal['items'], status: Goal['status'] = 'active'): Goal => ({ id: 'g', text: 'goal', created: T0, status, items });
  it('is planning while any item is still being planned', () => {
    assert.equal(rollup(goal([{ repo: 'a', state: 'planning' }]), []).status, 'planning');
  });
  it('is active while a task is open, attention when one is stuck, and done otherwise', () => {
    const open = task({ status: 'running' });
    const stuck = task({ status: 'blocked' });
    const done = task({ status: 'delivered' });
    const items = (ids: string[]) => ids.map((taskId) => ({ repo: 'demo', state: 'task' as const, taskId }));
    const all = [open, stuck, done];
    assert.equal(rollup(goal(items([open.id, stuck.id])), all).status, 'active');
    assert.equal(rollup(goal(items([stuck.id, done.id])), all).status, 'attention');
    const r = rollup(goal([...items([done.id]), { repo: 'b', state: 'skipped' }]), all);
    assert.equal(r.status, 'done');
    assert.equal(r.planned, 1);
    assert.equal(r.done, 1);
  });
  it('stays failed when planning failed', () => {
    assert.equal(rollup(goal([], 'failed'), []).status, 'failed');
  });
});

describe('lockedSwitches', () => {
  it('explains switches the config file decides', () => {
    assert.deepEqual(lockedSwitches({ github: undefined, ci: true } as never, { scout: false }), { ideas: 'Turned off in the config file (scout: false)', ci: 'Needs a GitHub origin to read CI' });
    assert.deepEqual(lockedSwitches({ github: 'o/r', ci: false } as never, undefined), { ci: 'CI checks are off in the config file' });
    assert.deepEqual(lockedSwitches({ github: 'o/r', ci: true } as never, {}), {});
  });
});

describe('delivery stats', () => {
  it('buckets deliveries into the last 14 days, oldest first', () => {
    const tasks = [task({ status: 'delivered', updated: T0 }), task({ status: 'delivered', updated: T0 - 13 * DAY }), task({ status: 'delivered', updated: T0 - 14 * DAY }), task({ status: 'blocked', updated: T0 })];
    const days = deliveredByDay(tasks, T0);
    assert.equal(days.length, 14);
    assert.equal(days[13], 1);
    assert.equal(days[0], 1);
    assert.equal(days.reduce((a, b) => a + b, 0), 2);
  });
  it('counts deliveries over 24 hours and 7 days, and attempts that ended in the last day', () => {
    const tasks = [task({ status: 'delivered', updated: T0 - 1000, attempts: [attempt({ endedAt: T0 - 1000 }), attempt({ endedAt: T0 - 2 * DAY })] }), task({ status: 'delivered', updated: T0 - 3 * DAY })];
    const s = deliveryStats(tasks, T0);
    assert.equal(s.delivered24h, 1);
    assert.equal(s.delivered7d, 2);
    assert.equal(s.attempts24h, 1);
  });
});

describe('trimTask and visibleIdeas', () => {
  it('cuts long prompts and attempt details, and adds the ask only for blocked tasks', () => {
    const t = trimTask(task({ prompt: 'p'.repeat(3000), attempts: [attempt({ detail: 'd'.repeat(1000) })] }));
    assert.equal(t.prompt.length, 2500);
    assert.equal(t.attempts[0]!.detail!.length, 900);
    assert.equal('ask' in t, false);
    assert.ok('ask' in trimTask(task({ status: 'blocked', note: 'needs a key' })));
  });
  it('keeps the newest 40 ideas plus every vetoed one', () => {
    const ideas = [...Array.from({ length: 50 }, (_, i) => ({ id: `i${i}`, vetoed: false })), { id: 'old', vetoed: true }];
    const v = visibleIdeas(ideas);
    assert.equal(v.length, 41);
    assert.equal(v.at(-1)!.id, 'old');
  });
});
