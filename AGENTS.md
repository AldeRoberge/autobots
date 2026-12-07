<!-- BEGIN agent-standard v1 -->
<!-- Shared rules for every project. Source: Documents\GitHub\agent-standard\standard\AGENTS.block.md. Do not edit this block here: edit the source and run agent-standard\sync.bat. Project rules go below the END line. -->
# Working rules (every project, every agent)

These rules apply to Claude, Codex, Cursor, ChatGPT and any other agent. The "This project" section below the block adds to them and wins where it is more specific.

## 1. Start of a task
1. Read this file to the end, then the docs the project section names.
2. Read `handoffs/MEMORY.md` (mistakes already paid for) and `handoffs/OPEN.md` (open follow-ups) if they exist.
3. Run `git status` and `git fetch`. Files you did not change belong to another session: never touch, stage or revert them.
4. Open the task's handoff file (section 5) before the first edit, unless it is a one-line fix.
5. An ambiguous request: take the most likely reading, say which one in the reply, and go. Ask only for decisions that are truly mine: money, deleting data, making something public, production secrets.

## 2. Models
- Agents and threads you start: Haiku for searching, reading, summarising and mechanical edits; Sonnet for writing or reviewing code. Never Opus.
- Small tasks stay inline. Never start a second agent to re-check what you just did.

## 3. Git and shipping
Never destroy work:
- Forbidden unless I typed that exact command in this conversation: `git reset --hard`, `git checkout -- <path>` or `git checkout .`, `git restore`, `git clean`, any `git stash`, `git rebase`, any force-push, deleting a branch, `rm -rf` or `Remove-Item -Recurse` on tracked folders.
- Never pull, merge, switch branches or rebase on a dirty tree. Re-read a file just before editing it; if it changed on disk, the new content is the truth.
- Stage files by name, only the ones you changed. Never `git add -A` or `git add .`.
- If work is lost: stop, run nothing that changes the tree, check `git reflog` and `git fsck --lost-found`, and tell me exactly which files.

Land finished work on `main` without asking:
1. Commit small, with a Conventional Commit subject (`feat:`, `fix:`, `docs:`, `chore:`). The handoff file and the changelog line go in the same commit.
2. Integrate: `git fetch origin`, then `git merge --ff-only origin/main`. If that fails, merge `origin/main` and resolve each conflicting file on its own merits. Never take one side wholesale (`--ours`/`--theirs` on everything, "Accept all"). If the project has a sync command (`npm run sync`), use it instead.
3. Run the checks for what you touched (section 4), then push `main`. Never force-push `main`.
4. When you cannot push `main` (cloud session, protected branch): push a branch, open the PR, and merge it yourself as soon as it is mergeable. A finished PR left open is not done.
5. After the push, if `main` deploys: watch the run (`gh run watch`) and report "Live: <subject>" or the failing step. If `main` breaks because of you, fix it on `main` in the same task.
- For parallel work bigger than a small edit, use a git worktree, never a copy of the repo folder. Remove the worktree once merged.

## 4. Verify, in proportion to the change
| Change | Do | Do not |
|---|---|---|
| Copy, rename, a few CSS lines | Patch the source, add the changelog line, commit | Add tests, run the full suite, open a browser, start another agent |
| Logic | Tests next to the code for the new behaviour; run those files and the typecheck | Run the whole suite on every iteration |
| Visual or layout | Look at it once: browser pane or screenshot, phone and desktop widths, light and dark when the app has both | Judge a layout from numbers alone |
| Script I run by hand | Run it, parse-check PowerShell, try the failure path | Hand over an unrun script without saying so |

- Tests assert outcomes (returned values, saved state, rendered text for given data), never that a control or a sentence exists. Delete tests that only lock copy. Never skip or disable a test to get green. No live network calls in tests.
- Known failures listed in the project section are not yours.
- Fix the root cause, and check nearby code for the same bug.
- In the reply, say what you verified and what you could not run. A visual change that could have been looked at, and was not, is not done.

## 5. Handoff and memory (every task)
- One file per task in `handoffs/` (or the folder the project section names): `YYYY-MM-DD-HHMM-<agent>-<slug>.md` (local time; agent = claude, codex, cursor...). Never edit another session's file. Copy `handoffs/TEMPLATE.md` if it exists; otherwise use these headings: Asked, Plan (checkboxes), Decisions, Files touched, Changelog line, Retro (Duration; Verified how; Wasted time on; Faster next time; Perfect? yes/no; Follow-up).
- Create it before the first edit, tick the boxes as you go, and commit it with the work. Keep it under about 40 lines.
- A one-line fix needs no file: add one line to `handoffs/LOG.md` (date, agent, what, files).
- Not perfect: one line in `handoffs/OPEN.md` with the exact command or decision that finishes it. A new lesson: one line in `handoffs/MEMORY.md` under its topic. A lesson seen three times moves into the project section, or better into a script that prevents it, and leaves MEMORY.
- An idea outside the task: one line in `handoffs/OPEN.md` with its evidence. Keep the task moving.
- Never write secrets, tokens or personal data in these files.
- Agent files (`AGENTS.md`, `CLAUDE.md`, `.cursor/rules`) hold standing rules only, and every session loads them: no dated notes, feature history or task logs there. Keep the project section under about 80 lines. History goes in `handoffs/`; long reference goes in `docs/` with a one-line pointer.

