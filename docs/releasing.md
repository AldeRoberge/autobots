# Releasing

autobots is run from a clone, not installed from a package registry, so a release is a git tag and a GitHub release with notes. The version shown by `node src/cli.ts --version` and in the dashboard is `version` in `package.json`.

## Versioning

autobots follows [Semantic Versioning](https://semver.org) as it applies to users:

| Bump | When | Examples |
| --- | --- | --- |
| **Major** (`1.0.0` → `2.0.0`) | Something that worked stops working without a change on the user's side. | A config key is removed or changes meaning; a CLI command or API route is removed; `data/` needs a manual migration; the minimum Node version rises. |
| **Minor** (`0.3.0` → `0.4.0`) | Something new, and everything old still works. | A new engine, provider, config key, command, route or dashboard feature. |
| **Patch** (`0.3.1` → `0.3.2`) | Fixes only. | A bug fix, a clearer message, docs. |

Before `1.0.0`, a minor bump may also carry breaking changes; the release notes say so at the top.

Old `data/` folders must keep working: `config.json` falls back to defaults for anything it does not understand, and a new version must still load the `state.json` an older one wrote. A change that cannot do that is a major one.

## Cutting a release

1. Make sure `main` is green in CI.
2. Bump the version in `package.json` (and `package-lock.json`) without tagging yet:

   ```sh
   npm version minor --no-git-tag-version   # or major, patch, or e.g. 0.4.0-beta.1
   ```

3. Commit and push it, for example as `Release 0.4.0`, through a pull request like any other change.
4. Tag the merged commit and push the tag:

   ```sh
   git checkout main && git pull
   git tag v0.4.0
   git push origin v0.4.0
   ```

The [release workflow](../.github/workflows/release.yml) then checks that the tag matches `package.json`, runs the lint, typecheck and tests, and publishes a GitHub release with notes generated from the merged pull requests. A tag with a suffix, such as `v0.4.0-beta.1`, is published as a pre-release.

The release workflow uses GitHub-hosted runners, so it runs only once the repository is public. Until then, create the release by hand after pushing the tag:

```sh
gh release create v0.4.0 --verify-tag --generate-notes
```

The same tag also runs the [launcher workflow](../.github/workflows/launcher.yml), which builds the [launcher](../launcher/README.md) for Windows, Linux and macOS and attaches the files and `SHA256SUMS.txt` to the release once it exists. While the repository is private only the Windows launcher is built (on the self-hosted runner); download it from the workflow run's artifacts and attach it with `gh release upload v0.4.0 <file>`.

## Release notes

GitHub generates the notes from the titles of the merged pull requests, so write titles a user can understand ("Add a per-project deploy timeout", not "fix deploy.ts"). Before publishing a release with breaking changes, edit the notes to start with what users must do.

## How users update

```sh
git pull
npm install
```

Then restart autobots. Their `data/` folder is kept. Users of the [launcher](../launcher/README.md) just run it again: it offers the new release and keeps local changes and `data/`.
