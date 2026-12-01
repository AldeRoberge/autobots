# Multiple computers and running 24/7

## One dashboard for several computers

Each computer runs its own autobots, with its own projects, engines and tasks. Link them and every dashboard shows them all: one card per computer with what its agents are working on, and every task marked with the computer it runs on.

### Linking computers on the same network

1. **Pick one shared token** and use it on every computer, either as an environment variable (`AUTOBOTS_TOKEN=...` in your shell or in `.env`) or in `data/config.json`. Any long random string works:

   ```sh
   node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"
   ```

2. **Listen on the network** on each computer you want to reach:

   ```json
   { "host": "0.0.0.0", "token": "the-shared-token", "name": "desktop" }
   ```

   autobots refuses to start on a non-loopback address without a token.

3. **That is all.** Within about 10 seconds each computer appears on the others' **Computers** tab by itself.

How it works: every autobots that listens beyond loopback sends a small UDP broadcast on port **4791** every few seconds. Before a computer is added it must answer a challenge that proves it knows the same token (an HMAC of a random nonce). The token itself is never sent to a computer that has not proved it.

- A computer with a **different token** is listed under *Add a computer*, with a link to add it with its token.
- A computer that answers the broadcast but not over HTTP is reported as a **likely firewall block**. Allow the dashboard port (TCP 4790) and UDP 4791.
- **Remove** on a card forgets a computer for good (it goes in `ignoredPeers`).
- `"discovery": false` turns the broadcasts off.

### Linking computers by address

When discovery cannot work (another subnet, a VPN, a network that blocks broadcasts), type the other computer's address, for example `192.168.1.20`, under *Add a computer* on the **Computers** tab. The port defaults to 4790 and the shared token is used unless you give another. The list is saved as `peers` in `data/config.json`:

```json
{
  "peers": [
    { "name": "laptop", "url": "http://192.168.1.20:4790" },
    { "name": "build-box", "url": "http://10.0.0.5:4790", "token": "a-different-token" }
  ]
}
```

Peers are read every 5 seconds through `GET /api/summary`. Their tasks are not copied: you manage each computer's tasks from that computer's dashboard.

### Opening a dashboard from another device

With `host` set to `0.0.0.0`, open `http://<computer address>:4790` from a phone or another computer on the same network. The first visit asks for the token once and remembers it in a cookie for a year. On a phone, the sections move to a tab bar at the bottom.

> Do not expose the port to the internet. The token is the only lock, and the connection is plain HTTP. To see your dashboards from anywhere, publish a read-only copy instead (see [Hosting](hosting.md)), or reach your network through a VPN such as Tailscale or WireGuard.

## Running 24/7

autobots does its best work while you are away, so start it with your computer. Run it as the user who owns your projects: git credentials, `gh` and the engine CLIs are all per user. Keep the computer from sleeping, or autobots sleeps with it.

### Windows

The included script registers a logon task that starts autobots with no console window and restarts it if it stops:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\install-autostart.ps1
```

Output goes to `data\autostart.log`. `-Remove` undoes it. For a tray icon with quick actions:

```powershell
powershell -STA -ExecutionPolicy Bypass -WindowStyle Hidden -File scripts\tray.ps1
```

### macOS and Linux

The included script registers autobots to start at login and restart if it stops: a LaunchAgent (`com.autobots.runner`) on macOS, a systemd user service (`autobots.service`) on Linux. It uses the `node` and `PATH` of the terminal you run it from, so your engine CLIs are found.

```sh
scripts/install-autostart.sh            # install, or replace
scripts/install-autostart.sh --dry-run  # show what it would write
scripts/install-autostart.sh --remove   # undo it
```

Output goes to `data/autostart.log`. On Linux, `systemctl --user status autobots` shows it, and `loginctl enable-linger "$USER"` keeps it running while you are logged out. To keep a Mac awake while plugged in, turn on *Prevent automatic sleeping when the display is off* in System Settings > Battery > Options (or Energy Saver).

<details>
<summary>Doing it by hand</summary>

#### macOS

Create `~/Library/LaunchAgents/com.autobots.runner.plist`, replacing both paths with your own (`which node` gives the first):

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>com.autobots.runner</string>
  <key>ProgramArguments</key>
  <array>
    <string>/opt/homebrew/bin/node</string>
    <string>src/cli.ts</string>
    <string>up</string>
  </array>
  <key>WorkingDirectory</key><string>/Users/you/code/autobots</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>/Users/you/code/autobots/data/autostart.log</string>
  <key>StandardErrorPath</key><string>/Users/you/code/autobots/data/autostart.log</string>
</dict>
</plist>
```

Then load it:

```sh
mkdir -p ~/code/autobots/data
launchctl load ~/Library/LaunchAgents/com.autobots.runner.plist
```

`PATH` must include the folders of `git`, `gh` and your engine CLIs, because launchd starts with almost nothing on it. To stop it: `launchctl unload ~/Library/LaunchAgents/com.autobots.runner.plist`.

#### Linux

A systemd user service. Create `~/.config/systemd/user/autobots.service`:

```ini
[Unit]
Description=autobots runner
After=network-online.target

[Service]
WorkingDirectory=%h/code/autobots
ExecStart=/usr/bin/env node src/cli.ts up
Restart=always
RestartSec=10
# Folders of node, git, gh and your engine CLIs (npm global installs, nvm, ~/.local/bin).
Environment=PATH=%h/.local/bin:%h/.npm-global/bin:/usr/local/bin:/usr/bin:/bin

[Install]
WantedBy=default.target
```

Then:

```sh
systemctl --user daemon-reload
systemctl --user enable --now autobots
loginctl enable-linger "$USER"   # keep it running when you are logged out
journalctl --user -u autobots -f # follow its output
```

With nvm, put the full path of that Node version in `ExecStart` instead (`which node` shows it).

</details>

## Stopping cleanly

`Ctrl+C` (or `SIGTERM`, which systemd and launchd send) finishes writing the state before exiting. Tasks that were running go back to the queue on the next start without using up an attempt, a deploy that was cut short is picked up again, and leftover worktrees are removed.

## Steering linked computers from one dashboard

Once computers are linked, you do not have to open each one's dashboard. On the **Tasks** tab the other computers' tasks are listed under yours, one box per computer, with the same filters. Each task has the buttons that computer would accept for it right now (Approve, Retry, Cancel, Merge). The **Computers** tab has **New task** and **Pause** / **Resume** on each other computer's card.

How it works: your computer sends the request to the other one with that computer's token (`POST /api/peers/act`), and that computer does it under its own rules, so a task still can't be merged when its checks fail. It reads their tasks from `GET /api/peer/feed` every 5 seconds. An offline computer shows its last known list without buttons, and nothing is queued for later: an action sent to a computer that cannot be reached fails with a message.

- Only these requests are forwarded: approve, cancel, retry, merge and priority on a task, approve everything in the inbox, pause or resume, and create a task. Everything else, such as removing computers or changing settings, stays on the computer itself.
- The shared token now lets any linked computer control the others. Link only computers you trust, and keep them off the internet.
- The [hosted copy](hosting.md) stays read-only. Actions are not sent through it.
