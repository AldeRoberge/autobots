#!/usr/bin/env bash
# First-time setup on Linux and macOS (setup.bat is the Windows one): installs the coding-agent CLIs autobots can drive
# (Claude Code, Codex and others), then installs dependencies, runs the doctor and the setup walkthrough (folders and keys).
#   ./setup.sh            install what is missing
#   ./setup.sh --update   also upgrade what is installed
#   ./setup.sh --check    only report; installs nothing
set -u
cd "$(dirname "$0")" || exit 1
bash scripts/install-harnesses.sh "$@"
RC=$?
case " $* " in *' --check '* | *' -Check '*) exit $RC ;; esac
npm install --no-fund --no-audit || RC=1
npm run doctor
# Folders to watch and API keys, step by step. Only in a real terminal; the dashboard's Setup tab does the same.
if [ -t 0 ] && [ -t 1 ]; then npm run onboard; fi
echo
echo '  Start autobots with: ./run.sh'
exit $RC
