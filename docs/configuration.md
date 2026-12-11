# Configuration

autobots works with no configuration at all. Everything below is optional.

Settings live in **`data/config.json`** in the autobots folder. Create it if it is not there. Every key has a default, and a value of the wrong type falls back to the default (with a warning if the file is not valid JSON at all). The dashboard writes some keys for you (`roots`, `onboarding`, `peers`, `ignoredPeers`) and keeps whatever else you wrote.

Use another folder for all of autobots' data with the `AUTOBOTS_HOME` environment variable or `--home <dir>`.

Most changes need a restart (`Ctrl+C`, then `npm run up`). Project folders chosen on the **Setup** tab apply at once.

## A typical file

```json
{
  "roots": ["/home/you/code"],
  "deliver": "pr",
  "concurrency": 4,
  "repos": {
    "website": {
      "verify": ["npm run build", "npm test"],
      "preview": { "command": "npm run dev", "url": "http://localhost:3000" },
      "deploy": { "workflow": "Deploy", "healthUrl": "https://example.com/health" }
    },
    "old-experiment": { "ignore": true }
  }
}
```

On Windows, write paths with doubled backslashes or forward slashes: `"C:\\Users\\you\\code"` or `"C:/Users/you/code"`. Note that `~` is not expanded: write the full path.

## General

| Key | Default | What it does |
| --- | --- | --- |
| `roots` | the folder that contains autobots | Folders scanned for git clones, two levels deep. The **Setup** tab can find and set these for you. |
| `deliver` | `"merge"` | What a finished, checked change becomes: `"merge"` (merged and pushed to the default branch), `"pr"` (a pull request) or `"branch"` (a local `autobots/<id>` branch). Also where each project's **Merge** switch starts. |
| `autoqueue` | `true` | Queue tasks from task files right away. `false` leaves them in the inbox for approval. |
| `ci` | `true` | Turn failing GitHub Actions runs on the default branch into fix tasks. Needs `gh`. |
| `orchestrator` | `true` | Every 30 minutes, cancel vague, duplicate and stale tasks autobots found itself, and suggest tasks from `TODO`/`FIXME` notes. |
| `outsideFixes` | `true` | Every 30 minutes, look for commits and pull requests carrying `Autobots-Task: <id>` and close their tasks once checked. |
| `codeIndex` | `true` | Index every project for local code search, and give every engine the search tools. |
| `onboarding` | `{ "done": false, "at": "" }` | Set by the **Setup** tab when you finish or skip it. Set `done` back to `false` to see Setup again. |

## Capacity and time limits

| Key | Default | What it does |
| --- | --- | --- |
| `concurrency` | `8` | Attempts running at once, across all projects (max 64). |
| `perRepo` | `4` | Attempts running at once in one project (max 16). Merges to one default branch are always one at a time. |
| `planners` | `8` | Projects a goal is planned for at once, one model call each (max 32). |
| `maxAttempts` | `2` | Failed attempts before a task is blocked (plus one recovery attempt when checks are what failed). |
| `retryBlockedMin` | `60` | Minutes before a blocked task is retried by itself, doubling each time, up to 3 times. `0` turns this off. |
| `engineTimeoutMinutes` | `20` | Limit for one engine run. |
| `verifyTimeoutMinutes` | `10` | Limit for installing dependencies and running checks. |
| `pollSeconds` | `5` | How often the scheduler looks for work. (`pollMs`, in milliseconds, also works.) |

Each engine run uses a full copy of the project and its dependencies. On a laptop, `concurrency: 2` and `perRepo: 1` are a comfortable start.

## Engines and providers

| Key | Default | What it does |
| --- | --- | --- |
| `engines.order` | `["claude", "codex", "antigravity", "lmlink", "bionic", "api"]` | Engines in the order they are tried. The first one that is installed, not paused and has what it needs runs the task. |
| `engines.custom` | `{}` | Your own engines: `{ "name": { "command": "...", "args": [...] } }`. They are added to the end of the order by themselves. |
| `disabledProviders` | `[]` | Provider ids to never call, e.g. `["openrouter"]`. |
| `localModels` | see below | How hard models running on this computer (Ollama, LM Studio, Bionic...) may push it. They share one queue. |
| `mcpServers` | `{}` | Extra MCP servers handed to the Claude Code and Codex engines: `{ "name": { "command", "args", "env"? } }`. Names may use letters, digits, `_` and `-`. |

`localModels` keys (all optional):

