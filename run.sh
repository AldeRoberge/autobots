#!/usr/bin/env bash
# autobots launcher for Linux and macOS (run.bat is the Windows one). Run it from a terminal:
#   ./run.sh          stop any older autobots, start fresh, open the dashboard
#   ./run.sh keep     reuse a running autobots instead of restarting it
#   ./run.sh check    checks and live status only; starts nothing
#   ./run.sh doctor   full environment report
# Works with the bash 3.2 that macOS ships.
set -u
cd "$(dirname "$0")" || exit 1
ROOT=$(pwd)
CMD=${1:-start}
case "$CMD" in start | keep | check | doctor) ;; *)
  echo "Unknown command \"$CMD\". Use: ./run.sh [start|keep|check|doctor]" >&2
  exit 2
  ;;
esac

# ---- look ----------------------------------------------------------------------------------
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-}" != dumb ]; then
  C_OK=$'\e[32m' C_WARN=$'\e[33m' C_BAD=$'\e[31m' C_DIM=$'\e[90m' C_CYAN=$'\e[36m' C_BLUE=$'\e[34m' C_OFF=$'\e[0m'
else
  C_OK='' C_WARN='' C_BAD='' C_DIM='' C_CYAN='' C_BLUE='' C_OFF=''
fi
line() { printf '  %s%s%s %s' "$2" "$1" "$C_OFF" "$3"; if [ -n "${4:-}" ]; then printf '  %s%s%s\n' "$C_DIM" "$4" "$C_OFF"; else echo; fi; }
ok() { line '[ ok ]' "$C_OK" "$1" "${2:-}"; }
warn() { line '[warn]' "$C_WARN" "$1" "${2:-}"; }
bad() { line '[FAIL]' "$C_BAD" "$1" "${2:-}"; }
skip() { line '[skip]' "$C_DIM" "$1" "${2:-}"; }
step() { printf '\n  %s> %s%s\n' "$C_CYAN" "$1" "$C_OFF"; }
stop_run() {
  echo
  bad "$1"
  [ -n "${2:-}" ] && printf '         %snext:%s %s\n' "$C_WARN" "$C_OFF" "$2"
  echo
  exit 1
}

