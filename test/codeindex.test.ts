import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { stageChanges } from '../src/attempt.ts';
import { CodeIndex, chunkText, words } from '../src/codeindex.ts';
import { localTools } from '../src/tools.ts';

const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@l', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@l' } }).trim();

function repo(files: Record<string, string>, into = tmpdir()) {
  const dir = mkdtempSync(join(into, 'ab-idx-'));
  git(dir, 'init', '-q', '-b', 'main');
  for (const [p, c] of Object.entries(files)) {
    mkdirSync(join(dir, p, '..'), { recursive: true });
    writeFileSync(join(dir, p), c);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}

test('words splits camelCase, snake_case and acronyms', () => {
  assert.deepEqual(words('parseHTTPConfig_v2'), ['parse', 'http', 'config', 'v2']);
});

test('chunkText covers every line with overlap and line numbers', () => {
  const text = Array.from({ length: 100 }, (_, i) => `line ${i + 1}`).join('\n');
  const c = chunkText(text);
  assert.equal(c[0]!.start, 1);
  assert.equal(c.at(-1)!.end, 100);
  assert.ok(c.length >= 2 && c[1]!.start <= c[0]!.end, 'chunks overlap');
});

test('search finds code by identifier parts and by path, across repos, and skips secrets', async () => {
  const a = repo({ 'src/retry.ts': 'export function computeBackoffDelay(attempt) {\n  return 2 ** attempt;\n}\n', '.env': 'API_KEY=supersecretvalue\n', 'img.png': 'not text' });
  const b = repo({ 'lib/other.py': 'def render_dashboard():\n    pass\n' });
  const idx = new CodeIndex(':memory:');
  try {
    await idx.indexAll([{ name: 'a', path: a }, { name: 'b', path: b }]);
    const hit = idx.search('backoff delay')[0]!;
    assert.equal(hit.repo, 'a');
    assert.equal(hit.path, 'src/retry.ts');
    assert.equal(idx.search('render dashboard')[0]!.repo, 'b');
    assert.equal(idx.search('retry')[0]!.path, 'src/retry.ts', 'file names are searchable');
    assert.equal(idx.search('supersecretvalue').length, 0, '.env is never indexed');
    assert.equal(idx.search('backoff', { repo: 'b' }).length, 0, 'repo filter applies');
    assert.deepEqual(idx.findFiles('retry').map((f) => f.path), ['src/retry.ts']);
  } finally {
    idx.close();
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

test('reindexing picks up edits, uncommitted files and deletions', async () => {
  const dir = repo({ 'a.ts': 'const alphaMarker = 1;\n', 'b.ts': 'const betaMarker = 2;\n' });
  const idx = new CodeIndex(':memory:');
  try {
    const r = { name: 'r', path: dir };
    await idx.indexRepo(r);
    assert.equal(idx.search('alphamarker').length, 1);
    writeFileSync(join(dir, 'a.ts'), 'const gammaMarker = 3;\n// padding to change the size\n');
    writeFileSync(join(dir, 'new.ts'), 'const deltaMarker = 4;\n');
    rmSync(join(dir, 'b.ts'));
    const x = await idx.indexRepo(r);
    assert.equal(x.removed, 1);
    assert.equal(idx.search('alphamarker').length, 0, 'old content is gone');
    assert.equal(idx.search('gammamarker').length, 1);
    assert.equal(idx.search('deltamarker').length, 1, 'untracked files are indexed');
    assert.equal(idx.search('betamarker').length, 0);
    const again = await idx.indexRepo(r);
    assert.equal(again.added, 0, 'unchanged files are not re-read');
  } finally {
    idx.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('read_repo_file reads lines, lists directories and refuses secrets and escapes', async () => {
  const dir = repo({ 'src/x.ts': 'one\ntwo\nthree\n' });
  writeFileSync(join(dir, '.env'), 'TOKEN=abc\n');
  const idx = new CodeIndex(':memory:');
  try {
    await idx.indexRepo({ name: 'r', path: dir });
    const t = Object.fromEntries(localTools({ index: idx, repos: () => [] }).map((x) => [x.name, x]));
    assert.match(String(await t.read_repo_file!.run({ repo: 'r', path: 'src/x.ts', start: 2, end: 3 })), /2\ttwo\n3\tthree/);
    assert.match(String(await t.read_repo_file!.run({ repo: 'r', path: 'src' })), /x\.ts/);
    await assert.rejects(async () => t.read_repo_file!.run({ repo: 'r', path: '.env' }), /secrets/);
    await assert.rejects(async () => t.read_repo_file!.run({ repo: 'r', path: '../outside' }), /escapes/);
    await assert.rejects(async () => t.read_repo_file!.run({ repo: 'nope', path: 'x' }), /unknown repo/);
    assert.match(String(await t.list_repos!.run({})), /r\s/);
  } finally {
    idx.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the MCP server speaks the protocol over stdio and answers a search', async () => {
  // The server scans its roots for clones, so the root must be a folder of its own, not the shared temp dir.
  const parent = mkdtempSync(join(tmpdir(), 'ab-root-'));
  const dir = repo({ 'src/engine.ts': 'export function launchRocketEngine() {}\n' }, parent);
  const home = mkdtempSync(join(tmpdir(), 'ab-home-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ roots: [parent] }));
  const idx = new CodeIndex(join(home, 'index.db'));
  await idx.indexRepo({ name: 'r', path: dir });
  idx.close();
  const child = spawn(process.execPath, [join(import.meta.dirname, '..', 'src', 'cli.ts'), 'mcp', '--home', home], { stdio: ['pipe', 'pipe', 'ignore'] });
  const lines: Record<string, any>[] = [];
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      lines.push(JSON.parse(buf.slice(0, i)));
      buf = buf.slice(i + 1);
    }
  });
  const ask = async (id: number, method: string, params?: unknown) => {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    for (let i = 0; i < 200; i++) {
      const m = lines.find((l) => l.id === id);
      if (m) return m;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(`no reply to ${method}`);
  };
  try {
    const init = await ask(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'autobots');
    const list = await ask(2, 'tools/list');
    assert.ok(list.result.tools.some((t: { name: string }) => t.name === 'search_code'));
    const call = await ask(3, 'tools/call', { name: 'search_code', arguments: { query: 'launch rocket' } });
    assert.match(call.result.content[0].text, /src\/engine\.ts/);
    const bad = await ask(4, 'tools/call', { name: 'read_repo_file', arguments: { repo: 'zzz', path: 'x' } });
    assert.equal(bad.result.isError, true);
  } finally {
    child.kill();
    await new Promise((r) => setTimeout(r, 200));
    rmSync(parent, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
});

test('stageChanges stages edits but never an ignored node_modules link (the "paths are ignored" delivery bug)', async () => {
  const dir = repo({ '.gitignore': 'node_modules/\n', 'package.json': '{"version":"0.1.0"}\n' });
  const modules = mkdtempSync(join(tmpdir(), 'ab-nm-'));
  try {
    symlinkSync(modules, join(dir, 'node_modules'), 'junction');
    writeFileSync(join(dir, 'package.json'), '{"version":"V1.0.0"}\n');
    writeFileSync(join(dir, 'TASKS.md'), '- [ ] x\n');
    await stageChanges(dir);
    assert.equal(git(dir, 'diff', '--cached', '--name-only'), 'package.json');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(modules, { recursive: true, force: true });
  }
});

test('stageChanges also works when .gitignore does not cover the node_modules link', async () => {
  const dir = repo({ 'package.json': '{}\n' });
  const modules = mkdtempSync(join(tmpdir(), 'ab-nm-'));
  try {
    symlinkSync(modules, join(dir, 'node_modules'), 'junction');
    writeFileSync(join(dir, 'a.txt'), 'x\n');
    await stageChanges(dir);
    assert.equal(git(dir, 'diff', '--cached', '--name-only'), 'a.txt');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(modules, { recursive: true, force: true });
  }
});
