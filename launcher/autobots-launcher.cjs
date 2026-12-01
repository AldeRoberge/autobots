#!/usr/bin/env node
// autobots launcher: one file that installs, updates and starts autobots on Windows, Linux and macOS.
//
// The release workflow (.github/workflows/launcher.yml) turns this script into a single executable per platform with
// Node's single executable applications (SEA), so a user needs nothing else to begin. It also runs as a plain script:
//   node launcher/autobots-launcher.cjs [command]
//
// Plain CommonJS with only Node built-ins on purpose: that is what a single executable can embed without a bundler.
// See launcher/README.md for the commands and how a release is built.
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');

const DEFAULT_REPO = 'AldeRoberge/autobots';
const NODE_MIRROR = 'https://nodejs.org/dist';

// ---- build info -------------------------------------------------------------------------------------------------------

/** True inside the single executable. */
function isSea() {
  try {
    return require('node:sea').isSea();
  } catch {
    return false;
  }
}

/** Repository and version baked in by scripts/build-launcher.mjs; defaults when run as a plain script. */
function buildInfo() {
  if (isSea()) {
    try {
      const b = JSON.parse(require('node:sea').getAsset('build.json', 'utf8'));
      return { repo: b.repo || DEFAULT_REPO, version: b.version || '0.0.0' };
    } catch {}
  }
  let version = '0.0.0';
  try {
    version = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version || version;
  } catch {}
  return { repo: DEFAULT_REPO, version };
}

// ---- pure helpers (exported for the tests) ----------------------------------------------------------------------------

const COMMANDS = ['install', 'update', 'start', 'status', 'help', 'version'];

/**
 * Parse the command line. The first word that is a known command is the command; everything after `--`, and any
 * unknown flag after the `start` command, is passed through to autobots.
 */
function parseArgs(argv) {
  const o = { cmd: null, dir: null, repo: null, channel: null, yes: false, noStart: false, passthrough: [], error: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const value = () => {
      const eq = a.indexOf('=');
      if (eq > 0) return a.slice(eq + 1);
      const v = argv[++i];
      if (v === undefined) o.error = `${a} needs a value`;
      return v ?? null;
    };
    if (a === '--') {
      o.passthrough.push(...argv.slice(i + 1));
      break;
    } else if (a === '-h' || a === '--help') o.cmd = 'help';
    else if (a === '-v' || a === '--version') o.cmd = 'version';
    else if (a === '-y' || a === '--yes') o.yes = true;
    else if (a === '--no-start') o.noStart = true;
    else if (a === '--dir' || a.startsWith('--dir=')) o.dir = value();
    else if (a === '--repo' || a.startsWith('--repo=')) o.repo = value();
    else if (a === '--channel' || a.startsWith('--channel=')) {
      o.channel = value();
      if (o.channel && o.channel !== 'stable' && o.channel !== 'main') o.error = `unknown channel "${o.channel}". Use stable or main`;
    } else if (!o.cmd && COMMANDS.includes(a)) o.cmd = a;
    else if (o.cmd === 'start' || (o.cmd === null && a.startsWith('-'))) o.passthrough.push(a);
    else if (!o.error) o.error = `unknown ${a.startsWith('-') ? 'option' : 'command'} "${a}"`;
  }
  return o;
}

/** "v1.2.3" -> [1, 2, 3]; null for anything else, pre-releases included. */
function parseTag(tag) {
  const m = /^v(\d+)\.(\d+)\.(\d+)$/.exec(String(tag).trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) - (b[i] || 0);
  return 0;
}

/** The newest stable release tag in `git ls-remote --tags --refs` output, or null. */
function latestTag(lsRemote) {
  let best = null;
  for (const line of String(lsRemote).split(/\r?\n/)) {
    const tag = line.split('\t')[1]?.replace(/^refs\/tags\//, '');
    const v = tag && parseTag(tag);
    if (v && (!best || compareVersions(v, best.v) > 0)) best = { tag, v };
  }
  return best ? best.tag : null;
}

/** Does Node `version` ("22.18.0" or "v22.18.0") satisfy a simple engines range like ">=22.18"? Unknown ranges pass. */
function nodeSatisfies(version, range) {
  const have = String(version).replace(/^v/, '').split('.').map(Number);
  const m = /^\s*>=\s*(\d+)(?:\.(\d+))?(?:\.(\d+))?\s*$/.exec(String(range || '>=22.18'));
  if (!m) return true;
  return compareVersions(have, [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)]) >= 0;
}

