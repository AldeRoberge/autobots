---
status: done
completed: 2026-12-03T00:49:35Z
---

# Subscriptions tab: Cursor, Codex and Antigravity

- **Task**: Alex asked to add Cursor, Codex and Antigravity to the Subscriptions page, which only showed Claude accounts, handled the same way Claude is.
- **Status**: done on branch `claude/project-thread-qcyyrr`, draft PR opened. `npm run check` passes (lint, typecheck, 671 tests). Checked in a browser with hand-entered sample accounts for all four providers (desktop light, phone dark, Edit list dialog); no console errors.
- **Key decisions**:
  - No new data source: the rows come from the Accounts watcher like Claude's (Codex: ChatGPT 5-hour + Weekly windows; Cursor: Billing cycle; Antigravity: `data/manual.json`). OpenAI API accounts are spend, not subscriptions, and stay off this tab.
  - Each subscription is judged by its main window (`mainWindow`): Claude 7-day, Codex Weekly, Cursor Billing cycle (a calendar month back from its reset), Antigravity its weekly-looking manual window, else monthly, else first. The field is still called `weekly` to keep the shape; `period` says week/month for the wording.
  - `expected` in `data/subscriptions.json` is now `{provider, email}`; a bare string still means Claude, so old files keep working. `POST /api/subscriptions/expected` takes `{expected: [...]}` or the old `{emails: [...]}` (Claude only).
  - The hero and emails cover all subscriptions together; `providers` in the view gives a per-provider summary (chips in the hero, a heading per provider group). Email dedupe keys for Claude are unchanged so nothing already sent goes out again; other providers' keys carry the provider.
  - Hosted copy aliases are per provider ("Cursor subscription 1").
- **Files touched**: `src/subscriptions.ts`, `src/usagemail.ts`, `src/routes/accounts.ts`, `src/server.ts`, `ui/views/usage.js`, `ui/app.css`, `ui/shell/render.js`, `test/subscriptions.test.ts`, `test/server.test.ts`, `docs/engines-and-providers.md`, `docs/configuration.md`.
- **Next steps**: Alex reviews the PR; after merge, use Edit list to add the Codex/Cursor/Antigravity addresses, sign in Cursor/Codex via Add account, and add Antigravity numbers to `data/manual.json` with the email as `label`.
- **Open questions / blockers**: Antigravity has no usage API, so its numbers are hand-entered. French/Spanish strings for the tab are still not translated (same as before).
