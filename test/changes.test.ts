import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { changedFiles, fileDiff } from '../src/changes.ts';
import { git } from './kit.ts';

describe('changes (IDE diff view)', () => {
  let root = '';
  before(() => {
    root = mkdtempSync(join(tmpdir(), 'ab-changes-'));
    git(root, 'init', '-q', '-b', 'main');
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'a.ts'), 'const a = 1;\n');
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'init');
  });
  after(() => rmSync(root, { recursive: true, force: true }));

  it('lists edited and new files, and diffs both', async () => {
    writeFileSync(join(root, 'src', 'a.ts'), 'const a = 2;\n');
    writeFileSync(join(root, 'new.txt'), 'hello\n');
    assert.deepEqual((await changedFiles(root)).map((x) => `${x.status}:${x.path}`), ['U:new.txt', 'M:src/a.ts']);
    assert.match(await fileDiff(root, 'src/a.ts'), /\+const a = 2;/);
    assert.match(await fileDiff(root, 'new.txt'), /\+hello/);
  });
  it('refuses paths outside the project', async () => {
    await assert.rejects(fileDiff(root, '../x'));
    await assert.rejects(fileDiff(root, '.git/config'));
  });
});
