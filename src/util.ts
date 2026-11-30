import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import type { ProjectSwitch, State } from './types.ts';

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
export const now = () => Date.now();
/** One day in milliseconds. */
export const DAY = 86_400_000;
export const newId = () => randomBytes(4).toString('hex');
export const hash = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 10);
export const tail = (s: string, n: number) => (s.length > n ? '…' + s.slice(-n) : s);
export const oneLine = (s: string, n = 120) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};

/** `~` and `~/x` (or `~\\x`) as the home folder, the way a shell reads them; other paths are returned as they are. */
export function expandHome(p: string, home: string = homedir()): string {
  return p === '~' ? home : /^~[\\/]/.test(p) ? join(home, p.slice(2)) : p;
}

/** True when `p` is an existing directory; false for files, missing paths and unreadable ones. */
export function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/** The UTC calendar day of an epoch-ms time, as `YYYY-MM-DD`. */
/** One day in milliseconds. */
export const DAY = 86_400_000;
export const dayKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * The full path of `cmd` on `env.PATH`, or null. On Windows (`platform` win32) each `PATHEXT` extension is tried.
 * `platform` is a parameter so callers that reason about another platform (and tests) get consistent answers.
 */
export function which(cmd: string, env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string | null {
  if (cmd.includes('/') || cmd.includes('\\')) {
    try {
      return statSync(cmd).isFile() ? cmd : null;
    } catch {
      return null;
    }
  }
  const win = platform === 'win32';
  const exts = win ? (env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';') : [''];
  for (const dir of (env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    for (const e of exts) {
      const p = join(dir, cmd + e);
      try {
        if (statSync(p).isFile()) return p;
      } catch {
        /* next */
      }
    }
  }
  return null;
}

export interface RunOpts {
  cwd?: string;
  input?: string;
  timeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  onData?: (chunk: string) => void;
  signal?: AbortSignal;
  /** Run `cmd` as a shell command line (args ignored). */
  shell?: boolean;
}
export interface RunResult {
  code: number | null;
  out: string;
  stdout: string;
  timedOut: boolean;
  aborted: boolean;
}

function killTree(pid: number | undefined) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    } else {
      process.kill(-pid, 'SIGKILL');
    }
  } catch {
    /* already gone */
  }
}

const CAP = 1_000_000;

/** Spawn a process, capture output, enforce timeout / abort by killing the whole tree. */
export function run(cmd: string, args: string[] = [], o: RunOpts = {}): Promise<RunResult> {
  return new Promise((resolve) => {
    const win = process.platform === 'win32';
    const shim = win && /\.(cmd|bat)$/i.test(cmd);
    const shell = o.shell ?? shim;
    const file = !o.shell && shim && /\s/.test(cmd) ? `"${cmd}"` : cmd;
    // A .cmd/.bat shim runs through cmd.exe, which splits unquoted arguments on spaces: quote those.
    const argv = o.shell ? [] : shim ? args.map((a) => (/[\s&|<>^]/.test(a) && !a.includes('"') ? `"${a}"` : a)) : args;
    const child = spawn(file, argv, {
      cwd: o.cwd,
      env: o.env ?? process.env,
      shell,
      windowsHide: true,
      detached: !win,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let stdout = '';
    let timedOut = false;
    let aborted = false;
    let done = false;
    const push = (b: Buffer, isOut: boolean) => {
      const s = b.toString('utf8');
      out += s;
      if (isOut) stdout += s;
      if (out.length > CAP) out = out.slice(-CAP / 2);
      if (stdout.length > CAP) stdout = stdout.slice(-CAP / 2);
      o.onData?.(s);
    };
    child.stdout.on('data', (b) => push(b, true));
    child.stderr.on('data', (b) => push(b, false));
    const kill = () => killTree(child.pid);
    const timer = o.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          kill();
        }, o.timeoutMs)
      : undefined;
    const onAbort = () => {
      aborted = true;
      kill();
    };
    o.signal?.addEventListener('abort', onAbort, { once: true });
    if (o.signal?.aborted) onAbort();
    const finish = (code: number | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      resolve({ code, out, stdout, timedOut, aborted });
    };
    child.on('error', (e) => {
      push(Buffer.from(String(e)), false);
      finish(null);
    });
    child.on('close', (code) => finish(code));
    // A grandchild can hold the pipes open after the process exited: settle shortly after 'exit'.
    child.on('exit', (code) => {
      const t = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        finish(code);
      }, 1500);
      t.unref();
    });
    child.stdin.on('error', () => {});
    child.stdin.end(o.input ?? '');
  });
}

/** A reply's text: content may arrive as a string, a list of parts, or nothing. Reasoning is dropped. */
export function replyText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content
      .map((p) => (typeof p === 'string' ? p : p && typeof p === 'object' && !/think|reason/i.test(String((p as { type?: unknown }).type ?? '')) && typeof (p as { text?: unknown }).text === 'string' ? (p as { text: string }).text : ''))
      .join('');
  return content == null ? '' : String(content);
}

/** A project's place in the manual priority order (0 = top), or after every placed project when it has none. */
export function repoRank(order: readonly string[] | undefined, name: string): number {
  const i = order ? order.indexOf(name) : -1;
  return i < 0 ? Number.MAX_SAFE_INTEGER : i;
}

/** Projects in manual priority order. Projects without a place keep their current (A to Z) order, after the placed ones. */
export function sortByOrder<T extends { name: string }>(items: readonly T[], order: readonly string[] | undefined): T[] {
  if (!order?.length) return [...items];
  return [...items].sort((a, b) => repoRank(order, a.name) - repoRank(order, b.name));
}

/** Every per-project switch, in the order the Projects tab shows them. */
export const PROJECT_SWITCHES: readonly ProjectSwitch[] = ['ideas', 'goals', 'files', 'ci', 'run', 'merge'];

/**
 * Whether `name` has switch `key` on. A switch nobody flipped takes its default: on, except "merge",
 * whose default comes from the config file's `deliver` (see Runner.projectOn).
 */
export function projectOn(state: Pick<State, 'projects'>, name: string, key: ProjectSwitch, dflt = true): boolean {
  return state.projects?.[name]?.[key] ?? dflt;
}

/** Append to a log file, best effort: a log that cannot be written never fails the work it records. */
export function appendLog(file: string, s: string) {
  try {
    appendFileSync(file, s);
  } catch {
    /* logs are best effort */
  }
}