banner() {
  echo
  printf '%s' "$C_CYAN"
  cat <<'ART'
             _        _           _
  __ _ _   _| |_ ___ | |__   ___ | |_ ___
 / _` | | | | __/ _ \| '_ \ / _ \| __/ __|
| (_| | |_| | || (_) | |_) | (_) | |_\__ \
 \__,_|\__,_|\__\___/|_.__/ \___/ \__|___/
ART
  printf '%s' "$C_OFF"
  echo '  Turns tasks into verified, delivered code changes across your repos.'
  printf '  %s%s%s\n' "$C_DIM" '------------------------------------------------------------------' "$C_OFF"
}

open_url() {
  if [ "$(uname -s)" = Darwin ]; then open "$1" >/dev/null 2>&1 &
  elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$1" >/dev/null 2>&1 &
  else return 1
  fi
  printf '  %sOpened %s%s\n' "$C_DIM" "$1" "$C_OFF"
}

# True when something listens on 127.0.0.1:$1. bash's /dev/tcp works on Linux and macOS.
port_busy() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# ---- start ----------------------------------------------------------------------------------
banner

step 'Checking this machine'
command -v node >/dev/null 2>&1 || stop_run 'Node.js was not found on PATH.' 'Install Node.js 22.18 or later (https://nodejs.org, or your package manager), then run ./run.sh again.'
NODE_VERSION=$(node --version 2>/dev/null)
node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' ||
  stop_run "Node $NODE_VERSION is too old for autobots." 'Install Node.js 22.18 or later, then run ./run.sh again.'
ok 'Node.js' "$NODE_VERSION"

command -v git >/dev/null 2>&1 || stop_run 'git was not found on PATH. autobots needs it to create worktrees.' 'Install git with your package manager (macOS: xcode-select --install), then run ./run.sh again.'
ok 'git' "$(git --version | sed 's/^git version *//')"

for t in 'claude|engine: runs tasks with Claude Code' 'codex|engine: runs tasks with Codex' 'gemini|engine: runs tasks with Gemini CLI' 'gh|opens pull requests when a branch cannot be merged'; do
  name=${t%%|*} note=${t#*|}
  if command -v "$name" >/dev/null 2>&1; then ok "$name" "$note"; else skip "$name" "not installed; $note"; fi
done

# Config, token and port come from <home>/config.json (AUTOBOTS_HOME, else data/), read by node so JSON parsing is exact.
# Prints: port, slots, token, config state, git folders, ignored folders (tab-separated).
INFO=$(node -e '
const fs = require("fs"), path = require("path");
const home = process.env.AUTOBOTS_HOME || path.join(process.argv[1], "data");
let cfg = null, state = "missing";
try { cfg = JSON.parse(fs.readFileSync(path.join(home, "config.json"), "utf8")); state = "ok"; } catch (e) { if (e.code !== "ENOENT") state = "bad"; }
cfg = cfg || {};
let port = Number(cfg.port) || 4790; if (port < 1 || port > 65535) port = 4790;
let token = process.env.AUTOBOTS_TOKEN || "";
if (!token) try { const m = /^\s*AUTOBOTS_TOKEN\s*=\s*(.*?)\s*$/m.exec(fs.readFileSync(path.join(process.argv[1], ".env"), "utf8")); if (m) token = m[1].replace(/^["\x27]|["\x27]$/g, ""); } catch {}
if (!token) token = cfg.token || "";
let n = 0, ignored = 0;
for (const root of Array.isArray(cfg.roots) ? cfg.roots : []) {
  let dirs = []; try { dirs = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
  for (const d of dirs) {
    if (!d.isDirectory() || !fs.existsSync(path.join(root, d.name, ".git"))) continue;
    if (cfg.repos && cfg.repos[d.name] && cfg.repos[d.name].ignore === true) ignored++; else n++;
  }
}
console.log([port, Number(cfg.concurrency) || 3, token, state, n, ignored].join("\x1f"));
' "$ROOT")
IFS=$'\x1f' read -r PORT SLOTS TOKEN CFG_STATE GIT_N GIT_IGNORED <<EOF
$INFO
EOF
DASHBOARD="http://127.0.0.1:$PORT/"

case "$CFG_STATE" in
  ok) ok 'config' "port $PORT, $SLOTS slots" ;;
  *) warn 'data/config.json not found or unreadable' 'autobots will create defaults on first start.' ;;
esac
if [ -n "$TOKEN" ]; then ok 'access token' 'set; the dashboard asks for it'; else skip 'access token' 'not set; the dashboard is local-only and needs none'; fi
if [ "${GIT_N:-0}" -gt 0 ]; then ok 'git folders' "$GIT_N under your roots, $GIT_IGNORED marked ignored in config"
else warn 'git folders' 'none found under your roots. Pick folders in the dashboard'"'"'s Setup tab or run: npm run onboard'; fi

if [ "$CMD" = doctor ]; then
  step 'Environment report'
  exec node src/cli.ts doctor
fi

# The runner's live summary as a few lines of text, or nothing when it does not answer.
live_status() {
  AB_URL="${DASHBOARD}api/summary" AB_TOKEN="$TOKEN" AB_SLOTS="$SLOTS" node -e '
(async () => {
  const h = { "x-autobots": "1" }; if (process.env.AB_TOKEN) h.authorization = "Bearer " + process.env.AB_TOKEN;
  let s = null;
  for (let i = 0; i < 2 && !s; i++) try { const r = await fetch(process.env.AB_URL, { headers: h, signal: AbortSignal.timeout(5000) }); if (r.ok) s = await r.json(); } catch {}
  if (!s) process.exit(1);
  const slots = Number(process.env.AB_SLOTS) || 3, running = Array.isArray(s.running) ? s.running : [];
  const fill = Math.min(16, Math.round(16 * running.length / Math.max(1, slots)));
  const out = [
    `Slots      [${"#".repeat(fill)}${"-".repeat(16 - fill)}]  ${running.length} of ${slots} busy`,
    `Queued     ${s.queued | 0}`, `Blocked    ${s.blocked | 0}`, `Delivered  ${s.delivered24h | 0} in the last 24 hours`,
    ...running.slice(0, 4).map((t) => `  > ${t.repo}  ${String(t.title).length > 56 ? String(t.title).slice(0, 53) + "..." : t.title}`),
    "",
  ];
  const next = s.paused ? "Paused. Resume it in the dashboard when you want work to continue."
    : s.blocked > 0 ? `${s.blocked} blocked task(s). Open the dashboard to see why and unblock them.`
    : running.length ? `Working on ${running.length} task(s). Nothing needed from you; watch it live in the dashboard.`
    : s.queued > 0 ? `${s.queued} queued, nothing running yet. If that lasts, run: ./run.sh doctor`
    : "Idle. Add work: node src/cli.ts add <repo> \"task\", or type one in the dashboard.";
  console.log([...out, "Next: " + next].join("\n"));
})();'
}
panel() {
  printf '\n  %s.-- %s --%s\n' "$2" "$1" "$C_OFF"
  while IFS= read -r l; do printf '  %s|%s  %s\n' "$2" "$C_OFF" "$l"; done
  printf "  %s'--%s\n\n" "$2" "$C_OFF"
}

# Every running `node src/cli.ts up`, plus whatever owns the dashboard port when it is an autobots process.
# Engine and MCP helpers (`cli.ts mcp`) are not matched on purpose; they end with the runner that started them.
old_runners() {
  {
    pgrep -f 'cli\.ts"? +up( |$)' 2>/dev/null
    if command -v lsof >/dev/null 2>&1; then
      for p in $(lsof -nP -t -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null); do
        ps -o command= -p "$p" 2>/dev/null | grep -q 'cli\.ts' && echo "$p"
      done
    fi
  } | grep -v "^$$\$" | sort -u
}
# A process and everything it started (children first), like taskkill /T.
tree_pids() {
  for c in $(pgrep -P "$1" 2>/dev/null); do tree_pids "$c"; done
  echo "$1"
}

if [ "$CMD" = start ]; then
  step 'Stopping older autobots'
  OLD=$(old_runners)
  if [ -z "$OLD" ]; then ok 'no older copy is running'; fi
  for p in $OLD; do
    started=$(ps -o lstart= -p "$p" 2>/dev/null | sed 's/  */ /g')
    PIDS=$(tree_pids "$p")
    # SIGTERM first: the runner saves its state and stops its engines. Whatever is left after 5 seconds is killed.
    kill -TERM "$p" 2>/dev/null
    for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$p" 2>/dev/null || break; sleep 0.5; done
    # shellcheck disable=SC2086
    kill -KILL $PIDS 2>/dev/null
    ok "stopped autobots (pid $p)" "${started:+started $started}"
  done
  if [ -n "$OLD" ]; then
    for _ in $(seq 1 50); do port_busy "$PORT" || break; sleep 0.2; done
    port_busy "$PORT" && stop_run "Port $PORT is still busy after stopping the old copy." 'Something else may be using it. Set "port" in data/config.json to another number.'
  fi
fi

step 'Checking the port'
if port_busy "$PORT"; then
  LIVE=$(live_status) || stop_run "Port $PORT is in use, but autobots did not answer its status page." 'If autobots is not running, set "port" in data/config.json to another number. Otherwise run ./run.sh again in a moment.'
  ok "autobots is already running on port $PORT"
  printf '%s\n' "$LIVE" | panel 'Live now' "$C_OK"
  [ "$CMD" != check ] && open_url "$DASHBOARD"
  exit 0
fi
ok "port $PORT is free"

if [ "$CMD" = check ]; then
  printf '%s\n' "autobots would start on $DASHBOARD" 'Run ./run.sh with no arguments to start it.' | panel 'Ready' "$C_OK"
  exit 0
fi

# Never deploys the hosted copy (scripts/deploy-worker.ps1 is Windows-only); run.bat does that.
step 'Starting autobots'
node src/cli.ts up &
CHILD=$!
# Ctrl+C here stops autobots: a script's background job ignores SIGINT, so pass it on as SIGTERM (a clean stop).
trap 'kill -TERM "$CHILD" 2>/dev/null' INT TERM HUP

FRAMES='|/-\'
i=0
while ! port_busy "$PORT" && kill -0 "$CHILD" 2>/dev/null && [ $i -lt 166 ]; do
  [ -t 1 ] && printf '\r  %s%s  waiting for the dashboard%s ' "$C_CYAN" "${FRAMES:$((i % 4)):1}" "$C_OFF"
  i=$((i + 1))
  sleep 0.15
done
[ -t 1 ] && printf '\r%70s\r' ''
if ! kill -0 "$CHILD" 2>/dev/null; then
  wait "$CHILD"
  stop_run "autobots stopped while starting (exit code $?)." 'Read the message above, fix it, then run ./run.sh again.'
fi

{
  echo "Dashboard   $DASHBOARD"
  live_status || echo 'Live status is not available yet. The dashboard keeps retrying.'
  echo ''
  echo 'Press Ctrl+C here to stop autobots.'
} | panel 'Running' "$C_OK"
open_url "$DASHBOARD" || true

# `wait` returns early when a trapped signal arrives, so keep waiting until the runner has really exited.
while kill -0 "$CHILD" 2>/dev/null; do wait "$CHILD"; done
wait "$CHILD" 2>/dev/null
RC=$?
echo
printf '  %sautobots stopped.%s\n' "$C_DIM" "$C_OFF"
exit $RC
