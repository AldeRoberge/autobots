import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LOGIN_NEEDED, antigravityArgs } from '../src/engines.ts';
import { classify } from '../src/providers/client.ts';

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
