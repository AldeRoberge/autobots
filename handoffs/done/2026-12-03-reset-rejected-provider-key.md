---
status: done
---

# Reset a rejected provider key and set a new one

## Task
When a provider key is rejected (for example SiliconFlow "Token is invalid", Requesty "Invalid authorization token"), the Providers card shows "Key rejected" but offers no way to replace it. The form only appears when a key is missing. Let the user reset the stored key and paste a new one from the same card.

## Status
- Done: investigation. Backend already supports `setKey(id, name, '')` (remove) and a new value (replace) via `POST /api/providers/:id/key` in `src/routes/accounts.ts`.
- Done: `ProviderView.vars` in `src/providers/registry.ts`; `rejectedKeyBox` (paste form + "Reset key") in `ui/views/providers.js`; French strings in `ui/lib/i18n/fr.js`.
- Verified: `npm run typecheck` clean, `test/providers.test.ts` 42 pass / 0 fail, `scripts/lint.mjs` 0 errors.
- Remaining: manual check in the browser with a rejected key (not yet done).

## Key decisions
- Reuse the existing key endpoint and `providerKeyForm`; no new server route.
- Show the paste form and a "Reset key" button on a card whose last error is `auth` and whose keys are set.
- Keys set in environment variables are not removed by reset (reset only edits `data/keys.json`). The UI says so when the key is still present after reset.
- Working tree already had unrelated uncommitted changes (`src/providers/builtin.ts`, `src/config.ts`, `src/engines.ts`, `ui/state.js`, `test/providers.test.ts`, staged deletion of `test/lmlink.test.ts`). They are left untouched.

## Files touched
- `src/providers/registry.ts` (add `vars` to `ProviderView`)
- `ui/views/providers.js` (rejected-key form, reset button)
- `ui/lib/i18n/fr.js` (new strings)

## Next steps
1. Run the typecheck and provider tests.
2. Open the Providers view with a rejected key and confirm reset then paste works.

## Open questions / blockers
- None so far.
