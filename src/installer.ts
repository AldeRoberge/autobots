import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { PROJECT_ROOT } from './config.ts';
import { now, oneLine, run, tail, which } from './util.ts';

/**
 * "Install now" for an engine whose CLI is missing. On Windows the work is done by scripts/install-harnesses.ps1 in its
 * -UserOnly mode, which never needs admin rights: every tool goes into the user's own folders and Node.js (for the
 * npm-based tools) comes as a zip when it is missing. On Linux and macOS scripts/install-harnesses.sh does the same with
 * --user-only: no sudo, npm tools go to ~/.local when the global npm folder is not writable.
 */

/** Command an engine runs → the name the install scripts know the tool by (their -Only / --only value). */
const HARNESS: Record<string, string> = {
  claude: 'claude',
  codex: 'codex',
  agy: 'antigravity',
  gemini: 'gemini',
  qwen: 'qwen',
  opencode: 'opencode',
  aider: 'aider',
};

const LABEL: Record<string, string> = { claude: 'Claude Code', codex: 'Codex CLI', antigravity: 'Antigravity CLI', gemini: 'Gemini CLI', qwen: 'Qwen Code', opencode: 'opencode', aider: 'Aider' };

export const INSTALL_SCRIPT = join(PROJECT_ROOT, 'scripts', 'install-harnesses.ps1');
export const INSTALL_SCRIPT_SH = join(PROJECT_ROOT, 'scripts', 'install-harnesses.sh');

/** Tools install-harnesses.sh cannot install (it reports them as "install it yourself"). */
const WINDOWS_ONLY = new Set(['antigravity']);

/** Script name for an engine's command, or null when autobots does not know how to install it. */
export function harnessFor(command: string | undefined): string | null {
  return command && Object.hasOwn(HARNESS, command) ? HARNESS[command]! : null;
}

/** True when the button should show: this computer can run the installer, it knows the tool, and the command is not found. */
export function installable(command: string | undefined, platform: string = process.platform, env: NodeJS.ProcessEnv = process.env): boolean {
  const harness = harnessFor(command);
  if (!harness || which(command!, env, platform)) return false;
  return platform === 'win32' || ((platform === 'linux' || platform === 'darwin') && !WINDOWS_ONLY.has(harness));
}

/**
 * Folders the installers write to. A runner started from a desktop launcher, a service or an old terminal has a PATH
 * without them, so the runner adds them at start and again after an install.
 */
export function userBinDirs(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string[] {
  if (platform !== 'win32') {
    const home = env.HOME || homedir();
    // ~/.local/bin: Claude Code, uv, Aider and npm tools installed with --prefix ~/.local. The rest are common npm and Homebrew prefixes.
    return [join(home, '.local', 'bin'), join(home, '.npm-global', 'bin'), ...(platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : [])];
  }
  const home = env.USERPROFILE || homedir();
  return [join(home, '.local', 'bin'), join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'npm'), join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'agy', 'bin'), join(env.LOCALAPPDATA || join(home, 'AppData', 'Local'), 'autobots', 'node')];
}

/** Puts every existing install folder on this process's PATH (what spawned engines inherit), so a fresh install works without a restart. */
export function addInstallDirsToPath(env: NodeJS.ProcessEnv = process.env, platform: string = process.platform): string[] {
  // Windows paths are case-insensitive; elsewhere two spellings are two folders.
  const norm = (d: string) => (platform === 'win32' ? d.toLowerCase() : d);
  const have = (env.PATH ?? '').split(delimiter).map(norm);
  const added = userBinDirs(env, platform).filter((d) => existsSync(d) && !have.includes(norm(d)));
  if (added.length) env.PATH = [env.PATH, ...added].filter(Boolean).join(delimiter);
  return added;
}

export interface InstallJob {
  engine: string;
  harness: string;
  label: string;
  state: 'running' | 'done' | 'failed';
  startedAt: number;
  endedAt?: number;
  /** One sentence for the UI: what is happening, or why it failed. */
  message: string;
  /** The end of the script's output, with the home folder shortened. */
  log: string;
}

const jobs = new Map<string, InstallJob>();

