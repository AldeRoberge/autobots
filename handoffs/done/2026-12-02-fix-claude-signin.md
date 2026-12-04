---
status: done
completed: 2026-12-02T23:19:32Z
---

# Fix "Cannot access 'done' before initialization" on Claude sign-in

- **Task**: Signing in a Claude account from the dashboard (Add account, or Sign in on the Subscriptions tab) opened the browser and the callback page said "Signed in", but the dialog showed "Cannot access 'done' before initialization" and no account was added.
- **Status**: fixed, with a regression test; `npm run check` passes (656 tests). In a PR.
- **Key decisions**: `signIn()` calls its `open` callback synchronously, before it returns its promise, so `Accounts.beginSignIn` read `done` in its temporal dead zone. The callback now resolves on the next microtask, after `done` is assigned. That error also rejected `signIn()` before the code exchange, so no token was saved, though the local callback server still answered the browser.
- **Files touched**: `src/accounts.ts`, `test/accounts.test.ts` (full flow: page shown, browser callback, token exchange, tokens.json, account listed with its usage).
- **Next steps**: Alexandre restarts autobots after the merge and signs in each account again.
- **Open questions / blockers**: none.
