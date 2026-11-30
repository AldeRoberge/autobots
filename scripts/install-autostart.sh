#!/usr/bin/env bash
# Starts autobots at login on Linux (a systemd user service) and macOS (a LaunchAgent), restarting it if it stops.
# Output goes to data/autostart.log. (scripts/install-autostart.ps1 is the Windows one.)
#   scripts/install-autostart.sh             install (or replace)
#   scripts/install-autostart.sh --remove    remove
#   scripts/install-autostart.sh --dry-run   show what would be written, change nothing
set -eu
REMOVE=0 DRY=0
for a in "$@"; do
  case "$a" in
    --remove | -Remove) REMOVE=1 ;;
    --dry-run | -DryRun) DRY=1 ;;
    *) echo "Unknown option: $a" >&2; exit 2 ;;
  esac
done
ROOT=$(cd "$(dirname "$0")/.." && pwd)
LOG="$ROOT/data/autostart.log"
NODE=$(command -v node || true)
# The service starts with a bare PATH: give it the user's one, so engines (claude, codex, git, gh) are found.
SVC_PATH="$HOME/.local/bin:$PATH"

case "$(uname -s)" in
  Darwin)
    LABEL=com.autobots.runner
    PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
    if [ $REMOVE = 1 ]; then
      if [ -f "$PLIST" ]; then
        [ $DRY = 1 ] || { launchctl unload "$PLIST" 2>/dev/null || true; rm -f "$PLIST"; }
        echo "Removed the $LABEL login item."
      else echo "There is no $LABEL login item."; fi
      exit 0
    fi
    [ -n "$NODE" ] || { echo 'node was not found on PATH.' >&2; exit 1; }
    xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }
    CONTENT="<?xml version=\"1.0\" encoding=\"UTF-8\"?>
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">
<plist version=\"1.0\">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$(xml "$NODE")</string><string>src/cli.ts</string><string>up</string></array>
  <key>WorkingDirectory</key><string>$(xml "$ROOT")</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$(xml "$SVC_PATH")</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>60</integer>
  <key>StandardOutPath</key><string>$(xml "$LOG")</string>
  <key>StandardErrorPath</key><string>$(xml "$LOG")</string>
</dict>
</plist>"
    if [ $DRY = 1 ]; then echo "Would write $PLIST:"; echo "$CONTENT"; exit 0; fi
    mkdir -p "$(dirname "$PLIST")" "$ROOT/data"
    launchctl unload "$PLIST" 2>/dev/null || true
    printf '%s\n' "$CONTENT" >"$PLIST"
    launchctl load -w "$PLIST"
    echo "Registered. autobots runs now and at every login; log: $LOG"
    echo "Remove it with: scripts/install-autostart.sh --remove"
    ;;
  Linux)
    UNIT=autobots.service
    DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
    if [ $REMOVE = 1 ]; then
      if [ -f "$DIR/$UNIT" ]; then
        [ $DRY = 1 ] || { systemctl --user disable --now "$UNIT" 2>/dev/null || true; rm -f "$DIR/$UNIT"; systemctl --user daemon-reload; }
        echo "Removed the $UNIT user service."
      else echo "There is no $UNIT user service."; fi
      exit 0
    fi
    [ -n "$NODE" ] || { echo 'node was not found on PATH.' >&2; exit 1; }
    command -v systemctl >/dev/null 2>&1 || { echo 'systemctl was not found. Start "node src/cli.ts up" from your desktop'"'"'s autostart settings instead.' >&2; exit 1; }
    # systemd unit values: quote paths that may hold spaces; % is systemd's specifier character.
    q() { printf '"%s"' "$(printf '%s' "$1" | sed -e 's/%/%%/g' -e 's/"/\\"/g')"; }
    CONTENT="[Unit]
Description=autobots runner
After=network-online.target

[Service]
WorkingDirectory=$(q "$ROOT")
Environment=$(q "PATH=$SVC_PATH")
ExecStart=$(q "$NODE") src/cli.ts up
Restart=on-failure
RestartSec=60
StandardOutput=append:$LOG
StandardError=append:$LOG

[Install]
WantedBy=default.target"
    if [ $DRY = 1 ]; then echo "Would write $DIR/$UNIT:"; echo "$CONTENT"; exit 0; fi
    mkdir -p "$DIR" "$ROOT/data"
    printf '%s\n' "$CONTENT" >"$DIR/$UNIT"
    systemctl --user daemon-reload
    systemctl --user enable --now "$UNIT"
    echo "Registered. autobots runs now and at every login; log: $LOG"
    echo "Status: systemctl --user status autobots   Remove: scripts/install-autostart.sh --remove"
    echo "To keep it running while you are logged out: loginctl enable-linger \"$USER\""
    ;;
  *)
    echo "This script supports Linux and macOS. On Windows use scripts/install-autostart.ps1." >&2
    exit 1
    ;;
esac
