---
status: done
completed: 2026-12-01T04:06:12Z
---

# Handoff: paste a provider API key on the Providers page

## Task
User (screenshot of the Providers page, SambaNova card): "add way to paste key here". The card only showed
"needs SAMBANOVA_API_KEY in data/keys.json or env" and an "Open API key page" button. Goal: a paste box on the card
that saves the key and tests it. Then, at the user's request, check the paste box in the running app.

## Status
- [x] Server endpoint `POST /api/providers/:id/key` with `{var, value}` (already in repo, `src/routes/accounts.ts`; it saves, probes, returns health and missing).
- [x] Registry `setKey` (`src/providers/registry.ts`), already in repo, used by the endpoint and onboarding.
- [x] Onboarding (setup view) already had a paste form (`ui/views/setup.js`, `suSaveKey`).
- [x] Providers page card (`ui/views/providers.js`): `providerKeyForm(p)` added under the missing-key line. One password box per missing var, "Save and test".
- [x] Typecheck passes, `node --check` passes, provider and model-pick tests pass (40/40). Runner and recovery tests pass when run alone; they failed only when two full test runs ran at once.
- [ ] NOT verified in the browser: the Browser pane refused localhost:4791 ("Policy check in progress", then "navigation denied"). The box has not been seen on screen.

## Key decisions
- My earlier change (in `ui/app.js` and `src/server.ts`) no longer exists: the UI was split into ES modules
  (`ui/views/*.js`) and the endpoint moved to `src/routes/accounts.ts` with the body field named `var`, not `name`.
  So the new paste box is written against the current code, using `var`.
- Reuse the existing endpoint instead of adding one.

## Files touched
- `handoffs/done/2026-11-30-provider-key-paste.md` (this file)
- `ui/views/providers.js` (`providerKeyForm(p)`, rendered under the missing-key line)

## Next steps
1. Open http://localhost:4791/#providers (app started with preview_start "autobots"; it fell back from port 4790) and check the SambaNova card shows the paste box. Saving a bad key should report the failure.
2. Retry the Browser pane if it allows localhost again; otherwise check by hand.

## Open questions / blockers
- Working tree has other people's uncommitted changes (`src/server.ts`, `ui/app.css`, `ui/shell/*`, `docs/*`, and untracked `src/files.ts`, `ui/views/ide.js`, etc.). Do not revert them; only touch providers.js.
- No test key available: a bad key check should fail gracefully; a real key is needed to see "works".
