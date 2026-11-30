import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { enterPhase, finishSteps, planSteps, stageAverages } from '../src/progress.ts';
import type { Attempt } from '../src/types.ts';

const attempt = (over: Partial<Attempt> = {}): Attempt => ({ n: 1, engine: 'claude', startedAt: 0, ...over });
const keys = (a: Attempt) => a.steps!.map((s) => s.key);
const state = (a: Attempt, key: string) => a.steps!.find((s) => s.key === key)?.state;

describe('progress', () => {
  test('planSteps lists the five stages in order, the engine stage named after the engine', () => {
    const s = planSteps('codex');
    assert.deepEqual(s.map((x) => x.key), ['prepare', 'engine:codex', 'check', 'verify', 'deliver']);
    assert.equal(s[1]!.label, 'codex works on the request');
    assert.ok(s.every((x) => x.state === 'pending'));
  });

  test('enterPhase plans the steps on first use and runs one stage at a time', () => {
    const a = attempt();
    enterPhase(a, 'preparing', 10);
    assert.deepEqual(keys(a), ['prepare', 'engine:claude', 'check', 'verify', 'deliver']);
    assert.equal(state(a, 'prepare'), 'running');
    enterPhase(a, 'running claude', 20);
    const prep = a.steps![0]!;
    assert.equal(prep.state, 'done');
    assert.equal(prep.startedAt, 10);
    assert.equal(prep.endedAt, 20);
    assert.equal(state(a, 'engine:claude'), 'running');
    assert.equal(a.steps!.filter((s) => s.state === 'running').length, 1);
  });

  test('the same phase twice keeps the stage and its start time', () => {
    const a = attempt();
    enterPhase(a, 'verifying', 5);
    enterPhase(a, 'verifying', 9);
    const v = a.steps!.find((s) => s.key === 'verify')!;
    assert.equal(v.startedAt, 5);
    assert.equal(v.state, 'running');
  });

  test('reentering an earlier stage reopens it, keeping its first start and dropping its end', () => {
    const a = attempt();
    enterPhase(a, 'verifying', 1);
    enterPhase(a, 'checking the change', 2);
    enterPhase(a, 'verifying', 3);
    const v = a.steps!.find((s) => s.key === 'verify')!;
    assert.equal(v.state, 'running');
    assert.equal(v.startedAt, 1);
    assert.equal(v.endedAt, undefined);
    assert.equal(state(a, 'check'), 'done');
  });

  test('install is a sub-stage right after verify, after any earlier sub-stage', () => {
    const a = attempt();
    enterPhase(a, 'verifying', 1);
    enterPhase(a, 'installing dependencies', 2);
    assert.deepEqual(keys(a), ['prepare', 'engine:claude', 'check', 'verify', 'install', 'deliver']);
    assert.equal(a.steps![4]!.sub, true);
  });

  test('a screenshot and unknown phases go before delivery', () => {
    const a = attempt();
    enterPhase(a, 'taking a screenshot', 1);
    enterPhase(a, 'waiting for the lock', 2);
    assert.deepEqual(keys(a), ['prepare', 'engine:claude', 'check', 'verify', 'screenshot', 'other:waiting for the lock', 'deliver']);
    assert.equal(a.steps![5]!.label, 'waiting for the lock');
  });

  test('delivery phases map to the deliver stage with a matching label', () => {
    const pr = attempt();
    enterPhase(pr, 'opening a pull request', 1);
    assert.equal(pr.steps!.find((s) => s.key === 'deliver')!.label, 'Deliver the change');
    assert.equal(state(pr, 'deliver'), 'running');
    // An existing deliver stage keeps its planned label; a fresh list without one gets the phase label.
    const m = attempt({ steps: [] });
    enterPhase(m, 'merging to main', 1);
    assert.deepEqual(m.steps!.map((s) => [s.key, s.label]), [['deliver', 'Merging to main']]);
    const p = attempt({ steps: [] });
    enterPhase(p, 'opening a pull request', 1);
    assert.equal(p.steps![0]!.label, 'Open a pull request');
  });

  test('finishSteps on success closes the running stage and explains the skipped ones', () => {
    const a = attempt();
    enterPhase(a, 'preparing', 1);
    enterPhase(a, 'running claude', 2);
    enterPhase(a, 'opening a pull request', 3);
    finishSteps(a, 'delivered', 4);
    const by = Object.fromEntries(a.steps!.map((s) => [s.key, s]));
    assert.equal(by.deliver!.state, 'done');
    assert.equal(by.deliver!.endedAt, 4);
    assert.equal(by.check!.state, 'skipped');
    assert.equal(by.check!.detail, 'not needed for this change');
    assert.equal(by.verify!.detail, 'this repo has no checks');
  });

  test('finishSteps on failure fails the running stage with the reason and skips the rest', () => {
    const a = attempt({ reason: 'checks failed' });
    enterPhase(a, 'verifying', 1);
    finishSteps(a, 'verify-failed', 2);
    const by = Object.fromEntries(a.steps!.map((s) => [s.key, s]));
    assert.equal(by.verify!.state, 'failed');
    assert.equal(by.verify!.detail, 'checks failed');
    assert.equal(by.deliver!.state, 'skipped');
    assert.equal(by.deliver!.detail, 'an earlier stage failed');
    assert.equal(by.check!.detail, 'an earlier stage failed');
  });

  test('finishSteps names cancellation and an interrupted runner', () => {
    for (const [outcome, detail] of [['cancelled', 'cancelled by you'], ['interrupted', 'the runner stopped']] as const) {
      const a = attempt();
      enterPhase(a, 'running claude', 1);
      finishSteps(a, outcome, 2);
      assert.equal(a.steps!.find((s) => s.key === 'engine:claude')!.detail, detail);
    }
  });

  test('no-change counts as success, and an attempt without steps is left alone', () => {
    const a = attempt();
    enterPhase(a, 'running claude', 1);
    finishSteps(a, 'no-change', 2);
    assert.equal(state(a, 'engine:claude'), 'done');
    const bare = attempt();
    finishSteps(bare, 'delivered', 1);
    assert.equal(bare.steps, undefined);
  });

  test('stageAverages averages finished stages only, rounded', () => {
    const a = attempt({ steps: [
      { key: 'verify', label: '', state: 'done', startedAt: 1000, endedAt: 1100 },
      { key: 'check', label: '', state: 'failed', startedAt: 1000, endedAt: 1999 },
      { key: 'prepare', label: '', state: 'running', startedAt: 1000 },
    ] });
    const b = attempt({ steps: [{ key: 'verify', label: '', state: 'done', startedAt: 1010, endedAt: 1211 }] });
    assert.deepEqual(stageAverages([a, b, attempt()]), { verify: { avgMs: 151, n: 2 } });
    assert.deepEqual(stageAverages([]), {});
  });
});
