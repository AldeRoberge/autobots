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
