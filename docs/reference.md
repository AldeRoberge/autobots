# autobots reference

The complete reference: every feature, setting, command and API. New here? Start with the [README](../README.md).

A 24/7 runner that turns tasks into verified, delivered code changes across all of your git repos.

You describe what you want (in the dashboard, from the CLI, or as `- [ ]` items in a repo's task file). autobots finds the repos under your roots, gives each task its own git worktree, runs a coding engine in it, checks the result, and delivers it: merged to the default branch when the repo's checks pass, otherwise as a pull request or a local branch. Your checkouts are never touched.

## Quick start

Requirements: Node 22.18 or newer, git on PATH. Optional: `gh` (CI watching, pull requests), and one coding engine (`claude`, `codex`) or at least one provider key.

```sh
npm install
npm run doctor
npm run up
```

Then open http://127.0.0.1:4790.

Or use the launcher for your system, which checks the machine, stops any older copy, starts autobots and opens the dashboard: `run.bat` on Windows (double-click it), `./run.sh` on Linux and macOS (or double-click `run.command` in the Finder). They take `keep` (reuse a running copy), `check` (report only) and `doctor`.

### First-run setup

The first time you open the dashboard it lands on the **Setup** tab (it stays in the sidebar, and a banner points at it until you finish or skip). Three steps, none of them permanent:

1. **Project folders.** *Scan this computer* looks in the usual places (Documents, Desktop, GitHub, source, code, projects, …) up to three folders deep and suggests the folders that hold your git projects, biggest first. Tick the ones you want and press *Add*. You can also scan one folder you name, add a folder without scanning, or opt in to *Scan every drive* (slow, capped at five minutes). Your choice is saved to `roots` in `data/config.json` and takes effect at once, with no restart.
2. **Engines and accounts.** Which coding engines are ready, *Install now* for the ones autobots can install (Windows, Linux and macOS; no admin rights needed), and sign-in buttons for Claude and ChatGPT subscriptions.
3. **API keys.** Paste a key for any provider that lacks one (each row links to where to get it). The key is saved to `data/keys.json` and tested right away; it is never sent back to the browser or written to the log.

Prefer a terminal? `npm run onboard` walks the same steps with prompts (typing a key is hidden); `npm run onboard -- --check` only prints the checklist. If autobots is already running, restart it afterwards so it picks up what the terminal saved. Setup is finished once you press *Finish setup* (or *Skip for now*); you can come back any time.

`npm run doctor` checks Node, git, gh, each engine, each provider key, plugin load errors, the configured roots and how many repos it found.

### Install the agent CLIs

**Windows:** 
`setup.bat` (double-click it) runs `scripts/install-harnesses.ps1`, which finds or installs the coding-agent CLIs (Claude Code, Codex, Gemini CLI, Qwen Code, opencode, Aider), proves each one runs, then walks through the API keys for `.env` (paste a key, or just copy it in the browser and it is picked up from the clipboard) and signing in to each tool. It then runs `npm install` and the doctor. Safe to re-run. `setup.bat -Update` also upgrades installed tools, `setup.bat -Check` only reports, and `powershell -File scripts\install-harnesses.ps1 -Only claude,codex` limits it to some tools.

**Linux and macOS:** `./setup.sh` runs `scripts/install-harnesses.sh`, which finds or installs Claude Code (its official installer), Codex, Gemini CLI, Qwen Code and opencode (npm) and Aider (uv), proves each one runs, then runs `npm install`, the doctor and `npm run onboard` for folders and keys. It never uses sudo: when the global npm folder belongs to root (a distro-packaged Node), npm tools go to `~/.local/bin`, which autobots adds to its own PATH at start. `./setup.sh --update` also upgrades installed tools, `./setup.sh --check` only reports, and `scripts/install-harnesses.sh --only claude,codex` limits it to some tools. Antigravity CLI is not installed by this script; install it yourself if you want it.

## npm scripts

| script | runs | what it does |
| --- | --- | --- |
| `npm run up` | `node src/cli.ts up` | start the runner and dashboard |
| `npm run dev` | `node --watch src/cli.ts up` | same, restarting on source changes |
| `npm run onboard` | `node src/cli.ts onboard` | first-run setup in the terminal: find your git projects, set `roots`, add API keys (`-- --check` only prints the checklist) |
| `npm run doctor` | `node src/cli.ts doctor` | check the environment (uses throwaway state, queues nothing) |
| `npm test` | `node --test "test/*.test.ts"` | run the test suite |
| `npm run typecheck` | `tsc -p .` | type-check the project |

`package.json` also declares `autobots` as a bin pointing at `src/cli.ts`. There is no `npm run` script for `add`, `goal`, `tasks` or `scripts/import-keys.mjs`; run those with `node` as shown below.

## How a task flows

1. **Intake.** A task comes from the dashboard or CLI (`manual`), a goal fan-out (`goal`), an unchecked `- [ ]` item in `TASKS.md`, `docs/TASKS.md` or `TODO.md` on the default branch (`file`), a failing GitHub Actions workflow (`ci`), a failed deploy (`deploy`), or a scout (`scout`).
2. **Worktree.** The attempt creates a fresh worktree on branch `autobots/<taskId>` from the latest `origin/<default branch>` under `data/wt/`.
3. **Engine.** The first available engine for that repo runs in the worktree with the task prompt. The engine's log goes to `data/runs/`.
4. **Scan.** Added lines are checked for secret-looking strings (AWS, GitHub, OpenAI-style and private-key patterns) and for merge-conflict markers. A hit stops the attempt.
5. **Repo checks.** The repo's `verify` commands, or detected ones (`typecheck`, `lint`, `test` scripts from `package.json`; `pytest`; `go test`; `cargo test`). Dependencies are reinstalled only when what gets installed changed: a version bump in `package.json` or `package-lock.json` keeps the linked dependencies. A failing check then runs on the base commit without the change (once per base commit), and the failing tests are compared one by one (vitest, jest, node --test/TAP, pytest, go, cargo, tsc). If the change adds no new failures, they are pre-existing: the change is delivered as a pull request or branch, never merged, and autobots queues one priority-1 `checks` task to make the default branch pass again (that task must make them pass; it is not excused by them, and it follows the project's CI fixes switch). Otherwise the check runs once more, and a pass then counts as flaky and is noted on the task.
6. **Screenshot (optional).** If the repo has a `preview`, the finished change is served and screenshotted. A failed screenshot never fails the task.
7. **Deliver.** See the safety rules below.
8. **Cleanup.** The worktree is removed. The `autobots/<taskId>` branch is deleted unless it was kept for delivery.

The engine's work is staged by explicit path (`git ls-files --modified --deleted --others --exclude-standard`), so ignored paths such as `node_modules` never reach `git add`, and task files are left out.

A failed attempt is retried with the failure details in the prompt, up to `maxAttempts`. When the repo's checks are still failing after that, the task gets exactly one recovery attempt before it is blocked: the prompt names the failing check, includes its output, says whether the failure was caused by the change, and asks for the smallest change that makes it pass without deleting, skipping or loosening tests. A manual retry starts a new round with its own recovery attempt. Outcomes: `delivered`, `no-change`, `verify-failed`, `engine-error`, `conflict`, `interrupted`, `cancelled`. Task statuses: `inbox`, `queued`, `running`, `delivered`, `blocked`, `cancelled`.

