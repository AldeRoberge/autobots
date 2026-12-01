# Getting started

This page takes you from nothing to your first delivered change. It takes about ten minutes, most of it installing things.

*[Version française](fr/getting-started.md)*

## 1. What you need

| | Required? | Why |
| --- | --- | --- |
| [Node.js](https://nodejs.org) 22.18 or newer | yes | autobots is written in TypeScript and Node runs it directly, with no build step. |
| [Git](https://git-scm.com) | yes | Every task runs in its own git worktree. |
| At least one coding engine **or** one provider key | yes, one of them | Something has to write the code. See [step 4](#4-give-it-something-to-code-with). |
| [GitHub CLI](https://cli.github.com) (`gh`), signed in | optional | Pull requests, watching CI, deploy workflows, the Projects table. |
| Edge or Chrome | optional | Screenshots of a change, for projects that set a `preview`. |

Check what you have:

```sh
node --version   # v22.18.0 or newer
git --version
gh auth status   # optional
```

### Installing Node and Git

<details>
<summary><b>Windows</b></summary>

```powershell
winget install OpenJS.NodeJS.LTS Git.Git GitHub.cli
```

Open a new terminal afterwards so the new `PATH` is picked up.
</details>

<details>
<summary><b>macOS</b></summary>

With [Homebrew](https://brew.sh):

```sh
brew install node git gh
```
</details>

<details>
<summary><b>Linux</b></summary>

Your distribution's Node is often too old. Use [nvm](https://github.com/nvm-sh/nvm) or the [NodeSource packages](https://github.com/nodesource/distributions):

```sh
nvm install 22
sudo apt install git gh   # Debian/Ubuntu; gh may need GitHub's apt repository
```
</details>

## 2. Get autobots

```sh
git clone https://github.com/AldeRoberge/autobots
cd autobots
npm install
```

Where you clone it matters a little: until you choose your project folders, autobots looks for git projects next to its own folder. Cloning it into the same folder as your other projects (for example `~/code` or `Documents\GitHub`) means it finds them with no setup at all.

## 3. Start it

```sh
npm start
```

The first time, it walks you through setup right in the terminal (the same steps as the dashboard's **Setup** tab, below). Then it starts autobots and opens the dashboard, **http://127.0.0.1:4790**, in your browser. Next time it goes straight to the dashboard; if autobots is already running, it just opens it.

`npm start -- --no-setup` skips the terminal setup (do it in the dashboard instead), and `--no-open` does not open the browser. `npm run up` starts autobots with no setup and no browser, for servers and scripts. There are launchers too: double-click **`run.bat`** on Windows or **`run.command`** on macOS, or run **`./run.sh`** on Linux. They check your setup, restart any older autobots and open the dashboard.


> autobots only listens on `127.0.0.1` by default, so nothing on your network can reach it. See [Multiple computers](multiple-computers.md) to change that.

## 4. Give it something to code with

Setup is a checklist of six steps: **Basics** (Node, Git, gh), **Project folders**, **AI engines**, **API keys**, **Subscriptions** and a **First task**. Only the basics and the folders are required, plus one engine or one key; you can skip the rest and come back any time. Until it is finished, the dashboard opens on the **Setup** tab. The steps that need a choice:

1. **Project folders.** Press *Scan this computer*. autobots looks in the usual places (Documents, Desktop, GitHub, source, code, projects and similar) and suggests the folders that hold your git projects. Tick the ones you want and press *Add*. This is saved as `roots` in `data/config.json`.
2. **AI engines.** An *engine* is the tool that writes the code. The best results come from a coding CLI you are already signed in to:

   | Engine | Install | Sign in |
   | --- | --- | --- |
   | Claude Code | `npm install -g @anthropic-ai/claude-code` | run `claude` once |
   | Codex | `npm install -g @openai/codex` | run `codex` once |
   | Antigravity | see [Engines](engines-and-providers.md#antigravity) | run `agy` once |

   The Setup tab has an *Install now* button for these. To install every supported CLI in one go, run `setup.bat` on Windows or `./setup.sh` on macOS and Linux.
3. **API keys.** No CLI? autobots also has its own coding agent that runs on any OpenAI-compatible provider, and several have free tiers (Groq, Cerebras, Gemini, Mistral, OpenRouter and others). Paste a key and it is tested right away and saved to `data/keys.json`. Keys never go back to the browser and never reach a log.

**Subscriptions** is optional: sign in to Claude or ChatGPT there so autobots can show how much of your plan is used. `npm run onboard` runs the setup in the terminal again whenever you like.

Then check everything:

```sh
npm run doctor
```

Each line says `OK`, `MISSING` or `ERROR`, and every line that is not OK says how to fix it. Only Node, Git and your project folders are required.

```text
OK      [required] node 22.18.0
OK      [required] git on PATH
OK      [optional] gh on PATH (CI tasks and pull requests)
OK      [optional] engine claude
MISSING [optional] engine codex: `codex` is not installed or not on PATH | Fix: Install codex and put it on PATH.
OK      [optional] provider groq: ok
OK      [required] roots: /home/you/code
OK      [required] 12 repos found
```

## 5. Your first task

Pick a small, real thing in one of your projects. Good first tasks are specific and easy to check:

- "The `--help` output of the CLI does not mention the `--verbose` flag. Add it."
- "`formatDate` in `src/util.ts` crashes on an empty string. Make it return an empty string instead, and add a test."
- "The README's install section still says Node 18. It needs Node 22."

Type it in the box at the top of the dashboard, pick the project, and send it. Or from a second terminal:

```sh
node src/cli.ts add my-app "formatDate in src/util.ts crashes on an empty string. Make it return '' instead, and add a test."
```

Now watch the **Tasks** tab. The task goes from *queued* to *running* (you can open it and follow the engine's log live), then the project's checks run. When it is done it is *delivered*:

- If the project has checks (tests, a typecheck, a lint) and they pass, the change is **merged** to the default branch and pushed.
- If the project has no checks, or they already fail without the change, it is kept on a branch named `autobots/<task id>` (or opened as a pull request), for you to look at.
- If the checks fail because of the change, autobots tries again with the failure in hand. When its attempts run out (two by default, plus one last recovery attempt for failing checks), the task is *blocked* and says why.

Your own checkout is never touched: the work happens in a separate worktree under `data/wt/`.

Want every change as a pull request instead of a merge, at least to begin with? Add this to `data/config.json` (create the file if it is not there):

```json
{ "deliver": "pr" }
```

## 6. Where to go next

- **[Use cases and recipes](use-cases.md)**: what people actually use autobots for, step by step.
- **[How it works](how-it-works.md)**: the task flow and the safety rules.
- **[Configuration](configuration.md)**: every setting.
- **[Running 24/7](multiple-computers.md#running-247)**: start autobots with your computer.
