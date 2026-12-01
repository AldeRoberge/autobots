# Contributing to autobots

Thanks for helping! Bug reports, ideas, docs and code are all welcome.

## Quick start

```sh
git clone https://github.com/AldeRoberge/autobots
cd autobots
npm install
npm test
npm run typecheck
```

autobots has no build step: Node 22.18+ runs the TypeScript in `src/` directly. The full developer guide (project layout, running the app, tests, conventions) is in [docs/development.md](docs/development.md).

## How to contribute

- **Found a bug?** [Open an issue](https://github.com/AldeRoberge/autobots/issues/new/choose) with the steps to reproduce it, what you expected, and your OS and Node version.
- **Have an idea?** Open a feature request first for anything large, so we can agree on the approach before you write code.
- **Sending a pull request?**
  1. Fork the repo and create a branch from `main`.
  2. Keep the change focused: one fix or feature per pull request.
  3. Add or update tests for what you changed, and update the docs if behaviour changes.
  4. Make sure `npm test` and `npm run typecheck` pass.
  5. Fill in the pull request template.

## Ground rules

- Be kind. This project follows the [Code of Conduct](CODE_OF_CONDUCT.md).
- Never commit secrets: API keys, tokens and `data/` stay on your machine (`.env` and `data/` are gitignored).
- Found a security problem? Do not open a public issue; follow [SECURITY.md](SECURITY.md).

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE).
