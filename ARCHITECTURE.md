# Architecture

This is a map of the code: what each piece does, how a task moves through it, and where state lives. The
[README](README.md) covers what autobots does and how to configure it; this file is for people changing it.

## The big picture

autobots is one Node.js process (Node 22.18+, TypeScript run directly with type stripping, no build step) that
runs on your computer next to your git clones. It has five parts:

```
            ┌────────────── your computer ───────────────────────────────────────────┐
  browser ──┤  ui/ (static SPA)  ◄─ HTTP + SSE ─►  src/server.ts                      │
  CLI ──────┤  src/cli.ts  ───────── HTTP ───────►        │                           │
            │                                            ▼                            │
            │                                     src/runner.ts  (the loop)          │
            │          ┌──────────────┬──────────────┼──────────────┬───────────┐    │
            │          ▼              ▼              ▼              ▼           ▼    │
            │     intake/brain    attempt.ts     merge/deploy    providers/   store.ts│
            │     (tasks, ideas)  (worktree +    (deliver,       (model APIs) (data/) │
            │                     engine + checks) CI, deploy)                        │
            │                          │                                              │
            │                          ▼                                              │
            │             engines: claude / codex / agy CLIs, built-in api agent      │
            │             (they get code search over MCP: src/mcp.ts + codeindex.ts)  │
            └──────────────────────────┬──────────────────────────────────────────────┘
                                       │ publish.ts pushes a read-only snapshot
                                       ▼
                          worker/ (Cloudflare Worker, hosted read-only dashboard)
```

1. **Runner** (`src/runner.ts`): the scheduler. It owns the task list and runs a `tick()` every `pollMs`.
2. **Engines** (`src/engines.ts`, `src/attempt.ts`): the coding agents that actually change code, one attempt at a time
   in an isolated git worktree.
3. **Providers** (`src/providers/`): chat-completion APIs used for planning, scouting, Ask AI and the built-in `api`
   engine.
4. **Server and UI** (`src/server.ts`, `ui/`): the local dashboard and the HTTP API the CLI uses.
5. **Worker** (`worker/`): an optional hosted, read-only copy of the dashboard.

## Entry points

| Entry | What starts |
| --- | --- |
| `src/cli.ts` | Every command. `up` builds `Config` → `Store`/`Log` → `Registry` → `Runner`, then `startServer`. Read-only commands (`tasks`, `runs`, `repos`…) call the running server and format with `src/report.ts`. `mcp` serves code search over stdio. |
| `run.bat` → `scripts/run.ps1` | Windows launcher: stops an older instance, deploys the Worker if `ui/` or `worker/` changed, starts `cli.ts up`, opens the dashboard. |
| `setup.bat` → `scripts/install-harnesses.ps1` | Windows first-run: installs the agent CLIs, then `npm install` and `doctor`. |
| `scripts/harnesses.json` | The one list of agent CLIs (name, command, label, npm package, how to install, process pattern). Read by `src/harnesses.ts` (installer, first-run guide, fleet scan) and `install-harnesses.ps1`; `install-harnesses.sh` keeps a copy that `test/harnesses.test.ts` checks. |
| `worker/src/index.ts` | The Cloudflare Worker. |

## How a task flows

```
 intake ──► inbox ──approve──► queued ──tick()──► running ──► delivered ──► merged ──► deployed
 (manual, goal, TASKS.md,           │                 │
  CI failure, scout, deploy)        │                 └──► blocked (after maxAttempts + one recovery attempt)
                                    └──► cancelled
```

- **Intake.** `Runner.add()` is the one way a task is created. Sources: the dashboard/CLI (`server.ts`), goals and
  scouts (`brain.ts`), task files (`discover.ts#readTaskFiles`), failing CI (`ci.ts#scanCi`), failed
  deploys (`deploy.ts`). `orchestrator.ts` triages the list with plain rules (vague, duplicate…), never a model.
- **Scheduling.** `Runner.tick()` picks queued tasks by priority and project order, respecting concurrency, per-repo
  limits, per-project switches (`util.ts#projectOn`), engine quotas (`accounts.ts`, `usage.ts`) and spend caps
  (`spend.ts`).
- **Attempt.** `attempt.ts#attempt` creates a worktree on `autobots/<taskId>`, runs the engine, stages the change by
  explicit path, scans the diff for secrets and conflict markers, runs the repo's checks (`verify.ts`, which also
  tells pre-existing failures from new ones by running them on the base commit), optionally screenshots a preview
  (`evidence.ts`), and delivers (pull request or branch). `progress.ts` turns the phases into the tree the UI shows.
- **After delivery.** `merge.ts` merges when checks pass and the project allows it; `deploy.ts` follows the deploy
  workflow and health URL and queues a fix task on failure. `outside.ts` closes tasks fixed by some other AI, found by
  the `Autobots-Task: <id>` line in a commit or pull request.

## Source map (`src/`)