/** The official Node.js archive for a platform: its name (also the folder it unpacks to) and extension. */
function nodeDist(version, platform, arch) {
  const p = { win32: 'win', darwin: 'darwin', linux: 'linux' }[platform];
  const a = { x64: 'x64', arm64: 'arm64' }[arch];
  if (!p || !a) return null;
  const v = String(version).replace(/^v/, '');
  const name = `node-v${v}-${p}-${a}`;
  const ext = platform === 'win32' ? 'zip' : 'tar.gz';
  return { version: v, name, ext, file: `${name}.${ext}` };
}

/**
 * The tar that unpacks Node: bsdtar, which also reads zip, ships with Windows 10 and later. By full path there, because
 * a GNU tar earlier on PATH (Git Bash) reads neither a zip nor a "C:\..." path.
 */
function tarBin(platform, env = process.env) {
  return platform === 'win32' ? path.win32.join(env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
}

/** The sha256 of `file` in a SHASUMS256.txt, or null. */
function shaFor(shasums, file) {
  for (const line of String(shasums).split(/\r?\n/)) {
    const [sum, name] = line.trim().split(/\s+/);
    if (name === file && /^[0-9a-f]{64}$/.test(sum)) return sum;
  }
  return null;
}

/** "owner/name" -> its GitHub clone URL; a URL or a local path is used as given. */
function repoUrl(repo) {
  return /^[\w.-]+\/[\w.-]+$/.test(repo) && !fs.existsSync(repo) ? `https://github.com/${repo}.git` : repo;
}

/** Where node, npm and git-installed tools live inside an unpacked Node archive. */
function nodeBinDir(runtimeDir, platform) {
  return platform === 'win32' ? runtimeDir : path.join(runtimeDir, 'bin');
}

/** Is `dir` an autobots checkout? */
function isCheckout(dir) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return pkg.name === 'autobots' && fs.existsSync(path.join(dir, 'src', 'cli.ts'));
  } catch {
    return false;
  }
}

/**
 * Where autobots lives: --dir, else AUTOBOTS_DIR, else a checkout the launcher sits in (or next to), else the current
 * folder when it is a checkout, else ~/autobots.
 */
function resolveDir(o, env = process.env, launcherPath = process.execPath, cwd = process.cwd(), home = os.homedir()) {
  if (o.dir) return path.resolve(o.dir);
  if (env.AUTOBOTS_DIR) return path.resolve(env.AUTOBOTS_DIR);
  const here = path.dirname(launcherPath);
  for (const d of [here, path.dirname(here), path.join(here, 'autobots')]) if (isCheckout(d)) return d;
  if (isCheckout(cwd)) return cwd;
  return path.join(home, 'autobots');
}

// ---- process helpers ----------------------------------------------------------------------------------------------------

const C = process.stdout.isTTY && !process.env.NO_COLOR ? { ok: '\x1b[32m', warn: '\x1b[33m', bad: '\x1b[31m', dim: '\x1b[90m', cyan: '\x1b[36m', off: '\x1b[0m' } : { ok: '', warn: '', bad: '', dim: '', cyan: '', off: '' };
const say = (s = '') => console.log(s);
const step = (s) => say(`\n  ${C.cyan}> ${s}${C.off}`);
const ok = (s, note) => say(`  ${C.ok}[ ok ]${C.off} ${s}${note ? `  ${C.dim}${note}${C.off}` : ''}`);
const warn = (s, note) => say(`  ${C.warn}[warn]${C.off} ${s}${note ? `  ${C.dim}${note}${C.off}` : ''}`);

class Stop extends Error {
  constructor(message, next) {
    super(message);
    this.next = next;
  }
}

const GIT_ENV = { ...process.env, GIT_TERMINAL_PROMPT: process.stdin.isTTY ? process.env.GIT_TERMINAL_PROMPT : '0' };

/** Run git and return trimmed stdout, or throw with its stderr. */
function git(args, cwd, { inherit = false } = {}) {
  const r = spawnSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: inherit ? 'inherit' : ['ignore', 'pipe', 'pipe'], windowsHide: true });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`git ${args[0]} failed${r.stderr ? `: ${r.stderr.trim()}` : ''}`);
  return (r.stdout || '').trim();
}

function tryGit(args, cwd) {
  try {
    return git(args, cwd);
  } catch {
    return null;
  }
}

