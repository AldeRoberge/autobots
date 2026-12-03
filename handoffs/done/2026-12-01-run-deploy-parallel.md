---
status: done
completed: 2026-12-01T13:00:58Z
---

# run.bat: deploy hosted dashboard in parallel with startup

- **Task**: `run.bat` blocked on the Cloudflare deploy before starting the local dashboard. Start the UI while the deploy runs.
- **Status**: Done in scripts/run.ps1 (parses; not run end to end). run.sh (bash) not changed.
- **Key decisions**: Deploy launches via Start-Process with output redirected to temp logs; result is printed after the dashboard opens. The interactive sign-in setup prompt moved after that, since it needs the deploy finished.
- **Files touched**: scripts/run.ps1
- **Next steps**: Run run.bat with a changed ui/ to confirm; mirror in run.sh if wanted.
- **Open questions**: none
