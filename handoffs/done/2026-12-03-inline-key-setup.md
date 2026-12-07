---
status: done
---

# Handoff: set up provider keys inline in "Configuration requise"

## Task
User (screenshot of the Providers overview, "Configuration requise" card): each card only said
"Add X in data/keys.json or the environment" with a "Obtenir une clé" button. They want to paste the key
right in the card, with no file editing.

## Status
- [x] Paste box on each no-key card in the overview ("Make them better" > "Configuration requise").
- [x] Reuses the existing `POST /api/providers/:id/key` endpoint (saves to data/keys.json, tests the provider).
- [x] `npm run typecheck` passes (server and UI).
- [x] i18n entries added for the new sentence (fr, es).
- [x] Visual check with headless Chromium against the server on port 4790: boxes render for Cerebras,
      Ollama Cloud, ModelScope, SiliconFlow, Requesty, MegaNova, Hugging Face, Pollinations.
- [ ] Not tested with a real key (no key available). Saving a bad key should show the failure toast.
- [ ] The Browser pane refused localhost, and the autobots preview server could not start because port 4790 was in use.
      The check above ran against the server already on 4790.
- [ ] Hosted mode (`S.hosted`) keeps the old text and no paste box; not exercised.

## Key decisions
- Reused `providerKeyForm(p)` from `ui/views/providers.js` (now exported) instead of writing a second form.
- The paste box goes in the overview card (the one the user sees), not only on the provider row further down.
  The earlier handoff `2026-11-30-provider-key-paste.md` only added it to the provider row.
- Hosted mode keeps the old "add it in data/keys.json" text, since the server does not accept keys there.
- The "Get a key" button stays next to the paste box.

## Files touched
- `ui/views/providers.js`: `providerKeyForm` exported.
- `ui/views/providers-overview.js`: imports it; no-key rows get a `form`; the `form` is rendered under the row text.
- `ui/lib/i18n/fr.js`, `ui/lib/i18n/es.js`: pattern entry for "Paste {0} below. It is saved to data/keys.json and tested right away.{1}".
- `handoffs/2026-12-03-inline-key-setup.md` (this file).

## Next steps
1. Paste a real key in one card and confirm it saves, the card moves to "Working well", and the toast shows.
2. Paste a bad key and confirm the failure toast.
3. Check the French and Spanish text. The "Free tier: ..." part stays English because it is data from the provider list.

## Open questions / blockers
- Should keys entered in the UI be stored in data/keys.json, as the current endpoint does? (Assumed yes.)
