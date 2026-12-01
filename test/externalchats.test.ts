import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { listExternal, readExternal, slugOf } from '../src/externalchats.ts';

const jl = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
let home: string;
const proj = join(tmpdir(), 'ext-proj'); // never has to exist: only its path is matched
const other = join(tmpdir(), 'ext-other');

before(() => {
  home = mkdtempSync(join(tmpdir(), 'autobots-ext-'));
  // Claude Code: folder name is the project path with punctuation turned into dashes.
  const cdir = join(home, '.claude', 'projects', slugOf(proj));
  mkdirSync(cdir, { recursive: true });
  writeFileSync(join(cdir, 'c1.jsonl'), jl([
    { type: 'queue-operation', operation: 'enqueue' },
    { type: 'user', timestamp: '2026-01-01T00:00:00Z', cwd: proj, message: { role: 'user', content: '<system-reminder>hidden</system-reminder>' } },
    { type: 'user', timestamp: '2026-01-01T00:00:01Z', cwd: proj, message: { role: 'user', content: 'fix the bug' } },
    { type: 'assistant', timestamp: '2026-01-01T00:00:02Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', name: 'Read', input: {} }] } },
    { type: 'user', timestamp: '2026-01-01T00:00:03Z', message: { role: 'user', content: [{ type: 'tool_result', content: 'file text' }] } },
    { type: 'assistant', timestamp: '2026-01-01T00:00:04Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Fixed.' }] } },
    { type: 'assistant', isSidechain: true, message: { role: 'assistant', content: 'subagent chatter' } },
  ]));
  // A chat from a different project must not show up.
  const odir = join(home, '.claude', 'projects', slugOf(other));
  mkdirSync(odir, { recursive: true });
  writeFileSync(join(odir, 'c2.jsonl'), jl([{ type: 'user', message: { role: 'user', content: 'elsewhere' } }]));
  // Codex: the folder is in the first line; developer messages and injected context are skipped.
  const xdir = join(home, '.codex', 'sessions', '2026', '01', '02');
  mkdirSync(xdir, { recursive: true });
  const msg = (role: string, text: string) => ({ timestamp: '2026-01-02T00:00:00Z', type: 'response_item', payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] } });
  writeFileSync(join(xdir, 'rollout-2026-01-02T00-00-00-abc.jsonl'), jl([
    { type: 'session_meta', payload: { cwd: join(proj, 'sub') } },
    msg('developer', 'You are Codex'),
    msg('user', '<environment_context>cwd</environment_context>'),
    msg('user', '# Files pasted by the user:\n## "x"\n\n## My request:\nadd a test'),
    msg('assistant', 'Done.'),
  ]));
  writeFileSync(join(xdir, 'rollout-2026-01-02T00-00-01-def.jsonl'), jl([{ type: 'session_meta', payload: { cwd: other } }, msg('user', 'not mine')]));
  // Cursor: plain role/message lines, one folder per chat; a bad line is ignored.
  const sdir = join(home, '.cursor', 'projects', slugOf(proj), 'agent-transcripts', 's1');
  mkdirSync(sdir, { recursive: true });
  writeFileSync(join(sdir, 's1.jsonl'), '{not json}\n' + jl([
    { role: 'user', message: { content: [{ type: 'text', text: '<user_query>\nrename it\n</user_query>' }] } },
    { role: 'assistant', message: { content: [{ type: 'text', text: 'Renaming.\n\n[REDACTED]' }, { type: 'tool_use', name: 'Grep', input: {} }] } },
  ]));
});
after(() => rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe('chats from other tools', () => {
  it('lists the chats that ran in the project, from all three tools, and none from other projects', () => {
    const l = listExternal(proj, home);
    assert.deepEqual(l.map((c) => c.source).sort(), ['claude', 'codex', 'cursor']);
    assert.ok(!l.some((c) => c.title === 'elsewhere' || c.title === 'not mine'));
  });

  it('titles a chat from the first thing the person typed', () => {
    const t = Object.fromEntries(listExternal(proj, home).map((c) => [c.source, c.title]));
    assert.equal(t.claude, 'fix the bug');
    assert.equal(t.codex, 'add a test');
    assert.equal(t.cursor, 'rename it');
  });

  it('keeps only typed messages and answers, merging an answer spread over steps', () => {
    const c = readExternal('claude:c1', home)!;
    assert.deepEqual(c.log.map((m) => [m.role, m.content]), [['user', 'fix the bug'], ['assistant', 'Looking.\n\nFixed.']]);
    assert.ok(new Set(c.log.map((m) => m.id)).size === c.log.length);
  });

  it('skips Codex developer messages and Cursor markers', () => {
    assert.deepEqual(readExternal('codex:2026-01-02T00-00-00-abc', home)!.log.map((m) => m.content), ['add a test', 'Done.']);
    assert.deepEqual(readExternal('cursor:s1', home)!.log.map((m) => m.content), ['rename it', 'Renaming.']);
  });

  it('returns undefined for an unknown id and empty for a project with no chats', () => {
    assert.equal(readExternal('claude:nope', home), undefined);
    assert.deepEqual(listExternal(join(tmpdir(), 'ext-none'), home), []);
  });

  it('respects the limit, newest first', () => {
    const l = listExternal(proj, home, 2);
    assert.equal(l.length, 2);
    assert.ok(l[0]!.updatedAt >= l[1]!.updatedAt);
  });
});
