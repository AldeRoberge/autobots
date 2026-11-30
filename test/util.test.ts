import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { dayKey, hash, isDir, newId, now, oneLine, sleep, tail, which } from '../src/util.ts';

test('sleep resolves after roughly the requested delay', async () => {
  const start = Date.now();
  await sleep(40);
  assert.ok(Date.now() - start >= 30, 'resolved too early');
});

test('now returns a millisecond timestamp within the surrounding window', () => {
  const before = Date.now();
  const t = now();
  const after = Date.now();
  assert.ok(t >= before && t <= after);
});

test('newId is 8 lowercase hex characters and varies between calls', () => {
  const a = newId();
  assert.match(a, /^[0-9a-f]{8}$/);
  assert.notEqual(newId(), newId());
});

test('hash is the first 10 hex chars of the sha1 digest and is deterministic', () => {
  const expected = createHash('sha1').update('autobots').digest('hex').slice(0, 10);
  assert.equal(hash('autobots'), expected);
  assert.equal(hash('autobots'), hash('autobots'));
  assert.notEqual(hash('autobots'), hash('autobot'));
  assert.equal(hash('').length, 10);
});

test('tail keeps the last n characters behind an ellipsis only when truncating', () => {
  assert.equal(tail('abcdef', 3), '…def');
  assert.equal(tail('ab', 5), 'ab');
  assert.equal(tail('abcde', 5), 'abcde');
});

test('oneLine collapses whitespace and trims', () => {
  assert.equal(oneLine('  hello \n\t  world  '), 'hello world');
  assert.equal(oneLine(''), '');
});

test('oneLine truncates to n characters, ending with an ellipsis', () => {
  assert.equal(oneLine('hello big world again', 10), 'hello big…');
  assert.equal(oneLine('hello big world again', 10).length, 10);
  // Text that fits is returned unchanged.
  assert.equal(oneLine('short', 10), 'short');
  // Default limit is 120.
  const long = oneLine('x'.repeat(300));
  assert.equal(long.length, 120);
  assert.ok(long.endsWith('…'));
});

test('which finds an executable on the given PATH and returns null when absent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'autobots-which-'));
  try {
    const win = process.platform === 'win32';
    const name = 'autobots-fake-tool';
    // which() joins the PATHEXT spelling, so the file must use the same case.
    const file = win ? `${name}.CMD` : name;
    writeFileSync(join(dir, file), '');
    const env = { PATH: dir, PATHEXT: '.EXE;.CMD;.BAT' } as NodeJS.ProcessEnv;
    assert.equal(which(name, env), join(dir, file));
    assert.equal(which('autobots-no-such-tool', env), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('remoteSlug reads owner/repo from origin URLs', async () => {
  const { remoteSlug } = await import('../src/discover.ts');
  assert.equal(remoteSlug('https://github.com/AldeRoberge/autobots.git'), 'AldeRoberge/autobots');
  assert.equal(remoteSlug('git@github.com:AldeRoberge/autobots.git'), 'AldeRoberge/autobots');
  assert.equal(remoteSlug('https://gitlab.com/a/b/'), 'a/b');
  assert.equal(remoteSlug(''), '');
});

test('isDir is true only for an existing directory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'autobots-isdir-'));
  try {
    const file = join(dir, 'f.txt');
    writeFileSync(file, 'x');
    assert.equal(isDir(dir), true);
    assert.equal(isDir(file), false);
    assert.equal(isDir(join(dir, 'missing')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('dayKey names the UTC day of a timestamp', () => {
  assert.equal(dayKey(Date.UTC(2026, 0, 2, 23, 59)), '2026-01-02');
  assert.equal(dayKey(Date.UTC(2026, 0, 3, 0, 0)), '2026-01-03');
});

test('which tries PATHEXT only for the platform it is asked about, whatever the host', () => {
  const dir = mkdtempSync(join(tmpdir(), 'autobots-which-'));
  try {
    writeFileSync(join(dir, 'tool.EXE'), '');
    const env = { PATH: dir, PATHEXT: '.EXE;.CMD' };
    assert.equal(which('tool', env, 'win32'), join(dir, 'tool.EXE'));
    assert.equal(which('tool', env, 'linux'), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
