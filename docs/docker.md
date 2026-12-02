# Running autobots in Docker

🇬🇧 English · [🇫🇷 Français](docker.fr.md) · [All docs](README.md)

autobots can run in a container on Windows, macOS and Linux. The image holds Node, git, the GitHub CLI and the `claude` and `codex` engines. Your repos are mounted from your computer, and everything autobots writes (state, logs, worktrees, sign-ins) lives in Docker volumes.

- [Quick start](#quick-start)
- [What is in the image](#what-is-in-the-image)
- [Volumes: repos, data and sign-ins](#volumes-repos-data-and-sign-ins)
- [Settings from the environment](#settings-from-the-environment)
- [Engine credentials](#engine-credentials)
- [What works in a container, and what does not](#what-works-in-a-container-and-what-does-not)
- [Everyday commands](#everyday-commands)
- [Customising the image](#customising-the-image)
- [Troubleshooting](#troubleshooting)

## Quick start

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Windows, macOS) or Docker Engine with the Compose plugin (Linux).

1. Copy the example settings next to `docker-compose.yml`:

   ```sh
   cp .env.docker.example .env        # Windows (cmd): copy .env.docker.example .env
   ```

   If you already have a `.env` for a desktop install, add the Docker lines to it instead: both installs read the same keys.

2. In `.env`, set `REPOS_DIR` to the folder that holds your git clones, and uncomment the keys you use:

   | host | example |
   | --- | --- |
   | Windows | `REPOS_DIR=C:/Users/you/Documents/GitHub` (forward slashes) |
   | macOS | `REPOS_DIR=/Users/you/code` |
   | Linux | `REPOS_DIR=/home/you/code`, plus `AUTOBOTS_UID` and `AUTOBOTS_GID` from `id -u` and `id -g` |

   Left alone, `REPOS_DIR` is `../`: the folder that contains autobots, the same default as a desktop install.

3. Build and start:

   ```sh
   docker compose up -d --build
   docker compose logs -f
   ```

4. Open http://127.0.0.1:4790. If you did not set `AUTOBOTS_TOKEN`, the first start prints a token in the log; paste it when the dashboard asks. It is saved in the data volume, so it stays the same across restarts.

The container restarts by itself after a crash or a reboot (`restart: unless-stopped`), which replaces the Windows tray and autostart scripts.

## What is in the image

| part | notes |
| --- | --- |
| Node 22 on Debian (bookworm-slim) | runs `src/cli.ts` directly, as on the desktop |
| git, openssh-client, curl | git is required; ssh only for `git@` remotes |
| `gh` | pull requests and CI watching (`INSTALL_GH`) |
| `claude` (Claude Code) | the `claude` engine (`INSTALL_CLAUDE`) |
| `codex` | the `codex` engine (`INSTALL_CODEX`) |
| tini | passes `docker stop` on, so autobots finishes its state write before it exits |

Chromium (for preview screenshots) and language toolchains are left out to keep the image small. See [Customising the image](#customising-the-image).

## Volumes: repos, data and sign-ins

| in the container | from | holds |
| --- | --- | --- |
| `/repos` | `REPOS_DIR` on your computer | your git clones. autobots never changes your checkouts: it adds worktrees and branches, and merges through git |
| `/data` | the `autobots-data` volume | `config.json`, `keys.json`, `state.json`, logs, `wt/` (worktrees), screenshots, plugins. This is `data/` of a desktop install |
| `/home/autobots` | the `autobots-home` volume | sign-ins made inside the container: `~/.claude`, `~/.codex`, `~/.config/gh` |

**More than one repo folder.** Mount each one and list them in `AUTOBOTS_ROOTS`, separated by `:`:

```yaml
    volumes:
      - ${REPOS_DIR:-../}:/repos
      - D:/work:/repos-work
    environment:
      AUTOBOTS_ROOTS: /repos:/repos-work
```

**Seeing the data folder.** Named volumes are fast on every host. To open the files from your computer instead, replace `autobots-data:/data` with `./docker-data:/data` (gitignored). Do not point it at the `data/` of a desktop install: the repo paths in its state are Windows or macOS paths, and two runners would fight over one state file.

**Worktree entries in your repos.** autobots registers its worktrees in each repo's `.git/worktrees`, with paths under `/data/wt` that only exist in the container. From your computer, `git worktree list` shows them as *prunable*. That is expected. Do not run `git worktree prune` while autobots is working; it cleans up its own worktrees.

**Windows performance.** Repos on a Windows drive are shared into the Linux VM, which is slower for big checks (`npm install`, builds). If they feel slow, keep the repos in the WSL file system (for example `\\wsl$\Ubuntu\home\you\code`) and point `REPOS_DIR` there.

## Settings from the environment

These variables were added for containers and work on a desktop install too. `docker-compose.yml` sets the first three for you.

| variable | effect |
| --- | --- |
| `AUTOBOTS_HOME` | the data folder (`/data` in the image) |
| `AUTOBOTS_HOST` | bind address. Wins over `host` in `config.json`, because a container must listen on `0.0.0.0` to be reachable through the published port. Anything other than loopback needs a token |
| `AUTOBOTS_ROOTS` | default project folders, separated like `PATH` (`:` on Linux and macOS, `;` on Windows). `roots` in `config.json` (what the Setup tab saves) still wins |
| `AUTOBOTS_NAME` | the name shown in dashboards. `name` in `config.json` wins |
| `AUTOBOTS_TOKEN` | shared secret for the dashboard and other computers. Made for you on the first start when empty |
| `AUTOBOTS_PORT` | port on your computer (compose only; inside the container it is always 4790) |
| `AUTOBOTS_UID`, `AUTOBOTS_GID` | Linux: the user the container runs as, so files it writes in your repos stay yours |
| `GIT_AUTHOR_NAME`, `GIT_AUTHOR_EMAIL`, `GIT_COMMITTER_NAME`, `GIT_COMMITTER_EMAIL` | identity for the commits autobots makes |
| `BIONIC_BASE_URL`, `LMSTUDIO_BASE_URL`, `OLLAMA_BASE_URL`, `LMLINK_BASE_URL` | a model server on your computer, through `host.docker.internal` |

Every other setting stays in `/data/config.json`, which the dashboard edits for you. To edit it by hand, use the bind-mounted folder above, or copy it out and back: `docker compose cp autobots:/data/config.json .`, edit, `docker compose cp config.json autobots:/data/config.json`, `docker compose restart`.

The published port is bound to `127.0.0.1`, so only your computer reaches the dashboard. To reach it from your network or from another autobots, change the port line to `"4790:4790"`; the token still protects it.

## Engine credentials

Keys go in `.env` (read by compose and passed into the container), or in the Setup tab, which saves them to `/data/keys.json`.

| engine or tool | in a container |
| --- | --- |
| `claude` | `ANTHROPIC_API_KEY`, or a Claude subscription: run `claude setup-token` on any computer where you are signed in and put the token in `CLAUDE_CODE_OAUTH_TOKEN`. You can also sign in inside the container: `docker compose exec -it autobots claude`, then `/login`, and paste the code from the browser. The sign-in is kept in the `autobots-home` volume |
| `codex` | `CODEX_API_KEY`, or a ChatGPT plan: `docker compose exec -it autobots codex login --device-auth` and open the link it prints |
| `gh` and HTTPS pushes | `GH_TOKEN` (a fine-grained token with Contents, Pull requests and Actions read). The container wires it into git. Or `docker compose exec -it autobots gh auth login` |
| `git@` remotes | prefer HTTPS with `GH_TOKEN`. To use SSH keys, add `- ~/.ssh:/home/autobots/.ssh:ro` under `volumes` (Linux and macOS; on Windows the copied key permissions are often too open for ssh) |
| `api`, scouts, goals | any provider key (`GROQ_API_KEY`, `GEMINI_API_KEY`, ...) in `.env` or the Setup tab |
| `bionic`, `lmlink`, LM Studio | already pointed at `host.docker.internal`. Docker Desktop (Windows, macOS) reaches a server on your computer's `localhost`; on Linux the server must listen beyond `127.0.0.1` (LM Studio: *Serve on local network*) |

Mounting your desktop `~/.claude` into the container is not recommended: on macOS the sign-in is in the Keychain, not in that folder, and on every host the container would refresh and rotate the desktop CLI's token.

## What works in a container, and what does not

| feature | in Docker |
| --- | --- |
| Dashboard, runner, tasks, goals, scouts, orchestrator | ✅ |
| `claude`, `codex`, `api`, `bionic`, `lmlink` and custom engines | ✅ with the credentials above |
| Merge, pull requests, CI watching | ✅ with `GH_TOKEN` |
| Local code search and MCP tools | ✅ |
| Hosted copy (`publish.url`) and peers added by address | ✅ |
| Usage bars for the CLI sign-ins made in the container | ✅ |
| Your repos' checks (`npm test`, `pytest`, `go test`, ...) | ⚠️ only for toolchains in the image. Node is there; add others with `EXTRA_APT_PACKAGES` |
| Preview screenshots | ⚠️ build with `INSTALL_CHROMIUM=true` |
| Deploy commands (`repos.<name>.deploy`) | ⚠️ they run in the container, so they need their tools and sign-ins there. PowerShell scripts do not run |
| Finding other computers on the network | ⚠️ the broadcast does not leave Docker's network. Add computers by address, or use `network_mode: host` on Linux |
| Setup tab folder scan | ⚠️ sees only what is mounted (`/repos`) |
| `antigravity` engine | ❌ needs a desktop browser sign-in; not installed |
| **Add account** browser sign-in (Providers tab, `signin`) | ❌ its callback listens inside the container. Sign the CLIs in instead (above); Cursor cookies still work |
| **Install now** in the Setup tab, `setup.bat`, tray, autostart, Windows notifications | ❌ Windows only. Rebuild the image to add tools; the restart policy replaces autostart |

## Everyday commands

```sh
docker compose logs -f                                   # follow the log
docker compose exec autobots autobots doctor            # environment report
docker compose exec autobots autobots add my-app "fix the failing login test"
docker compose exec autobots autobots tasks --all
docker compose exec -it autobots sh                     # a shell inside
docker compose restart                                   # restart after editing .env
docker compose down                                      # stop (volumes are kept)
git pull && docker compose up -d --build                 # update
```

`docker run` works without compose too:

```sh
docker build -t autobots .
docker run -d --name autobots -p 127.0.0.1:4790:4790 \
  -v /path/to/repos:/repos -v autobots-data:/data -v autobots-home:/home/autobots \
  --env-file .env --add-host host.docker.internal:host-gateway autobots
```

## Customising the image

Change the build arguments in `docker-compose.yml`, then `docker compose up -d --build`:

| argument | default | what it does |
| --- | --- | --- |
| `INSTALL_CLAUDE` | `true` | install Claude Code |
| `INSTALL_CODEX` | `true` | install Codex |
| `INSTALL_GH` | `true` | install the GitHub CLI |
| `INSTALL_CHROMIUM` | `false` | install Chromium for screenshots (about 300 MB) |
| `EXTRA_APT_PACKAGES` | empty | Debian packages for your repos' checks, e.g. `python3 python3-pip golang-go` |
| `EXTRA_NPM_PACKAGES` | empty | global npm tools, e.g. `pnpm @google/gemini-cli` |
| `NODE_VERSION` | `22` | Node major version (22.18 or newer) |

For anything bigger (.NET, Rust, a custom engine), write a small Dockerfile that starts `FROM autobots:local` and installs it.

## Troubleshooting

- **The dashboard asks for a token**: it is in `AUTOBOTS_TOKEN`, or in the first start's log (`docker compose logs | grep -A1 token`), or in `/data/config.json`.
- **`permission denied` writing in a repo (Linux)**: set `AUTOBOTS_UID` and `AUTOBOTS_GID` in `.env` to the owner of your repos (`id -u`, `id -g`), then `docker compose up -d`. Keep the same ids afterwards, since the data volume belongs to them.
- **`0 repos found`**: `REPOS_DIR` is wrong or holds no clones two levels deep. `docker compose exec autobots ls /repos` shows what the container sees.
- **The page does not load (empty reply or connection reset)**: `AUTOBOTS_HOST` was set to `127.0.0.1` in the container, so it only answers itself. Leave it at `0.0.0.0`, as compose sets it.
- **A local model is unreachable**: inside the container, `localhost` is the container. Use `host.docker.internal`, and on Linux make the model server listen beyond `127.0.0.1`.
- **Port 4790 is taken**: set `AUTOBOTS_PORT` in `.env`.
- **Build fails on `apt-get` or `npm`** behind a company proxy: pass `--build-arg http_proxy=... --build-arg https_proxy=...` to the build.