## Fixes made outside autobots

When a task is blocked, **Copy prompt** in its drawer gives you a prompt to paste into any AI (Claude Code, Codex, a chat window on another computer). That prompt asks the AI to end its commit message, and its pull request description, with:

```
Autobots-Task: <task id>
```

Every 5 minutes autobots looks for that line in the repos that have open tasks (blocked, queued, inbox, or cancelled in the last 30 days), wherever it landed:

- **On the default branch** (pushed straight to main, or a pull request merged on GitHub): the fix is in.
- **In a pull request on GitHub**, open or merged, by its description or title (needs `gh`).
- **On any other branch**, local or pushed, not merged yet. Its own `autobots/<id>` branches and unpushed commits on your default branch are skipped.

For each fix it finds, it runs the repo's checks on that commit in a throwaway worktree, comparing failures with the commit the fix sits on, exactly like its own attempts. The result is recorded on the task as an attempt by "Fixed outside autobots":

- Checks pass on a merged fix: the task is delivered and marked merged by you (and deployed, if the repo deploys).
- Checks pass on a pull request or branch: the task is delivered there, and **Merge to main** merges it as usual. Once it is merged anywhere else, the next scan marks it merged without checking again.
- Checks fail: the task stays where it was with the failure in its note and timeline, so the next **Copy prompt** includes it. This attempt does not use up autobots' own attempts. A newer commit with the marker is checked again.

