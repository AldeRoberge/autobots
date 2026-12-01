import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { after, before, describe, it } from 'node:test';

const require = createRequire(import.meta.url);
const SCRIPT = join(import.meta.dirname, '..', 'launcher', 'autobots-launcher.cjs');
const L = require(SCRIPT);

const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@localhost', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@localhost' };
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** A checkout's src/cli.ts, with line endings as committed (a Windows git with core.autocrlf writes CRLF). */
const src = (dir: string) => readFileSync(join(dir, 'src', 'cli.ts'), 'utf8').replace(/\r\n/g, '\n');

/** Run the launcher script (async, so an in-process HTTP server can answer it). */
function launch(args: string[], env: Record<string, string> = {}): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, ...args], { env: { ...GIT_ENV, NO_COLOR: '1', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('exit', (code) => resolve({ code: code ?? 1, out }));
  });
}

describe('launcher: arguments', () => {
  it('takes a command, options in either form, and passes start options through to autobots', () => {
    const o = L.parseArgs(['start', '--dir=/x', '--port', '4791', '--no-open']);
    assert.equal(o.cmd, 'start');
    assert.equal(o.dir, '/x');
    assert.deepEqual(o.passthrough, ['--port', '4791', '--no-open']);
    assert.equal(L.parseArgs(['update', '--channel', 'main', '-y']).channel, 'main');
    assert.equal(L.parseArgs(['update', '--channel', 'main', '-y']).yes, true);
    assert.equal(L.parseArgs([]).cmd, null); // double-click
    assert.equal(L.parseArgs(['--help']).cmd, 'help');
  });

  it('rejects unknown commands, unknown channels and a flag missing its value', () => {
    assert.match(L.parseArgs(['instal']).error, /unknown command "instal"/);
    assert.match(L.parseArgs(['update', '--bogus']).error, /unknown option/);
    assert.match(L.parseArgs(['--channel', 'beta']).error, /unknown channel/);
    assert.match(L.parseArgs(['install', '--dir']).error, /--dir needs a value/);
  });
});

describe('launcher: versions', () => {
  it('picks the newest stable release tag and ignores pre-releases and other tags', () => {
    const ls = ['a\trefs/tags/v0.9.0', 'b\trefs/tags/v0.10.0', 'c\trefs/tags/v1.0.0-beta.1', 'd\trefs/tags/nightly', 'e\trefs/tags/v0.10.1'].join('\n');
    assert.equal(L.latestTag(ls), 'v0.10.1');
    assert.equal(L.latestTag(''), null);
    assert.equal(L.latestTag('x\trefs/tags/v2.0.0-rc.1'), null);
  });

  it('checks a Node version against the engines range in package.json', () => {
    assert.equal(L.nodeSatisfies('22.18.0', '>=22.18'), true);
    assert.equal(L.nodeSatisfies('v22.17.9', '>=22.18'), false);
    assert.equal(L.nodeSatisfies('24.0.0', '>=22.18'), true);
    assert.equal(L.nodeSatisfies('20.0.0', '^20 || >=22'), true); // a range it does not understand never blocks
  });
});

describe('launcher: Node.js download', () => {
  it('names the official archive for each platform', () => {
    assert.deepEqual(L.nodeDist('v22.20.0', 'win32', 'x64'), { version: '22.20.0', name: 'node-v22.20.0-win-x64', ext: 'zip', file: 'node-v22.20.0-win-x64.zip' });
    assert.equal(L.nodeDist('22.20.0', 'darwin', 'arm64').file, 'node-v22.20.0-darwin-arm64.tar.gz');
    assert.equal(L.nodeDist('22.20.0', 'linux', 'x64').file, 'node-v22.20.0-linux-x64.tar.gz');
    assert.equal(L.nodeDist('22.20.0', 'aix', 'ppc64'), null);
    assert.equal(L.nodeBinDir('/r', 'linux'), join('/r', 'bin'));
    assert.equal(L.nodeBinDir('/r', 'win32'), '/r');
  });

  it('unpacks with the tar that ships with Windows, whatever tar is first on PATH', () => {
    assert.equal(L.tarBin('win32', { SystemRoot: 'D:\\Windows' }), 'D:\\Windows\\System32\\tar.exe');
    assert.equal(L.tarBin('linux', {}), 'tar');
  });

  it('reads the checksum of one file from SHASUMS256.txt', () => {
    const sum = 'a'.repeat(64);
    assert.equal(L.shaFor(`${'b'.repeat(64)}  node-v1.0.0-linux-arm64.tar.gz\n${sum}  node-v1.0.0-linux-x64.tar.gz\n`, 'node-v1.0.0-linux-x64.tar.gz'), sum);
    assert.equal(L.shaFor(`${sum}  other.zip`, 'node-v1.0.0-linux-x64.tar.gz'), null);
  });

  it('puts the private Node first on PATH, keeping the PATH key Windows uses', () => {
    const env = L.runtimeEnv({ node: 'n', binDir: '/rt/bin' }, { Path: '/usr/bin' });
    assert.equal(env.Path, `/rt/bin${delimiter}/usr/bin`);
    assert.equal(L.runtimeEnv({ node: 'node', binDir: null }, { PATH: '/x' }).PATH, '/x');
  });
});

