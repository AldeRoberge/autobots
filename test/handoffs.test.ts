import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { claim, create, find, finish, format, keepalive, list, parse, problems, release, reopen, runCli, slug, STALE_MINUTES, tidy } from '../src/handoffs.ts';
import { PROJECT_ROOT } from '../src/config.ts';

const T0 = new Date('2026-12-03T10:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
function dir() {
  return mkdtempSync(join(tmpdir(), 'handoffs-'));
}

test('the repo keeps every handoff in pending/, working/ or done/ with matching front matter', () => {
  assert.deepEqual(problems(join(PROJECT_ROOT, 'handoffs')), []);
});

test('parse and format round-trip front matter, keeping the body', () => {
  const text = format({ keepalive: 'k', status: 'working', owner: 'me', extra: 'x', claimed: undefined }, '\n# Title\n\nbody\n');
  assert.equal(text, '---\nstatus: working\nowner: me\nkeepalive: k\nextra: x\n---\n\n# Title\n\nbody\n');
  assert.deepEqual(parse(text), { meta: { status: 'working', owner: 'me', keepalive: 'k', extra: 'x' }, body: '\n# Title\n\nbody\n' });
  assert.deepEqual(parse('# no front matter\n'), { meta: {}, body: '# no front matter\n' });
  assert.deepEqual(parse('---\r\nstatus: done\r\n---\r\n# CRLF').meta, { status: 'done' });
});

test('slug makes short file-safe names', () => {
  assert.equal(slug('Fix Safari export button!'), 'fix-safari-export-button');
  assert.equal(slug('  Créer   les__handoffs  '), 'creer-les-handoffs');
  assert.equal(slug('one two three four five six seven'), 'one-two-three-four-five-six');
});

test('a handoff goes pending -> working -> done, with keepalive and checklist progress', () => {
  const root = dir();
  try {
    const h = create(root, { name: 'fix-export', task: 'Fix it', now: T0 });
    assert.equal(h.status, 'pending');
    assert.equal(h.file, '2026-12-03-fix-export.md');
    assert.equal(h.title, 'Fix export');
    assert.deepEqual([h.checked, h.boxes], [0, 1]);
    assert.match(readFileSync(h.path, 'utf8'), /^---\nstatus: pending\n---\n\n# Fix export\n\n## Task\nFix it\n/);

    const w = claim(root, 'fix-export', 'agent-a', { now: at(1) });
    assert.equal(w.status, 'working');
    assert.ok(!existsSync(h.path), 'moved, not copied');
    assert.deepEqual([w.meta.owner, w.meta.claimed, w.meta.keepalive], ['agent-a', '2026-12-03T10:01:00Z', '2026-12-03T10:01:00Z']);

    writeFileSync(w.path, readFileSync(w.path, 'utf8').replace('- [ ] First step', '- [x] First step\n- [ ] Second'));
    const k = keepalive(root, 'export', 'agent-a', at(10));
    assert.deepEqual([k.meta.claimed, k.meta.keepalive, k.checked, k.boxes], ['2026-12-03T10:01:00Z', '2026-12-03T10:10:00Z', 1, 2]);

    const d = finish(root, 'fix-export', at(20));
    assert.equal(d.status, 'done');
    assert.deepEqual(d.meta, { status: 'done', completed: '2026-12-03T10:20:00Z' });
    assert.match(readFileSync(d.path, 'utf8'), /- \[x\] First step\n- \[ \] Second/);
    assert.deepEqual(problems(root, at(20)), []);

    assert.equal(reopen(root, 'fix-export', at(30)).status, 'pending');
    assert.deepEqual(find(root, 'fix-export').meta, { status: 'pending' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a live claim is protected; a stale one can be taken over', () => {
  const root = dir();
  try {
    create(root, { name: 'shared', owner: 'agent-a', now: T0 });
    assert.equal(find(root, 'shared', at(STALE_MINUTES - 1)).stale, false);
    assert.throws(() => claim(root, 'shared', 'agent-b', { now: at(STALE_MINUTES - 1) }), /being worked on by agent-a/);
    assert.throws(() => keepalive(root, 'shared', 'agent-b', at(5)), /belongs to agent-a/);
    assert.throws(() => release(root, 'shared', 'agent-b', at(5)), /belongs to agent-a/);
    assert.equal(claim(root, 'shared', 'agent-b', { now: at(5), force: true }).meta.owner, 'agent-b');

    keepalive(root, 'shared', 'agent-b', at(10));
    const stale = find(root, 'shared', at(10 + STALE_MINUTES));
    assert.deepEqual([stale.stale, stale.idle], [true, STALE_MINUTES]);
    const c = claim(root, 'shared', 'agent-c', { now: at(10 + STALE_MINUTES) });
    assert.deepEqual([c.meta.owner, c.meta.claimed], ['agent-c', '2026-12-03T10:40:00Z']);

    const r = release(root, 'shared', 'agent-c', at(50));
    assert.deepEqual([r.status, r.meta], ['pending', { status: 'pending' }]);
    assert.throws(() => keepalive(root, 'shared', 'agent-c', at(51)), /pending, not working/);
    finish(root, 'shared', at(52));
    assert.throws(() => claim(root, 'shared', 'agent-c', { now: at(53) }), /is done/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('find matches a unique part of a name and refuses ambiguity', () => {
  const root = dir();
  try {
    create(root, { name: 'ide-view', now: T0 });
    create(root, { name: 'ide-tree', now: T0 });
    assert.equal(find(root, 'ide-view.md').file, '2026-12-03-ide-view.md');
    assert.equal(find(root, 'handoffs/pending/2026-12-03-ide-tree.md').file, '2026-12-03-ide-tree.md');
    assert.throws(() => find(root, 'ide'), /matches 2 handoffs/);
    assert.throws(() => find(root, 'nothing'), /no handoff matches/);
    assert.throws(() => create(root, { name: 'ide view', now: T0 }), /already exists/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('problems and tidy: loose files go to pending/, front matter is made to match the folder', () => {
  const root = dir();
  try {
    writeFileSync(join(root, 'README.md'), '# not a handoff');
    writeFileSync(join(root, '2026-12-01-loose.md'), '# Loose\n\n- [ ] a\n');
    mkdirSync(join(root, 'done'));
    writeFileSync(join(root, 'done', '2026-12-01-wrong.md'), format({ status: 'pending' }, '# Wrong'));
    mkdirSync(join(root, 'working'));
    writeFileSync(join(root, 'working', 'Bad Name.md'), '# Nobody\n');
    mkdirSync(join(root, 'completed'));

    assert.deepEqual(problems(root, T0).sort(), [
      '2026-12-01-loose.md: not in pending/, working/ or done/',
      'completed/: unknown folder (use pending/, working/ or done/)',
      'working/Bad Name.md: name it YYYY-MM-DD-short-task-name.md',
      'working/Bad Name.md: front matter says status "(none)"',
      'working/Bad Name.md: working but no owner',
      'working/Bad Name.md: working but no valid keepalive',
      'done/2026-12-01-wrong.md: front matter says status "pending"',
    ].sort());

    const changed = tidy(root, T0);
    assert.ok(changed.includes('2026-12-01-loose.md -> pending/'));
    assert.match(readFileSync(join(root, 'pending', '2026-12-01-loose.md'), 'utf8'), /^---\nstatus: pending\n---\n\n# Loose/);
    assert.equal(parse(readFileSync(join(root, 'done', '2026-12-01-wrong.md'), 'utf8')).meta.status, 'done');
    const nobody = find(root, 'Bad Name', T0);
    assert.deepEqual([nobody.meta.owner, nobody.stale], ['unknown', true]);
    assert.deepEqual(problems(root, T0), ['completed/: unknown folder (use pending/, working/ or done/)', 'working/Bad Name.md: name it YYYY-MM-DD-short-task-name.md']);
    assert.ok(existsSync(join(root, 'README.md')));
    assert.deepEqual(tidy(root, T0), []);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the command line: new --claim, list, keepalive, done, check, and errors', () => {
  const root = dir();
  const out: string[] = [];
  const cli = (...args: string[]) => runCli(args, root, { owner: () => 'branch-x', now: at(out.length), log: (s) => out.push(s) });
  try {
    assert.equal(cli('new', 'Ship it', 'Ship the thing', '--claim'), 0);
    assert.equal(out.pop(), 'working/2026-12-03-ship-it.md');
    assert.equal(find(root, 'ship-it').meta.owner, 'branch-x');
    assert.equal(cli('new', 'later'), 0);
    assert.equal(cli('claim', 'later', '--owner', 'someone'), 0);
    assert.equal(find(root, 'later').meta.owner, 'someone');
    assert.equal(cli('release', 'later', '--owner', 'someone'), 0);

    out.length = 0;
    assert.equal(cli('list'), 0);
    assert.deepEqual(out.slice(0, 4), ['pending (1)', '  2026-12-03-later.md [0/1]  Later', 'working (1)', '  2026-12-03-ship-it.md [0/1]  Ship it  branch-x, keepalive 0 min ago']);
    assert.equal(out[4], 'done (0)');

    assert.equal(cli('keepalive', 'ship'), 0);
    assert.equal(cli('done', 'ship'), 0);
    assert.equal(cli('check'), 0);
    assert.equal(out.pop(), 'handoffs ok');

    assert.equal(cli('claim'), 1);
    assert.equal(out.pop(), 'error: "claim" needs a handoff name');
    assert.equal(cli('bogus'), 1);
    writeFileSync(join(root, '2026-12-03-loose.md'), '# x');
    assert.equal(cli('check'), 1);
    assert.equal(out.pop(), '1 problem(s)');
    assert.equal(cli('tidy'), 0);
    assert.equal(cli('check'), 0);
    assert.equal(list(root).length, 3);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