| Key | Default | What it does |
| --- | --- | --- |
| `concurrency` | `1` | Local calls running at once, across all local providers together (1 to 8). |
| `gapSeconds`, `busyGapSeconds` | `1`, `5` | Rest after a local call before the next one, when the computer is fine and when it is getting busy. |
| `cpuPercent`, `memoryPercent` | `85`, `90` | No new local call starts above these. Calls wait (at most `maxWaitMinutes`) until the computer calms down. |
| `maxWaitMinutes` | `5` | Longest a call waits for a calmer computer before it goes ahead anyway. |
| `spill` | `true` | A call that would wait for the local queue goes to a free hosted provider instead. Paid providers are never used for this, and a call with an image or one pinned to a provider stays local. `false` keeps everything local and queued. |

```json
{
  "engines": {
    "order": ["claude", "my-agent", "api"],
    "custom": { "my-agent": { "command": "my-agent", "args": ["--non-interactive"] } }
  },
  "mcpServers": {
    "docs": { "command": "npx", "args": ["-y", "some-mcp-server"], "env": { "API_KEY": "..." } }
  }
}
```

See [Engines and providers](engines-and-providers.md) for what each engine does and how keys are found.

## Scouting

| Key | Default | What it does |
| --- | --- | --- |
| `scout.repoHours` | `6` | Minimum hours between two scout passes on one project. |
| `scout.gapMin` | `10` | Minimum minutes between any two scout passes. |
| `scout.maxPerDay` | `30` | Scout tasks per rolling 24 hours. `0` stops new scout tasks. Values above `500` are lowered to `500`. |
| `scout.autoQueue` | `true` | Queue the chosen idea right away. `false` leaves it in the inbox. |

```json
{ "scout": { "maxPerDay": 5, "repoHours": 24, "autoQueue": false } }
```

## Network, computers and publishing

| Key | Default | What it does |
| --- | --- | --- |
| `port` | `4790` | Port for the dashboard and API. |
| `host` | `"127.0.0.1"` | Address to listen on. Anything other than loopback requires `token`. Use `"0.0.0.0"` to be reachable from your network. |
| `token` | `""` (or env `AUTOBOTS_TOKEN`) | Shared secret for access from other computers and for peers. Use the same one on every computer. |
| `name` | this computer's hostname | Name shown for this computer in every dashboard. |
| `peers` | `[]` | Other computers running autobots: `{ "name", "url", "token"?, "auto"? }`. Found ones are added for you. |
| `discovery` | `true` | Announce this computer on the local network and add the ones found there. Needs a non-loopback `host` and a token. |
| `ignoredPeers` | `[]` | Computers you removed, so discovery does not add them back. |
| `publish.url` | `""` (or env `AUTOBOTS_PUBLISH_URL`) | Base URL of your hosted read-only dashboard, e.g. `https://example.com/autobots`. Empty means off. |
| `publish.token` | `""` (or env `AUTOBOTS_PUBLISH_TOKEN`) | The Worker's `INGEST_TOKEN`. |
| `publish.minGapSeconds` | `120` | Shortest time between two pushes (at least 60). |
| `publish.allowedEmails` | | Read only by the Windows deploy script: the Google accounts allowed to open the hosted copy. |
| `notifyWebhook` | `""` (or env `AUTOBOTS_NOTIFY_WEBHOOK`) | Address to `POST` to when a task finishes, is blocked or needs approval: `{ "event": "task", "id", "repo", "title", "status", "text" }`. The request text and code are never sent. Empty means off. |

**Settings → Export and import** carries only plain values (delivery, capacity and time limits, switches, `scout`, `engines.order`, `disabledProviders`). Tokens, keys, peers, publishing, webhooks, custom engines, MCP servers and `repos` are never included.

The four `publish` keys go together in one block:

```json
{ "publish": { "url": "https://example.com/autobots", "token": "<INGEST_TOKEN>", "minGapSeconds": 120 } }
```

See [Multiple computers](multiple-computers.md). Setting up the hosted read-only copy itself is covered in [Hosting](hosting.md).

## Per-project settings: `repos`

`repos` is keyed by project name: the clone's folder name, or `parent/folder` when two clones share a folder name. The dashboard shows the exact name.

| Key | What it does |
| --- | --- |
| `ignore` | `true` hides the project from autobots completely. Its open tasks are cancelled. |
| `verify` | Commands that must all pass, instead of the detected checks. E.g. `["npm run build", "npm test"]`. |
| `deliver` | `merge`, `pr` or `branch`, for this project only. |
| `engines` | Engine order for this project, e.g. `["codex", "api"]`. |
| `ci` | `false` stops CI fix tasks for this project. |
| `scout` | `false` keeps scouts away from this project. |
| `preview` | Screenshot each change. See below. |
| `deploy` | Deploy and watch each merge. See below. |

The **Projects** tab has six more switches per project (Ideas, Goals, Task files, CI fixes, Run tasks, Merge). They are saved in `data/state.json`, not in this file.

### `preview`

| Key | What it does |
| --- | --- |
| `command` | Started inside the finished worktree, e.g. `npm run dev`. |
| `url` | The page to screenshot once it answers. |
| `waitMs` | How long to wait for `url` (default 25000). |