function gitVersion() {
  const r = spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? r.stdout.trim().replace(/^git version\s*/, '') : null;
}

/** The Node version a `node` binary reports, or null. */
function nodeVersionOf(bin) {
  const r = spawnSync(bin, ['-p', 'process.versions.node'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  return r.status === 0 ? r.stdout.trim() : null;
}

async function ask(question, yes) {
  if (yes || !process.stdin.isTTY) return true;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = await new Promise((r) => rl.question(`  ${question} [Y/n] `, r));
  rl.close();
  return !/^\s*n/i.test(a);
}

// ---- prerequisites ------------------------------------------------------------------------------------------------------

function gitHint() {
  if (process.platform === 'win32') return 'Install Git for Windows (https://git-scm.com/download/win, or: winget install --id Git.Git -e), then run the launcher again.';
  if (process.platform === 'darwin') return 'Install the command line tools (xcode-select --install) or Homebrew git (brew install git), then run the launcher again.';
  return 'Install git with your package manager (for example: sudo apt install git, or sudo dnf install git), then run the launcher again.';
}

/** Make sure git is there. On Windows with winget, offer to install it. */
async function ensureGit(o) {
  let v = gitVersion();
  if (!v && process.platform === 'win32' && spawnSync('winget', ['--version'], { windowsHide: true }).status === 0 && (await ask('git is not installed. Install it now with winget?', o.yes))) {
    spawnSync('winget', ['install', '--id', 'Git.Git', '-e', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements'], { stdio: 'inherit' });
    // A fresh install is not on this process's PATH yet.
    for (const d of [path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Git', 'cmd'), path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Git', 'cmd')]) {
      if (fs.existsSync(path.join(d, 'git.exe'))) process.env.PATH = `${d}${path.delimiter}${process.env.PATH}`;
    }
    v = gitVersion();
  }
  if (!v) throw new Stop('git was not found. autobots needs it to fetch updates and to work in your repositories.', gitHint());
  ok('git', v);
}

async function download(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) });
  if (!r.ok) throw new Error(`download failed (HTTP ${r.status}): ${url}`);
  return Buffer.from(await r.arrayBuffer());
}

/**
 * A Node that can run autobots: the one on PATH when it is new enough, else a private copy in data/runtime/ (downloaded
 * once, checked against the official SHASUMS256.txt). Returns { node, binDir|null, version }.
 */