describe('launcher: where autobots lives', () => {
  it('prefers --dir, then AUTOBOTS_DIR, then a checkout around the launcher, then ~/autobots', () => {
    const base = mkdtempSync(join(tmpdir(), 'ab-launcher-'));
    try {
      const checkout = join(base, 'co');
      mkdirSync(join(checkout, 'src'), { recursive: true });
      writeFileSync(join(checkout, 'package.json'), JSON.stringify({ name: 'autobots' }));
      writeFileSync(join(checkout, 'src', 'cli.ts'), '');
      const home = join(base, 'home');
      assert.equal(L.resolveDir({ dir: join(base, 'x') }, {}, '/l', base, home), join(base, 'x'));
      assert.equal(L.resolveDir({}, { AUTOBOTS_DIR: join(base, 'y') }, '/l', base, home), join(base, 'y'));
      assert.equal(L.resolveDir({}, {}, join(checkout, 'launcher.exe'), base, home), checkout);
      assert.equal(L.resolveDir({}, {}, join(checkout, 'launcher', 'dist', 'l'), base, home), join(base, 'home', 'autobots'));
      assert.equal(L.resolveDir({}, {}, join(checkout, 'launcher', 'l'), base, home), checkout);
      assert.equal(L.resolveDir({}, {}, join(base, 'l'), checkout, home), checkout);
      assert.equal(L.resolveDir({}, {}, join(base, 'elsewhere', 'l'), base, home), join(home, 'autobots'));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe('launcher: install and update from a repository', () => {
  let base = '';
  let origin = '';
  let work = '';
  before(() => {
    base = mkdtempSync(join(tmpdir(), 'ab-launcher-'));
    origin = join(base, 'origin.git');
    work = join(base, 'work');
    git(base, 'init', '-q', '--bare', '-b', 'main', origin);
    git(base, 'clone', '-q', origin, work);
    mkdirSync(join(work, 'src'));
    writeFileSync(join(work, 'package.json'), JSON.stringify({ name: 'autobots', version: '0.1.0', engines: { node: '>=22.18' } }));
    writeFileSync(join(work, 'src', 'cli.ts'), '// v1\n');
    writeFileSync(join(work, '.gitignore'), 'data/\n');
    git(work, 'add', '.');
    git(work, 'commit', '-q', '-m', 'one');
    git(work, 'push', '-q', 'origin', 'HEAD:main');
  });
  after(() => rmSync(base, { recursive: true, force: true }));

  const commit = (msg: string, tag?: string) => {
    writeFileSync(join(work, 'src', 'cli.ts'), `// ${msg}\n`);
    git(work, 'commit', '-q', '-am', msg);
    git(work, 'push', '-q', 'origin', 'HEAD:main');
    if (tag) {
      git(work, 'tag', tag);
      git(work, 'push', '-q', 'origin', tag);
    }
  };

  it('follows main while there is no release, then moves to the first release on update', async () => {
    const dir = join(base, 'a');
    const r = await launch(['install', '--dir', dir, '--repo', origin]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /No release yet/);
    assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    commit('two', 'v0.2.0');
    const u = await launch(['update', '--dir', dir, '--channel', 'stable']);
    assert.equal(u.code, 0, u.out);
    assert.equal(git(dir, 'describe', '--tags', '--exact-match'), 'v0.2.0');
  });

  it('installs the latest release, updates to a newer one, and reports up to date after', async () => {
    const dir = join(base, 'b');
    commit('three', 'v0.3.0');
    commit('unreleased');
    const r = await launch(['install', '--dir', dir, '--repo', origin]);
    assert.equal(r.code, 0, r.out);
    assert.equal(src(dir), '// three\n'); // the release, not the newer commit
    const s = await launch(['status', '--dir', dir]);
    assert.match(s.out, /installed\s+v0\.3\.0\s+\(stable channel\)/);
    assert.match(s.out, /latest\s+you have it/);

    commit('four', 'v0.4.0');
    const s2 = await launch(['status', '--dir', dir]);
    assert.match(s2.out, /v0\.4\.0 is out/);
    const u = await launch(['--dir', dir, '--no-start', '-y']); // the double-click path, answered yes
    assert.equal(u.code, 0, u.out);
    assert.match(u.out, /updated\s+v0\.3\.0 -> v0\.4\.0/);
    assert.equal(src(dir), '// four\n');
    const again = await launch(['update', '--dir', dir]);
    assert.match(again.out, /up to date\s+v0\.4\.0/);
  });

  it('keeps local changes: it refuses to update over them', async () => {
    const dir = join(base, 'b');
    writeFileSync(join(dir, 'src', 'cli.ts'), '// mine\n');
    commit('five', 'v0.5.0');
    const u = await launch(['update', '--dir', dir]);
    assert.equal(u.code, 1);
    assert.match(u.out, /local changes/);
    assert.equal(src(dir), '// mine\n');
  });

  it('on the main channel, fast-forwards to the newest commit', async () => {
    const dir = join(base, 'c');
    assert.equal((await launch(['install', '--dir', dir, '--repo', origin, '--channel', 'main'])).code, 0);
    commit('six');
    const u = await launch(['update', '--dir', dir]);
    assert.equal(u.code, 0, u.out);
    assert.equal(src(dir), '// six\n');
  });

  it('will not install into a folder that has other things in it', async () => {
    const dir = join(base, 'busy');
    mkdirSync(dir);
    writeFileSync(join(dir, 'notes.txt'), 'x');
    const r = await launch(['install', '--dir', dir, '--repo', origin]);
    assert.equal(r.code, 1);
    assert.match(r.out, /is not an autobots folder/);
  });

  it('says how to install when starting before installing', async () => {
    const r = await launch(['start', '--dir', join(base, 'nothing-here')]);
    assert.equal(r.code, 1);
    assert.match(r.out, /not installed/);
  });

  // The download runs tar on a .tar.gz; Windows gets a zip, which this fake mirror does not build.
  it('downloads a private Node when none fits, and refuses one that fails its checksum', { skip: process.platform === 'win32' }, async () => {
    const dir = join(base, 'b');
    git(dir, 'checkout', '--', '.');
    const dist = L.nodeDist('99.0.0', process.platform, process.arch);
    const stage = join(base, 'stage');
    mkdirSync(join(stage, dist.name, 'bin'), { recursive: true });
    const fakeNode = join(stage, dist.name, 'bin', 'node');
    writeFileSync(fakeNode, '#!/bin/sh\necho 99.0.0\n');
    chmodSync(fakeNode, 0o755);
    execFileSync('tar', ['-czf', join(stage, dist.file), '-C', stage, dist.name]);
    const archive = readFileSync(join(stage, dist.file));
    let sums = `${createHash('sha256').update(archive).digest('hex')}  ${dist.file}\n`;
    const server = createServer((req, res) => {
      if (req.url === `/v99.0.0/${dist.file}`) res.end(archive);
      else if (req.url === '/v99.0.0/SHASUMS256.txt') res.end(sums);
      else res.writeHead(404).end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as { port: number }).port;
    const env = { AUTOBOTS_IGNORE_SYSTEM_NODE: '1', AUTOBOTS_NODE_VERSION: '99.0.0', AUTOBOTS_NODE_MIRROR: `http://127.0.0.1:${port}` };
    try {
      sums = `${'0'.repeat(64)}  ${dist.file}\n`;
      const bad = await launch(['update', '--dir', dir], env);
      assert.equal(bad.code, 1, bad.out);
      assert.match(bad.out, /did not match its published checksum/);
      assert.equal(existsSync(join(dir, 'data', 'runtime', dist.name)), false);

      sums = `${createHash('sha256').update(archive).digest('hex')}  ${dist.file}\n`;
      const good = await launch(['update', '--dir', dir], env);
      assert.equal(good.code, 0, good.out);
      assert.match(good.out, /v99\.0\.0 \(private copy for autobots\)/);
      assert.equal(existsSync(join(dir, 'data', 'runtime', dist.name, 'bin', 'node')), true);
      assert.equal(git(dir, 'status', '--porcelain'), ''); // data/ is ignored, so the checkout stays clean
    } finally {
      server.close();
    }
  });
});
