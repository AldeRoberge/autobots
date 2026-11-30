import assert from 'node:assert/strict';
import { test } from 'node:test';
import { antigravityArgs } from '../src/engines.ts';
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
