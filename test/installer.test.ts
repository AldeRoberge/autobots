import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { addInstallDirsToPath, clearInstalls, failureReason, harnessFor, installBusy, installView, installable, startInstall, userBinDirs, type InstallExec } from '../src/installer.ts';

const tick = () => new Promise<void>((r) => setTimeout(r, 20));
async function until(pred: () => boolean) {
  for (let i = 0; i < 100 && !pred(); i++) await tick();
}

describe('install now: which engines can be installed', () => {
  it('maps a command to the script name, and knows nothing about other commands', () => {
    assert.equal(harnessFor('agy'), 'antigravity');
    assert.equal(harnessFor('claude'), 'claude');
    assert.equal(harnessFor('codex'), 'codex');
    assert.equal(harnessFor('node'), null);
    assert.equal(harnessFor('toString'), null); // not an inherited property
    assert.equal(harnessFor(undefined), null);
  });

  it('is offered on Windows for a known tool that is not on PATH (Linux and macOS: see platform.test.ts)', () => {
    const empty = { PATH: '', PATHEXT: '.EXE;.CMD' };
    assert.equal(installable('agy', 'win32', empty), true);
    assert.equal(installable('agy', 'linux', empty), false); // Antigravity's installer is Windows-only here
    assert.equal(installable('some-custom-cli', 'win32', empty), false);
    const dir = mkdtempSync(join(tmpdir(), 'autobots-inst-'));
    try {
      writeFileSync(join(dir, 'agy.EXE'), ''); // as PATHEXT spells it, so a case-sensitive file system finds it too
      assert.equal(installable('agy', 'win32', { PATH: dir, PATHEXT: '.EXE;.CMD' }), false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('install now: PATH after an install', () => {
  it('adds the install folders that exist, once, to a stale PATH', () => {
    const home = mkdtempSync(join(tmpdir(), 'autobots-inst-'));
    try {
      const env = { USERPROFILE: home, APPDATA: join(home, 'Roaming'), LOCALAPPDATA: join(home, 'Local'), PATH: 'C:\\Windows' };
      assert.deepEqual(addInstallDirsToPath(env, 'win32'), []); // nothing installed yet
      const [local, npm, agy] = userBinDirs(env, 'win32');
      for (const d of [local!, agy!]) mkdirSync(d, { recursive: true });
      assert.deepEqual(addInstallDirsToPath(env, 'win32'), [local, agy]);
      assert.equal(env.PATH, ['C:\\Windows', local, agy].join(delimiter));
      assert.deepEqual(addInstallDirsToPath(env, 'win32'), []); // a second call changes nothing
      assert.ok(!env.PATH.includes(npm!));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('install now: reading a failed install', () => {
  it('names the script warning, else the FAILED row, else the last line', () => {
    assert.equal(failureReason('== Installing Codex CLI\nWARNING: npm is missing. Install Node.js\nTool Result\n'), 'npm is missing. Install Node.js');
    assert.equal(failureReason('x\nCodex CLI  FAILED: not found after install  -\n'), 'Codex CLI FAILED: not found after install -');
    assert.equal(failureReason('only this\n'), 'only this');
    assert.match(failureReason(''), /printed nothing/);
  });
});

describe('install now: the job', () => {
  afterEach(() => clearInstalls());

  it('succeeds when the script exits 0 and the command can be found, and keeps one install at a time', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'autobots-inst-'));
    try {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const exec: InstallExec = async (harness, onData) => {
        assert.equal(harness, 'antigravity');
        onData('Downloading agy\n');
        await gate;
        writeFileSync(join(dir, 'agy-fake.exe'), '');
        return { code: 0, out: 'done\n', timedOut: false };
      };
      const seen: string[] = [];
      const job = startInstall('antigravity', 'agy', (j) => seen.push(j.state), { exec, found: () => existsSync(join(dir, 'agy-fake.exe')) });
      assert.equal(job.state, 'running');
      assert.equal(installBusy(), true);
      assert.throws(() => startInstall('claude', 'claude', undefined, { exec }), /already running/);
      release();
      await until(() => job.state !== 'running');
      assert.equal(job.state, 'done');
      assert.match(job.message, /installed/);
      assert.equal(installBusy(), false);
      assert.equal(installView().antigravity?.state, 'done');
      assert.equal(seen.at(-1), 'done');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('fails with the script reason on a non-zero exit, and when the tool still is not there', async () => {
    const bad = startInstall('codex', 'codex', undefined, { exec: async () => ({ code: 1, out: 'WARNING: npm is missing.\n', timedOut: false }), found: () => false });
    await until(() => bad.state !== 'running');
    assert.equal(bad.state, 'failed');
    assert.equal(bad.message, 'npm is missing.');

    const missing = startInstall('antigravity', 'agy', undefined, { exec: async () => ({ code: 0, out: 'ok', timedOut: false }), found: () => false });
    await until(() => missing.state !== 'running');
    assert.equal(missing.state, 'failed');
    assert.match(missing.message, /still cannot be found/);

    const slow = startInstall('claude', 'claude', undefined, { exec: async () => ({ code: null, out: '', timedOut: true }), found: () => false });
    await until(() => slow.state !== 'running');
    assert.match(slow.message, /15 minutes/);
  });

  it('refuses a command it cannot install', () => {
    assert.throws(() => startInstall('mine', 'my-cli'), /does not know how to install/);
  });
});
