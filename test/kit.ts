import './identity.ts';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { loadConfig, type Config } from '../src/config.ts';
import { Registry } from '../src/providers/registry.ts';
import { Runner } from '../src/runner.ts';
import { Log, Store } from '../src/store.ts';
import type { Task } from '../src/types.ts';

const ENV = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GIT_AUTHOR_NAME: 'autobots-test',
  GIT_AUTHOR_EMAIL: 'test@localhost',
  GIT_COMMITTER_NAME: 'autobots-test',
  GIT_COMMITTER_EMAIL: 'test@localhost',
};

/** Run git in `cwd`, return trimmed stdout, throw on failure. */
export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Like git(), but null instead of throwing. */
export function tryGit(cwd: string, ...args: string[]): string | null {
  try {
    return git(cwd, ...args);
  } catch {
    return null;
  }
}

/** Content of `file` at `ref` in a repo or bare repo, or null when it does not exist there. */
export const fileAt = (dir: string, ref: string, file: string) => tryGit(dir, 'show', `${ref}:${file}`);

export const headOf = (dir: string, ref = 'main') => git(dir, 'rev-parse', ref);

/** Subjects of the commits reachable from `ref`, newest first. */
export const subjectsOf = (dir: string, ref = 'main') => git(dir, 'log', '--format=%s', ref).split('\n');

export interface Sandbox {
  root: string;
  home: string;
  remotes: string;
  work: string;
  script: string;
}

// The fake engine: an ordinary node script. It reads the prompt from stdin and changes the
// worktree (its cwd). Words in the prompt select the behaviour:
//   NOCHANGE     write nothing
//   BREAK        delete ok.txt so the repo's checks fail
//   FILE=<name>  write <name> with fixed content
//   CLAIM=<name> report "I created `<name>`" without writing it (an engine whose report is wrong)
//   WAITFOR=<f>  wait until origin main contains <f>; argv[2] is the origin path
//   DEPLOYFIX=<f> when the prompt is a deploy fix ("The deploy of ..."), also write <f>
//   RACE=<f>     first push a commit writing <f> to origin main (newer work the change will conflict with)
//   DROPMAIN     delete main on origin (a repo with no default branch left to merge into)
//   HEAL         on the recovery attempt (prompt has "RECOVERY:"), do not BREAK and write ok.txt so the checks pass
//   BUMP         change only the version in package.json and package-lock.json
const FAKE_ENGINE = `import { existsSync, mkdtempSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const origin = process.argv[2];
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => run(input));
function run(prompt) {
  if (prompt.includes('NOCHANGE')) process.exit(0);
  const wait = /WAITFOR=(\\S+)/.exec(prompt);
  if (wait) {
    const deadline = Date.now() + 90_000;
    for (;;) {
      try {
        execFileSync('git', ['--git-dir', origin, 'cat-file', '-e', 'main:' + wait[1]], { stdio: 'ignore' });
        break;
      } catch {
        if (Date.now() > deadline) process.exit(3);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
      }
    }
  }
  const race = /RACE=(\\S+)/.exec(prompt);
  if (race) {
    const tmp = mkdtempSync(join(tmpdir(), 'race-'));
    const g = (...a) => execFileSync('git', a, { cwd: tmp, stdio: 'ignore' });
    g('clone', '-q', origin, '.');
    writeFileSync(join(tmp, race[1]), 'newer work on main\\n');
    g('add', '-A');
    g('-c', 'user.name=other', '-c', 'user.email=other@localhost', 'commit', '-q', '-m', 'newer work');
    g('push', '-q', 'origin', 'HEAD:main');
  }
  if (prompt.includes('DROPMAIN')) execFileSync('git', ['--git-dir', origin, 'update-ref', '-d', 'refs/heads/main'], { stdio: 'ignore' });
  const heal = prompt.includes('HEAL') && prompt.includes('RECOVERY:');
  if (heal) writeFileSync('ok.txt', 'ok\\n');
  else if (prompt.includes('BREAK') && existsSync('ok.txt')) unlinkSync('ok.txt');
  if (prompt.includes('BUMP')) {
    for (const f of ['package.json', 'package-lock.json']) {
      if (existsSync(f)) writeFileSync(f, readFileSync(f, 'utf8').replaceAll('"version": "1.0.0"', '"version": "2.0.0"'));
    }
  }
  const file = /FILE=(\\S+)/.exec(prompt);
  if (file) writeFileSync(file[1], 'written by the fake engine\\n');
  const dfix = /DEPLOYFIX=([\\w.-]+)/.exec(prompt);
  if (dfix && prompt.includes('The deploy of')) writeFileSync(dfix[1], 'fixed\\n');
  const claim = /CLAIM=(\\S+)/.exec(prompt);
  if (claim) console.log('Done. I created \`' + claim[1] + '\` as asked.');
  process.exit(0);
}
`;

