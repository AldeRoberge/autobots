import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { alreadyFailing, depsChanged, failuresIn, installRelevant } from '../src/verify.ts';
import { cleanup, git, sandbox } from './kit.ts';

// The tail of the real vitest run that blocked a version bump: the test was already failing on main.
const VITEST = [
  '   \x1b[31m❯\x1b[39m the complete experience \x1b[2m(2)\x1b[22m',
  '\x1b[31m     \x1b[31m×\x1b[31m someone sits, hover-selects Stockfish 500, plays e4, and the machine answers on the table\x1b[39m\x1b[33m 2670\x1b[2mms\x1b[22m\x1b[39m',
  '\x1b[41m\x1b[1m FAIL \x1b[22m\x1b[49m src/e2e.test.ts\x1b[2m > \x1b[22mthe complete experience\x1b[2m > \x1b[22msomeone sits, hover-selects Stockfish 500, plays e4, and the machine answers on the table',
  'AssertionError: expected false to be true // Object.is equality',
].join('\n');

describe('failuresIn', () => {
  test('vitest: the FAIL line, colours stripped', () => {
    assert.deepEqual(failuresIn(VITEST), ['src/e2e.test.ts > the complete experience > someone sits, hover-selects Stockfish 500, plays e4, and the machine answers on the table']);
  });
  test('TAP, node --test spec, pytest, go, cargo', () => {
    const out = ['not ok 3 - parses dates # time=12ms', '  ✖ adds numbers (1.2ms)', 'FAILED tests/test_x.py::test_y - assert 1 == 2', '--- FAIL: TestThing (0.00s)', 'test math::adds ... FAILED'].join('\n');
    assert.deepEqual(failuresIn(out), ['TestThing', 'adds numbers', 'math::adds', 'parses dates', 'tests/test_x.py::test_y']);
  });
  test('tsc: errors compare without their line and column, which a change can shift', () => {
    const a = failuresIn("src/a.ts(10,5): error TS2322: Type 'string' is not assignable to type 'number'.");
    const b = failuresIn("src/a.ts:12:5 - error TS2322: Type 'string' is not assignable to type 'number'.");
    assert.deepEqual(a, b);
    assert.equal(a.length, 1);
  });
  test('output it does not understand gives nothing', () => {
    assert.deepEqual(failuresIn('Error: something broke\n    at foo (x.js:1:1)'), []);
  });
});

describe('alreadyFailing', () => {
  test('every failure the change shows also fails on the base: pre-existing', () => {
    assert.equal(alreadyFailing(['a'], { ok: false, tests: ['a', 'b'] }), true);
  });
  test('a failure the base does not have is new', () => {
    assert.equal(alreadyFailing(['a', 'c'], { ok: false, tests: ['a', 'b'] }), false);
  });
  test('the base passes, or could not be checked: the change is to blame', () => {
    assert.equal(alreadyFailing(['a'], { ok: true, tests: [] }), false);
    assert.equal(alreadyFailing([], { ok: true, tests: [] }), false);
    assert.equal(alreadyFailing(['a'], null), false);
  });
  test('neither run names its tests: the same check failing on both counts as pre-existing', () => {
    assert.equal(alreadyFailing([], { ok: false, tests: [] }), true);
    assert.equal(alreadyFailing([], { ok: false, tests: ['a'] }), false);
  });
});

describe('depsChanged', () => {
  test('package.json: only dependency fields matter', () => {
    const a = JSON.stringify({ name: 'x', version: '0.1.0', scripts: { test: 'a' }, dependencies: { y: '1' } });
    const b = JSON.stringify({ name: 'x', version: '1.0.0', scripts: { test: 'b' }, dependencies: { y: '1' } });
    const c = JSON.stringify({ name: 'x', version: '1.0.0', dependencies: { y: '2' } });
    assert.equal(installRelevant('package.json', a), installRelevant('package.json', b));
    assert.notEqual(installRelevant('package.json', a), installRelevant('package.json', c));
  });

  test('a version bump in package.json and its lockfile needs no reinstall; a new dependency does', async () => {
    const sb = sandbox();
    try {
      const dir = join(sb.root, 'repo');
      git(sb.root, 'init', '-q', '-b', 'main', dir);
      const pkg = (v: string, deps: Record<string, string>) => JSON.stringify({ name: 'x', version: v, dependencies: deps }, null, 2);
      const lock = (v: string, deps: Record<string, string>) =>
        JSON.stringify({ name: 'x', version: v, lockfileVersion: 3, packages: { '': { name: 'x', version: v, dependencies: deps }, 'node_modules/y': { version: '1.0.0' } } }, null, 2);
      const commit = (v: string, deps: Record<string, string>) => {
        writeFileSync(join(dir, 'package.json'), pkg(v, deps));
        writeFileSync(join(dir, 'package-lock.json'), lock(v, deps));
        git(dir, 'add', '-A');
        git(dir, 'commit', '-q', '-m', v);
        return git(dir, 'rev-parse', 'HEAD');
      };
      const v1 = commit('0.1.0', { y: '^1.0.0' });
      const v2 = commit('1.0.0', { y: '^1.0.0' });
      const v3 = commit('1.0.1', { y: '^1.0.0', z: '^2.0.0' });
      assert.equal(await depsChanged(dir, v1, v2), false);
      assert.equal(await depsChanged(dir, v2, v3), true);
    } finally {
      cleanup(sb);
    }
  });
});
