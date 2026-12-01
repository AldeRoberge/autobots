import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, it } from 'node:test';
import { PROJECT_ROOT } from '../src/config.ts';
import { addInstallDirsToPath, installCommand, installable, userBinDirs } from '../src/installer.ts';
import { parseLaunchctl } from '../src/machine.ts';
import { notifyCommand } from '../src/notify.ts';
import { expandHome, which } from '../src/util.ts';

describe('cross-platform: Install now on Linux and macOS', () => {
  const empty = { PATH: '' };
  it('offers the npm, Claude and Aider installs, but not Antigravity (its installer is Windows-only here)', () => {
    for (const platform of ['linux', 'darwin']) {
      for (const c of ['claude', 'codex', 'gemini', 'qwen', 'opencode', 'aider']) assert.equal(installable(c, platform, empty), true, `${c} on ${platform}`);
      assert.equal(installable('agy', platform, empty), false);
      assert.equal(installable('some-custom-cli', platform, empty), false);
    }
    assert.equal(installable('codex', 'aix', empty), false);
  });

  it('is not offered when the command is already on PATH (no PATHEXT outside Windows)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'autobots-plat-'));
    try {
      writeFileSync(join(dir, 'codex'), '');
      assert.equal(installable('codex', 'linux', { PATH: dir }), false);
      // A Windows-style codex.cmd does not count on Linux, and a bare codex does not count on Windows.
      assert.equal(which('codex', { PATH: dir, PATHEXT: '.CMD' }, 'win32'), null);
      writeFileSync(join(dir, 'codex.CMD'), '');
      assert.equal(which('codex', { PATH: dir, PATHEXT: '.CMD' }, 'win32'), join(dir, 'codex.CMD'));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('runs the shell installer with --user-only, and the PowerShell one on Windows', () => {
    const [cmd, args] = installCommand('codex', 'linux');
    assert.equal(cmd, 'bash');
    assert.deepEqual(args.slice(1), ['--only', 'codex', '--user-only']);
    assert.match(args[0]!, /install-harnesses\.sh$/);
    const [wcmd, wargs] = installCommand('codex', 'win32');
    assert.equal(wcmd, 'powershell.exe');
    assert.ok(wargs.includes('-UserOnly') && wargs.some((a) => a.endsWith('install-harnesses.ps1')));
  });

  it('adds ~/.local/bin to a stale PATH, keeping case as it is', () => {
    const home = mkdtempSync(join(tmpdir(), 'autobots-plat-'));
    try {
      const env = { HOME: home, PATH: '/usr/bin' };
      const [local] = userBinDirs(env, 'linux');
      assert.equal(local, join(home, '.local', 'bin'));
      assert.deepEqual(addInstallDirsToPath(env, 'linux'), []);
      mkdirSync(local!, { recursive: true });
      assert.deepEqual(addInstallDirsToPath(env, 'linux'), [local]);
      assert.equal(env.PATH, ['/usr/bin', local].join(delimiter));
      assert.deepEqual(addInstallDirsToPath(env, 'linux'), []);
      assert.ok(userBinDirs(env, 'darwin').includes('/opt/homebrew/bin'));
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe('cross-platform: notifications', () => {
  it('passes the text as data on every platform, never inside a script', () => {
    const evil = `"; rm -rf ~ #'$(x)`;
    const mac = notifyCommand('T', evil, 'darwin')!;
    assert.equal(mac.cmd, 'osascript');
    assert.equal(mac.args.at(-1), evil);
    assert.ok(!mac.args[1]!.includes(evil));
    const lin = notifyCommand('T', evil, 'linux')!;
    assert.equal(lin.cmd, 'notify-send');
    assert.deepEqual(lin.args.slice(-3), ['--', 'T', evil]);
    const win = notifyCommand('T', evil, 'win32')!;
    assert.equal(win.env?.AB_TOAST_BODY, evil);
    assert.ok(!win.args.join(' ').includes(evil));
    assert.equal(notifyCommand('T', 'b', 'aix'), null);
  });
});

describe('cross-platform: self-hosted runners on macOS', () => {
  it('reads launchctl list: a PID means running', () => {
    const out = 'PID\tStatus\tLabel\n123\t0\tactions.runner.AldeRoberge-autobots.mac-mini\n-\t0\tactions.runner.my-org.build\n-\t0\tcom.apple.Finder\n';
    assert.deepEqual(parseLaunchctl(out), [
      { name: 'actions.runner.AldeRoberge-autobots.mac-mini', repo: 'AldeRoberge/autobots', running: true },
      { name: 'actions.runner.my-org.build', repo: 'my/org', running: false },
    ]);
  });
});

describe('cross-platform: paths typed with ~', () => {
  it('expands ~ and ~/x to the home folder and leaves the rest alone', () => {
    assert.equal(expandHome('~', '/home/me'), '/home/me');
    assert.equal(expandHome('~/code', '/home/me'), join('/home/me', 'code'));
    assert.equal(expandHome('~\\code', 'C:\\Users\\me'), join('C:\\Users\\me', 'code'));
    assert.equal(expandHome('/srv/~x', '/home/me'), '/srv/~x');
    assert.equal(expandHome('~other/x', '/home/me'), '~other/x');
  });
});

describe('cross-platform: shell scripts', () => {
  const scripts = ['run.sh', 'run.command', 'setup.sh', 'scripts/install-harnesses.sh', 'scripts/install-autostart.sh'];
  it('use LF line endings and a bash shebang', () => {
    for (const s of scripts) {
      const text = readFileSync(join(PROJECT_ROOT, s), 'utf8');
      assert.ok(text.startsWith('#!/usr/bin/env bash\n'), `${s} shebang`);
      assert.ok(!text.includes('\r'), `${s} has CRLF line endings`);
    }
  });
  // Not on Windows: there `bash` is often WSL's, which cannot read a C:\ path.
  const bash = process.platform !== 'win32' && spawnSync('bash', ['--version']).status === 0;
  it('parse with bash -n', { skip: !bash && 'bash is not installed' }, () => {
    for (const s of scripts) {
      const r = spawnSync('bash', ['-n', join(PROJECT_ROOT, s)], { encoding: 'utf8' });
      assert.equal(r.status, 0, `${s}: ${r.stderr}`);
    }
  });
});