The AI can also report straight away instead of waiting for the next scan, if it can reach the runner (the copied prompt includes this line when it was copied from the runner's own dashboard):

```sh
curl -X POST -H "x-autobots: 1" "http://127.0.0.1:4790/api/tasks/<task id>/done?commit=<sha>"
```

`POST /api/tasks/:id/done` (body or query: `commit`, `note`) looks for the fix now. `commit` is used when no commit carries the marker. It answers 202 at once; the result shows on the task. Set `"outsideFixes": false` in `data/config.json` to turn the scan off.

## Safety rules

- **Your checkout is never touched.** Work happens in a separate worktree. autobots fetches from `origin`, adds and removes its own `autobots/<id>` branches, and never changes your working tree.
- **Merge only when checks passed.** Straight to the default branch only when the repo has checks and they passed, and never with a forced push. Everything else (no checks, failing checks the base already has, a conflict, no default branch) is kept on a local branch.
- **Repos without an origin** deliver to a local branch.
- **Re-verifies after rebasing.** Before pushing, the branch is rebased onto the newest default branch. If the base moved, the checks run again. A rebase conflict ends that attempt as `conflict`, which counts toward `maxAttempts`, and the task is retried from the latest base. Protected-branch rejections fall back to a pull request.
- **Delivery is serialised per repo**, so two attempts cannot race each other's push.
- **Engine holds.** Three engine errors in a row pause that engine for 15 minutes. A usage or rate limit from a CLI engine pauses it for 30 minutes without counting the attempt. When every provider fails, the built-in `api` engine pauses for up to 15 minutes.
- **Attempt limits.** A task is blocked after `maxAttempts` failed attempts, plus the one recovery attempt when checks were what failed. Blocked tasks retry automatically after `retryBlockedMin`, doubling each time, up to 3 times. `POST /api/tasks/:id/retry` tries again sooner.
- **Scouts are capped.** At most `scout.maxPerDay` scout tasks per rolling 24 hours, at most one scout pass per repo every `scout.repoHours`, and at least `scout.gapMin` minutes between passes. A repo with an open scout task is skipped.
- **Local by default.** The server binds to `127.0.0.1` and rejects requests whose Host header is not loopback. Binding to anything else requires a token.

## Goals and the chat box

A goal is one request for all repos. `POST /api/goals` (or `node src/cli.ts goal "..."`) creates a goal and asks a model, once per repo and `planners` (default 8) at a time, whether that repo needs a change. Each repo either gets a task (source `goal`, priority 2) or is marked skipped (or error) with a reason. The goal's status rolls up from its child tasks: planning, active, attention (something blocked), done, or failed.

The dashboard's IDE tab is the chat box: pick a project, start a chat, and browse its code beside it. The same API is open to scripts (see [Chat API](chat-api.md)).

## Keeping every clone up to date

The **Status** table on the **Projects** tab shows, for each project, its branch (with a "not main" flag when it is somewhere else), what is waiting to push or pull, uncommitted changes, the **version** it is running (the `package.json` version and the short commit id; hover for `git describe`), pull requests and CI. A rebase or merge left half done shows as "stuck".

When more than one computer is set up (see [Multiple computers](#multiple-computers)), a row of buttons above the table switches it to another computer: the status, details and every button then run on that computer, through its own autobots, using the shared token. A computer that is offline is greyed out.

Tick projects (or use **Update all** for every project shown) and use:

| button | `op` | what it does |
| --- | --- | --- |
| Fetch | `fetch` | ask the remotes for news |
| Pull | `pull` | fast-forward only |
| Commit | `commit` | stage everything and commit with the message you type |
| Push | `push` | push unpushed commits, never forced |
| Sync | `sync` | fetch, bring the current branch level with its remote (fast-forward, or rebase when both moved), then push |
| Update to main / Update all | `update` | fetch, get onto the default branch and level with `origin`; with **merge branches** ticked (the default), a project on another branch lands its work first (below) |

**Progress.** While a bulk action runs, a panel above the table shows each project's current step ("Fetching from origin", "Committing the work on feature", "Merging feature into main", "Pushing main"…), the steps already done, what happened to each project, a progress bar, elapsed time and an estimate of the time left. It stays after the action finishes, with a Close button, so you can read what happened to every project. The browser sends a `jobId` with `POST /api/repos/git` and polls `GET /api/repos/git/progress?id=<jobId>` (add `&computer=<name>` for another computer).

**Merge branches.** A project that is on another branch is not just switched: its uncommitted work is committed on that branch (refused if a file looks like a secret: `.env`, keys, tokens), the branch is pushed (never forced), merged into the default branch with a merge commit, the default branch is pushed, and the project stays on it. This pushes to the default branch without running the project's checks, because you asked for it with the tick box; untick it to only switch. If the default branch refuses the push (protected), the local merge is undone, the branch stays on the remote, and a pull request is opened on GitHub projects with `gh`. If the branch conflicts with the default branch, the merge is aborted, the project ends on the unchanged default branch, and with **fix conflicts** a task is queued to do the merge. A project with nothing to land is simply switched. `POST /api/repos/git` takes `merge: true`.

**Update** never throws work away. Uncommitted changes (new files included) are saved in a git stash named `autobots update <time>`; on the default branch they are put back afterwards, and when the project was on another branch they stay in the stash (`git stash pop`). Commits on the branch you leave stay on it. Local commits on the default branch are rebased on top of the remote's. If they conflict, the rebase is aborted and nothing changes, unless **fix conflicts** is ticked (the default): then the commits are saved on a branch `autobots/saved-<branch>-<time>`, the branch is made to match the remote, and a task (key `reapply:<project>:<branch>`) is queued to make the same changes on top of the current code, so it is checked and delivered like any other task. A clone with an unresolved merge or a half-done rebase is skipped with a reason. `POST /api/repos/git` takes `{ op, repos, message?, dirty?: "stash" | "skip", fix?: boolean, computer? }`; `GET /api/repos/status?computer=<name>` reads another computer.

## Projects table

The **Projects** tab is a table with one row per project: its status, last deployment, CI with the latest error, open pull requests, version and last push, next to its switches and its place in the priority order. On narrow screens and phones each row becomes a card with a label on every value.

The runner reads these with `gh api` every 30 minutes (`src/projects.ts`), a few projects at a time. "Check now" reads them again (`POST /api/repos/facts`, at most every 20 seconds).

| Column | Where it comes from |
| --- | --- |
| Status | Rolled up from the other columns: **failing** when CI is failing or the last deploy failed, **offline** when the deploy `healthUrl` does not answer 2xx, **deploying** while a deploy runs, **healthy** when something passed and nothing failed. Hover for every reason. |
| Last deployment | The newest of: a run of a deploy-like workflow on the default branch (name or file has deploy, release, publish, production or pages, or is `repos.<name>.deploy.workflow`), else the newest GitHub deployment and its status, and the deploys autobots ran itself. Links to the run. |
| CI | The latest finished run of each workflow on the default branch, deploys aside. Failing when any of them failed. The error line is the failed job's first useful annotation, else the most telling line of `gh run view --log-failed` (TypeScript errors, assertion failures, `not ok`); it is read once per run. Links to the failing run. |
| PRs | Open pull requests (`repos/{r}/pulls?state=open`), with drafts counted. Links to the list on GitHub. |
| Version (by the name) | The latest release, else the latest tag, else `version` in `package.json` on the default branch. Read every 30 minutes. |
| pushed … ago | `pushed_at` of the GitHub repo. |

A value that could not be read says **unknown** and why (gh not installed or signed in, a rate limit), and the last values read are kept meanwhile. A value that was read and is empty says so instead: **no CI**, **none**, **0**. Projects that are not on GitHub show **local**.

## Ask AI

Press **✦ Ask AI** in the header (or the `A` key) to ask plain-English questions about your code, projects, tasks and computers. The panel docks on the right and the page makes room for it, so nothing is covered. Chats are kept in this browser (History); the hosted copy does not offer it.

- **What it knows.** Each question is sent with what autobots knows that relates to it: code index hits for the question, the most relevant tasks (plus running and blocked ones), every computer and its agents, projects and their switches, providers, engines, recent goals, ideas and activity, and the view you are on.
- **Tools.** The model can search and read code (`search_code`, `find_files`, `read_repo_file`), list tasks and read one with its log (`list_tasks`, `get_task`), calculate exactly (`calculate`, no `eval`), search the web (`web_search`: Brave when `BRAVE_API_KEY` is set, DuckDuckGo otherwise) and read public pages (`read_web_page`, never this computer or its local network), and point at things on your screen (`highlight_ui`: opens a view, project or task and outlines the text it names).
- **Several models at once.** The question goes to the first three usable providers in priority order. **Smart** (default) shows the first answer as soon as it lands, waits up to 15 s for the others, then has the fastest model merge them; every model's own answer stays one click away. **Fast** stops at the first answer.
- `POST /api/ask` with `{ "messages": [...], "mode": "smart" | "fast", "fanout": 1-5, "page": { "view": "..." } }` answers with server-sent events (`plan`, `step`, `answer`, `fail`, `merging`, `merged`, `error`, `done`).

The task panel has its own **Ask AI about this task** section, in the panel's flow above the request. It explains a blocked task as soon as you open it, asks three providers at once and uses the first answer, shows how long it has been thinking with a Stop button, and gives up with a clear message after 75 s.

## Agents and orchestrators

Each computer running autobots is an **orchestrator**: its runner hands tasks to **agents** (a coding engine working on one task, in that task's own worktree and `autobots/<taskId>` branch) and, while a scouting pass runs, to scout agents. Every orchestrator reports up to you in its `/api/summary`: each agent's project, engine, branch, the default branch it lands on, the stage it is in and how long it has run, plus what is blocked on you and what finished in the last 24 hours. Computers you add on the **Computers** tab share that summary, so one dashboard (and the optional [hosted copy](hosting.md), which only the publishing computer pushes) shows the whole team.

- **Overview** starts with one report card per computer.
- **Agents** shows you, then each orchestrator, then the agents working under it, grouped by computer or by project. Tap an agent on the computer you are looking at to open its task.
- **Project pages** (`#project/<name>`, opened by tapping any project name) show who is working there, what needs you, what is next and what landed.
- On a phone the sections move to a bottom tab bar (Home, Agents, Projects, Tasks, More).

## Project priority

The **Projects** tab lists every project autobots found. Drag a project by its handle, use the arrow buttons, or focus a handle and press ↑, ↓, Home or End to put the projects in the order you care about. The order is saved in `data/state.json` (`repoOrder`), so it is the same in every browser and survives restarts.

- Among queued tasks of the same priority, tasks for higher projects start first. Task priority still comes first.
- When several projects are due for scouting, the highest one is scouted first.
- Pickers and lists of projects follow your order.
- Until you set an order, projects are listed A to Z and nothing changes. A project found later is marked "new" and sits below the ones you placed. A project that is missing from disk for a while keeps its place. "Reset to A to Z" (or `POST /api/repos/order` with `{ "order": null }`) forgets the order.

## Per-project switches

On the **Projects** tab, the table has one column per switch; six switches per project choose what autobots does there on its own. All are on by default, except **Merge**, which starts from the config file's `deliver` (on for `merge`, the default; off for `pr` or `branch`). They are saved in `data/state.json` under `projects`, which only records switches you set away from their default (for example `{ "Chess": { "ideas": false, "merge": true } }`), so they survive reloads and restarts. `POST /api/repos/switch` with `{ "repo": "Chess", "key": "ideas", "on": false }` does the same.

| Switch | Key | When off |
| --- | --- | --- |
| Ideas | `ideas` | Scouts skip the project: no ideas, no scout tasks. A pass already running for it queues nothing. `repos.<name>.scout: false` in the config still works and shows the switch locked. |
| Goals | `goals` | New goals list the project as skipped ("goals are turned off for this project") and never plan it. |
| Task files | `files` | Its `TASKS.md`, `docs/TASKS.md` and `TODO.md` are not read. Items are picked up once it is back on. |
| CI fixes | `ci` | A failing workflow on its default branch does not become a fix task. Locked when the project has no GitHub origin or CI is off in the config. |
| Run tasks | `run` | The project is paused: its queued tasks wait ("waiting: this project is paused"), running ones finish, and you can still add tasks. |
| Merge | `merge` | Finished tasks are not merged to the default branch: they are delivered the way the config's `deliver` says, or kept on a local `autobots/<id>` branch when that is `merge`. On, merging is the last step of a task and happens only once its checks pass (see [Merge, deploy and fix](#merge-deploy-and-fix)). |

## Scouts and debate

When scouting is on (default), idle repos are read by three personas who think like the people using the project:

- **Product thinker**: new or better functionality.
- **UX designer**: confusing screens or output, missing feedback, unclear errors, extra steps.
- **Power user**: quality of life: shortcuts, sensible defaults, less waiting, fewer clicks.

Each persona proposes up to two changes. Ideas must be something a user would notice and something an AI agent can finish alone. These are refused before any debate:

- renaming, moving or deleting existing files or folders, and restructuring (they break references);
- housekeeping a user never sees (`.gitignore`, linting, formatting, docs, tests on their own, refactors, dependency bumps, CI);
- anything that needs a person (native-speaker reviews, user testing, manual or visual checks).

Then every persona scores each remaining proposal it did not write on value, risk and effort (1 to 10). Score = average value - 1.2 x average risk - 0.3 x average effort. A proposal is accepted when it has at least two opinions, score is 2.5 or higher, average value is 6 or higher, average risk is 3 or lower, no reviewer scored risk above 5, and average effort is 7 or lower. The best accepted proposal becomes one scout task (priority 3). Scouting can be turned off with `POST /api/scout`.

### Vetoing ideas

Every idea on the **Ideas** tab has a **Veto** button. A vetoed idea never becomes a task: if a task was already made from it and has not finished, that task is cancelled (stopped if it is running), and it cannot be retried while the veto stands. A task that was already delivered stays, because its change is already made. Scouts are given the list of your vetoes on every pass, and any proposal whose title repeats a vetoed one (the same or nearly the same words) is refused before the debate, with "Your veto" as the reason.

The notice after a veto has **Undo**. Vetoed ideas are listed, however old, in the collapsed **Vetoed** section under the list, each with **Restore**. Restoring puts a task the veto cancelled back where it was (a task that was running is queued again). Vetoes are saved on each idea in `data/state.json` (`ideas[].vetoed`, with the time and the status of the task it cancelled), so they survive restarts.

## Providers

Providers are OpenAI-compatible chat endpoints. The registry tries usable providers in priority order (lower runs first), and fails over on any error. A provider that fails is held for a time chosen by its error kind. `lmlink` at priority 8 is a linked computer's model through Bionic and LM Link, `bionic` at priority 10 is the local model; hosted free tiers follow.

Built-in providers: `lmlink` (see below), `bionic` (keyless, `http://localhost:1235/v1` by default; override with the `BIONIC_BASE_URL` env var or `vars.BIONIC_BASE_URL` for `bionic` in `data/keys.json`; it uses whichever model the local server has loaded, or the one you name with `BIONIC_MODEL`), `groq`, `cerebras`, `nvidia`, `gemini`, `mistral`, `zai`, `openrouter`, `cloudflare`, `deepseek`, `sambanova`, `vercel`, `ollama` (keyless, `http://localhost:11434/v1`; `OLLAMA_BASE_URL`, `OLLAMA_MODEL`), `ollamacloud`, `modelscope`, `siliconflow`, `requesty`, `meganova`, `pollinations`, `llm7`.

### LM Link

`lmlink` runs a model on another of your computers (for example a GPU box) through Bionic. LM Link joins your computers, and Bionic's local model API (Settings > Local Model API > Local API Server) answers for all of them, so `lmlink` talks to the same Bionic server as `bionic` (`http://localhost:1235/v1`). The difference is the model: `bionic` uses whatever this computer has loaded, while `lmlink` always asks for that computer's model, and Bionic routes the request over LM Link. There is a matching `lmlink` engine, which runs autobots' agent loop on that model only. It comes before `bionic` in the default engine order.

Nothing needs to be set if the defaults match. To change them, use `.env`, the environment, or `data/keys.json`:

| variable | default | what it is |
| --- | --- | --- |
| `LMLINK_MODEL` | `qwen/qwen3.8-27b` | the model on the linked computer, as Bionic lists it at `/v1/models` |
| `LMLINK_BASE_URL` | `BIONIC_BASE_URL`, else `http://localhost:1235/v1` | Bionic's OpenAI-compatible endpoint |

```json
{
  "lmlink": { "vars": { "LMLINK_MODEL": "qwen/qwen3.8-27b" } }
}
```

You can also pick the model from the dashboard. If your `data/config.json` already sets `engines.order`, add `"lmlink"` to it to use the engine.

### Giving a provider its key

Keys are read from, in order: environment variables (including `.env` in the project root, which never overrides a variable already set), then `data/keys.json`:

```json
{
  "groq": { "vars": { "GROQ_API_KEY": "..." } }
}
```

The Setup tab (or `npm run onboard`) writes this file for you: paste the key, and it is saved and tested. A provider is usable when all of its `vars` are present (unless it is `keyless`). The first var in `vars` is sent as the bearer token. You can also put the variables in a `.env` file in the project root (`KEY=VALUE` lines; it never overrides a variable already set in the environment).

To set keys in one step, you can use the import script. It reads a JSON file keyed by provider id, where each entry has a `vars` object:

```json
{
  "groq": { "vars": { "GROQ_API_KEY": "..." }, "source": "...", "savedAtMs": 123 }
}
```

```sh
node scripts/import-keys.mjs <path-to-inference-keys.json>
```

It keeps only entries whose id is lowercase (`a-z0-9_-`) and whose variable names are uppercase (`A-Z0-9_`) with non-empty string values, then merges them into `data/keys.json` without removing existing entries for other providers. Key values are never printed; the script only shows provider ids and variable names.


### Writing a plugin

Put a `.js`, `.mjs` or `.ts` file in `data/plugins/`. Its default export is one plugin object or an array of them:

```js
// data/plugins/myprovider.mjs
export default {
  id: 'myprovider',                  // lowercase: a-z 0-9 _ -
  name: 'My Provider',
  vars: ['MYPROVIDER_API_KEY'],      // credential vars; the first one is the bearer token
  baseUrl: 'https://api.example.com/v1', // {VAR} placeholders are filled from vars
  model: 'some-model',
  priority: 30,                      // optional, default 50
  limits: 'free tier, 60 requests/min', // optional, shown in the UI
  signup: 'https://example.com/keys',   // optional
  keyless: false,                    // optional
  extraBody: {},                     // optional, merged into every request body
  headers: {},                       // optional, extra request headers
};
```

Required fields: `id`, `name`, `baseUrl`, `model`, `vars`. A plugin with the same `id` as a built-in replaces it. A file that fails to load is listed under plugin errors in `doctor` output and in `/api/state`; nothing else stops.

Plugins are declarative: they do not implement the request themselves. The shared client makes the call and turns every failure into a typed `ProviderError`:

| kind | meaning | held for |
| --- | --- | --- |
| `auth` | 401/403: key invalid or revoked | 6 hours |
| `quota` | 402, or 429 mentioning quota/credits/billing | 1 hour |
| `rate_limit` | 429 | 10 minutes |
| `timeout` | 408, or no answer within 120 s | 2 minutes |
| `network` | connection failed | 2 minutes |
| `server` | 5xx, or a malformed reply | 2 minutes |
| `bad_request` | other 4xx: wrong model id or request | 30 minutes |
| `aborted` | stopped by the runner | not held |
| `unknown` | anything else | 2 minutes |

A `Retry-After` header overrides the hold, up to 6 hours.

## Local code search and MCP tools

autobots keeps a local search index of the code in every repo under your roots (`<home>/index.db`, SQLite full-text search; no network, no embeddings). It is built when the runner starts and refreshed every 10 minutes; only changed files are re-read, and uncommitted edits are included. `.env`, key files, lockfiles, binaries and `node_modules` are never indexed and cannot be read through the tools.

Every engine gets the same tools:

| tool | what it does |
| --- | --- |
| `search_code` | ranked snippets for a query (identifiers, error text, file names, plain words), across all repos or one |
| `list_repos` | the indexed repos and their file counts |
| `find_files` | files whose path contains some text |
| `read_repo_file` | a file or line range from any indexed repo, as it is in your checkout |
| `reindex_code` | refresh the index now |

The `claude` and `codex` engines reach them through an MCP server that autobots starts for them (`node src/cli.ts mcp`, stdio). The `api` engine has them built in. Add your own MCP servers with `mcpServers` in the config; they are handed to `claude` and `codex` as well. Turn all of this off with `"codeIndex": false`.

```json
"mcpServers": { "docs": { "command": "npx", "args": ["-y", "some-mcp-server"], "env": { "KEY": "value" } } }
```

Search from a terminal with `node src/cli.ts search "retry backoff" [--repo <name>]`. The first index of many large repos can take a few minutes; narrow `roots` if that is too slow.

## Engines

An engine runs a task in a worktree. Order is `engines.order` (default `claude`, `codex`, `antigravity`, `lmlink`, `bionic`, `api`), overridable per repo with `repos.<name>.engines`. The first engine that is installed, not paused and has a key or tool runs the task.

- **`claude`**: runs `claude -p --permission-mode acceptEdits` with the prompt on stdin. A generated settings file (`<home>/claude-settings.json`) also lets it run the repo's own checks (`npm run`/`test`, `pytest`, `go test`, `cargo test`, `dotnet test`, read-only `git status/diff/log/show`). It can never `git add`, commit or push: autobots does that. If an engine's report says it created a file that is not in the change, the attempt fails as `verify-failed` ("the engine said it created X, but that file is not in the change") and is retried.
- **`codex`**: runs `codex exec --sandbox workspace-write -` with the prompt on stdin.
- **`antigravity`**: runs Google's Antigravity CLI, `agy --sandbox --dangerously-skip-permissions --print-timeout <timeout> -p <prompt>`. It is in the default order, after `codex`, and is skipped until `agy` is installed (`scripts/install-harnesses.ps1 -Only antigravity` installs it from Google) and signed in (run `agy` once; it opens a browser). Remove it from `engines.order`, or leave it out of `repos.<name>.engines`, to keep it from running tasks. Unlike `claude`, it has no command allowlist: every permission prompt is approved, inside `agy`'s terminal sandbox. autobots does not hand it MCP servers. Prompts over 30,000 characters have their middle cut, because it takes the prompt as an argument. If it is ready but no engine order names it, the Providers tab shows it as "Ready, but not used".
- **`api`**: the built-in agent over the provider registry. It has tools `list_dir`, `read_file`, `write_file`, `replace_in_file`, `run` (an allowlist of project commands, no pipes or chaining) and `finish`. Paths cannot leave the worktree, `.git` is off limits, and it stops after 60 steps.
- **custom**: any command. Add it under `engines.custom`; it is appended to the order automatically.

```json
"engines": {
  "order": ["claude", "api"],
  "custom": { "aider": { "command": "aider", "args": ["--yes"] } }
}
```

## AI accounts and spend caps

The **Providers** tab shows the subscription accounts behind the engines, each window as a bar of what is used ("5-hour", "7-day", "Weekly", "Billing cycle"), polled every 5 minutes:

| account | where autobots reads it | label |
| --- | --- | --- |
| Claude | the token the `claude` CLI saved (`~/.claude/.credentials.json`), and any account added with **Add account** (or `node src/cli.ts signin claude`) | `cli` / `api` |
| Codex (ChatGPT) | the token the `codex` CLI saved (`~/.codex/auth.json`), and any account added with **Add account** (or `node src/cli.ts signin codex`) | `cli` / `api` |
| Cursor | the Cookie header of a signed-in cursor.com request: paste it in **Add account** (any number of accounts, saved in `data/tokens.json`), or put one in `CURSOR_COOKIE` (`.env`) | `api` / `scraped` |
| Antigravity | the running Antigravity app on this computer: while it is open, autobots finds its language server (its port and CSRF token from the process list), asks it over 127.0.0.1 for the signed-in account's quota (`RetrieveUserQuotaSummary`, else the per-model numbers in `GetUserStatus`), and keeps the last numbers, marked, once the app is closed. Unofficial: Antigravity has no public usage API. Set `AUTOBOTS_ANTIGRAVITY=off` to stop it. | `local` |
| anything else | entered by hand in `data/manual.json` | `manual` |

The CLI tokens are only read, and only while they are valid: autobots never refreshes them, because a refresh would rotate the CLI's own token. **Add account** on the Providers tab signs in to another Claude or ChatGPT account in your browser (open the link it shows in a private window to pick a different login) or takes a Cursor cookie; the `x` on a card removes it again. Accounts added this way are saved in `data/tokens.json` and refreshed by autobots. The hosted copy shows the provider name instead of an account's email.

```json
[{ "id": "antigravity", "label": "Antigravity", "plan": "Pro", "updatedAt": "2026-11-21T10:00:00Z", "spendUsd": 20,
   "windows": [{ "label": "Weekly", "usedPercent": 40, "resetsAt": "2026-11-25T00:00:00Z" }] }]
```

**Pausing at 100%.** The `claude` engine follows Claude accounts, `codex` follows Codex and OpenAI ones, `antigravity` follows Antigravity ones (manual entries, including any whose provider is not recognised). When every account of an engine with numbers is at 100% of a window, the engine is paused until the earliest of those windows resets, and tasks go to the next engine. At 90% or more it is "close to its limit": it still runs, but only when no other engine is free. Accounts with errors or stale manual numbers are not counted; with none left, the engine runs and its own error says if it is out.

**Monthly spend caps.** "Set a cap" on the Providers tab (or `POST /api/limits`) writes `data/limits.json`:

```json
{ "monthlyUsd": { "total": 100, "claude": 50, "codex": 30 }, "warnPercent": 80 }
```

Spend this month comes from `spendUsd` on accounts that report one (today: `data/manual.json`, counted only when its `updatedAt` is in the current UTC month). A reached cap pauses the engines it covers (`claude`, `codex`, `antigravity`, and any custom engine named in a cap; `total` covers all of them) until the first of next month. A cap with no figure shows "spend unknown" and never blocks work. Free engines (`api`, `bionic`, `lmlink`) are never capped.

## Orchestrator

Every 30 minutes while the runner is not paused (and on `POST /api/orchestrate`) a rules-based pass keeps the task list worth running. Every decision names its rule in the task's note and the activity log.

- **Triage.** Waiting tasks that never started are checked: **vague** ("Improve the code", one word), **bloated** (over 6,000 characters, more than 12 list items, or "rewrite everything"), **stale** (waited over 30 days), **duplicate** (same words as another waiting task in the project; the higher priority, then the older, stays) and **flood** (more than 15 auto-found tasks waiting in one project; the lowest ranked go). Tasks autobots found by itself (task files, scouts, TODO suggestions) are cancelled. Tasks you added, goals, CI and deploy fixes are only given a note. Retry undoes a cancel, and a task you retried is never judged again.
- **TODO/FIXME suggestions.** Notes (`TODO`, `FIXME`, `HACK`, `XXX` in a real comment, not in a string) are read from the files on the default branch, skipping tests, vendored and generated files. A file with three or more notes, or any FIXME, becomes one suggestion in the **inbox** (source `todo`), at most three waiting per project, and never the same file twice. Projects with **Task files** off are skipped.

`"orchestrator": false` in `data/config.json` turns it off.

## Branches

The **Branches** tab draws one project's branches as a graph, the way GitKraken does: the default branch is the straight line on the left, each branch its own lane, merges as rings. It reads git only (`log`, `for-each-ref`, `cherry`) and refreshes every 2 seconds while open, so autobots' merges show live. Next to it, every branch with its state, and the project's activity:

- **Merging now**: a task is rebasing, pushing or merging that branch (it pulses in the graph).
- **Waiting to merge**: it has commits the default branch lacks.
- **Conflict**: its task's last attempt ended in a rebase conflict.
- **Merged**: nothing left to merge. A branch whose commits reached the default branch as rebased or cherry-picked copies counts too.

`GET /api/branches?repo=<name>&limit=200&since=<sig>` returns the same; with an unchanged `since` it answers `{ same: true }`.

## Statistics

The **Statistics** tab charts what this computer measured over the last 30 days (SVG, no chart library):

- **Quality over 7-day windows**: the share of attempts that delivered a change, and of those delivered with the repo's checks passing. Each point covers that day and the 6 before it. Cancelled, interrupted and conflicted attempts are not counted.
- **Tokens per day**: tokens sent and received by the built-in agent's providers. The claude and codex CLIs report no tokens, so they are not in it. The call log keeps the latest 500 calls per provider, so older days may be incomplete.
- **Engines**: attempts, deliveries and average time per engine, ranked by the low end of a 95% Wilson interval, so 2 of 2 does not beat 90 of 100.

## Configuration: `data/config.json`

Optional. Every field has a default; bad values fall back to the default. `data/` is gitignored. Set `AUTOBOTS_HOME` to use another directory, or pass `--home`.

| field | default | meaning |
| --- | --- | --- |
| `roots` | the folder that contains autobots | folders scanned for git clones (two levels deep). The Setup tab can find and set these for you |
| `onboarding` | `{ "done": false, "at": "" }` | set by the Setup tab when you finish or skip it; while `done` is false and nothing is configured, the dashboard opens on Setup |
| `deliver` | `"merge"` | default delivery: `merge`, `pr` or `branch`; sets where each project's **Merge** switch starts, and what a project does with the switch off |
| `concurrency` | `8` | attempts running at once (max 64) |
| `perRepo` | `4` | attempts running at once in one repo (max 16); merges to the default branch are still one at a time per repo |
| `planners` | `8` | repos a goal is planned for at once (max 32) |
| `maxAttempts` | `2` | failed attempts before a task is blocked |
| `engineTimeoutMinutes` | `20` | limit for one engine run |
| `verifyTimeoutMinutes` | `10` | limit for installs and checks |
| `pollSeconds` | `5` | scheduler tick (`pollMs` in milliseconds also works) |
| `retryBlockedMin` | `60` | base delay before an automatic retry of a blocked task; `0` disables |
| `autoqueue` | `true` | queue tasks from task files; `false` leaves them in the inbox for approval |
| `ci` | `true` | queue fixes for failing GitHub Actions runs (needs `gh`) |
| `port` | `4790` | dashboard and API port |
| `name` | this computer's hostname | name shown in every dashboard |
| `host` | `"127.0.0.1"` | bind address; anything else requires a token |
| `token` | `""` (or env `AUTOBOTS_TOKEN`) | shared secret for non-loopback access and peers |
| `peers` | `[]` | other computers: `{ "name", "url", "token"?, "auto"? }` (found ones are added for you) |
| `discovery` | `true` | announce this computer on the local network and add the ones found there; needs a non-loopback `host` and a token |
| `ignoredPeers` | `[]` | names of computers you removed, so discovery does not add them again |
| `codeIndex` | `true` | index all repos and give every engine the code search tools |
| `mcpServers` | `{}` | extra MCP servers for `claude` and `codex`: `{ "name": { "command", "args", "env"? } }` |
| `disabledProviders` | `[]` | provider ids to leave alone |
| `publish` | `{ "url": "", "token": "", "minGapSeconds": 120 }` (or env `AUTOBOTS_PUBLISH_URL`, `AUTOBOTS_PUBLISH_TOKEN`) | push a read-only copy of the dashboard to the hosted Worker; see [Hosted copy](#hosted-copy) |
| `engines` | `{ "order": ["claude","codex","antigravity","lmlink","bionic","api"], "custom": {} }` | engine order and custom engines; `bionic` runs only on the local model, `api` fails over across all providers |
| `scout.repoHours` | `6` | minimum hours between scout passes on one repo |
| `scout.gapMin` | `10` | minimum minutes between any two scout passes |
| `scout.maxPerDay` | `30` | scout tasks per rolling 24 hours; a safety cap: `0` stops new scout tasks, values above `500` are clamped |
| `scout.autoQueue` | `true` | queue the picked scout task; `false` leaves it in the inbox |
| `repos` | `{}` | per-repo settings, keyed by repo name (see below) |

Per-repo settings in `repos.<name>` (the name is the folder name, or `parent/folder` when two clones share a name):

| field | meaning |
| --- | --- |
| `ignore` | `true` to skip this repo entirely |
| `verify` | commands to run instead of the detected checks, e.g. `["npm run build"]` |
| `deliver` | delivery mode for this repo |
| `engines` | engine order for this repo |
| `ci` | watch this repo's GitHub Actions |
| `scout` | `false` leaves this repo alone for scouts |
| `preview` | `{ "command", "url", "waitMs"? }` for screenshots (see below) |
| `deploy` | how the repo deploys after a merge (see below) |

Example:

```json
{
  "roots": ["C:\\Users\\you\\Documents\\GitHub"],
  "deliver": "merge",
  "repos": {
    "website": {
      "verify": ["npm run build"],
      "preview": { "command": "npm run dev", "url": "http://localhost:3000" }
    },
    "old-experiment": { "ignore": true }
  }
}
```

Runtime files, all in `data/` (gitignored): `config.json`, `keys.json`, `state.json`, `events.jsonl`, `runs/<taskId>-<n>.log`, `wt/` (worktrees), `evidence/` (screenshots), `plugins/`.

## Merge, deploy and fix

**Merge.** With a project's **Merge** switch on (the default when `deliver` is `"merge"`), merging is the last step of a task: once its checks pass, the change is rebased onto the newest default branch (and checked again if that moved) and pushed there, never forced. It stays on its local `autobots/<id>` branch instead, at the commit that passed, when the repo has no checks, when its checks already fail on the default branch, when it conflicts with newer work, when the checks fail on top of the newer default branch, when origin has no default branch, or when the push keeps failing. A protected default branch gets a pull request (GitHub repos with `gh`) or the branch. Failing checks are never delivered at all: the task is retried or blocked. A task delivered to a branch or pull request can be merged later with **Merge to main** in its drawer (`POST /api/tasks/:id/merge`): a pull request is squash-merged on GitHub; a branch is rebased onto the newest default branch, checked again and pushed. Merged tasks carry `merged: { commit, at, branch, by, how }`.

**Deploy.** Set `repos.<name>.deploy` and every merge of that repo is deployed and watched:

```json
"repos": {
  "website": {
    "deploy": {
      "workflow": "Deploy",
      "healthUrl": "https://example.com/health",
      "timeoutMinutes": 30,
      "maxFixes": 2
    }
  }
}
```

| field | meaning |
| --- | --- |
| `workflow` | GitHub Actions workflow (name or file) that deploys on push. autobots finds its run for the merged commit and follows it to the end. Needs `gh`. |
| `dispatch` | `true` starts the workflow with `gh workflow run` instead of waiting for the push to start it |
| `command` | shell command run in a clean checkout of the merged commit, e.g. `npm run deploy` |
| `healthUrl` | polled after the deploy (up to 5 minutes) until it answers 2xx |
| `timeoutMinutes` | limit for the whole deploy, default 30 |
| `maxFixes` | fix tasks in a row before autobots stops and asks you, default 2, max 5; `0` never fixes by itself |

One deploy runs at a time per repo. When several merges land while one is deploying, only the newest is deployed next; the others are marked `superseded`. Progress shows on the task (`deploy.state`: `pending`, `running`, `succeeded`, `failed`, `superseded`, with `phase` and the run `url`). **Deploy again** (`POST /api/tasks/:id/deploy`) re-runs it.

**Fix.** When a deploy fails, autobots queues a high-priority fix task (source `deploy`) with the failure and log. A fix always merges once its checks pass, even if the repo otherwise delivers to a branch, so it is deployed in turn. After `maxFixes` failed fixes in a row the chain stops and the activity log says it needs you. The CI watcher leaves the deploy workflow to this flow.

## Screenshots

Set `repos.<name>.preview` to show the result of a change. After checks pass, autobots runs `command` inside the finished worktree, waits up to `waitMs` (default 25 s) for `url` to answer, and takes a headless screenshot at 1280x900 with Chrome, Edge, Chromium or Brave (found on PATH or in the usual install folders; set `CHROME_PATH` to pick another Chromium-based browser). The image is saved to `data/evidence/` and recorded on the task.

## Multiple computers

Each computer runs its own autobots. To see them together:

1. On each computer, use the same token. Set it as an environment variable, `AUTOBOTS_TOKEN`, or as `token` in `data/config.json`.
2. On the computers you want to reach remotely, set `"host": "0.0.0.0"`. This requires the token, and the server refuses to start without one.
3. That is all: within about 10 seconds each computer shows up in the other's **Computers** tab by itself. Every autobots that listens beyond loopback sends a small UDP broadcast (port 4791, every 5 seconds) and adds any computer that answers a challenge proving it knows the same token (`GET /api/hello?nonce=…` returns an HMAC of the nonce; the token itself is never sent to a computer that has not proved it). A computer on the network with a different token is listed under "Add a computer" with an "Add it with its token" link; one that answers but cannot be reached over HTTP is reported as a likely firewall block (allow the dashboard port, and UDP 4791). If a found computer changes address (DHCP), the entry follows it. "Remove" on a card forgets a computer for good (`ignoredPeers`); it is not added again by itself. Set `"discovery": false` to turn the announcements off.
4. If discovery cannot work (another subnet, a VPN, a network that blocks broadcasts), type the other computer's address (for example `192.168.1.20`) under "Add a computer". The name is filled in from that computer, the port defaults to 4790, and the shared token is used unless you say it differs. The list is saved to `peers` in `data/config.json`, which you can still edit by hand: `{ "name", "url", "token"?, "auto"? }`.

Peers are polled every 5 seconds through `GET /api/summary`, using the peer's token as a bearer token (set `token` on the peer entry if it differs). Their summaries appear in the dashboard. Their tasks are not copied.

There is no sign-in flow. A browser gives the token once by posting it to `POST /api/login`, which sets an HttpOnly `ab_session` cookie that lasts a year. The cookie holds a signed session (HS256, keyed from the token), never the token itself, so changing the token signs every browser out. Browsers signed in by an older version still hold the raw token in an `ab_token` cookie: it keeps working, and the first request with it swaps it for an `ab_session` cookie.

## Hosted copy

An optional, read-only copy of the dashboard can be served from your own domain (a Cloudflare Worker behind Google sign-in). It is off unless you set it up: see [hosting.md](hosting.md).

## Running 24/7

**Linux and macOS:** `scripts/install-autostart.sh` starts autobots now and at every login, and restarts it if it crashes: a systemd user service on Linux (`systemctl --user status autobots`; run `loginctl enable-linger $USER` to keep it running while you are logged out) and a LaunchAgent on macOS. Output goes to `data/autostart.log`. `--remove` takes it out, `--dry-run` shows what it would write.

**Windows:** `scripts/install-autostart.ps1` registers a logon task with no console window (`-Remove` takes it out). To do it by hand with Task Scheduler, from PowerShell in the autobots folder:

```powershell
$action = New-ScheduledTaskAction -Execute 'node' -Argument 'src/cli.ts up' -WorkingDirectory 'C:\Users\you\Documents\GitHub\autobots'
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName 'autobots' -Action $action -Trigger $trigger -Settings $settings
```

Replace the path with your own. If `node` is not on the PATH for scheduled tasks, use its full path. Run the task as the user who owns the repos, because git credentials, `gh` and the engine CLIs are per user. Keep the machine awake (power settings) or the runner pauses with it.

## More tools

- **Usage history.** Every account poll is sampled into `data/history.json` (14 days). Trends and "full around" times are estimates (`autobots usage`).
- **Desktop notifications** when an account window crosses 90%, reaches 100% or resets: a toast on Windows, Notification Center on macOS, `notify-send` on Linux. `NOTIFY=off` turns them off.
- **LM Studio** is a provider (`lmstudio`, `http://localhost:1234/v1`; `LMSTUDIO_BASE_URL`, `LMSTUDIO_MODEL`).
- **Ollama** is a provider too (`ollama`, `http://localhost:11434/v1`; `OLLAMA_BASE_URL`, `OLLAMA_MODEL`).
- **Other agents** running on this computer: `autobots agents`.
- **Read-only commands** against the running server: `why <id>`, `runs [n]`, `repos`, `spend`, `usage`, `ai`.
- **Start at logon:** `powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1` (`-Remove` undoes it).
- **Tray icon:** `powershell -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File scripts\tray.ps1`.

## CLI

Run from the project root, using `node src/cli.ts` (or the npm scripts where one exists):

| command | what it does |
| --- | --- |
| `npm run up` / `node src/cli.ts up [--home <dir>] [--port <n>]` | start the runner and dashboard |
| `npm run dev` | same, restarting on source changes |
| `npm run onboard` / `node src/cli.ts onboard [--check]` | first-run setup: scan for git projects, choose `roots`, add provider keys |
| `npm run doctor` / `node src/cli.ts doctor` | check the environment and print what is ready |
| `node src/cli.ts add <repo> "<task>"` | queue a task in a repo (the runner must be up) |
| `node src/cli.ts goal "<text>"` | plan a goal across all repos |
| `node src/cli.ts tasks [--all]` | list open tasks, or all of them |
| `node src/cli.ts search "<query>" [--repo <name>]` | search the local code index (indexes first if needed) |
| `node src/cli.ts signin claude\|codex` | sign in to a Claude or ChatGPT account in the browser so its usage is tracked (saved in `data/tokens.json`) |
| `node src/cli.ts mcp [--home <dir>]` | serve the code search tools over MCP on stdio (engines start this themselves) |

## HTTP API

Served on `cfg.host:cfg.port`. Routes marked *token* need the token (bearer header or the `ab_session` cookie) when one is set. Every POST except `/api/login` also needs the header `x-autobots: 1`. Task ids may be a unique prefix.

| method | path | body | returns |
| --- | --- | --- | --- |
| GET | `/` and other UI files | | the dashboard (`ui/`), no token |
| GET | `/api/state` | | full dashboard state: computers, stats, tasks, goals, ideas, repos, engines, providers, activity (token) |
| GET | `/api/summary` | | this computer's summary, as used by peers (token) |
| GET | `/api/events` | | server-sent event stream of the state (token) |
| GET | `/api/branches?repo=<name>` | | the branch graph, branch states and activity of one project; `since` skips an unchanged answer (token) |
| GET | `/api/tasks/:id/log` | | latest attempt log, last 30 KB (token) |
| GET | `/evidence/:file.png` | | a screenshot, no token |
| POST | `/api/login` | `{ "token" }` | sets the `ab_session` cookie |
| POST | `/api/tasks` | `{ "repo", "prompt", "priority"?: 1-3, "engine"? }` | `201 { id }` (token) |
| POST | `/api/goals` | `{ "text" }` | `201 { id }` (token) |
| POST | `/api/tasks/:id/approve` | | move an inbox task to queued (token) |
| POST | `/api/tasks/:id/cancel` | | cancel a task, stopping it if running (token) |
| POST | `/api/tasks/:id/retry` | | queue a blocked, cancelled or delivered task again (token) |
| POST | `/api/tasks/:id/merge` | | merge a task delivered to a branch or pull request, then deploy it (token) |
| POST | `/api/tasks/:id/deploy` | | deploy a merged task again (token) |
| POST | `/api/inbox/approve` | `{ "repo"? }` | queue every inbox task, or those of one repo (token) |
| POST | `/api/repos/order` | `{ "order": ["name", ...] }` or `{ "order": null }` | set the project priority order, top first, or go back to A to Z |
| POST | `/api/runner` | `{ "paused": boolean }` | pause or resume the runner (token) |
| POST | `/api/scout` | `{ "on": boolean }` | turn scouting on or off (token) |
| POST | `/api/ideas/:id/veto` | | veto an idea; cancels its open task. Returns `{ task: "cancelled" \| "kept" \| "none" }` (token) |
| POST | `/api/ideas/:id/restore` | | undo a veto; puts back a task it cancelled. Returns `{ task: "restored" \| "none" }` (token) |
| POST | `/api/providers/:id/probe` | | check one provider now (token) |
| POST | `/api/providers/:id/key` | `{ "var", "value" }` | save one credential to `data/keys.json` (empty value removes it) and test the provider; returns `{ health, missing }`, never the key (token) |
| GET | `/api/onboarding` | | the setup checklist: `{ needs, done, steps, roots, repos }` (token) |
| POST | `/api/onboarding/scan` | `{ "mode": "common"\|"folder"\|"drive", "path"? }` | start a background scan for git projects; `202 { id }` (token) |
| GET | `/api/onboarding/scan?id=<n>` | | scan progress and results: `{ scan: { state, dirs, repos, suggestions } }` (token) |
| POST | `/api/onboarding/scan/cancel` | | stop the scan (token) |
| POST | `/api/onboarding/roots` | `{ "roots": [path, ...] }` | save the project folders, use them now and rescan; returns `{ roots, repos }` (token) |
| POST | `/api/onboarding/done` | | mark setup finished (token) |
| POST | `/api/orchestrate` | | run an orchestrator pass now; returns `{ decisions, suggested }` (token) |
| POST | `/api/accounts/refresh` | | read every AI account's usage now; returns `{ accounts }` (token) |
| POST | `/api/limits` | `{ "monthlyUsd": { "total"?, "<provider>"?: usd }, "warnPercent"? }` | replace the monthly spend caps (token) |

Errors return `{ "error": { "code", "message" } }`.

## Troubleshooting

- **`autobots is not running on port 4790. Start it with: npm run up`**: `add`, `goal` and `tasks` talk to the running server. Start it first, or check `--port`.
- **`usage: autobots add <repo> "<what to do>"`** (or `goal`): the CLI needs both arguments. Quote the task text.
- **`doctor` shows `MISSING` or `ERROR`**: follow the fix on that line. Failures for Node, Git, configured roots, or repository discovery exit with code 1. Failures for GitHub CLI, individual engines, providers, and plugins are optional.
- **`provider <id>: ... (auth)` or `(quota)`** in `doctor`: the key is invalid, revoked or out of credit. `missing <VAR>` means that variable is not set in the environment, `.env` or `data/keys.json`.
- **`plugin <file>: ...`**: a file in `data/plugins/` failed to load. Its error is shown here and in `/api/state`.
- **`roots` or `0 repos found`**: the folders in `roots` do not exist, or contain no git clones two levels deep.
- **`nothing importable in ...` or `not valid JSON` from `import-keys.mjs`**: each entry needs a `vars` object with string values. If `data/keys.json` itself is invalid, the script stops rather than overwrite it; fix or move that file and run again.
- **`refusing to listen on <host> without a token`**: binding to anything other than `127.0.0.1` needs `AUTOBOTS_TOKEN` (or `token` in `data/config.json`).
- **`bad_host` (403)**: the request's Host header is not loopback (`127.0.0.1`, `localhost` or `[::1]`). Open the dashboard at `http://127.0.0.1:<port>`.
- **`csrf` (403)**: a POST was sent without the `x-autobots: 1` header. The dashboard sends it; custom scripts must add it.
- **Tasks say `Cancelled: this project is no longer on disk`** (or `is ignored in the config`): the repo was deleted, moved or set to `ignore`, so its open tasks were cancelled instead of waiting forever. They cannot be retried until the repo is back.
- **Only one task runs at a time**: tasks wait in the inbox until approved when `autoqueue` (task files) or `scout.autoQueue` is `false`. Use **Approve all** on the Tasks page, or raise `concurrency`/`perRepo` if they are set low.
- **A goal item or scout says `reply JSON did not parse`**: a model's reply could not be read even after repairing the usual slips (line breaks or quotes inside strings, stray escapes, trailing commas). autobots asks the next provider once more; if that also fails, the item shows both providers. Every unreadable reply is saved whole in `data/replies/` (the newest 50) and named in the activity log, so you can see what the model sent. `it was cut off` means the model stopped mid-reply.
- **A task is `blocked`**: it hit `maxAttempts`. Check its log (`GET /api/tasks/:id/log`), then retry with `POST /api/tasks/:id/retry`.
- **Screenshots missing**: a `preview` needs Chrome, Edge, Chromium or Brave installed (or `CHROME_PATH` set). A failed screenshot never fails the task.

## Development

```sh
npm run check   # typecheck, then the tests
```

`npm test` runs `test/*.test.ts` with the Node test runner. [ARCHITECTURE.md](../ARCHITECTURE.md) maps the code: what each module does, how a task flows through them, and where state lives.
