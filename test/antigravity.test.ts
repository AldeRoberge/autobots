import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { antigravityArgs, antigravitySignedOut } from '../src/engines.ts';
import { classify } from '../src/providers/client.ts';
import { cleanup, DEMO_FILES, harness, makeRepo, sandbox } from './kit.ts';

test('antigravity gets the prompt as the value of -p and the run timeout', () => {
  const args = antigravityArgs('fix the bug\nplease', 90_000);
  assert.deepEqual(args.slice(-2), ['-p', 'fix the bug\nplease']);
  assert.equal(args[args.indexOf('--print-timeout') + 1], '90s');
});

test('antigravity cuts the middle of a prompt too long for a command line', () => {
  const p = antigravityArgs(`START${'x'.repeat(50_000)}END`, 1000).at(-1)!;
  assert.ok(p.length < 31_000 && p.startsWith('START') && p.endsWith('END'));
});

test('an unavailable model is a server error, so another model is tried; other 400s are not', () => {
  const body = JSON.stringify({ error: { code: 'model_unavailable', message: "Model 'gpt-oss-120b' is currently unavailable." } });
  assert.equal(classify(400, body), 'server');
  assert.equal(classify(400, '{"error":{"message":"invalid tool schema"}}'), 'bad_request');
});

test('a short failed agy run that asks for authentication counts as signed out; a long run that mentions it does not', () => {
  assert.equal(antigravitySignedOut(false, 'Error: authentication required. Run `agy` to sign in.\n'), true);
  assert.equal(antigravitySignedOut(true, 'authentication required'), false);
  assert.equal(antigravitySignedOut(false, 'some failure'), false);
  assert.equal(antigravitySignedOut(false, `${'x'.repeat(5000)} authentication required`), false);
});

describe('antigravity engine in the runner', () => {
  const sb = sandbox();
  const bin = mkdtempSync(join(tmpdir(), 'ab-agy-'));
  const path = process.env.PATH;
  after(() => {
    process.env.PATH = path;
    rmSync(bin, { recursive: true, force: true });
    cleanup(sb);
  });

  test('ready but in no order shows as not used; signed out pauses it and the next engine takes the task', async () => {
    makeRepo(sb, 'demo', DEMO_FILES);
    // A stand-in `agy` that behaves like a headless run with no cached sign-in.
    writeFileSync(join(bin, 'agy'), '#!/bin/sh\necho "Error: authentication required" >&2\nexit 1\n', { mode: 0o755 });
    writeFileSync(join(bin, 'agy.cmd'), '@echo Error: authentication required 1>&2\r\n@exit /b 1\r\n');
    process.env.PATH = `${bin}${delimiter}${path}`;

    const off = await harness(sb, [join(sb.remotes, 'demo.git')]);
    try {
      const st = off.runner.engineStatus();
      assert.equal(st.find((e) => e.name === 'antigravity')!.inOrder, false);
      assert.equal(st.find((e) => e.name === 'fake')!.inOrder, true);
    } finally {
      await off.close();
    }

    const fake = { command: 'node', args: [sb.script, join(sb.remotes, 'demo.git')] };
    const hx = await harness(sb, [], { engines: { order: ['antigravity', 'fake'], custom: { fake } } });
    try {
      const t = hx.runner.add({ repo: 'demo', prompt: 'FILE=a.txt add a file' })!;
      await hx.runner.drain();
      const task = hx.taskOf(t.id);
      // The signed-out run is dropped, not counted: only the fake engine's attempt is on record.
      assert.deepEqual(task.attempts.map((a) => a.engine), ['fake']);
      assert.equal(task.status, 'delivered');
      const ag = hx.runner.engineStatus().find((e) => e.name === 'antigravity')!;
      assert.equal(ag.ready, false);
      assert.match(ag.reason!, /paused: agy is not signed in/);
    } finally {
      await hx.close();
    }
  });
});
