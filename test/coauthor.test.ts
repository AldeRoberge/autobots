import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { AUTOBOTS_TRAILER, hasCoAuthor, withCoAuthor } from '../src/coauthor.ts';

describe('withCoAuthor', () => {
  it('starts a trailer block after a blank line', () => {
    assert.equal(withCoAuthor('Fix the parser\n\nAutobots task abc (checks).'), `Fix the parser\n\nAutobots task abc (checks).\n\n${AUTOBOTS_TRAILER}`);
    assert.equal(withCoAuthor('Fix the parser'), `Fix the parser\n\n${AUTOBOTS_TRAILER}`);
  });
  it('joins a trailer block that already ends the message', () => {
    assert.equal(withCoAuthor('Body\n\nAutobots-Task: t1'), `Body\n\nAutobots-Task: t1\n${AUTOBOTS_TRAILER}`);
    assert.equal(withCoAuthor('Body\n\nCo-authored-by: Ada <ada@example.com>\n'), `Body\n\nCo-authored-by: Ada <ada@example.com>\n${AUTOBOTS_TRAILER}`);
  });
  it('is idempotent, whatever the case of the key', () => {
    const once = withCoAuthor('Subject\n\nBody');
    assert.equal(withCoAuthor(once), once);
    assert.equal(withCoAuthor('S\n\nco-authored-by: Autobots <autobots@localhost>'), 'S\n\nco-authored-by: Autobots <autobots@localhost>');
    assert.equal(hasCoAuthor('S\n\nCo-authored-by: Autobots <autobotsXlocalhost>'), false);
  });
  it('gives the bare trailer for an empty message', () => {
    assert.equal(withCoAuthor('  \n'), AUTOBOTS_TRAILER);
  });
  it('produces a trailer git reads back', () => {
    const dir = mkdtempSync(join(tmpdir(), 'autobots-coauthor-'));
    try {
      const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
      const git = (...args: string[]) => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' });
      git('init', '-q');
      git('commit', '-q', '--allow-empty', '-m', withCoAuthor('Add a thing\n\nAutobots task t1 (you).'));
      assert.equal(git('log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)').trim(), 'Autobots <autobots@localhost>');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
