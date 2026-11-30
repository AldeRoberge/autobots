#!/bin/sh
# Container entrypoint: prepares the data folder, git identity and token, then runs `node src/cli.ts "$@"`.
# A first argument that names a program on PATH (e.g. `sh`, `claude`, `gh`) is run as is instead.
set -e
# Files written in your mounted repos should not be world-writable.
umask 022

DATA="${AUTOBOTS_HOME:-/data}"
mkdir -p "$DATA"

# Listening on anything but loopback needs a token. If none was given, make one once and keep it in config.json.
if [ -z "$AUTOBOTS_TOKEN" ] && [ "${AUTOBOTS_HOST:-127.0.0.1}" != "127.0.0.1" ] && [ "${AUTOBOTS_HOST}" != "localhost" ]; then
  node -e '
    const fs = require("fs"), path = require("path"), crypto = require("crypto");
    const f = path.join(process.argv[1], "config.json");
    let c = {};
    if (fs.existsSync(f)) { try { c = JSON.parse(fs.readFileSync(f, "utf8")); } catch { process.exit(0); } }
    if (typeof c.token === "string" && c.token) process.exit(0);
    c.token = crypto.randomBytes(24).toString("hex");
    fs.writeFileSync(f + ".tmp", JSON.stringify(c, null, 2) + "\n");
    fs.renameSync(f + ".tmp", f);
    console.log("autobots: no AUTOBOTS_TOKEN was set, so one was made and saved in config.json:");
    console.log("  " + c.token);
    console.log("  Paste it into the dashboard when it asks, or set AUTOBOTS_TOKEN in .env to choose your own.");
  ' "$DATA"
fi

# autobots commits its own work, so git needs a name and an email. Take them from the environment, else a neutral default.
if ! git config --global user.name >/dev/null 2>&1; then
  git config --global user.name "${GIT_AUTHOR_NAME:-autobots}"
fi
if ! git config --global user.email >/dev/null 2>&1; then
  git config --global user.email "${GIT_AUTHOR_EMAIL:-autobots@localhost}"
fi

# Let git push and gh use the GitHub token when one is given.
if [ -n "$GH_TOKEN$GITHUB_TOKEN" ] && command -v gh >/dev/null 2>&1; then
  gh auth setup-git >/dev/null 2>&1 || true
fi

# `up`, `doctor`, `add …` and other autobots commands go to the CLI; a program name such as `sh`, `claude` or `gh` runs as is.
if [ $# -eq 0 ]; then set -- up; fi
if command -v "$1" >/dev/null 2>&1; then
  exec "$@"
fi
exec node /app/src/cli.ts "$@"
