# CLI and HTTP API

## CLI

Run commands from the autobots folder with `node src/cli.ts <command>`, or through the npm scripts where there is one. `node src/cli.ts --help` prints the same list.

| Command | What it does |
| --- | --- |
| `start [--no-setup] [-o\|--open] [--no-open]` | The one command to run: first-run setup in the terminal if it is not done, then the runner, then the dashboard in your browser. `--open` states that default explicitly; `--no-open` turns it off, even with `--open`. Same as `npm start`, which passes `--open`. |
| `up [--home <dir>] [--port <n>]` | Start the runner and the dashboard, with no setup and no browser. Same as `npm run up`; `npm run dev` also restarts on source changes. |
| `onboard [--check]` | First-run setup in the terminal: find your git projects, choose `roots`, add provider keys. `--check` only prints the checklist. Same as `npm run onboard`. |
| `doctor` | Check Node, git, gh, every engine and provider, plugins and your project folders, then exit. Exits with 1 when something required is missing. Same as `npm run doctor`. |
| `add <repo> "<task>"` | Queue a task in one project. |
| `goal "<goal>"` | Plan a goal across all projects. |
| `tasks [--all]` | List open tasks; `--all` includes delivered and cancelled ones. |
| `approve <id>` | Move an inbox task to the queue. |
| `cancel <id>` | Cancel a task, stopping it if it is running. |
| `retry <id>` | Queue a blocked or cancelled task again. |
| `priority <id> <1\|2\|3>` | Change a waiting task's priority (1 high, 3 low). |
| `why <id>` | Every attempt at a task, and why each ended the way it did. |
| `runs [n]` | The latest attempts (default 20). |
| `repos` | The projects found, with their branch and delivery mode. |
| `spend` | This month's spend against your caps. |
| `usage` | AI account usage, with estimated trends. |
| `ai` | The providers and their state. |
| `agents` | Other AI agents (Claude Code, Codex, Cursor, …) running on this computer. |
| `search "<query>" [--repo <name>]` | Search the local code index, indexing first if needed. |
| `signin claude\|codex` | Sign in to another Claude or ChatGPT account in the browser so its usage is tracked. |
| `mcp` | Serve the code search tools over MCP on stdio. The engines start this themselves. |
| `--version`, `--help` | Print the version or the help. |

Task ids can be shortened to any unique prefix. Commands other than `start`, `up`, `onboard`, `doctor`, `search`, `signin`, `mcp` and `agents` talk to the running server, so start it first.

### Examples

```sh
# Queue a task, then follow it
node src/cli.ts add my-app "The /health route returns 500 when the database is down. It should return 503 with {\"db\":\"down\"}."
node src/cli.ts tasks
node src/cli.ts why 4f2a

# One request, every project
node src/cli.ts goal "Add a SECURITY.md that says how to report a vulnerability, where a project has none."

# What is it doing, what has it cost
node src/cli.ts runs 10
node src/cli.ts usage
node src/cli.ts spend

# Use another data folder and port, for a second instance
node src/cli.ts up --home ~/autobots-test --port 4800
```

## HTTP API

The dashboard is built on this API, and you can use it from scripts. It is served on `http://127.0.0.1:4790` by default.

**Rules for every request:**

- **Token.** When a `token` is set, send it as `Authorization: Bearer <token>` (or the `ab_token` cookie that `POST /api/login` sets).
- **CSRF header.** Every `POST` except `/api/login` needs `x-autobots: 1`.
- **Host.** Without a token, only loopback hosts are accepted (`127.0.0.1`, `localhost`, `[::1]`).
- **Errors** come back as `{ "error": { "code", "message" } }` with a 4xx or 5xx status.
- **Task ids** can be any unique prefix.

```sh
curl -s http://127.0.0.1:4790/api/state | jq '.tasks[] | {id, status, repo, title}'

curl -X POST http://127.0.0.1:4790/api/tasks \
  -H "content-type: application/json" -H "x-autobots: 1" \
  -d '{ "repo": "my-app", "prompt": "Fix the typo in the 404 page title", "priority": 3 }'
```

### Reading

| Method | Path | Returns |
| --- | --- | --- |
| GET | `/api/state` | Everything the dashboard shows: computers, tasks, goals, ideas, projects, engines, providers, accounts, activity. |
| GET | `/api/events` | The same state as a server-sent event stream, pushed on every change. |
| GET | `/api/summary` | This computer's summary, as other computers read it. |
| GET | `/api/tasks/:id/log` | The latest attempt's log (last 30 KB). |
| GET | `/api/tasks/:id/diff` | The change the task delivered: its branch diffed against the default branch. `{ branch, base, files: [{ path, status: added\|deleted\|modified\|binary, additions, deletions, patch, truncated }], additions, deletions, truncated, reason? }`. `patch` is the hunks only, cut to 40 KB per file and 300 KB in all. No branch (merged and deleted, or never made) gives empty `files` with a `reason`, not an error. |
| GET | `/api/branches?repo=<name>` | One project's branch graph, branch states and activity. `since=<sig>` answers `{ same: true }` when nothing changed. |
| GET | `/api/onboarding` | The setup checklist. |
| GET | `/evidence/<file>.png` | A screenshot. |

