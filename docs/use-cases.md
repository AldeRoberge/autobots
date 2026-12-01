# Use cases and recipes

Each recipe starts from a real situation, shows what to type or configure, and says what happens next. Configuration goes in `data/config.json` (create it if it is not there; every key is optional). The full list of keys is in [Configuration](configuration.md).

*[Version française](fr/use-cases.md)*

- [Fix one thing, now](#fix-one-thing-now)
- [Work through a backlog with a task file](#work-through-a-backlog-with-a-task-file)
- [Make the same change in every project](#make-the-same-change-in-every-project)
- [Review everything before it lands](#review-everything-before-it-lands)
- [Let autobots fix your broken CI](#let-autobots-fix-your-broken-ci)
- [Deploy every merge, and fix failed deploys](#deploy-every-merge-and-fix-failed-deploys)
- [See a UI change before you merge it](#see-a-ui-change-before-you-merge-it)
- [A monorepo, or checks autobots cannot guess](#a-monorepo-or-checks-autobots-cannot-guess)
- [Run on free or local models only](#run-on-free-or-local-models-only)
- [Wake up to improvements](#wake-up-to-improvements)
- [Finish a stuck task with another AI](#finish-a-stuck-task-with-another-ai)
- [Keep autobots away from some projects](#keep-autobots-away-from-some-projects)
- [Put a ceiling on spending](#put-a-ceiling-on-spending)
- [Writing tasks that succeed](#writing-tasks-that-succeed)

---

## Fix one thing, now

*You found a bug and you know where it is. You do not want to stop what you are doing.*

Type it in the box at the top of the dashboard and pick the project, or:

```sh
node src/cli.ts add my-app "Dates in the export are off by one day for users west of UTC. The bug is in src/export/csv.ts, which uses getDate() instead of getUTCDate(). Fix it and add a test with a UTC-5 date."
```

The HTTP API also takes a priority (1 high, 3 low) and a specific engine:

```sh
curl -X POST http://127.0.0.1:4790/api/tasks -H "content-type: application/json" -H "x-autobots: 1" \
  -d '{ "repo": "my-app", "prompt": "…", "priority": 1, "engine": "codex" }'
```

Follow it with `node src/cli.ts tasks`, or open it on the **Tasks** tab to watch the engine's log live. When it is done, `node src/cli.ts why <id>` explains every attempt.

## Work through a backlog with a task file

*You keep a to-do list in the repo and would like it to shrink by itself.*

Put unchecked Markdown items in `TASKS.md`, `docs/TASKS.md` or `TODO.md` on the project's default branch:

```markdown
# Tasks

- [ ] Add a --json flag to `mytool list` that prints the same rows as JSON (p1)
- [ ] The settings page forgets the theme on reload. Save it to localStorage
      and read it back on start. Add a test for the round trip.
- [ ] Translate the error messages in src/errors.ts to French !low
- [x] Already done, ignored
```

- Each `- [ ]` item becomes one task. Lines indented under it are part of the same task.
- End the first line with `(p1)`, `(p2)`, `(p3)`, `!high` or `!low` to set its priority (default 2).
- Only the default branch is read, as it is on `origin`. Uncommitted edits are not picked up until you push them.
- autobots never edits the task file itself. Tick the box yourself, or ask for it in the task.

Want to approve each one first? With `"autoqueue": false`, file tasks wait in the **inbox** until you press *Approve* (or *Approve all*).

## Make the same change in every project

*Node 18 is end of life and it is in a dozen workflows across your repos.*

A **goal** is one request for all your projects. autobots asks a model, project by project, whether that project needs the change, and creates a task only where it does.

```sh
node src/cli.ts goal "Every GitHub Actions workflow that uses Node 18 should use Node 22. Change only the node-version values; leave everything else alone."
```

Or pick *All projects* in the box at the top of the dashboard. The goal shows each project as planned (with its task), skipped (with the reason), or failed. Other ideas for goals:

- "Every project with a package.json should have an `engines.node` field matching the Node version its CI uses."
- "Replace the deprecated `request` package with `fetch` wherever it is used."
- "Each README should have a one-line description at the top that matches the GitHub description."

Projects with their **Goals** switch off on the **Projects** tab are always skipped.

## Review everything before it lands

*You like the idea, but you are not ready to let anything push to `main`.*

```json
{
  "deliver": "pr",
  "autoqueue": false,
  "scout": { "autoQueue": false }
}
```

- `deliver: "pr"`: every finished change is opened as a pull request (GitHub projects with `gh` signed in), or kept on a local `autobots/<id>` branch otherwise. Use `"branch"` to never push at all.
- `autoqueue: false`: tasks found in task files wait in the inbox for your approval.
- `scout.autoQueue: false`: the same for ideas autobots comes up with by itself.

When you trust it with one project, turn that project's **Merge** switch on, on the **Projects** tab. A delivered branch or pull request can be merged later with **Merge to main** in the task's panel: it is rebased, checked again and pushed.

## Let autobots fix your broken CI

*A workflow on `main` went red overnight.*

With `gh` installed and signed in, this is on by default (`"ci": true`). When the latest run of a workflow on a project's default branch fails, autobots reads the failure and queues a fix task with the log in it. The fix goes through the same checks as any other task.

- Turn it off for one project with its **CI fixes** switch, or `"repos": { "my-app": { "ci": false } }`.
- Turn it off everywhere with `"ci": false`.
- Deploy workflows are left to the deploy flow below.

## Deploy every merge, and fix failed deploys

*Your site deploys from a GitHub Actions workflow named "Deploy". You want to know when a merge breaks production, and ideally have it fixed.*

```json
{
  "repos": {
    "website": {
      "deploy": {
        "workflow": "Deploy",
        "healthUrl": "https://example.com/health",
        "timeoutMinutes": 20,
        "maxFixes": 2
      }
    }
  }
}
```

After each merge, autobots finds the workflow run for that commit, follows it to the end, then polls `healthUrl` until it answers. If the deploy fails, it queues a high-priority fix task with the log, and that fix is merged as soon as its checks pass, so it is deployed in turn. After `maxFixes` failed fixes in a row it stops and asks you.

No workflow? Use a command, run in a clean checkout of the merged commit:

```json
"deploy": { "command": "npm run deploy", "healthUrl": "https://example.com" }
```

Every field is in [Configuration: deploy](configuration.md#deploy).

## See a UI change before you merge it

*Tests pass, but you want to see the page.*

```json
{
  "repos": {
    "website": {
      "preview": { "command": "npm run dev", "url": "http://localhost:5173", "waitMs": 30000 }
    }
  }
}
```

After the checks pass, autobots starts `command` in the finished worktree, waits for `url` to answer, and takes a 1280x900 screenshot with headless Edge or Chrome. The picture is shown on the task. A failed screenshot never fails the task.

## A monorepo, or checks autobots cannot guess

autobots detects checks on its own: the `typecheck`, `lint` and `test` scripts in `package.json`, `pytest`, `go test` and `cargo test`. When that is not right, say exactly what to run:

```json
{
  "repos": {
    "platform": {
      "verify": ["pnpm -r build", "pnpm -r test", "dotnet test backend/Backend.sln"]
    }
  }
}
```

Every command must pass for a change to be merged. A project with no checks at all is never merged straight to the default branch: its changes stay on a branch or pull request.

## Run on free or local models only

*You do not want to pay for anything.*

autobots' own agent (the `api` engine) runs on any OpenAI-compatible provider and fails over between them. Give it a few free-tier keys on the **Setup** or **Providers** tab, then keep only that engine:

```json
{ "engines": { "order": ["api"] } }
```

A model on your own machine works too. Start [LM Studio](https://lmstudio.ai)'s local server (it listens on `http://localhost:1234/v1`), load a coding model, and the `lmstudio` provider picks it up with no key. Other ports or hosts: set `LMSTUDIO_BASE_URL` in `.env`.

Free tiers are small. Expect slower, simpler work than with Claude Code or Codex, and keep tasks narrow. See [Engines and providers](engines-and-providers.md).

## Wake up to improvements

*You would like autobots to find useful work by itself while you sleep.*

That is **scouting**, on by default. When a project is idle, three personas (a product thinker, a UX designer and a power user) each propose changes a user would notice, then score each other's proposals on value, risk and effort. Only a proposal that is valuable, low-risk and agreed on becomes a task. Renames, file moves, housekeeping and anything that needs a person are refused before the vote.

- The **Ideas** tab lists every proposal with its scores. **Veto** one and it never becomes a task (and scouts are told about it next time).
- Limit it: `"scout": { "maxPerDay": 5, "repoHours": 24 }`.
- Keep it off a project with its **Ideas** switch, or everywhere with the scout toggle on the dashboard (`POST /api/scout`).

## Finish a stuck task with another AI

*A task is blocked, and you would rather finish it yourself, or in a chat window on another computer.*

Open the task and press **Copy prompt**. The prompt carries everything autobots learned (the request, the failures, the checks) and asks the AI to end its commit message with:

```text
Autobots-Task: <task id>
```

Push the fix however you like: straight to `main`, to a branch, or in a pull request. Every 5 minutes autobots looks for that line, runs the project's checks on that commit, and closes the task when they pass. Can the other AI reach your runner? Then it can report right away:

```sh
curl -X POST -H "x-autobots: 1" "http://127.0.0.1:4790/api/tasks/<task id>/done?commit=<sha>"
```

## Keep autobots away from some projects

```json
{
  "repos": {
    "client-secret-project": { "ignore": true },
    "old-experiment": { "scout": false, "ci": false }
  }
}
```

`ignore` hides the project completely. For finer control use the six switches per project on the **Projects** tab: Ideas, Goals, Task files, CI fixes, Run tasks (pause the project) and Merge. The project name is its folder name, or `parent/folder` when two clones share a name.

## Put a ceiling on spending

On the **Providers** tab, *Set a cap* writes `data/limits.json`:

```json
{ "monthlyUsd": { "total": 100, "claude": 60 }, "warnPercent": 80 }
```

A reached cap pauses the engines it covers until the first of next month; free engines are never capped. Separately, when every account behind an engine is at 100% of a usage window (for example Claude's 5-hour window), that engine pauses until the window resets and tasks move to the next engine. Details in [Engines and providers](engines-and-providers.md#usage-limits-and-spend-caps).

## Writing tasks that succeed

The engine starts from your words and the code, nothing else. The tasks that land on the first try:

- **Say what is wrong and what right looks like.** "The total is wrong" is hard. "The cart total ignores the discount; with a 10% code on a $50 cart it should show $45" is easy.
- **Point at the place** when you know it: a file, a function, an error message.
- **Say how to confirm it.** "Add a test that fails without the fix" makes the change checkable.
- **One change per task.** Three unrelated fixes are three tasks; they run in parallel anyway.
- **Avoid "rewrite", "improve everything" and one-word tasks.** The orchestrator flags vague and bloated tasks, and cancels ones autobots found by itself.
