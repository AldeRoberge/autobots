#!/usr/bin/env bash
# Installs the coding-agent CLIs autobots can drive on Linux and macOS: Claude Code, Gemini CLI, Qwen Code, Codex CLI,
# opencode, Aider. (scripts/install-harnesses.ps1 is the Windows one.) Safe to re-run; one tool failing never stops the others.
#
# Detection: for each tool it looks on PATH and in the usual install folders, and runs it to prove it works, so a tool that
# is installed but not on PATH is reported as such instead of being installed twice. After an install it runs it again.
#
#   scripts/install-harnesses.sh                     install what is missing
#   scripts/install-harnesses.sh --update            also upgrade what is installed
#   scripts/install-harnesses.sh --only aider,gemini
#   scripts/install-harnesses.sh --check             only report; installs nothing
#   scripts/install-harnesses.sh --user-only         never uses sudo or a package manager: npm tools go to ~/.local
#                                                    when the global npm folder is not writable. The dashboard's
#                                                    "Install now" button runs this.
#
# Nothing here asks for API keys: run "npm run onboard" (or the dashboard's Setup tab) for those.
# Exit code: 0 all good, 1 something missing or failed, 2 bad arguments. Works with the bash 3.2 that macOS ships.
set -u

ONLY='' UPDATE=0 CHECK=0 USER_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --only | -Only) ONLY=$(printf '%s' "${2:-}" | tr 'A-Z' 'a-z' | tr -d ' '); shift ;;
    --only=*) ONLY=$(printf '%s' "${1#*=}" | tr 'A-Z' 'a-z' | tr -d ' ') ;;
    --update | -Update) UPDATE=1 ;;
    --check | -Check) CHECK=1 ;;
    --user-only | -UserOnly) USER_ONLY=1 ;;
    --no-guide | -NoGuide) ;; # accepted for parity with the Windows script; there is no guide here
    -h | --help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done

if [ -t 1 ] && [ -z "${NO_COLOR:-}" ] && [ "${TERM:-}" != dumb ]; then
  C_OK=$'\e[32m' C_WARN=$'\e[33m' C_BAD=$'\e[31m' C_DIM=$'\e[90m' C_HEAD=$'\e[1;36m' C_OFF=$'\e[0m'
else
  C_OK='' C_WARN='' C_BAD='' C_DIM='' C_HEAD='' C_OFF=''
fi
# "WARNING:" is the prefix the dashboard looks for to explain a failed install in one line.
warn() { printf '%sWARNING: %s%s\n' "$C_WARN" "$1" "$C_OFF" >&2; }
section() { printf '\n%s== %s%s\n' "$C_HEAD" "$1" "$C_OFF"; }

LOCAL_BIN="$HOME/.local/bin"
# Where the tools' own installers and npm/uv put things, so a tool installed but not yet on PATH is still found.
EXTRA_DIRS="$LOCAL_BIN:$HOME/.npm-global/bin:$HOME/.cargo/bin:/opt/homebrew/bin:/usr/local/bin"
NPM_PREFIX=$(npm prefix -g 2>/dev/null)
[ -n "$NPM_PREFIX" ] && EXTRA_DIRS="$EXTRA_DIRS:$NPM_PREFIX/bin"
export PATH="$PATH:$EXTRA_DIRS"

# name|command|label|how to install. "manual" tools are reported but not installed by this script.
HARNESSES='claude|claude|Claude Code|claude
gemini|gemini|Gemini CLI|npm:@google/gemini-cli
qwen|qwen|Qwen Code|npm:@qwen-code/qwen-code
codex|codex|Codex CLI|npm:@openai/codex
opencode|opencode|opencode|npm:opencode-ai
aider|aider|Aider|aider
antigravity|agy|Antigravity CLI|manual'

# Runs "$@" with a time limit (seconds in $T), without needing coreutils' timeout (macOS has none).
with_timeout() {
  "$@" &
  local pid=$! n=0
  while kill -0 "$pid" 2>/dev/null; do
    if [ $n -ge $((T * 10)) ]; then kill -KILL "$pid" 2>/dev/null; wait "$pid" 2>/dev/null; return 124; fi
    sleep 0.1; n=$((n + 1))
  done
  wait "$pid"
}

