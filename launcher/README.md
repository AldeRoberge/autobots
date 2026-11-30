# autobots launcher

One file per platform that installs, updates and starts autobots. Download it from the [latest release](https://github.com/AldeRoberge/autobots/releases/latest), then double-click it (Windows, macOS) or run it in a terminal (Linux):

| Platform | File |
| --- | --- |
| Windows | `autobots-launcher-windows-x64.exe` |
| macOS, Apple silicon | `autobots-launcher-macos-arm64` |
| macOS, Intel | `autobots-launcher-macos-x64` |
| Linux, x64 | `autobots-launcher-linux-x64` |
| Linux, ARM | `autobots-launcher-linux-arm64` |

`SHA256SUMS.txt` on the release lists each file's checksum.

## What it does

Run with no command (a double-click), it:

1. checks for git, and on Windows offers to install it with winget when it is missing;
2. installs autobots into `~/autobots` the first time (the latest release, as a git checkout), or, when a newer release is out, asks whether to update;
3. uses your Node.js when it is 22.18 or newer, or else downloads a private copy into `<folder>/data/runtime/`, checked against the official checksums (your system is not changed);
4. starts autobots with `node src/cli.ts start`: the guided first-run setup, then the runner, then the dashboard in your browser.

Your `data/` folder (config, keys, task history) is never touched by an update.

## Commands

```
autobots-launcher [command] [options]

  (no command)   install if needed, offer an update, then start
  install        download autobots and what it needs
  update         move to the latest release (or the newest commit, on the main channel)
  start          start autobots; options after "start" go to autobots, e.g. start --port 4791
  status         where it is installed, its version, and whether an update is out
  version        the launcher's version

  --dir <folder>       where autobots lives (also AUTOBOTS_DIR)
  --channel <name>     stable (latest release, the default) or main (newest commit)
  --repo <owner/name>  install from a fork, a URL or a local path (also AUTOBOTS_REPO)
  -y, --yes            answer yes to every question
  --no-start           with no command: install or update, but do not start
```

The folder is, in order: `--dir`, `AUTOBOTS_DIR`, the autobots checkout the launcher sits in (so you can drop it into a clone you already have), the current folder when it is a checkout, and finally `~/autobots`.

An update never overwrites local changes: if you edited files in the checkout, it stops and asks you to commit or stash them. A checkout on a branch (the main channel, or a clone you made yourself) is fast-forwarded; a release checkout moves to the newest `vX.Y.Z` tag.

## First run on macOS and Linux

The files are not signed by Apple or Microsoft yet, so the first run needs one extra step:

- **macOS:** right-click the file, choose **Open**, then **Open** again. Or, in Terminal: `xattr -d com.apple.quarantine autobots-launcher-macos-arm64`.
- **Linux:** make it executable: `chmod +x autobots-launcher-linux-x64`.
- **Windows:** SmartScreen may say it protected your PC; choose **More info**, then **Run anyway**.

## Without the executable

The launcher is one plain script with no dependencies, so with Node.js installed it runs as is:

```sh
node launcher/autobots-launcher.cjs status
```

## How it is built

[`scripts/build-launcher.mjs`](../scripts/build-launcher.mjs) packs `autobots-launcher.cjs` into a copy of the Node.js that runs the script, using Node's [single executable applications](https://nodejs.org/api/single-executable-applications.html), and writes `launcher/dist/autobots-launcher-<os>-<arch>`. Build one for your own computer with:

```sh
node scripts/build-launcher.mjs
```

The [launcher workflow](../.github/workflows/launcher.yml) builds all five on GitHub-hosted runners, checks that each one runs and can install autobots with a private Node, and on a `v*.*.*` tag attaches them and `SHA256SUMS.txt` to the GitHub release. While the repository is private, only the Windows build runs, on the self-hosted runner, and its file is under the workflow run's artifacts; attach it by hand with `gh release upload <tag> <file>`.

The tests for the launcher are in [`test/launcher.test.ts`](../test/launcher.test.ts) and run with `npm test`. They install and update from a local repository and download Node from a local mirror, so they need no network.
