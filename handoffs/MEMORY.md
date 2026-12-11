# Lessons

Mistakes earlier agents already paid for, grouped by topic, newest first. Read the topic you are about to touch.
Add one line only for something new: `YYYY-MM-DD <agent>: what went wrong, what to do instead.`
A lesson seen three times moves into the "This project" section of AGENTS.md (or into a script that prevents it) and leaves this file.

## General
2026-12-09 claude: the main checkout had 9 unstaged files from another session; work in a `git worktree` from `origin/main` instead of touching them.
2026-12-11 claude: starting a demo server on the real repo list queues auto tasks in the user's repos; set AUTOBOTS_ROOTS to an empty folder first.
