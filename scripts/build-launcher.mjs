// Build the autobots launcher (launcher/autobots-launcher.cjs) into one executable for this computer, with Node's
// single executable applications: https://nodejs.org/api/single-executable-applications.html
//
//   node scripts/build-launcher.mjs            -> launcher/dist/autobots-launcher-<os>-<arch>[.exe]
//
// The release workflow (.github/workflows/launcher.yml) runs it on Windows, Linux and macOS. Needs network once, for
// postject (npx). The executable carries the Node that ran this script, so build with the Node autobots requires.
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'launcher', 'dist');
const work = join(out, 'work');
const os = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform] ?? process.platform;
const exe = join(out, `autobots-launcher-${os}-${process.arch}${process.platform === 'win32' ? '.exe' : ''}`);
const sh = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32' && cmd === 'npx' });

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });

// The repository the launcher installs from (forks build their own) and the version it reports.
const version = (process.env.GITHUB_REF_TYPE === 'tag' ? process.env.GITHUB_REF_NAME?.replace(/^v/, '') : null) || JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
const repo = process.env.AUTOBOTS_LAUNCHER_REPO || process.env.GITHUB_REPOSITORY || 'AldeRoberge/autobots';
writeFileSync(join(work, 'build.json'), JSON.stringify({ repo, version }));

const blob = join(work, 'sea.blob');
writeFileSync(
  join(work, 'sea-config.json'),
  JSON.stringify({
    main: join(root, 'launcher', 'autobots-launcher.cjs'),
    output: blob,
    disableExperimentalSEAWarning: true,
    useCodeCache: false,
    useSnapshot: false,
    assets: { 'build.json': join(work, 'build.json') },
  }),
);
sh(process.execPath, ['--experimental-sea-config', join(work, 'sea-config.json')]);

rmSync(exe, { force: true });
copyFileSync(process.execPath, exe);
chmodSync(exe, 0o755);
if (process.platform === 'darwin') sh('codesign', ['--remove-signature', exe]);
sh('npx', [
  '--yes',
  'postject@1.0.0-alpha.6',
  exe,
  'NODE_SEA_BLOB',
  blob,
  '--sentinel-fuse',
  'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  ...(process.platform === 'darwin' ? ['--macho-segment-name', 'NODE_SEA'] : []),
]);
// macOS refuses to run an arm64 binary without a signature; an ad-hoc one is enough to run.
if (process.platform === 'darwin') sh('codesign', ['--sign', '-', exe]);

rmSync(work, { recursive: true, force: true });
console.log(`\nbuilt ${exe} (launcher ${version}, installs from ${repo}, Node ${process.versions.node})`);
