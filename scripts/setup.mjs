#!/usr/bin/env node
// One-command setup for working on autobots itself, on Windows, macOS and Linux:
//   npm run setup              check Node and git, install dependencies, then lint, typecheck and test
//   npm run setup -- --quick   skip the test suite (about 20 seconds)
// It changes nothing outside this folder and never touches data/ (your config, keys and state).
// To set up autobots for everyday use instead, see docs/getting-started.md.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const quick = process.argv.includes('--quick');
const win = process.platform === 'win32';
const color = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code, s) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const ok = (s) => console.log(`  ${paint(32, '[ ok ]')} ${s}`);
const bad = (s, fix) => {
  console.log(`  ${paint(31, '[FAIL]')} ${s}`);
  if (fix) console.log(`         ${paint(33, 'fix:')} ${fix}`);
};
const step = (s) => console.log(`\n${paint(36, '>')} ${s}`);

/** Runs a command with its output shown. npm is a .cmd on Windows, so it goes through the shell there. */
function sh(cmd, args) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: win && cmd === 'npm' });
  return r.status === 0;
}

step('Checking the tools');
const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
if (major > 22 || (major === 22 && minor >= 18)) ok(`node ${process.versions.node}`);
else {
  bad(`node ${process.versions.node} is too old`, 'install Node 22.18 or newer from https://nodejs.org (it runs the TypeScript sources directly)');
  process.exit(1);
}
const git = spawnSync('git', ['--version'], { encoding: 'utf8' });
if (git.status === 0) ok(git.stdout.trim());
else {
  bad('git is not on PATH', 'install Git from https://git-scm.com and open a new terminal');
  process.exit(1);
}
const gh = spawnSync('gh', ['--version'], { encoding: 'utf8' });
if (gh.status === 0) ok(gh.stdout.split('\n')[0]);
else console.log(`  ${paint(90, '[skip]')} gh (GitHub CLI) not found. Optional: CI watching and pull requests need it.`);

step('Installing dependencies');
if (!sh('npm', [existsSync(join(ROOT, 'package-lock.json')) ? 'ci' : 'install', '--no-fund', '--no-audit'])) {
  bad('npm could not install the dependencies', 'read the npm error above; behind a proxy, set HTTPS_PROXY and try again');
  process.exit(1);
}
ok('dependencies installed');

const checks = [
  ['Lint', ['run', 'lint']],
  ['Typecheck', ['run', 'typecheck']],
  ...(quick ? [] : [['Tests', ['test']]]),
];
let failed = 0;
for (const [name, args] of checks) {
  step(name);
  if (sh('npm', args)) ok(name.toLowerCase() + ' passed');
  else {
    failed++;
    bad(`${name.toLowerCase()} failed`, `run "npm ${args.join(' ')}" to see it again`);
  }
}

console.log('');
if (failed) {
  console.log(paint(31, `Setup finished, but ${failed} check${failed === 1 ? '' : 's'} failed. See docs/troubleshooting.md.`));
  process.exit(1);
}
console.log(paint(32, 'Ready.') + ' Next:');
console.log('  npm run dev       start autobots, restarting when you edit a source file');
console.log('  npm run doctor    see which engines and providers this computer can use');
console.log('  npm run lint && npm run typecheck && npm test   before you open a pull request');
console.log('More: docs/development.md');