### Tasks and goals

| Method | Path | Body | Does |
| --- | --- | --- | --- |
| POST | `/api/tasks` | `{ "repo", "prompt", "priority"?: 1-3, "engine"? }` | Queue a task. `201 { id }`. |
| POST | `/api/goals` | `{ "text" }` | Plan a goal across all projects. `201 { id }`. |
| POST | `/api/tasks/:id/approve` | | Move an inbox task to the queue. |
| POST | `/api/tasks/:id/cancel` | | Cancel, stopping it if running. |
| POST | `/api/tasks/:id/retry` | | Queue a blocked, cancelled or delivered task again. |
| POST | `/api/tasks/:id/priority` | `{ "priority": 1-3 }` | Change a waiting task's priority. |
| POST | `/api/tasks/:id/merge` | | Merge a change delivered to a branch or pull request, then deploy it. |
| POST | `/api/tasks/:id/deploy` | | Deploy a merged task again. |
| POST | `/api/tasks/:id/done` | `commit`?, `note`? (body or query) | Look now for a fix made outside autobots. `202`. |
| POST | `/api/tasks/:id/pr-text` | | Draft a pull request title and description from the request and the change, with the model. Answers `{ title, body, provider, reason? }`; `body` ends with `Autobots-Task: <id>`. Nothing is pushed or opened. No branch or no change gives `title` and `body` empty with a `reason`, and asks no model. A model that returns no title gives `502`. |
| POST | `/api/tasks/:id/open-pr` | `{ title?, body? }` | Push a delivered task's branch and open its pull request with `gh`. Answers `{ url }`; `409` when there is no branch to open one from (or no origin, or no `gh`). |
| GET | `/api/settings/export` | | The safe part of `config.json`: no tokens, keys or commands. |
| POST | `/api/settings/import` | `{ settings }` | Merge the safe keys into `config.json`. Answers `{ applied, ignored }`; takes effect after a restart. |
| POST | `/api/inbox/approve` | `{ "repo"? }` | Queue every inbox task, or one project's. |

### Runner and projects

| Method | Path | Body | Does |
| --- | --- | --- | --- |
| POST | `/api/runner` | `{ "paused": true }` | Pause or resume the runner. |
| POST | `/api/scout` | `{ "on": false }` | Turn scouting off or on. |
| POST | `/api/orchestrate` | | Run an orchestrator pass now. |
| POST | `/api/repos/order` | `{ "order": ["name", …] }` or `{ "order": null }` | Set the project priority order, or go back to A to Z. |
| POST | `/api/repos/switch` | `{ "repo", "key", "on" }` | Set a project switch: `ideas`, `goals`, `files`, `ci`, `run` or `merge`. |
| POST | `/api/repos/facts` | | Read CI, deploys, pull requests and versions from GitHub now. |
| POST | `/api/ideas/:id/veto` | | Veto an idea, cancelling its open task. |
| POST | `/api/ideas/:id/restore` | | Undo a veto. |

### Providers, accounts and setup

| Method | Path | Body | Does |
| --- | --- | --- | --- |
| POST | `/api/providers/:id/probe` | | Check one provider now. |
| POST | `/api/providers/:id/key` | `{ "var", "value" }` | Save one credential to `data/keys.json` (empty removes it) and test it. Never returns the key. |
| POST | `/api/accounts/refresh` | | Read every account's usage now. |
| POST | `/api/limits` | `{ "monthlyUsd": { "total"?, "<engine>"? }, "warnPercent"? }` | Replace the monthly spend caps. |
| POST | `/api/onboarding/scan` | `{ "mode": "common" \| "folder" \| "drive", "path"? }` | Start a scan for git projects. `202 { id }`; poll `GET /api/onboarding/scan?id=<n>`. |
| POST | `/api/onboarding/roots` | `{ "roots": [path, …] }` | Save the project folders and use them now. |
| POST | `/api/onboarding/done` | | Mark setup finished. |
| POST | `/api/login` | `{ "token" }` | Set the `ab_token` cookie for this browser. |

### Ask AI

`POST /api/ask` with `{ "messages": [...], "mode": "smart" | "fast", "fanout": 1-5 }` answers questions about your code, projects and tasks as a server-sent event stream (`plan`, `step`, `answer`, `fail`, `merging`, `merged`, `error`, `done`).

### Chats (IDE view)

`/api/chat/*` keeps project chats and streams answers from any engine or provider. See the [Chat API](chat-api.md).

The dashboard uses a few more routes (git actions on the Projects tab, peers, account sign-in). They are all in `src/routes/`.

### Linked computers

| Method | Path | Body | What it does |
| --- | --- | --- | --- |
| GET | `/api/peer/feed` | | This computer's tasks (open ones and the latest finished), its project names and whether it is paused, each task with the actions it accepts. Read by linked computers. |
| POST | `/api/peers/act` | `{ "name", "path", "body"? }` | Send an allowed request to the linked computer `name` with its token. `path` must be a task action, `/api/inbox/approve`, `/api/runner` or `/api/tasks`; anything else is `400 not_forwardable`. The other computer's answer and errors are passed through; an offline one is `502`. |