export function installBusy(): boolean {
  return [...jobs.values()].some((j) => j.state === 'running');
}

/** Every install of this session, by engine name (the latest one per engine). */
export function installView(): Record<string, InstallJob> {
  return Object.fromEntries(jobs);
}

export function clearInstalls() {
  jobs.clear();
}

/** Runs the install script for one tool. Tests pass their own `exec` (and `found`, which says whether the command now resolves). */
export type InstallExec = (harness: string, onData: (s: string) => void) => Promise<{ code: number | null; out: string; timedOut: boolean }>;

/** The command line that installs one tool on this platform, without questions or admin rights. */
export function installCommand(harness: string, platform: string = process.platform): [string, string[]] {
  return platform === 'win32'
    ? ['powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', INSTALL_SCRIPT, '-Only', harness, '-NoGuide', '-UserOnly']]
    : ['bash', [INSTALL_SCRIPT_SH, '--only', harness, '--user-only']];
}

const execScript: InstallExec = (harness, onData) => {
  const [cmd, args] = installCommand(harness);
  // NO_COLOR: the output is shown as plain text on the dashboard.
  return run(cmd, args, { cwd: PROJECT_ROOT, timeoutMs: 15 * 60_000, onData, env: { ...process.env, NO_COLOR: '1' } });
};

const clean = (s: string) => s.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\r/g, '');
const shorten = (s: string) => {
  const home = (process.platform === 'win32' ? process.env.USERPROFILE : process.env.HOME) || homedir();
  return home ? s.split(home).join('~') : s;
};

/** Why an install failed, in one line: the script's own warning or FAILED row, else its last line. */
export function failureReason(out: string): string {
  const lines = clean(out).split('\n').map((l) => l.trim()).filter(Boolean);
  const hit = [...lines].reverse().find((l) => /^WARNING:|FAILED|not found|is missing/i.test(l)) ?? lines.at(-1);
  return hit ? oneLine(shorten(hit.replace(/^WARNING:\s*/i, '')), 220) : 'the install script printed nothing';
}

/**
 * Starts installing `engine`'s tool in the background. Returns the job at once; `onChange` fires as it progresses and ends.
 * Throws when the command is not installable or another install is already running.
 */
export function startInstall(engine: string, command: string | undefined, onChange: (j: InstallJob) => void = () => {}, hooks: { exec?: InstallExec; found?: (command: string) => boolean } = {}): InstallJob {
  const exec = hooks.exec ?? execScript;
  const found = hooks.found ?? ((c: string) => !!which(c));
  const harness = harnessFor(command);
  if (!harness) throw new Error(`autobots does not know how to install ${command ?? engine}`);
  if (installBusy()) throw new Error('another install is already running; wait for it to finish');
  const job: InstallJob = { engine, harness, label: LABEL[harness] ?? harness, state: 'running', startedAt: now(), message: `Installing ${LABEL[harness] ?? harness}…`, log: '' };
  jobs.set(engine, job);
  let raw = '';
  let last = 0;
  const fire = () => onChange(job);
  void exec(harness, (s) => {
    raw = tail(raw + s, 20_000);
    job.log = shorten(tail(clean(raw), 3000));
    const line = clean(raw).split('\n').map((l) => l.trim()).filter(Boolean).at(-1);
    if (line) job.message = oneLine(shorten(line), 160);
    if (now() - last > 1000) {
      last = now();
      fire();
    }
  })
    .then((r) => {
      const added = addInstallDirsToPath();
      const ok = !!command && found(command);
      job.endedAt = now();
      job.log = shorten(tail(clean(r.out), 3000));
      if (r.code === 0 && ok) {
        job.state = 'done';
        job.message = `${job.label} is installed${added.length ? ' (added to PATH)' : ''}.`;
      } else {
        job.state = 'failed';
        job.message = r.timedOut ? 'the install took longer than 15 minutes and was stopped' : r.code === 0 ? `the installer finished but \`${command}\` still cannot be found` : failureReason(r.out);
      }
    })
    .catch((e: unknown) => {
      job.endedAt = now();
      job.state = 'failed';
      job.message = oneLine(String((e as Error)?.message ?? e), 220);
    })
    .finally(fire);
  return job;
}
