import { harnessNamed } from './harnesses.ts';
import { which } from './util.ts';

/**
 * What a brand-new user needs to know, for every operating system, in one place: the tools autobots needs, how to
 * install them on this platform, how to install and sign in to each coding engine, and a few safe first tasks.
 * Pure data and pure functions, so the terminal wizard (`autobots onboard`/`start`), the dashboard's Setup tab and
 * the platform launch scripts all give the same advice. Nothing here runs a command.
 */

export type Platform = 'win32' | 'darwin' | 'linux';

/** The platforms autobots gives advice for; anything else (freebsd, …) is treated like Linux. */
export function platformOf(p: string = process.platform): Platform {
  return p === 'win32' || p === 'darwin' ? p : 'linux';
}

export const OS_NAME: Record<Platform, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' };

/** The oldest Node that runs autobots: it runs its TypeScript directly, which needs type stripping without a flag. */
export const MIN_NODE = '22.18.0';

/** True when `version` (like "22.18.0" or "v24.1.0") is at least `min`. */
export function versionAtLeast(version: string, min: string = MIN_NODE): boolean {
  const a = version.replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
  const b = min.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return true;
}

export type Tool = 'node' | 'git' | 'gh';

const TOOL_HINTS: Record<Tool, Record<Platform, string>> = {
  node: {
    win32: 'winget install OpenJS.NodeJS.LTS   (or download it from https://nodejs.org)',
    darwin: 'brew install node   (or download it from https://nodejs.org)',
    linux: 'install Node 22 or newer from https://nodejs.org/en/download (distribution packages are often too old), or use nvm: nvm install --lts',
  },
  git: {
    win32: 'winget install Git.Git   (or download it from https://git-scm.com)',
    darwin: 'xcode-select --install   (or brew install git)',
    linux: 'sudo apt install git   (Fedora: sudo dnf install git, Arch: sudo pacman -S git)',
  },
  gh: {
    win32: 'winget install GitHub.cli, then gh auth login',
    darwin: 'brew install gh, then gh auth login',
    linux: 'see https://github.com/cli/cli#installation, then gh auth login',
  },
};

/** How to install a basic tool on this platform, as one line the user can follow. */
export function installHint(tool: Tool, platform: Platform = platformOf()): string {
  return TOOL_HINTS[tool][platform];
}

export interface BasicCheck {
  id: Tool;
  label: string;
  ok: boolean;
  /** Autobots cannot work without it. gh is optional: without it, pull requests and CI checks are skipped. */
  required: boolean;
  detail: string;
  /** What to do when it is not ok. Empty when ok. */
  fix: string;
}

/** Node, git and gh: are they here, and what to do if not. `find` is injectable for tests. */
export function checkBasics(o: { platform?: Platform; nodeVersion?: string; find?: (cmd: string) => string | null } = {}): BasicCheck[] {
  const platform = o.platform ?? platformOf();
  const nodeVersion = o.nodeVersion ?? process.versions.node;
  const find = o.find ?? ((c: string) => which(c));
  const nodeOk = versionAtLeast(nodeVersion);
  const gitOk = !!find('git');
  const ghOk = !!find('gh');
  return [
    { id: 'node', label: 'Node.js', ok: nodeOk, required: true, detail: nodeOk ? `Node ${nodeVersion}` : `Node ${nodeVersion} is too old; autobots needs ${MIN_NODE} or newer`, fix: nodeOk ? '' : installHint('node', platform) },
    { id: 'git', label: 'Git', ok: gitOk, required: true, detail: gitOk ? 'git is installed' : 'git is not installed or not on PATH', fix: gitOk ? '' : installHint('git', platform) },
    { id: 'gh', label: 'GitHub CLI', ok: ghOk, required: false, detail: ghOk ? 'gh is installed' : 'gh is not installed (optional: needed to open pull requests and read CI results)', fix: ghOk ? '' : installHint('gh', platform) },
  ];
}

export interface EngineGuide {
  /** The engine's name in autobots (config `engines.order`). */
  name: string;
  label: string;
  /** The command autobots runs. */
  command: string;
  /** One line per platform; null when there is no install for that platform. */
  install: Record<Platform, string | null>;
  /** An npm package the wizard can install for the user on any platform. */
  npm?: string;
  /** What to run once after installing, to sign in. */
  signIn: string;
  docs: string;
}

/** Name, label, command and npm package come from scripts/harnesses.json; the rest is advice for people. */
function fromManifest(name: string): Pick<EngineGuide, 'name' | 'label' | 'command' | 'npm'> {
  const h = harnessNamed(name);
  return { name: h.name, label: h.label, command: h.command, ...(h.npm ? { npm: h.npm } : {}) };
}