Files are flat on purpose (one module per concern, no barrels). Grouped by role:

**Core loop and data**

| File | Role |
| --- | --- |
| `requests.ts` | Request journal for model calls: `requests.jsonl` and `requests-totals.json`, live events, totals per app. |
| `pricing.ts` | Model price table used to estimate request costs; overrides come from `pricing.json`. |
| `runner.ts` | The `Runner` class: lifecycle, intake and scheduling. The hub every other part plugs into. The flows it starts (CI scan, merge, deploy, outside fixes) live in their own modules and reach back through the narrow `RunnerHost` interface. |
| `types.ts` | Shared data types (`Task`, `Attempt`, `Repo`, `Idea`, `Goal`…). Persisted shapes live here. |
| `config.ts` | Loads `data/config.json` + `.env` into a typed `Config` with defaults. |
| `store.ts` | `Store` (state in `data/state.json`, debounced writes, change events) and `Log` (`data/events.jsonl`). |
| `util.ts` | Small shared helpers: `run` (spawn with timeout), `which`, `isDir`, `DAY`, `dayKey`, `appendLog`, ids, project ordering and switches. Put a helper here once a second module needs it. |
| `git.ts` | `git` wrapper that never prompts, plus default-branch detection. |

**Doing the work**

| File | Role |
| --- | --- |
| `engines.ts` | Builds the engines (`claude`, `codex`, `antigravity`, `lmlink`, `bionic`, `api`, custom commands) and the built-in tool-using `api` agent. |
| `attempt.ts` | One attempt end to end (see above). |
| `verify.ts` | Detects and runs a repo's checks; base-commit comparison of failing tests. |
| `merge.ts`, `deploy.ts`, `ci.ts` | Merging delivered work, following deploys, reading GitHub Actions through `gh`. |
| `outside.ts` | Finding and checking fixes made outside autobots. |
| `evidence.ts` | Preview screenshots with a local Edge/Chrome. |
| `needs.ts`, `progress.ts` | What a blocked task needs from you; the stage tree of an attempt. |

**Thinking (model calls)**

| File | Role |
| --- | --- |
| `providers/` | `types.ts` is the plugin contract, `builtin.ts` the OpenAI-compatible providers, `client.ts` the HTTP client, `registry.ts` failover, probing and per-provider stats. Extra providers load from `data/plugins/`. |
| `brain.ts` | Goals → tasks, task intake questions, and the scout `Council` (ideas that are debated and scored by several providers). |
| `reply.ts` | Robust JSON extraction from model replies. |
| `chats.ts` | IDE chats: the on-disk `ChatStore` and one chat turn over any engine or provider. |
| `ask.ts`, `asktools.ts`, `assistant.ts` | Ask AI (questions about your code and tasks), its read-only tools, and the assistant's click-to-apply proposals. |
| `route.ts` | Which project a sentence in the command box is about. |
| `commitmsg.ts` | Drafts commit messages for the Commit button. |
| `orchestrator.ts` | Rule-based triage and code-note (TODO/FIXME) proposals. |

**Knowing the world**

| File | Role |
| --- | --- |
| `discover.ts` | Finds git clones under the configured roots; reads `TASKS.md`/`TODO.md`. |
| `projects.ts`, `projectstatus.ts`, `branches.ts` | The Projects table (CI, deploys, PRs), live clone status and git jobs, and the Branches graph. |
| `codeindex.ts`, `tools.ts`, `mcp.ts` | SQLite FTS5 code search (`node:sqlite`), the tools built on it, and the stdio MCP server engines use. |
| `accounts.ts`, `usage.ts`, `history.ts`, `spend.ts`, `stats.ts`, `providerhistory.ts` | Subscription usage, estimates, trends, spend caps and the Statistics/Providers tabs. |
| `machine.ts`, `fleet.ts`, `lan.ts` | This computer's hardware, other AI agents running on it, and LAN discovery of other autobots. |
| `onboarding.ts`, `onboard-cli.ts`, `installer.ts` | First-run setup (shared by the Setup tab and `autobots onboard`) and "Install now" for missing CLIs. |
| `notify.ts` | Desktop notifications (Windows toasts). |

**Interfaces**

| File | Role |
| --- | --- |
| `server.ts` | The HTTP API and static UI. `/api/state` is the full view, `/api/events` is an SSE stream of changes; writes need the `x-autobots: 1` header and, off loopback, the token. |
| `routes/*.ts` | The API's route tables, one per area (core, tasks, repos, accounts, onboarding, peers). `server.ts` does auth and dispatch; `http.ts` holds the shared helpers. |
| `routes/gateway.ts` | The OpenAI-compatible endpoint (`/v1/chat/completions`, `/v1/models`) with failover, and `/api/requests` (snapshot and SSE stream). See docs/openai-endpoint.md. |
| `views.ts` | Pure builders for what the server shows: the computer summary peers read, goal rollups, delivery stats, trimmed tasks. |
| `peers.ts`, `session.ts` | Other computers (polling, adding, network discovery) and the signed sign-in cookie. |
| `report.ts` | Pure formatting for the read-only CLI commands. |
| `publish.ts` | Pushes a sanitized `/api/state` to the hosted Worker when `publish` is configured. |