async function ensureNode(dir, o, env = process.env) {
  let range = '>=22.18';
  try {
    range = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).engines?.node || range;
  } catch {}
  const system = env.AUTOBOTS_IGNORE_SYSTEM_NODE ? null : nodeVersionOf(process.platform === 'win32' ? 'node.exe' : 'node');
  if (system && nodeSatisfies(system, range)) {
    ok('Node.js', `v${system} (yours)`);
    return { node: process.platform === 'win32' ? 'node.exe' : 'node', binDir: null, version: system };
  }
  // The launcher's own Node version passes the range, since releases are built with a Node autobots supports.
  const want = env.AUTOBOTS_NODE_VERSION || process.versions.node;
  const dist = nodeDist(want, process.platform, process.arch);
  if (!dist) throw new Stop(`There is no Node.js build for ${process.platform} ${process.arch}.`, 'Install Node.js 22.18 or later yourself, then run the launcher again.');
  const runtimeRoot = path.join(dir, 'data', 'runtime');
  const runtimeDir = path.join(runtimeRoot, dist.name);
  const binDir = nodeBinDir(runtimeDir, process.platform);
  const node = path.join(binDir, process.platform === 'win32' ? 'node.exe' : 'node');
  if (!fs.existsSync(node)) {
    say(`  ${C.dim}${system ? `Your Node.js is v${system}; autobots needs ${range}.` : 'Node.js was not found.'} Downloading Node.js v${dist.version} for autobots only (your system is not changed).${C.off}`);
    const mirror = (env.AUTOBOTS_NODE_MIRROR || NODE_MIRROR).replace(/\/+$/, '');
    const base = `${mirror}/v${dist.version}`;
    const [archive, sums] = await Promise.all([download(`${base}/${dist.file}`), download(`${base}/SHASUMS256.txt`)]);
    const expected = shaFor(sums.toString('utf8'), dist.file);
    const actual = crypto.createHash('sha256').update(archive).digest('hex');
    if (!expected || expected !== actual) throw new Stop(`The Node.js download did not match its published checksum (${dist.file}).`, 'Try again later; if it keeps failing, install Node.js 22.18 or later yourself.');
    fs.mkdirSync(runtimeRoot, { recursive: true });
    const tmp = path.join(runtimeRoot, `${dist.file}.part`);
    fs.writeFileSync(tmp, archive);
    const r = spawnSync(tarBin(process.platform), [dist.ext === 'zip' ? '-xf' : '-xzf', tmp, '-C', runtimeRoot], { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', windowsHide: true });
    fs.rmSync(tmp, { force: true });
    if (r.status !== 0 || !fs.existsSync(node)) throw new Stop(`Could not unpack Node.js${r.stderr ? `: ${r.stderr.trim()}` : ''}.`, 'Install Node.js 22.18 or later yourself, then run the launcher again.');
  }
  const v = nodeVersionOf(node);
  if (!v) throw new Stop(`The Node.js in ${runtimeDir} does not run.`, `Delete ${runtimeDir} and run the launcher again.`);
  ok('Node.js', `v${v} (private copy for autobots)`);
  return { node, binDir, version: v };
}

/** autobots runs from source with no runtime dependencies today; install them only if a release adds some. */
function ensureDeps(dir, rt) {
  let pkg = {};
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  } catch {}
  if (!pkg.dependencies || Object.keys(pkg.dependencies).length === 0) return;
  const lock = fs.existsSync(path.join(dir, 'package-lock.json'));
  const args = [lock ? 'ci' : 'install', '--omit=dev', '--no-fund', '--no-audit'];
  const npmCli = rt.binDir ? path.join(rt.binDir, process.platform === 'win32' ? '' : '..', process.platform === 'win32' ? '' : 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js') : null;
  const r = npmCli && fs.existsSync(npmCli)
    ? spawnSync(rt.node, [npmCli, ...args], { cwd: dir, stdio: 'inherit', env: runtimeEnv(rt) })
    : spawnSync('npm', args, { cwd: dir, stdio: 'inherit', shell: process.platform === 'win32', env: runtimeEnv(rt) });
  if (r.status !== 0) throw new Stop('Installing dependencies failed.', 'Read the npm message above, then run the launcher again.');
  ok('dependencies');
}

/** PATH with the private Node first, so autobots and the tools it starts find the same node and npm. */
function runtimeEnv(rt, env = process.env) {
  if (!rt.binDir) return env;
  const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  return { ...env, [key]: `${rt.binDir}${path.delimiter}${env[key] || ''}` };
}

// ---- install and update -------------------------------------------------------------------------------------------------

/** Installed version, the way a user would say it: the release tag, or the branch and commit. */
function describe(dir) {
  const branch = tryGit(['symbolic-ref', '-q', '--short', 'HEAD'], dir);
  const sha = tryGit(['rev-parse', '--short', 'HEAD'], dir);
  if (branch) return { channel: 'main', branch, label: `${branch} @ ${sha}` };
  const tag = tryGit(['describe', '--tags', '--exact-match', 'HEAD'], dir);
  return { channel: 'stable', branch: null, tag, label: tag || sha || 'unknown' };
}

function remoteLatest(urlOrRemote, cwd) {
  return latestTag(git(['ls-remote', '--tags', '--refs', urlOrRemote], cwd));
}

async function install(dir, o, info) {
  step(`Installing autobots into ${dir}`);
  if (isCheckout(dir)) {
    ok('already installed', describe(dir).label);
    return;
  }
  if (fs.existsSync(dir) && fs.readdirSync(dir).length > 0) throw new Stop(`${dir} exists and is not an autobots folder.`, 'Pick another folder with --dir, or empty that one.');
  const url = repoUrl(o.repo || process.env.AUTOBOTS_REPO || info.repo);
  let tag = null;
  if (o.channel !== 'main') {
    tag = remoteLatest(url);
    if (!tag) say(`  ${C.dim}No release yet, so this follows the main branch. "update" moves it to a release once there is one.${C.off}`);
  }
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  git(['-c', 'advice.detachedHead=false', 'clone', ...(tag ? ['--branch', tag] : []), url, dir], undefined, { inherit: true });
  ok('downloaded', describe(dir).label);
}

/** Bring the checkout to the newest release (stable) or the newest commit of its branch. Returns true when it changed. */
async function update(dir, o, { quiet = false } = {}) {
  if (!isCheckout(dir)) throw new Stop(`autobots is not installed in ${dir}.`, 'Run the launcher with "install" first.');
  if (!fs.existsSync(path.join(dir, '.git'))) throw new Stop(`${dir} is not a git checkout, so it cannot update itself.`, 'Install a fresh copy with: install --dir <new folder>');
  const before = describe(dir);
  const head = git(['rev-parse', 'HEAD'], dir);
  const dirty = git(['status', '--porcelain', '--untracked-files=no'], dir);
  const channel = o.channel || (before.branch ? 'main' : 'stable');
  if (channel === 'stable') {
    const tag = remoteLatest('origin', dir);
    if (!tag) {
      if (!quiet) ok('up to date', `${before.label}; no release published yet`);
      return false;
    }
    const current = before.tag && parseTag(before.tag);
    if (current && compareVersions(current, parseTag(tag)) >= 0 && !before.branch) {
      if (!quiet) ok('up to date', before.label);
      return false;
    }
    if (dirty) throw new Stop(`There are local changes in ${dir}, so it was not updated.`, 'Commit or stash them (git stash), then update again.');
    git(['fetch', '--force', 'origin', `refs/tags/${tag}:refs/tags/${tag}`], dir, { inherit: true });
    git(['checkout', '--quiet', '--detach', tag], dir);
  } else {
    const branch = before.branch || 'main';
    if (dirty) throw new Stop(`There are local changes in ${dir}, so it was not updated.`, 'Commit or stash them (git stash), then update again.');
    git(['fetch', 'origin', branch], dir, { inherit: true });
    if (!before.branch) git(['checkout', '--quiet', '-B', branch, `origin/${branch}`], dir);
    else git(['merge', '--ff-only', `origin/${branch}`], dir, { inherit: true });
  }
  const changed = git(['rev-parse', 'HEAD'], dir) !== head;
  ok(changed ? 'updated' : 'up to date', changed ? `${before.label} -> ${describe(dir).label}` : describe(dir).label);
  return changed;
}

/** Is a newer release than the installed one out? { tag } or null. Network errors count as "no". */
function newerRelease(dir) {
  const d = describe(dir);
  if (d.branch) return null;
  try {
    const tag = remoteLatest('origin', dir);
    const cur = d.tag && parseTag(d.tag);
    return tag && (!cur || compareVersions(parseTag(tag), cur) > 0) ? { tag, from: d.label } : null;
  } catch {
    return null;
  }
}

/** A hint when a newer launcher than this one has been released. */
function launcherHint(dir, info) {
  if (!isSea()) return;
  const tag = tryGit(['ls-remote', '--tags', '--refs', 'origin'], dir);
  const latest = tag && latestTag(tag);
  if (latest && compareVersions(parseTag(latest), info.version.split('.').map(Number)) > 0) {
    say(`  ${C.dim}A newer launcher (${latest}) is on https://github.com/${info.repo}/releases/latest${C.off}`);
  }
}

// ---- start --------------------------------------------------------------------------------------------------------------

/** Run `node src/cli.ts start` in the checkout and wait for it. Ctrl+C goes to autobots, which stops cleanly. */
function start(dir, rt, passthrough) {
  step('Starting autobots');
  return new Promise((resolve) => {
    const child = spawn(rt.node, ['src/cli.ts', 'start', ...passthrough], { cwd: dir, stdio: 'inherit', env: runtimeEnv(rt) });
    const ignore = () => {};
    process.on('SIGINT', ignore);
    process.on('SIGTERM', ignore);
    child.on('error', (e) => {
      console.error(`  could not start autobots: ${e.message}`);
      resolve(1);
    });
    child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

// ---- main ---------------------------------------------------------------------------------------------------------------

function help(info) {
  const me = isSea() ? path.basename(process.execPath) : 'node launcher/autobots-launcher.cjs';
  return `autobots launcher ${info.version}

Usage: ${me} [command] [options]

  (no command)   Install autobots if needed, offer an update when a newer release is out, then start it.
                 This is what double-clicking the launcher does.
  install        Download autobots (the latest release) and what it needs to run.
  update         Move to the latest release (or the newest commit, on the main channel).
  start          Start autobots: first-run setup if needed, the runner, and the dashboard in your browser.
                 Options after "start" go to autobots, for example: start --port 4791
  status         Show where autobots is installed, its version, and whether an update is out.
  version        Print the launcher version.

Options:
  --dir <folder>       Where autobots lives (default: the checkout the launcher is in, else ~/autobots).
                       The AUTOBOTS_DIR environment variable does the same.
  --channel <name>     stable (latest release, the default) or main (newest commit of the main branch).
  --repo <owner/name>  Install from another GitHub repository, URL or local path (AUTOBOTS_REPO also works).
  -y, --yes            Answer yes to every question (for scripts).
  --no-start           With no command: install or update, but do not start.

autobots needs git and Node.js ${'>='}22.18. git must be installed; when Node.js is missing or too old, the launcher
downloads a private copy into <dir>/data/runtime/ and leaves your system alone.`;
}

async function main(argv = process.argv.slice(2)) {
  const info = buildInfo();
  const o = parseArgs(argv);
  if (o.error) {
    console.error(`${o.error}\n\n${help(info)}`);
    return 2;
  }
  if (o.cmd === 'help') return say(help(info)), 0;
  if (o.cmd === 'version') return say(`autobots launcher ${info.version}`), 0;

  const dir = resolveDir(o);
  const installed = isCheckout(dir);

  if (o.cmd === 'status') {
    say(`autobots launcher ${info.version}`);
    say(`folder     ${dir}`);
    if (!installed) return say('installed  no (run "install")'), 0;
    const d = describe(dir);
    say(`installed  ${d.label}  (${d.channel} channel)`);
    const newer = gitVersion() ? newerRelease(dir) : null;
    say(`latest     ${newer ? `${newer.tag} is out; run "update"` : 'you have it'}`);
    const sys = nodeVersionOf(process.platform === 'win32' ? 'node.exe' : 'node');
    say(`node       ${sys ? `v${sys} on PATH` : 'not on PATH'}${fs.existsSync(path.join(dir, 'data', 'runtime')) ? '; private copy in data/runtime' : ''}`);
    say(`git        ${gitVersion() || 'not found'}`);
    return 0;
  }

  step('Checking this machine');
  await ensureGit(o);

  if (o.cmd === 'install') {
    await install(dir, o, info);
    const rt = await ensureNode(dir, o);
    ensureDeps(dir, rt);
    say(`\n  Installed. Start it with: ${isSea() ? path.basename(process.execPath) : 'node launcher/autobots-launcher.cjs'} start`);
    return 0;
  }
  if (o.cmd === 'update') {
    step('Updating autobots');
    await update(dir, o);
    const rt = await ensureNode(dir, o);
    ensureDeps(dir, rt);
    launcherHint(dir, info);
    return 0;
  }
  if (o.cmd === 'start') {
    if (!installed) throw new Stop(`autobots is not installed in ${dir}.`, 'Run the launcher with no command (or "install") first.');
    const rt = await ensureNode(dir, o);
    ensureDeps(dir, rt);
    return start(dir, rt, o.passthrough);
  }

  // No command: the double-click path.
  if (!installed) {
    if (!(await ask(`autobots is not installed yet. Install it into ${dir}?`, o.yes))) return 1;
    await install(dir, o, info);
  } else {
    const newer = newerRelease(dir);
    if (newer && (await ask(`autobots ${newer.tag} is out (you have ${newer.from}). Update now?`, o.yes))) {
      step('Updating autobots');
      await update(dir, o);
    }
    launcherHint(dir, info);
  }
  const rt = await ensureNode(dir, o);
  ensureDeps(dir, rt);
  if (o.noStart) return 0;
  return start(dir, rt, o.passthrough);
}

/** A double-clicked console window on Windows closes as soon as we exit, so hold it open when something went wrong. */
async function pauseIfDoubleClicked(code, argv) {
  if (code === 0 || process.platform !== 'win32' || argv.length > 0 || !process.stdin.isTTY) return;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  await new Promise((r) => rl.question('\n  Press Enter to close this window.', r));
  rl.close();
}

async function cli() {
  const argv = process.argv.slice(2);
  let code;
  try {
    code = await main(argv);
  } catch (e) {
    say(`\n  ${C.bad}[FAIL]${C.off} ${e.message}`);
    if (e.next) say(`         ${C.warn}next:${C.off} ${e.next}`);
    code = 1;
  }
  await pauseIfDoubleClicked(code, argv);
  process.exit(code);
}

module.exports = { parseArgs, parseTag, compareVersions, latestTag, nodeSatisfies, nodeDist, tarBin, shaFor, repoUrl, nodeBinDir, isCheckout, resolveDir, runtimeEnv, main };

if (isSea() || require.main === module) void cli();
