# How it works

## The short version

```text
 you / a task file / a goal / failing CI / a scout
                    │
                    ▼
        ┌──────── queue ────────┐
        │  priority, then your  │
        │  project order        │
        └───────────┬───────────┘
                    ▼
   fresh git worktree on autobots/<task id>
                    │
                    ▼
   engine writes the change (Claude Code, Codex, …)
                    │
                    ▼
   scan for secrets and conflict markers
                    │
                    ▼
   run the project's checks ──fail──► retry with the failure
                    │                   (then block and tell you)
                  pass
                    ▼
   rebase on the newest main, check again if it moved
                    │
                    ▼
   deliver: merge and push │ pull request │ local branch
                    │
                    ▼
   deploy and watch it (if the project deploys)
```

## Where tasks come from

| Source | How |
| --- | --- |
| `manual` | The dashboard, `node src/cli.ts add`, or `POST /api/tasks`. |
| `goal` | A goal planned across all projects ([recipe](use-cases.md#make-the-same-change-in-every-project)). |
| `file` | An unchecked `- [ ]` item in `TASKS.md`, `docs/TASKS.md` or `TODO.md` on the default branch ([recipe](use-cases.md#work-through-a-backlog-with-a-task-file)). |
| `ci` | A failing GitHub Actions workflow on the default branch (needs `gh`). |
| `deploy` | A deploy that failed after a merge. |
| `checks` | The project's checks already fail on the default branch, so autobots asks for them to be fixed first. |
| `scout` | An idea from scouting, after the personas agreed on it. |
| `todo` | A suggestion made from `TODO`/`FIXME` notes in the code. Always lands in the inbox. |

## A task's life

1. **Queue.** Higher priority first (1 high, 2 normal, 3 low), then projects higher in your order on the **Projects** tab. At most `concurrency` attempts run at once, and `perRepo` in one project.
2. **Worktree.** A fresh worktree on branch `autobots/<task id>`, from the newest `origin/<default branch>`, under `data/wt/`. Your own checkout is never touched.
3. **Engine.** The first engine in the order that is installed, not paused, and has what it needs runs with the task's prompt. Its log is in `data/runs/` and live on the task.
4. **Scan.** Added lines are checked for secret-looking strings (cloud keys, tokens, private keys) and merge-conflict markers. A hit stops the attempt.
5. **Checks.** The project's `verify` commands, or detected ones: `typecheck`, `lint` and `test` scripts from `package.json`, `pytest`, `go test`, `cargo test`. Dependencies are reinstalled only when what gets installed changed.
6. **Failures are compared with the base.** A failing check is also run on the base commit, without the change, and the failing tests are compared one by one. If the change adds no new failure, the failures were already there: the change is delivered as a pull request or branch (never merged), and a `checks` task is queued to make the default branch pass again. Otherwise the check runs once more; a pass then counts as flaky and is noted.
7. **Screenshot** (optional), if the project has a `preview`.
8. **Deliver.** See below.
9. **Clean up.** The worktree is removed. The branch is deleted unless the change was delivered on it.

The engine's work is staged by explicit path, so ignored files such as `node_modules` never reach a commit, and task files are left out.

### When an attempt fails

A failed attempt is retried with the failure in its prompt, up to `maxAttempts` (default 2). If checks are still what fails, the task gets one more **recovery attempt** whose prompt names the failing check, includes its output, says whether the change caused it, and asks for the smallest fix that does not delete, skip or loosen tests. After that the task is **blocked**. Blocked tasks retry by themselves after `retryBlockedMin` minutes, doubling each time, up to 3 times.

Every attempt ends with one outcome: `delivered`, `no-change`, `verify-failed`, `engine-error`, `conflict`, `interrupted` or `cancelled`. A task's status is one of `inbox`, `queued`, `running`, `delivered`, `blocked` or `cancelled`.

## Delivery

| Situation | What happens |
| --- | --- |
| Checks pass, **Merge** is on for the project | Rebased on the newest default branch, checked again if that moved, pushed. Never forced. |
| Checks pass, **Merge** is off | As `deliver` says: a pull request (`pr`) or a local branch (`branch`). |
| The project has no checks | Kept on the `autobots/<id>` branch. Nothing unchecked is merged. |
| Checks already fail on the default branch | Pull request or branch, plus a `checks` task. |
| Rebase conflict with newer work | The attempt ends as `conflict` and is retried from the newest base. |
| The default branch is protected | A pull request (GitHub with `gh`) or the branch. |
| No `origin` remote | A local branch. |

Merges to one project's default branch happen one at a time, so two attempts never race each other's push. A change delivered to a branch or pull request can be merged later with **Merge to main** on the task.

## Safety rules

- **Your checkout is never touched.** autobots fetches from `origin` and adds and removes its own `autobots/<id>` branches. It never changes your working tree.
- **Only checked changes are merged**, and never with a forced push.
- **Engines cannot commit.** The Claude Code engine runs with an allowlist of commands (the project's checks and read-only git); autobots does all staging, committing and pushing itself.
- **Local by default.** The server binds to `127.0.0.1` and rejects requests whose `Host` is not loopback. Listening on anything else requires a token.
- **Holds on misbehaving engines.** Three engine errors in a row pause that engine for 15 minutes. A usage or rate limit pauses it for 30 minutes without counting the attempt.
- **Scouts are capped**: at most `scout.maxPerDay` scout tasks a day (hard ceiling 500), one pass per project every `scout.repoHours`, and `scout.gapMin` minutes between passes.
- **Secrets stay local.** Keys live in `.env` or `data/keys.json`, are never sent to the browser, and never written to a log. `.env` and key files are never indexed for code search.

## The orchestrator

Every 30 minutes a rules-based pass keeps the task list worth running. Each decision names its rule on the task.

- **Triage** of waiting tasks that never started: **vague** (one word, "improve the code"), **bloated** (over 6,000 characters, more than 12 list items, "rewrite everything"), **stale** (waiting over 30 days), **duplicate** (same words as another waiting task in the project), **flood** (more than 15 auto-found tasks waiting in one project). Tasks autobots found by itself are cancelled; tasks you added only get a note. Retry undoes a cancel.
- **TODO/FIXME suggestions**: a file with three or more `TODO`/`FIXME`/`HACK`/`XXX` comments, or any `FIXME`, becomes one suggestion in the inbox. At most three wait per project.

Turn it off with `"orchestrator": false`.

## Scouts and the debate

When a project is idle, three personas read it: a **product thinker** (new or better features), a **UX designer** (confusing screens, missing feedback, unclear errors) and a **power user** (shortcuts, defaults, less waiting). Each proposes up to two changes. Proposals that rename or move files, are pure housekeeping, or need a person are refused before any vote, as is anything you vetoed before.

Then each persona scores the others' proposals on value, risk and effort (1 to 10):

```text
score = average value − 1.2 × average risk − 0.3 × average effort
```

A proposal is accepted with at least two opinions, a score of 2.5 or more, value 6 or more, risk 3 or less (and no single risk score above 5), and effort 7 or less. The best accepted one becomes a priority-3 task.

## Fixes made outside autobots

A blocked task's **Copy prompt** asks the AI that finishes it to add `Autobots-Task: <task id>` to its commit message or pull request. Every 5 minutes autobots looks for that line (on the default branch, in pull requests, and on other branches), runs the project's checks on that commit exactly as for its own attempts, and closes the task when they pass. Turn it off with `"outsideFixes": false`. See the [recipe](use-cases.md#finish-a-stuck-task-with-another-ai).

## Local code search

autobots keeps a local full-text index of every project (`data/index.db`, SQLite, no network, no embeddings), refreshed every 10 minutes. Every engine gets the same tools over it: `search_code`, `list_repos`, `find_files`, `read_repo_file` and `reindex_code`. Claude Code and Codex reach them through an MCP server autobots starts for them; its own agent has them built in. Search it yourself:

```sh
node src/cli.ts search "retry backoff" --repo my-app
```

Turn it off with `"codeIndex": false`.
