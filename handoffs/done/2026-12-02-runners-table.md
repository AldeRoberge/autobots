---
status: done
---

# Handoff: GitHub runners as a table with Start buttons

- **Task**: On the Computers tab, the "GitHub runners" line was a run-on, comma-separated list colored red/green. Replace it with a clean table (one row per runner, status dot, Start button on every runner that is not running), working for this computer and linked computers, EN/FR/ES, dark/light, phone width.
- **Status**: done. Table, Start/Try again buttons, background start with progress in the machine reading, FR/ES strings, tests (test/machine.test.ts). lint, typecheck and the full suite pass. Screenshots in project files under `runners-table/`.
- **Key decisions**:
  - Start the runner's own service (Windows `Start-Service`, Linux `systemctl start`, macOS `launchctl start`) rather than start-runner.bat: the service is what is shown, it exists for every repo (not only autobots), and it does not need the private runner-tools repo.
  - Windows: when the plain start is refused for lack of rights, retry elevated (a UAC prompt on that PC, up to 2 minutes). Linux falls back to `sudo -n`.
  - The start runs in the background (POST answers 202 at once) and its progress lives in the machine reading (`runners[].start`), so it shows the same way for linked computers, whose forwarded calls time out after 15 s.
- **Files touched**: src/machine.ts, src/routes/core.ts, src/peers.ts, ui/views/computers.js, ui/app.css, ui/lib/dom.js, ui/lib/i18n/{fr,es}.js, test/machine.test.ts
- **Next steps**: none planned. Untested on a real Windows PC: if `Start-Service` errors are worded differently there, widen `DENIED` in src/machine.ts.
- **UI notes**: the owner prefix (`AldeRoberge/`) shows only when repo runners have more than one owner; the runner's machine name shows only for organization runners (it is in the tooltip otherwise).
- **Open questions / blockers**: none.
