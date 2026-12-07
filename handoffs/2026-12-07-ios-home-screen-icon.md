# Handoff: iOS home screen name and icon

- **Task**: Alex reported that adding the web app to the iOS home screen shows the name "Autobots" and a letter tile instead of a real icon, and asked for the name "Chess" with an appropriate icon.
- **Status**: Done in this PR: the Autobots dashboard now ships PNG home-screen icons (iOS ignores SVG touch icons, which caused the letter tile). Open: whether the name should really become "Chess" (see below).
- **Key decisions**:
  - Kept the robot artwork and the "Autobots" name for now. The Chess app (AldeRoberge/Chess, alderoberge.com/chess) is a separate project that already sets "Chess XP" and a knight touch icon, so renaming this dashboard to "Chess" looked like a possible mix-up; asked Alex to confirm.
  - PNGs are rendered from `ui/icon.svg` with headless Chromium (180, 192, 512), opaque and full-bleed so iOS can round the corners.
  - The Worker serves the icons without a session, since iOS fetches the touch icon without cookies and the sign-in page links it.
- **Files touched**: `ui/index.html`, `ui/manifest.webmanifest`, `ui/apple-touch-icon.png`, `ui/icon-192.png`, `ui/icon-512.png`, `worker/src/handler.ts`, `test/worker.test.ts`.
- **Next steps**: Redeploy the Worker (`scripts/deploy-worker.ps1`), then remove and re-add the home screen shortcut on the phone (iOS caches the icon). If Alex confirms "Chess", change `apple-mobile-web-app-title`, the manifest names and the icons.
- **Open questions**: Did Alex mean the Autobots dashboard or the Chess app?
