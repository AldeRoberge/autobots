# Development

Thanks for helping. This page gets you from a fresh clone to a pull request.

## Set up in one command

You need Node 22.18 or newer and Git, on Windows, macOS or Linux.

```sh
git clone https://github.com/AldeRoberge/autobots
cd autobots
npm run setup
```

`npm run setup` checks your Node and Git, installs the dependencies, then runs the lint, the typecheck and the tests, and tells you what to fix if something fails. `npm run setup -- --quick` skips the tests. It never touches `data/`.

Then start a dev copy that restarts whenever you save a source file:

```sh
npm run dev
```

### Keep your real setup safe while you work

If you also use autobots for real on the same computer, give the dev copy its own data folder and port, so it never touches your tasks or pushes to your projects:

```sh
node --watch src/cli.ts up --home ./data-dev --port 4800
```

Then point `roots` in `data-dev/config.json` at a folder of throwaway clones, and set `"deliver": "branch"` so nothing is pushed.

## Everyday commands

| Command | What it does | Time |
| --- | --- | --- |
| `npm run check` | Lint, typecheck and tests, in that order. Run it before you push. | ~30 s |
| `npm run lint` | Conflict markers, `.only(` in tests, syntax of plain JS files, JSON validity, every relative link and `#anchor` in the docs, and that every config key is documented in [configuration.md](configuration.md). | ~1 s |
| `npm run typecheck` | `tsc` over `src/`, `test/` and `worker/src/`. Nothing is emitted: Node runs the `.ts` files directly. | ~5 s |
| `npm test` | Every `test/*.test.ts` with Node's built-in test runner. | ~20 s |
| `node --test test/runner.test.ts` | One test file. Add `--test-name-pattern "merge"` to run only matching tests. | |
| `npm run doctor` | What this computer can use: engines, providers, project folders. | |

CI runs the same checks.

## How the code is laid out

[ARCHITECTURE.md](../ARCHITECTURE.md) explains how the pieces fit together. In short:

| Path | What is there |
| --- | --- |
| `src/cli.ts` | The command line: every command and its help. |
| `src/runner.ts` | The scheduler: picks tasks, runs attempts, retries, scouts, goals. |
| `src/attempt.ts`, `src/verify.ts`, `src/merge.ts`, `src/deploy.ts` | One attempt: worktree, engine, checks, delivery, deploy. |
| `src/engines.ts` | The engines (`claude`, `codex`, `antigravity`, `api` and custom) and the built-in agent's tools. |
| `src/providers/` | The provider registry, the built-in providers, the OpenAI-compatible client and plugin loading. |
| `src/server.ts`, `src/routes/`, `src/views.ts` | The HTTP server, the API's route tables, and the views it serves. |
| `src/store.ts`, `src/types.ts` | The state in `data/state.json` and its types. |
| `src/config.ts` | `data/config.json`: defaults and validation. |
| `src/discover.ts`, `src/onboarding.ts` | Finding projects and reading task files; the Setup tab. |
| `src/codeindex.ts`, `src/mcp.ts`, `src/tools.ts` | The local code search index and its MCP server. |
| `src/accounts.ts`, `src/usage.ts`, `src/spend.ts` | Subscription accounts, usage windows, spend caps. |
| `src/lan.ts`, `src/publish.ts` | Finding other computers; pushing to the hosted copy. |
| `ui/` | The dashboard: plain HTML, CSS and JavaScript modules (`app.js`, `views/`, `panels/`, `dialogs/`, `shell/`, `lib/`), no build step. `npm run typecheck` checks them too (`tsconfig.ui.json`). |
| `worker/` | The optional Cloudflare Worker that serves a read-only copy of the dashboard. |
| `scripts/` | Windows launchers and installers (`.ps1`), the dev setup and lint (`.mjs`). |
| `test/` | Tests. `test/kit.ts` builds throwaway git repos and a runner with a fake engine. |

## Conventions

- **TypeScript that Node can run as is.** Only erasable syntax (`erasableSyntaxOnly`): no `enum`, no `namespace`, no parameter properties. Import local files with their `.ts` extension.
- **No new runtime dependencies** unless there is no reasonable alternative. autobots currently has none; the dev dependencies are `typescript` and `@types/node`.
- **Every OS.** Use `node:path` (`join`, `delimiter`) rather than `/` or `;`, and `which()` from `src/util.ts` to find commands. Windows-only features (toasts, *Install now*, the `.ps1` scripts) must be skipped cleanly elsewhere.
- **Tests with the change.** A bug fix comes with a test that fails without it. Tests use real git in temporary folders and a fake engine; they never call a real model or the network.
- **Docs with the change.** A new config key goes in [configuration.md](configuration.md) (the lint checks it), a new command in [cli-and-api.md](cli-and-api.md), a new error in [troubleshooting.md](troubleshooting.md).
- **Plain words in the UI.** Messages say what happened and what to do next, in full sentences.

## Pull requests

1. Fork, then create a branch from `main`.
2. Make the change, with tests and docs.
3. `npm run check`.
4. Open a pull request that says what changed and why, and how you checked it.

## CI

Every pull request and every push to `main` runs [`.github/workflows/ci.yml`](../.github/workflows/ci.yml):

| Job | Where | What |
| --- | --- | --- |
| `check` | GitHub-hosted Ubuntu, Windows and macOS with Node 22, plus Ubuntu with Node 24 | lint, typecheck, tests; on Windows also that every `.ps1` script parses |
| `worker` | GitHub-hosted Ubuntu | the Cloudflare Worker bundles (`wrangler deploy --dry-run`) |

While the repository is private, the same checks run on the maintainer's self-hosted Windows runner instead (set up with `start-runner.bat`), and never for pull requests from forks. Once it is public, only the hosted runners are used.

A newer push to the same pull request cancels the run in progress.

## The hosted dashboard Worker

`worker/` is a separate package with its own dependencies:

```sh
cd worker
npm ci
npx wrangler dev                                   # run it locally
npx wrangler deploy --dry-run --outdir dist        # what CI checks
```

Its tests live with the others (`test/worker.test.ts`).

## Releases

See [Releasing](releasing.md).
