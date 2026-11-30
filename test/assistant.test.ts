import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, test } from 'node:test';
import { OPENER, taskContext, validActions } from '../src/assistant.ts';
import type { Runner } from '../src/runner.ts';
import type { Status, Task } from '../src/types.ts';

const home = mkdtempSync(join(tmpdir(), 'autobots-assistant-'));
after(() => rmSync(home, { recursive: true, force: true }));

/** Only the parts of a Runner the assistant reads. */
function runner(paused = false) {
  return {
    cfg: { home },
    store: { state: { paused } },
    engineStatus: () => [
      { name: 'claude', ready: true },
      { name: 'codex', ready: false, reason: 'not signed in' },
    ],
    registry: {
      list: () => [
        { id: 'local', health: { status: 'ok' } },
        { id: 'cloud', health: { status: 'down', lastError: { kind: 'auth', message: 'bad key\nsecond line' } } },
      ],
    },
  } as unknown as Runner;
}

function task(status: Status, over: Partial<Task> = {}): Task {
  return { id: 't1', key: 'k', repo: 'site', title: 'Fix it', prompt: 'Fix the footer', priority: 2, source: 'manual', status, attempts: [], created: 0, updated: 0, blockedCount: 0, ...over };
}

describe('assistant taskContext', () => {
  test('describes the task, its attempts, engines, providers and the cleaned log tail', () => {
    mkdirSync(join(home, 'runs'), { recursive: true });
    writeFileSync(join(home, 'runs', 't1-2.log'), 'start\x01123\x02 \x1b[31mred error\x1b[0m done\n');
    const t = task('blocked', {
      phase: 'verifying',
      note: 'needs a look',
      attempts: [
        { n: 1, engine: 'claude', startedAt: 0, outcome: 'verify-failed', reason: 'checks failed', verified: false, detail: 'line1\nline2' },
        { n: 2, engine: 'codex', startedAt: 0 },
      ],
    });
    const c = taskContext(runner(true), t);
    assert.match(c, /^TASK t1 in repo "site" — status: blocked, phase: verifying/);
    assert.match(c, /Note: needs a look/);
    assert.match(c, /Runner paused: true/);
    assert.match(c, /Request:\nFix the footer/);
    assert.match(c, /- attempt 1 on claude: verify-failed \(checks failed\), checks failed\n {2}detail: line1/);
    assert.match(c, /- attempt 2 on codex: running/);
    assert.match(c, /claude: ready; codex: unavailable \(not signed in\)/);
    assert.match(c, /local: ok; cloud: down \(auth: bad key/);
    assert.match(c, /Latest log \(tail\):\nstart red error done/);
    assert.doesNotMatch(c, /\x1b|\x01/);
  });

  test('says so when there are no attempts and no log yet', () => {
    const c = taskContext(runner(), task('queued', { id: 'none' }));
    assert.match(c, /Attempts:\n\(none yet\)/);
    assert.match(c, /Latest log \(tail\):\n\(empty\)/);
    assert.doesNotMatch(c, /Note:/);
  });
});

describe('assistant validActions', () => {
  test('anything but an array gives no actions', () => {
    assert.deepEqual(validActions(runner(), task('blocked'), undefined), []);
    assert.deepEqual(validActions(runner(), task('blocked'), { type: 'retry' }), []);
  });

  test('drops unknown kinds and keeps retry options only for blocked or cancelled tasks', () => {
    const raw = [{ type: 'explode' }, { type: 'retry', label: 'Try again' }, { type: 'retry_with_prompt', prompt: '  Narrower  ' }, { type: 'retry_with_engine', value: 'claude' }];
    assert.deepEqual(validActions(runner(), task('blocked'), raw), [
      { type: 'retry', label: 'Try again' },
      { type: 'retry_with_prompt', label: 'retry_with_prompt', prompt: 'Narrower' },
      { type: 'retry_with_engine', label: 'retry_with_engine', value: 'claude' },
    ]);
    assert.deepEqual(validActions(runner(), task('running'), raw), []);
  });

  test('rejects an empty prompt and an engine or provider that does not exist', () => {
    const raw = [{ type: 'retry_with_prompt', prompt: '  ' }, { type: 'retry_with_engine', value: 'gpt' }, { type: 'probe_provider', value: 'nope' }, { type: 'probe_provider', value: 'cloud', label: 'Test cloud' }];
    assert.deepEqual(validActions(runner(), task('cancelled'), raw), [{ type: 'probe_provider', label: 'Test cloud', value: 'cloud' }]);
  });

  test('approve only in the inbox, cancel only while unfinished, resume only when paused', () => {
    const raw = [{ type: 'approve' }, { type: 'cancel' }, { type: 'resume_runner' }];
    assert.deepEqual(validActions(runner(), task('inbox'), raw).map((a) => a.type), ['approve', 'cancel']);
    assert.deepEqual(validActions(runner(true), task('delivered'), raw).map((a) => a.type), ['resume_runner']);
    assert.deepEqual(validActions(runner(), task('delivered'), raw), []);
  });

  test('keeps at most three actions and shortens long labels to one line', () => {
    const raw = Array.from({ length: 5 }, () => ({ type: 'cancel', label: 'a very long label\nthat goes on and on and on past forty characters' }));
    const out = validActions(runner(), task('queued'), raw);
    assert.equal(out.length, 3);
    assert.ok(out[0]!.label.length <= 40);
    assert.doesNotMatch(out[0]!.label, /\n/);
  });

  test('the opener asks what happened and how to fix it', () => {
    assert.match(OPENER, /how do I fix it\?$/);
  });
});