Needs Edge or Chrome. The 1280x900 picture is saved to `data/evidence/` and shown on the task.

### `deploy`

| Key | What it does |
| --- | --- |
| `workflow` | A GitHub Actions workflow (name or file) that deploys on push. autobots finds its run for the merged commit and follows it. Needs `gh`. |
| `dispatch` | `true` starts the workflow with `gh workflow run` instead of waiting for the push to start it. |
| `command` | A shell command run in a clean checkout of the merged commit, e.g. `npm run deploy`. |
| `healthUrl` | Polled after the deploy, for up to 5 minutes, until it answers 2xx. |
| `timeoutMinutes` | Limit for the whole deploy (default 30). |
| `maxFixes` | Fix tasks in a row before autobots stops and asks you (default 2, max 5). `0` never fixes by itself. |

At least one of `workflow`, `command` or `healthUrl` must be set. One deploy runs at a time per project; when several merges land during a deploy, only the newest is deployed next.

## Environment variables

Set them in your shell, or as `KEY=VALUE` lines in a `.env` file in the autobots folder. `.env` never overrides a variable already set.

| Variable | What it does |
| --- | --- |
| `AUTOBOTS_HOME` | Folder for all data (default `data/` in the autobots folder). |
| `AUTOBOTS_TOKEN` | Same as `token`. |
| `AUTOBOTS_HOST` | Bind address. Wins over `host` in the config file; the [Docker](docker.md) setup sets it to `0.0.0.0`. |
| `AUTOBOTS_ROOTS` | Default `roots`, separated like `PATH` (`:` on Linux and macOS, `;` on Windows). `roots` in the config file wins. |
| `AUTOBOTS_NAME` | Default `name`. `name` in the config file wins. |
| `AUTOBOTS_PUBLISH_URL`, `AUTOBOTS_PUBLISH_TOKEN` | Same as `publish.url` and `publish.token`. |
| `AUTOBOTS_SKIP_DEPLOY` | `1` stops `run.bat` from redeploying the hosted dashboard (Windows). |
| `NOTIFY` | `off` turns off Windows notifications about usage limits. |
| `BRAVE_API_KEY` | Web search for **Ask AI** through Brave; DuckDuckGo is used without it. |
| `CURSOR_COOKIE` | Track a Cursor account's usage. |
| `AUTOBOTS_SMTP_URL` | Mail server for usage emails, e.g. `smtps://you%40gmail.com:app-password@smtp.gmail.com:465` (TLS) or `smtp://user:pass@host:587` (STARTTLS); `?from=` sets the sender. Wins over the one set on the **Subscriptions** tab. |
| `CODEX_HOME` | Where the Codex CLI keeps its sign-in, if not `~/.codex`. |
| Provider keys | `GROQ_API_KEY`, `GEMINI_API_KEY`, `MODELSCOPE_API_KEY` and others. See [Engines and providers](engines-and-providers.md#providers). |
| Local model servers | `LMSTUDIO_BASE_URL`, `LMSTUDIO_MODEL`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL`, `LLAMACPP_BASE_URL`, `LLAMACPP_MODEL`, `BIONIC_BASE_URL`, `BIONIC_MODEL`, `LMLINK_BASE_URL`, `LMLINK_MODEL`. |

## Files autobots keeps

Everything is in `data/` (or `AUTOBOTS_HOME`), which git ignores. Back it up to keep your history; delete it to start fresh.

| File | What it holds |
| --- | --- |
| `config.json` | This page. |
| `keys.json` | Provider keys: `{ "groq": { "vars": { "GROQ_API_KEY": "..." } } }`. |
| `tokens.json` | Claude and ChatGPT accounts you signed in to from autobots, and Cursor cookies. |
| `limits.json` | Monthly spend caps. |
| `manual.json` | Usage numbers you enter by hand for accounts autobots cannot read. |
| `subscriptions.json` | The Claude, Codex, Cursor and Antigravity accounts you pay for, usage email settings and the mail server (its password included; owner-only). |
| `usage-mail.json` | Which usage emails were sent, so none is sent twice. |
| `state.json` | Tasks, goals, ideas, project order and switches. |
| `events.jsonl` | The activity log. |
| `history.json` | 14 days of account usage samples. |
| `index.db` | The local code search index. |
| `runs/` | One log per attempt: `<task id>-<n>.log`. |
| `wt/` | Worktrees of running tasks. |
| `evidence/` | Screenshots. |
| `replies/` | The last 50 model replies that could not be read, for debugging. |
| `chats/` | IDE chats, one JSON file per chat (see the [Chat API](chat-api.md)). |
| `plugins/` | Your provider plugins. |
| `claude-settings.json` | Generated permissions for the Claude Code engine. |
