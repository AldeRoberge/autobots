import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { planGoal } from '../src/brain.ts';
import type { Runner } from '../src/runner.ts';
import type { Goal } from '../src/types.ts';

/** A runner whose model always answers `reply`; records every task the planner queues. */
function fakeRunner(reply: string, repoNames: string[]) {
  const queued: string[] = [];
  const goal: Goal = {
    id: 'g1',
    text: 'whats up',
    created: 0,
    status: 'planning',
    items: repoNames.map((repo) => ({ repo, state: 'planning' as const })),
  };
  const r = {
    repos: repoNames.map((name) => ({ name, path: '/nonexistent', hasOrigin: false, defaultBranch: 'main' })),
    registry: { chat: async () => ({ message: { role: 'assistant', content: reply }, provider: 'fake' }) },
    store: { mutate: (f: (s: unknown) => void) => f({}) },
    log: { add: () => {} },
    add: (t: { repo: string }) => (queued.push(t.repo), { id: 't' }),
  } as unknown as Runner;
  return { r, goal, queued };
}

describe('goal triage', () => {
  it('stops a greeting before any repo is asked or queued', async () => {
    const { r, goal, queued } = fakeRunner('{"actionable":false,"reason":"a casual greeting, not a code change"}', ['autobots', 'app']);
    await planGoal(r, goal, new AbortController().signal);
    assert.equal(goal.status, 'failed');
    assert.match(goal.error ?? '', /not sent to repos/);
    assert.ok(goal.items.every((i) => i.state === 'skipped'));
    assert.deepEqual(queued, []);
  });
});