## 6. Changelog
Every change I would notice in the product gets one line at the top of the project's changelog (default `CHANGELOG.md`, or the file the project section names), under today's `## YYYY-MM-DD` heading. Write the English line, then `  fr: ...` in Québec French when the product is bilingual. Write for the person using the app: no merges, refactors or CI noise. Only add lines at the top; never reword others. The file uses `merge=union` in `.gitattributes` so parallel additions never conflict.

## 7. Commands I run myself (Windows PowerShell 5.1)
I paste each command into a fresh PowerShell window, so every command:
- starts with `cd "C:\Users\demersa\Documents\GitHub\<repo>";` and chains with `;`, never `&&` or `||`;
- uses Windows paths and `.\` before local scripts (`.\launch.bat`), and PowerShell syntax only (`$env:NAME = 'value'`; no `export`, `$(...)`, heredocs or `~`);
- sits alone in a `powershell` code block, and is the exact command, checked, never a guess. Say when a server must be restarted.

## 8. Scripts I run by hand
- `.ps1` files are ASCII only (PowerShell 5.1 reads BOM-less UTF-8 as ANSI). Set `[Console]::OutputEncoding = [Text.Encoding]::UTF8`.
- A function returns all its output: pipe command output to `Out-Host` and return `[int]$LASTEXITCODE`. `ConvertFrom-Json` returns an array as one object: flatten with `| ForEach-Object { $_ }`.
- Validate every prompt and re-ask on bad input. Make scripts resumable and idempotent, and print the exact re-run command.
- When a run fails, read the output I pasted and fix the root cause in the script.
- Entry points are a `.bat` (`launch.bat`, `setup.bat`) that calls the `.ps1` with `-ExecutionPolicy Bypass`.

## 9. Code and files
- Write and edit files with the Write and Edit tools, never shell heredocs or `python - <<EOF` (they eat `\` and `$`). In JavaScript, never pass `$&`, `$'` or `` $` `` replacement strings to `String.replace`; use a function.
- One source of truth per value: search for every copy before changing a constant, and import instead of copying.
- New modules go in their own small file; split a file before it passes about 400 lines.
- Nothing loose at the root of `C:\Users\demersa\Documents\GitHub` or of a repo: scratch files, logs, `.diff`/`.patch` files and dumps go in the repo's `tmp/` folder (add `tmp/` to `.gitignore` if missing) and are deleted before the task ends. Backups (`.bundle`, zips) live outside the GitHub folder. Every repo folder under GitHub is a git repo.
- Code, names and comments in English. Comment why, not what.

## 10. Language
- Product UI is in Québec French (bilingual apps: French first). READMEs come in pairs: `README.md` in Québec French and `README.en.md` in English, unless the project section says `README.md` is English. Change both together. UI text lives in the project's message or i18n files, never hardcoded.
- Québec typography: no space before `?`, `!` or `;`; a non-breaking space before `:` and inside « »; typographic apostrophes; Québec words (courriel, fin de semaine). Say when a native speaker should check new French.
- Never use em dashes anywhere: UI, docs, commits, replies. Use a comma, colon or parentheses.

## 11. Product and UI
- Simple first, detail on demand. No subtitles, hint paragraphs or on-screen instructions when the UI can speak for itself.
- Hover, press and selection change colour only, never size or position. Design every state: empty, loading, error, success, disabled. Text wraps, never crops.
- Reuse the project's components and tokens; keep every view consistent.
- Every page, tab, filter and open item is in the URL, so a link restores the view.
- Never ship a control for a feature that does not work yet.
- A number says where it comes from and when it was fetched; never show an estimate as confirmed.

## 12. Secrets, privacy and scope
- Secrets live in `.env`, `.dev.vars`, `data/` (gitignored), Worker secrets or GitHub secrets, entered by me. Never in the repo, logs, handoffs or chat.
- Never send private documents to an outside service without my explicit OK.
- A site under alderoberge.com or villevd.ca owns only its own path. Never touch another path or the shared zone.
- Self-hosted runners only on private repos, set up with `github-self-hosted-runner-tools` (`setup-runner.ps1`, `ci-step.sh`), not a per-repo copy.

## 13. Replies
- A few lines: what changed and where (file links), what was verified, what I must decide or run. No essays and no recap of these rules.
- Short informal requests mean: take initiative, choose a sensible default, and say what you chose. "Keep going" means continue without asking.
<!-- END agent-standard -->

## This project

- **What it is:** autobots, a local dashboard that hands AI agents tasks across all repos (Node 22.18+, TypeScript run directly from `src/`, no build step). Open source: `README.md` is English, `README.fr.md` is French.
- **Run:** `cd "C:\Users\demersa\Documents\GitHub\autobots"; node src/cli.ts up` (port 4790; preview config `autobots` in `.claude/launch.json`). `npm start` also opens an external browser.
- **Check:** `cd "C:\Users\demersa\Documents\GitHub\autobots"; npm run typecheck; npm test` (`npm run check` runs both plus lint).
- **Read first:** `ARCHITECTURE.md`, `docs/development.md`.
- Bind to `127.0.0.1` by default; no feature may weaken that.
- Handoffs from before the standard are named `handoffs/YYYY-MM-DD-<slug>.md`; leave them, new ones use the standard name.
- Not without my explicit OK: deploying the hosted Worker to alderoberge.com, making the repo public, rewriting history.
