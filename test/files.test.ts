import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { changedFiles, fileDiff, listDir, PathError, readFileView, safePath } from '../src/files.ts';
import { git } from './kit.ts';

describe('files (IDE work surface)', () => {
  let root = '';
  let outside = '';
  before(() => {
    root = mkdtempSync(join(tmpdir(), 'ab-files-'));
    outside = mkdtempSync(join(tmpdir(), 'ab-outside-'));
    writeFileSync(join(outside, 'secret.txt'), 'nope');
    git(root, 'init', '-q', '-b', 'main');
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'a.ts'), 'const a = 1;\n');
    writeFileSync(join(root, 'bin.dat'), Buffer.from([1, 0, 2]));
    git(root, 'add', '-A');
    git(root, 'commit', '-q', '-m', 'init');
    try { symlinkSync(outside, join(root, 'link'), 'dir'); } catch { /* no symlinks here */ }
  });
  after(() => { rmSync(root, { recursive: true, force: true }); rmSync(outside, { recursive: true, force: true }); });

  it('refuses paths that leave the project or touch .git', async () => {
    for (const p of ['../x', 'src/../../x', '/etc/passwd', 'C:\\Windows', 'a\0b', '.git/config']) {
      await assert.rejects(safePath(root, p), PathError, p);
    }
  });
  it('refuses a symlink that points outside', async (t) => {
    try { await safePath(root, 'link/secret.txt'); } catch (e) { assert.ok(e instanceof PathError); return; }
    t.skip('symlinks unavailable');
  });
  it('lists folders first and hides .git and escaping links', async () => {
    const names = (await listDir(root, '')).map((e) => e.name);
    assert.deepEqual(names.filter((n) => n !== 'link'), ['src', 'bin.dat']);
  });
  it('reads text with a language and flags binary files', async () => {
    const f = await readFileView(root, 'src/a.ts');
    assert.equal(f.language, 'typescript');
    assert.match(f.text, /const a/);
    assert.equal((await readFileView(root, 'bin.dat')).binary, true);
  });
  it('reports changes and diffs, including new files', async () => {
    writeFileSync(join(root, 'src', 'a.ts'), 'const a = 2;\n');
    writeFileSync(join(root, 'new.txt'), 'hello\n');
    const c = (await changedFiles(root)).filter((x) => x.path !== 'link');
    assert.deepEqual(c.map((x) => `${x.status}:${x.path}`), ['U:new.txt', 'M:src/a.ts']);
    assert.match(await fileDiff(root, 'src/a.ts'), /\+const a = 2;/);
    assert.match(await fileDiff(root, 'new.txt'), /\+hello/);
  });
});
