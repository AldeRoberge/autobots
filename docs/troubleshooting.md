# Troubleshooting

Start with `npm run doctor`. Every line that is not `OK` says what to do. Only the lines marked `[required]` stop autobots from working.

## Installing and starting

**`ERR_UNKNOWN_FILE_EXTENSION ".ts"`, or `SyntaxError` on a type annotation**
Your Node is older than 22.18, which is the first version that runs TypeScript files directly. Check with `node --version` and install a newer one (see [Getting started](getting-started.md#installing-node-and-git)). With nvm: `nvm install 22 && nvm use 22`.

**`EADDRINUSE: address already in use 127.0.0.1:4790`**
Another autobots is already running (or something else uses the port). Open http://127.0.0.1:4790 to check, stop the other one, or start on another port: `node src/cli.ts up --port 4800`. `run.bat` (Windows) and `./run.sh` (macOS, Linux) stop an older autobots for you.

**`refusing to listen on <host> without a token`**
You set `host` to something other than `127.0.0.1`. That needs `AUTOBOTS_TOKEN`, or `token` in `data/config.json`. See [Multiple computers](multiple-computers.md).

**`config.json ignored: ...`**
`data/config.json` is not valid JSON, so every setting is at its default. A trailing comma or an unescaped Windows backslash is the usual cause: write `"C:\\code"` or `"C:/code"`.

**Windows: `running scripts is disabled on this system`**
PowerShell's execution policy blocks `.ps1` files. Use the `.bat` launchers (`run.bat`, `setup.bat`), which pass `-ExecutionPolicy Bypass` for that one run, or run scripts as `powershell -ExecutionPolicy Bypass -File scripts\<name>.ps1`.

## Finding projects

**`roots: ...` is `MISSING`, or `0 repos found`**
The folders in `roots` do not exist, or hold no git clones within two levels. Open the **Setup** tab and press *Scan this computer*, or set `roots` in `data/config.json` to the folder that contains your clones. A clone with no commits yet is skipped.

**A project is missing from the list**
It may be deeper than two levels below a root, have no commits, or be set to `"ignore": true` under `repos`. Add its parent folder to `roots`.

**Tasks say `Cancelled: this project is no longer on disk`** (or `is ignored in the config`)
The project was deleted, moved or set to `ignore`, so its open tasks were cancelled rather than left waiting forever. They can be retried once it is back.

## Engines and providers

**`engine claude: \`claude\` is not installed or not on PATH`**
Install it (see [Engines](engines-and-providers.md#claude-code)) and open a new terminal so the new `PATH` is seen. If autobots runs as a service, the service's `PATH` must include the CLI's folder too (see [Running 24/7](multiple-computers.md#running-247)).

**A CLI engine is paused with "not signed in"**
Run the CLI once yourself (`claude`, `codex` or `agy`) and sign in. autobots checks again after a while, or restart it.

**`provider <id>: ... (auth)`**
The key is wrong or revoked. Paste a new one on the **Providers** tab. `(quota)` means the free allowance or credit ran out; it is retried after an hour.

**`missing <VAR>`**
That variable is not set in the environment, `.env` or `data/keys.json`. Keys added to `.env` need a restart.

**`plugin <file>: ...`**
A file in `data/plugins/` failed to load. The message says why. Everything else keeps working.

**Every engine is paused**
All accounts behind the CLI engines are at 100% of a usage window, or a monthly cap was reached. The **Providers** tab shows which, and when it resets. Adding a provider key gives the `api` engine something to run on meanwhile.

## Tasks

**Nothing runs**
Look for, in order: the runner is paused (the header says so; resume it), the project's **Run tasks** switch is off, the tasks are in the **inbox** waiting for approval (`autoqueue` or `scout.autoQueue` is `false`; press *Approve all*), or no engine is available (`npm run doctor`).

**Only one task runs at a time**
Check `concurrency` and `perRepo` in `data/config.json`. Merges to one project's default branch are always one at a time, by design.

**A task is `blocked`**
Its attempts ran out. Open it: **Ask AI about this task** explains what went wrong, and the log shows every attempt (`node src/cli.ts why <id>` from a terminal). Then reword it and press **Retry**, or press **Copy prompt** and finish it with another AI ([recipe](use-cases.md#finish-a-stuck-task-with-another-ai)).

**A change was delivered to a branch, not merged**
That is deliberate when the project has no checks, when the checks already fail on the default branch, when the project's **Merge** switch is off, or when the default branch is protected. The task says which. **Merge to main** on the task merges it once you are happy.

**A task failed with `conflict`**
Someone pushed to the same lines first. autobots retries from the newest default branch by itself.

**`reply JSON did not parse`** (goals and scouts)
A model's answer could not be read, even after repairing the usual mistakes. autobots asks the next provider once more. The raw replies are kept in `data/replies/` (the newest 50) so you can see what the model sent; `it was cut off` means the model stopped mid-answer.

**Screenshots are missing**
A `preview` needs Edge or Chrome installed. A failed screenshot never fails the task.

## The dashboard and the API

**`bad_host` (403)**
The request's `Host` is not loopback and no token is set. Open http://127.0.0.1:4790 rather than the computer's name or IP, or set a token.

**`csrf` (403)**
A `POST` was sent without the `x-autobots: 1` header. The dashboard sends it; your scripts must too.

**`autobots is not running on port 4790. Start it with: npm run up`**
`add`, `goal`, `tasks` and the other task commands talk to the running server. Start it first, or pass `--port` if it runs on another port.

**Another computer does not show up**
Both need the same token and a non-loopback `host`. If the **Computers** tab says it is probably a firewall, allow TCP 4790 and UDP 4791. Across subnets or VPNs, add it by address. See [Multiple computers](multiple-computers.md).

## Still stuck?

Search the [issues](https://github.com/AldeRoberge/autobots/issues), or open a new one with the output of `npm run doctor` (it holds no keys) and the steps that lead to the problem.