/** A fresh temp root with home/, remotes/, work/ (scanned for clones) and the fake engine script. */
export function sandbox(): Sandbox {
  const root = mkdtempSync(join(tmpdir(), 'autobots-test-'));
  const sb: Sandbox = {
    root,
    home: join(root, 'home'),
    remotes: join(root, 'remotes'),
    work: join(root, 'work'),
    script: join(root, 'engine', 'fake-engine.mjs'),
  };
  for (const d of [sb.home, sb.remotes, sb.work, join(root, 'engine'), join(root, 'seed')]) mkdirSync(d, { recursive: true });
  writeFileSync(sb.script, FAKE_ENGINE);
  return sb;
}

export interface TestRepo {
  /** Bare origin, the stand-in for GitHub. */
  origin: string;
  /** The user's clone, the one autobots scans. */
  path: string;
}

/** Create <remotes>/<name>.git with one commit on main holding `files`, and clone it into <work>/<name>. */
export function makeRepo(sb: Sandbox, name: string, files: Record<string, string>, opts: { nodeModules?: boolean } = {}): TestRepo {
  const origin = join(sb.remotes, `${name}.git`);
  const seed = join(sb.root, 'seed', name);
  const path = join(sb.work, name);
  git(sb.remotes, 'init', '--bare', '-q', '-b', 'main', origin);
  mkdirSync(seed, { recursive: true });
  git(seed, 'init', '-q', '-b', 'main');
  for (const [f, content] of Object.entries(files)) {
    mkdirSync(dirname(join(seed, f)), { recursive: true });
    writeFileSync(join(seed, f), content);
  }
  git(seed, 'add', '-A');
  git(seed, 'commit', '-q', '-m', 'initial');
  git(seed, 'remote', 'add', 'origin', origin);
  git(seed, 'push', '-q', 'origin', 'main');
  git(sb.work, 'clone', '-q', origin, path);
  if (opts.nodeModules) {
    // Stands in for installed dependencies so the checks never reach the network.
    mkdirSync(join(path, 'node_modules', 'fake-dep'), { recursive: true });
    writeFileSync(join(path, 'node_modules', 'fake-dep', 'index.js'), 'module.exports = 1;\n');
  }
  return { origin, path };
}

/** package.json whose test script passes only while ok.txt exists. */
export const DEMO_FILES: Record<string, string> = {
  '.gitignore': 'node_modules/\n',
  'package.json':
    JSON.stringify({ name: 'demo', version: '1.0.0', private: true, scripts: { test: "node -e \"process.exit(require('fs').existsSync('ok.txt')?0:1)\"" } }, null, 2) + '\n',
  'ok.txt': 'ok\n',
};

export interface Harness {
  runner: Runner;
  store: Store;
  cfg: Config;
  taskOf(id: string): Task;
  close(): Promise<void>;
}

/** Config with the fake engine as the only engine, scouting off, no CI, no blocked retries. */
export async function harness(sb: Sandbox, fakeArgs: string[], over: Record<string, unknown> = {}): Promise<Harness> {
  const cfg = loadConfig(sb.home, {
    roots: [sb.work],
    ci: false,
    retryBlockedMin: 0,
    scout: { repoHours: 1e9, gapMin: 1e9, maxPerDay: 0, autoQueue: false },
    engines: { order: ['fake'], custom: { fake: { command: 'node', args: [sb.script, ...fakeArgs] } } },
    ...over,
  } as Parameters<typeof loadConfig>[1]);
  const store = new Store(sb.home);
  const runner = new Runner(cfg, store, new Log(), new Registry(sb.home));
  await runner.boot();
  return {
    runner,
    store,
    cfg,
    taskOf: (id) => {
      const t = store.state.tasks.find((x) => x.id === id);
      if (!t) throw new Error(`no task ${id}`);
      return t;
    },
    close: () => runner.stop(),
  };
}

/** Remove the temp root. Best effort: Windows can hold a git handle briefly. */
export function cleanup(sb: Sandbox) {
  try {
    rmSync(sb.root, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    /* left behind in the OS temp dir */
  }
}

/**
 * Hide `gh` from PATH. Returns the restore function.
 * Dropping whole directories is not enough on POSIX: gh and git share /usr/bin on Linux runners,
 * so PATH is replaced by a directory of symlinks to every other executable instead.
 */
export function withoutGh(): () => void {
  const saved = process.env.PATH ?? '';
  const dirs = saved.split(delimiter).filter((d) => d && existsSync(d));
  if (process.platform === 'win32') {
    const names = ['gh', 'gh.exe', 'gh.cmd', 'gh.bat'];
    process.env.PATH = saved
      .split(delimiter)
      .filter((d) => !d || !names.some((n) => existsSync(join(d, n))))
      .join(delimiter);
    return () => {
      process.env.PATH = saved;
    };
  }
  const shadow = mkdtempSync(join(tmpdir(), 'autobots-path-'));
  for (const d of dirs) {
    for (const f of readdirSync(d)) {
      if (f === 'gh' || existsSync(join(shadow, f))) continue;
      try {
        symlinkSync(join(d, f), join(shadow, f));
      } catch {
        /* unreadable or already linked: skip */
      }
    }
  }
  process.env.PATH = shadow;
  return () => {
    process.env.PATH = saved;
    rmSync(shadow, { recursive: true, force: true });
  };
}

/** Worktree directory the runner uses for a task. */
export const worktreeOf = (sb: Sandbox, repo: string, id: string) => join(sb.home, 'wt', `${repo}-${id}`);