/** The coding engines a new user can pick from, best first. */
export const ENGINE_GUIDES: EngineGuide[] = [
  {
    ...fromManifest('claude'),
    install: {
      win32: 'npm install -g @anthropic-ai/claude-code   (or run setup.bat, which needs no admin rights)',
      darwin: 'npm install -g @anthropic-ai/claude-code   (or run ./setup.sh, which needs no sudo)',
      linux: 'npm install -g @anthropic-ai/claude-code   (or run ./setup.sh, which needs no sudo)',
    },
    signIn: 'run "claude" once in a terminal and follow the sign-in it opens (a Claude subscription or an Anthropic API key)',
    docs: 'https://docs.anthropic.com/en/docs/claude-code',
  },
  {
    ...fromManifest('codex'),
    install: {
      win32: 'npm install -g @openai/codex   (or run setup.bat)',
      darwin: 'npm install -g @openai/codex   (or: brew install codex)',
      linux: 'npm install -g @openai/codex   (or run ./setup.sh)',
    },
    signIn: 'run "codex login" in a terminal (a ChatGPT plan or an OpenAI API key)',
    docs: 'https://github.com/openai/codex',
  },
  {
    ...fromManifest('antigravity'),
    install: { win32: 'run setup.bat (it installs agy for you)', darwin: null, linux: null },
    signIn: 'run "agy" once in a terminal and sign in with Google',
    docs: 'https://antigravity.google',
  },
];

export function engineGuide(name: string): EngineGuide | undefined {
  return ENGINE_GUIDES.find((g) => g.name === name);
}

/** The guides that can be installed on this platform. */
export function guidesFor(platform: Platform = platformOf()): EngineGuide[] {
  return ENGINE_GUIDES.filter((g) => g.install[platform]);
}

/**
 * Turns an npm install failure into the next thing to try. A global npm install on Linux and macOS often fails with
 * EACCES because the global folder belongs to root.
 */
export function npmInstallAdvice(output: string, pkg: string, platform: Platform = platformOf()): string {
  if (/EACCES|permission denied/i.test(output)) {
    return platform === 'win32'
      ? `npm could not write to its global folder. Run setup.bat instead (it installs into your own folders), or run the terminal as administrator and try: npm install -g ${pkg}`
      : `npm could not write to its global folder (it belongs to root). Run ./setup.sh instead (it installs into ~/.local without sudo), or point npm at a folder you own: npm config set prefix ~/.npm-global, add ~/.npm-global/bin to your PATH, then run npm install -g ${pkg}; or install Node with nvm, which avoids the problem.`;
  }
  if (/ENOTFOUND|ETIMEDOUT|ECONNRESET|network/i.test(output)) return `npm could not reach the registry. Check your internet connection or proxy, then run: npm install -g ${pkg}`;
  return `The install failed. Run it yourself to see the full message: npm install -g ${pkg}`;
}

export interface StarterTask {
  title: string;
  prompt: string;
}

/**
 * Small, safe first tasks: each touches little, is easy to review, and shows the whole loop (attempt, verify, deliver)
 * on the user's own project.
 */
export const STARTER_TASKS: StarterTask[] = [
  {
    title: 'Improve the README',
    prompt: 'Read this project and improve its README: make sure it says what the project does, how to install it, how to run it and how to run its tests. Keep everything that is still true; fix what is out of date. Change only the README.',
  },
  {
    title: 'Fix one small bug',
    prompt: 'Find one small, clear bug in this project (a wrong condition, an unhandled error, an off-by-one) and fix it with the smallest change. Add or update a test that fails before the fix and passes after it, if the project has tests.',
  },
  {
    title: 'Add a missing test',
    prompt: 'Find one important function in this project that has no test, and add a focused test for it using the test framework the project already uses. Do not change the code under test.',
  },
  {
    title: 'Clean up warnings',
    prompt: 'Run this project\'s build, linter or type checker if it has one, and fix a handful of the warnings it reports, without changing behaviour. If it reports none, say so and change nothing.',
  },
];

/**
 * The wizard's answer to "which first task?": a 1-based number from STARTER_TASKS, or the user's own words.
 * null for an empty answer or a number that is not on the list.
 */
export function pickStarter(answer: string): string | null {
  const a = answer.trim();
  if (!a) return null;
  if (/^\d+$/.test(a)) {
    const n = Number(a);
    return n >= 1 && n <= STARTER_TASKS.length ? STARTER_TASKS[n - 1]!.prompt : null;
  }
  return a;
}
