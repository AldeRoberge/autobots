import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, describe, test } from 'node:test';
import { LOGIN_NEEDED, NOT_SIGNED_IN, antigravityArgs, signedOutRun } from '../src/engines.ts';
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

test('a short failed run that asks for authentication counts as signed out; a long run that mentions it does not', () => {
  assert.equal(signedOutRun(false, 'Error: authentication required. Run `agy` to sign in.\n'), true);
  assert.equal(signedOutRun(true, 'authentication required'), false);
  assert.equal(signedOutRun(false, 'some failure'), false);
  assert.equal(signedOutRun(false, `${'x'.repeat(5000)} authentication required`), false);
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
      assert.match(ag.reason!, /paused: antigravity is not signed in/);
    } finally {
      await hx.close();
    }
  });
});

test('a CLI asking to sign in is recognised, but an agent talking about logins is not', () => {
  assert.ok(LOGIN_NEEDED.test('Authentication required. Please visit the URL to log in:\n  https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=1.apps.googleusercontent.com'));
  assert.ok(LOGIN_NEEDED.test('see https://accounts.google.com/o/oauth2/auth?client_id=abc'));
  assert.ok(!LOGIN_NEEDED.test('I added a login page. Please log in to continue. Authentication is required for /admin.'));
});

test('a signed-out agy is never started for real, so it cannot open the sign-in page', async () => {
  const { mkdtempSync, writeFileSync, existsSync, rmSync, chmodSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join, delimiter } = await import('node:path');
  const { loadConfig } = await import('../src/config.ts');
  const { Registry } = await import('../src/providers/registry.ts');
  const { buildEngines } = await import('../src/engines.ts');
  const dir = mkdtempSync(join(tmpdir(), 'ab-agy-'));
  const marker = join(dir, 'started');
  const js = join(dir, 'fake.mjs');
  writeFileSync(js, `import { writeFileSync } from 'node:fs';
if (process.argv[2] === 'models') { console.error('Error: Please sign in to view available models.'); process.exit(1); }
writeFileSync(${JSON.stringify(marker)}, 'x'); console.log('done');`);
  const bin = process.platform === 'win32' ? join(dir, 'agy.cmd') : join(dir, 'agy');
  writeFileSync(bin, process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${js}" %*\r\n` : `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`);
  if (process.platform !== 'win32') chmodSync(bin, 0o755);
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}${delimiter}${oldPath}`;
  try {
    const cfg = loadConfig(join(dir, 'home'), { roots: [dir] });
    const engine = buildEngines(cfg, new Registry(cfg.home, cfg.disabledProviders)).get('antigravity')!;
    const r = await engine.run({ cwd: dir, prompt: 'x', timeoutMs: 30_000, signal: new AbortController().signal, onData: () => {} });
    assert.equal(r.ok, false);
    assert.equal(r.loginNeeded, true);
    assert.ok(r.limitUntil && r.limitUntil > Date.now());
    assert.equal(existsSync(marker), false, 'the real run must not start');
  } finally {
    process.env.PATH = oldPath;
    rmSync(dir, { recursive: true, force: true });
  }
});

test('claude and codex sign-in checks are recognised', () => {
  assert.match('{ "loggedIn": false }', NOT_SIGNED_IN);
  assert.match('Not logged in', NOT_SIGNED_IN);
  assert.doesNotMatch('{ "loggedIn": true }', NOT_SIGNED_IN);
  assert.doesNotMatch('Logged in using ChatGPT', NOT_SIGNED_IN);
});