# Sets FOUND_PATH and VERSION; returns 0 when the tool runs.
probe() {
  FOUND_PATH=$(command -v "$1" 2>/dev/null) VERSION=''
  [ -n "$FOUND_PATH" ] || return 1
  local out
  out=$(T=30 with_timeout "$FOUND_PATH" --version </dev/null 2>&1) || return 2
  VERSION=$(printf '%s\n' "$out" | grep -m1 -Eo '[0-9]+\.[0-9]+[0-9A-Za-z.+-]*' || true)
  return 0
}
# True when $1 is on the PATH the user's shells see (not the one this script extended).
on_user_path() { case ":$ORIG_PATH:" in *":$1:"*) return 0 ;; esac; return 1; }
ORIG_PATH=${PATH%%":$EXTRA_DIRS"}

online() {
  if command -v curl >/dev/null 2>&1; then curl -fsS -m 8 -o /dev/null https://registry.npmjs.org/ 2>/dev/null
  else node -e 'fetch("https://registry.npmjs.org/",{signal:AbortSignal.timeout(8000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))' 2>/dev/null
  fi
}
fetch_script() {
  if command -v curl >/dev/null 2>&1; then curl -fsSL "$1"
  elif command -v wget >/dev/null 2>&1; then wget -qO- "$1"
  else warn "neither curl nor wget is installed, so $1 cannot be downloaded."; return 1
  fi
}

install_npm() {
  command -v npm >/dev/null 2>&1 || { warn 'npm is missing. Install Node.js 22.18 or later (https://nodejs.org), then run this again.'; return 1; }
  local prefix
  prefix=$(npm prefix -g 2>/dev/null)
  # A system Node (apt, dnf) puts global packages in a root-owned folder. Use the user's own ~/.local instead of sudo.
  if [ -n "$prefix" ] && [ -w "$prefix/lib" -o -w "$prefix" ] && { [ ! -d "$prefix/bin" ] || [ -w "$prefix/bin" ]; }; then
    npm install -g --no-fund --no-audit "$1"
  else
    echo "  The global npm folder ($prefix) is not writable, so $1 goes to ~/.local instead."
    npm install -g --no-fund --no-audit --prefix "$HOME/.local" "$1"
  fi || { warn "npm install $1 failed."; return 1; }
}
install_claude() { fetch_script https://claude.ai/install.sh | bash || { warn 'the Claude Code installer failed.'; return 1; }; }
update_claude() { claude update; }
ensure_uv() {
  command -v uv >/dev/null 2>&1 && return 0
  echo '  uv (the Python tool installer Aider needs) is missing; installing it into ~/.local/bin.'
  fetch_script https://astral.sh/uv/install.sh | env UV_NO_MODIFY_PATH=1 sh || { warn 'the uv installer failed.'; return 1; }
  command -v uv >/dev/null 2>&1 || { warn 'uv was installed but cannot be found.'; return 1; }
}
install_aider() { ensure_uv && uv tool install --force --python 3.12 --with pip aider-chat || { warn 'uv tool install aider-chat failed.'; return 1; }; }
update_aider() { ensure_uv && uv tool upgrade aider-chat; }

do_install() { # $1 = how, $2 = 1 for an update
  case "$1" in
    claude) if [ "$2" = 1 ]; then update_claude; else install_claude; fi ;;
    aider) if [ "$2" = 1 ]; then update_aider; else install_aider; fi ;;
    npm:*) if [ "$2" = 1 ]; then install_npm "${1#npm:}@latest"; else install_npm "${1#npm:}"; fi ;;
  esac
}

MODE='Install what is missing'
[ $UPDATE = 1 ] && MODE='Install what is missing, update the rest'
[ $CHECK = 1 ] && MODE='Check only, nothing is installed'
printf '%sautobots: coding-agent CLIs%s  %s(%s, %s)%s\n' "$C_HEAD" "$C_OFF" "$C_DIM" "$MODE" "$(uname -s)" "$C_OFF"

