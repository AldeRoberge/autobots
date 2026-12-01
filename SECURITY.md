# Security policy

autobots runs AI coding agents on your computer, with access to your repositories and API keys, so we take security reports seriously.

## Reporting a vulnerability

Please **do not open a public issue**. Report it privately through GitHub instead:
[Report a vulnerability](https://github.com/AldeRoberge/autobots/security/advisories/new).

Include what you found, how to reproduce it, and what an attacker could do with it. You should get a first answer within a week. Once a fix is out, we are happy to credit you in the advisory.

## Supported versions

Only the latest commit on `main` gets security fixes.

## Good to know

- The dashboard listens on `127.0.0.1` by default. Listening on other addresses (`"host": "0.0.0.0"`) requires a token, and the server refuses to start without one.
- API keys live in `data/keys.json` and `.env`, both gitignored. They are never sent to the browser or written to logs.
- Agents work in their own git worktrees, never in your checkouts, and diffs are scanned for secrets before they are committed.
- The optional hosted dashboard ([docs/hosting.md](docs/hosting.md)) is read only and behind Google sign-in.