## The dashboard (`ui/`)

Plain HTML, CSS and JavaScript with no framework and no build: `index.html`, `app.css`, and ES modules that the
browser loads directly, starting from `app.js`. It reads `/api/state`, subscribes to `/api/events`, and posts actions
to the API. All paths are relative, so the same files are served by `server.ts` at `/` and by the Worker under
`/autobots/`.

| Folder | What lives there |
|---|---|
| `app.js` | Entry point: installs the context menu and calls `boot()`. |
| `lib/` | Helpers with no view of their own: `dom.js` (`h`, `sv`, `ico`, `$`), `format.js`, `api.js`, `dialog.js` (`askDialog`, `toast`), `progress.js`, `jobs.js`, `clipboard.js`, `drafts.js`, `markdown.js`, `console.js`, `highlight.js`, `context-menu.js`. |
| `state.js` | The runner state `S`, connection status and shared labels. Other modules change `S`, `live`, `lostAt` and `lastOkAt` only through its setters, since an imported binding is read-only. |
| `components.js` | Pieces several views share: task rows, goal cards, KPI tiles, project tags and pickers, sorting. |
| `views/` | One module per tab (`home`, `team`, `tasks`, `ideas`, `providers`, `stats`, …); the Projects tab is split under `views/projects/`. |
| `panels/`, `dialogs/` | The task drawer, Ask AI, the task chat; the New task, connection help and lost-connection dialogs. |
| `shell/` | `render.js` (`render`, `route` and the view table), `boot.js`, `nav.js`, `command.js`, `tabbar.js`. |

Modules import each other in a cycle through `render()`, which is fine for functions. Code that runs at load time
(a top-level `const` built from another module's value) may only use `lib/dom.js` and `state.js`, which import
nothing that could still be loading. Every file starts with `// @ts-check`; `npm run typecheck` checks them with
`tsconfig.ui.json` (DOM types, not strict). To add a view, give it its own file under `views/` and add it to
`VIEWS` in `shell/render.js`.

## The hosted copy (`worker/`)

A Cloudflare Worker with its own `package.json` (only `wrangler`). `handler.ts` serves the UI as static assets,
accepts `PUT /autobots/ingest` from each computer's `publish.ts` (bearer token), keeps one KV snapshot per
computer and merges them on read, and answers every write with 403. `auth.ts` is Google sign-in limited to
`ALLOWED_EMAILS`. `scripts/deploy-worker.ps1` deploys it and sets its secrets. Its code is type-checked by the root
`tsconfig.json` and tested in `test/worker.test.ts`.

## Where state lives

Everything is under the data directory (`data/` by default, `--home` to change it), which is gitignored:

| Path | What |
| --- | --- |
| `config.json` | Your configuration (roots, engines, repos, peers, publish…). |
| `state.json` | Tasks, attempts, ideas, goals, project settings. Written by `Store`. |
| `events.jsonl` | The activity log. |
| `keys.json`, `tokens.json` | Provider keys and signed-in subscription tokens. Never commit these. |
| `limits.json`, `history.json` | Spend caps and usage history. |
| `wt/`, `runs/`, `evidence/`, `replies/` | Worktrees, engine logs, screenshots, unparseable model replies. |
| `index.db` | The code search index. |
| `chats/` | IDE chats, one JSON file each (`chats.ts`, routes in `routes/chat.ts`, docs/chat-api.md). |
| `plugins/` | Extra provider plugins. |

## Tests

`npm test` runs `test/*.test.ts` with Node's built-in test runner; `npm run typecheck` runs `tsc` in strict mode
with unused-code checks. Tests are hermetic: they use temp directories, fake engines and fake `exec`/`fetch`
(`test/kit.ts` has the shared helpers), and never call real model APIs or GitHub. Platform-specific code takes
`platform`/`env` parameters so it can be tested on any OS. Run `npm run check` for both before opening a pull request.

## Conventions

- **No build, few dependencies.** Node built-ins only at runtime; only type syntax Node can strip
  (`erasableSyntaxOnly`), and relative imports end in `.ts`.
- **Pure where possible.** Decisions (`orchestrator.ts`, `stats.ts`, `report.ts`, `needs.ts`, `projects.ts#projectView`)
  are pure functions over data so they are easy to test; I/O sits at the edges and is injectable.
- **Never throw into the loop.** Background work (publishing, scans, probes) logs and continues; the runner must keep
  running 24/7.
- **Safety first.** autobots stages, commits and pushes; engines never do. Secret scanning, check runs and
  per-project switches gate every delivery.
- **User-facing text is plain English** and says what to do next.
