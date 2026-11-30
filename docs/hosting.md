# Hosted read-only dashboard (optional)

autobots runs on your computer and its dashboard lives at `http://127.0.0.1:4790`. If you also want to glance at it from your phone or another network, you can publish a **read-only copy** to a domain you own. It is entirely optional and **off by default**: nothing is deployed and nothing leaves your computer until you set it up.

## How it works

- A small Cloudflare Worker (`worker/`) serves the dashboard at `https://<your-domain>/autobots`. The rest of your domain is untouched.
- Each computer that runs autobots with `publish` set pushes a snapshot of its `/api/state` to `PUT /autobots/ingest` with a bearer token (`src/publish.ts`), on changes and at least every 5 minutes, never more than every 2 minutes (the Workers KV free plan allows 1,000 writes a day). LAN addresses of other computers are removed first.
- The Worker keeps one snapshot per computer in KV and shows them merged: one card per computer, every task marked with where it runs. A computer silent for 15 minutes shows as offline.
- **Read only.** Every write (new task, pause, retry, chat) answers 403, and task logs and screenshots stay on your computer.
- **Private.** Google sign-in, only for addresses in `ALLOWED_EMAILS`. The UI files are only served after sign-in. You can add Cloudflare Access in front as a second lock.

## What you need

- A domain on Cloudflare (any plan, the free one works).
- Node and `npx wrangler login` done once on the computer that deploys.
- A Google OAuth client (Web application). The deploy script walks you through it.
- Windows PowerShell for the deploy script (`scripts/deploy-worker.ps1`). On Linux or macOS, use `pwsh` (PowerShell 7).

## Set it up

1. Tell autobots where the copy lives. In `.env` at the repo root (or the environment):

   ```sh
   AUTOBOTS_SITE_URL=https://example.com/autobots
   ```

   The path must be `/autobots`. The Cloudflare zone is guessed from the host (`dash.example.com` gives `example.com`). If that guess is wrong, for example with `example.co.uk`, set `AUTOBOTS_ZONE=example.co.uk` too.

2. Deploy:

   ```powershell
   powershell -ExecutionPolicy Bypass -File scripts\deploy-worker.ps1 -Guide
   ```

   The script finds or creates the KV namespace `autobots-snapshot`, writes the routes and namespace id into the gitignored `worker/wrangler.local.toml` (the repo never changes), deploys, and sets only the secrets the Worker is missing:

   | secret | where it comes from |
   | --- | --- |
   | `INGEST_TOKEN` | generated, and saved with the site URL as `publish` in `data/config.json`, so the runner starts pushing |
   | `SESSION_SECRET` | generated |
   | `ALLOWED_EMAILS` | `publish.allowedEmails` in `data/config.json`, else the email of your Cloudflare login |
   | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | the newest `client_secret*.json` in your Downloads folder, `-ClientJson <path>`, or pasted |

   With `-Guide`, it opens the Google console with the redirect URI (`https://<your-domain>/autobots/auth/callback`) on your clipboard and waits for the downloaded client JSON. Google only lets you add redirect URIs in its console, so that one step is yours.

3. Restart autobots. It starts pushing, and `https://<your-domain>/autobots` shows your dashboard after sign-in.

Other options: `-DryRun` changes nothing, `-Rotate` replaces the secrets (signs everyone out), `-NoPull` deploys what is checked out without pulling.

## Keeping it up to date

Once a site URL is known (from `AUTOBOTS_SITE_URL`, or `publish.url` after the first deploy), every `run.bat` start checks whether `worker/` or `ui/` changed since the last deploy (`data/worker-deploy.json`) and redeploys before starting. It never prompts and never blocks the start. Turn it off with `AUTOBOTS_SKIP_DEPLOY=1`.

## Several computers

Copy the `publish` block from one computer's `data/config.json` to the others. Each one then pushes its own snapshot to the same Worker.

## Optional second lock

Add a Cloudflare Access application for `<your-domain>/autobots*`, with a Bypass policy for `/autobots/ingest` (the Worker still requires `INGEST_TOKEN` there).

## Turning it off

Remove `publish` from `data/config.json` and `AUTOBOTS_SITE_URL` from `.env`, then restart autobots. To delete the Worker itself: `cd worker && npx wrangler delete --name autobots-dashboard`.