if [ -n "$ONLY" ]; then
  for n in $(printf '%s' "$ONLY" | tr ',' ' '); do
    printf '%s\n' "$HARNESSES" | cut -d'|' -f1 | grep -qx "$n" || warn "Ignoring unknown name: $n"
  done
  printf '%s\n' "$HARNESSES" | cut -d'|' -f1 | grep -qxE "$(printf '%s' "$ONLY" | tr ',' '|')" ||
    { echo "Nothing matches --only. Choose from: $(printf '%s\n' "$HARNESSES" | cut -d'|' -f1 | tr '\n' ' ')"; exit 2; }
fi

IS_ONLINE=1
if [ $CHECK = 0 ] && ! online; then
  IS_ONLINE=0
  warn 'No internet connection (could not reach registry.npmjs.org). Only detection will run; installs are skipped.'
fi

ROWS='' EXIT=0 NOT_ON_PATH=0
while IFS='|' read -r name cmd label how; do
  if [ -n "$ONLY" ]; then case ",$ONLY," in *",$name,"*) ;; *) continue ;; esac; fi
  probe "$cmd"; st=$?
  if [ $st = 0 ]; then result='already installed'; on_user_path "$(dirname "$FOUND_PATH")" || result='installed, but not on PATH'
  elif [ $st = 2 ]; then result='found but does not run'
  else result='missing'
  fi

  need_install=0 need_update=0
  [ $st != 0 ] && need_install=1
  [ $st = 0 ] && [ $UPDATE = 1 ] && need_update=1
  if [ "$how" = manual ]; then
    if [ $need_install = 1 ]; then result='not installed (install it yourself)'; fi
  elif [ $CHECK = 0 ] && [ $((need_install + need_update)) -gt 0 ]; then
    if [ $IS_ONLINE = 0 ]; then
      [ $need_install = 1 ] && result='FAILED: offline'
    else
      if [ $need_install = 1 ]; then section "Installing $label"; else section "Updating $label"; fi
      do_install "$how" "$need_update"; rc=$?
      hash -r
      probe "$cmd"; st=$?
      if [ $st = 0 ]; then
        if [ $need_install = 1 ]; then result='installed now'; elif [ $rc = 0 ]; then result='updated'; else result='update failed (old version still works)'; fi
        on_user_path "$(dirname "$FOUND_PATH")" || result="$result, not on PATH"
      elif [ $st = 2 ]; then result='FAILED: installed but does not run'
      else result='FAILED: not found after install'
      fi
    fi
  fi
  case "$result" in FAILED* | missing | 'found but does not run') EXIT=1 ;; esac
  case "$result" in *'not on PATH'*) NOT_ON_PATH=1 ;; esac
  ROWS="$ROWS$label|$result|${VERSION:--}|${FOUND_PATH:--}
"
done <<EOF
$HARNESSES
EOF

echo
printf '%s%-18s %-40s %-14s %s%s\n' "$C_DIM" TOOL RESULT VERSION WHERE "$C_OFF"
printf '%s' "$ROWS" | while IFS='|' read -r label result version where; do
  [ -n "$label" ] || continue
  case "$result" in FAILED* | missing | 'found but does not run') c=$C_BAD ;; *'not on PATH'* | *'update failed'* | *yourself*) c=$C_WARN ;; *) c=$C_OK ;; esac
  printf '%-18s %s%-40s%s %-14s %s%s%s\n' "$label" "$c" "$result" "$C_OFF" "$version" "$C_DIM" "${where/#$HOME/~}" "$C_OFF"
done
echo

if [ $NOT_ON_PATH = 1 ]; then
  printf '%sSome tools are not on PATH yet. Add this line to ~/.bashrc, ~/.zshrc or your shell profile, then open a new terminal:%s\n' "$C_WARN" "$C_OFF"
  echo '  export PATH="$HOME/.local/bin:$PATH"'
  echo 'autobots itself finds them without that.'
fi
if [ $EXIT = 0 ]; then printf '%sAll selected tools are ready.%s\n' "$C_OK" "$C_OFF"
else printf '%sSome tools are not ready. Read the messages above, fix the cause, and run this again; finished tools are skipped.%s\n' "$C_BAD" "$C_OFF"
fi
[ $USER_ONLY = 1 ] || echo 'Next: sign in to each tool once (run it, e.g. "claude"), and add API keys with "npm run onboard".'
exit $EXIT
