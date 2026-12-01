import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, test } from 'node:test';
import { FileError, MAX_READ, listDir, readText, safeJoin } from '../src/files.ts';

describe('files', () => {
  const root = mkdtempSync(join(tmpdir(), 'ab-files-'));
  const outside = mkdtempSync(join(tmpdir(), 'ab-out-'));
  mkdirSync(join(root, 'src'));
  mkdirSync(join(root, '.git'));
  mkdirSync(join(root, 'node_modules'));
  writeFileSync(join(root, 'src', 'a.ts'), 'one\ntwo\n');
  writeFileSync(join(root, 'README.md'), '# hi');
  writeFileSync(join(root, 'bin.dat'), Buffer.from([1, 0, 2]));
  writeFileSync(join(root, 'big.txt'), 'x'.repeat(MAX_READ + 10));
  writeFileSync(join(outside, 'secret.txt'), 'nope');
  let linked = true;
  try { symlinkSync(outside, join(root, 'link'), 'dir'); } catch { linked = false; }

  test('lists folders first and hides .git and node_modules', () => {
    const names = listDir(root).map((e) => e.name);
    assert.equal(names[0], 'src');
    assert.ok(!names.includes('.git') && !names.includes('node_modules'));
    assert.deepEqual(listDir(root, 'src').map((e) => e.path), ['src/a.ts']);
  });
  test('reads text, flags binary, cuts large files', () => {
    assert.equal(readText(root, 'src/a.ts').text, 'one\ntwo\n');
    assert.equal(readText(root, 'bin.dat').binary, true);
    const big = readText(root, 'big.txt');
    assert.equal(big.truncated, true);
    assert.equal(big.text.length, MAX_READ);
  });
  test('refuses paths outside the project', () => {
    assert.throws(() => safeJoin(root, '../'), (e) => e instanceof FileError && e.code === 'outside');
    assert.throws(() => readText(root, '.git/config'), FileError);
    if (linked) assert.throws(() => readText(root, 'link/secret.txt'), (e) => e instanceof FileError && e.code === 'outside');
    assert.throws(() => readText(root, 'nope.txt'), (e) => e instanceof FileError && e.code === 'missing');
    assert.throws(() => listDir(root, 'README.md'), (e) => e instanceof FileError && e.code === 'not_dir');
  });
  test('cleanup', () => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });
});
