# autobots documentation

autobots is a runner you leave on. You tell it what you want changed in your git projects; it does the work in a separate copy of each project, runs the project's own checks, and only delivers changes that pass.

*[Version française](fr/README.md)*

## Start here

| | |
| --- | --- |
| **[Getting started](getting-started.md)** | Install, run, and see your first task delivered, in about ten minutes. Windows, macOS and Linux. |
| **[Use cases and recipes](use-cases.md)** | Real walkthroughs: fix a failing test, keep dependencies fresh across ten repos, let autobots fix your CI, deploy on merge, and more. |
| **[How it works](how-it-works.md)** | What happens to a task from the moment you add it to the moment it lands, and the safety rules that keep your code safe. |

## Reference

| | |
| --- | --- |
| **[Configuration](configuration.md)** | Every key in `data/config.json`, per-project settings, environment variables, and the files autobots keeps. |
| **[Engines and providers](engines-and-providers.md)** | The coding tools autobots drives (Claude Code, Codex, Antigravity, its own agent), the model providers behind them, keys, plugins, usage limits and spend caps. |
| **[Multiple computers and running 24/7](multiple-computers.md)** | One dashboard for several computers, and starting autobots with your computer on Windows, macOS and Linux. |
| **[Remote access](remote-access.md)** | Reach the dashboard from your phone or away from home, install it as an app, and get notified. |
| **[Docker](docker.md)** | Run autobots in a container on Windows, macOS or Linux: volumes, engine sign-ins, and what works inside a container. |
| **[Hosting a read-only dashboard](hosting.md)** | Publish a read-only copy of your dashboard to the web with a Cloudflare Worker, behind Google sign-in. |
| **[Full reference](reference.md)** | Everything on one long page: every feature, tab, switch and route. |
| **[CLI and HTTP API](cli-and-api.md)** | Every command and every route, with examples. |
| **[Chat API](chat-api.md)** | The routes behind the IDE view: project chats, backends, streaming answers. |
| **[OpenAI-compatible endpoint](openai-endpoint.md)** | Point OpenAI-compatible tools at autobots (`/v1`), pick models, and watch every request in the Requests tab. |
| **[Troubleshooting](troubleshooting.md)** | What an error means and how to fix it. |

## Contributing

| | |
| --- | --- |
| **[Development](development.md)** | Set up a dev copy in one command, the project layout, tests, lint and CI. |
| **[Releasing](releasing.md)** | Versioning and how a release is cut. |

## The ten-second version

```sh
git clone https://github.com/AldeRoberge/autobots
cd autobots
npm install
npm start
```

Answer the setup questions, and the dashboard opens in your browser. Then type what you want done.
