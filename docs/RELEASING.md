# Releasing shipzy

Two npm packages are released together, always with the same version:

- `shipzy`, the CLI (`apps/cli`)
- `shipzy-dashboard`, the optional local dashboard (`apps/dashboard`, published from `apps/dashboard/dist-package`)

Releases are published only by the GitHub Actions workflow `.github/workflows/release.yml`, never from a laptop. Every
release carries [npm provenance](https://docs.npmjs.com/generating-provenance-statements), which ties the package to
this repository, the commit and the workflow run that built it.

## Channels

| Version | npm dist-tag | Installed by | Meant for |
|---|---|---|---|
| `x.y.z-beta.n` | `beta` | `npm install -g shipzy@beta` | Early adopters. May change between betas. |
| `x.y.z-rc.n` | `rc` | `npm install -g shipzy@rc` | Release candidates: feature-complete, only fixes from here. |
| `x.y.z` | `latest` | `npm install -g shipzy` | Everyone. |

The channel comes from the version itself (`scripts/release/channel.mjs`), so a prerelease can never move `latest`.

The repository is in **beta pre-release mode** (`.changeset/pre.json`), so every release is `0.1.0-beta.n` until that
changes:

```sh
npx changeset pre exit             # leave beta; the next version is a normal one
npx changeset pre enter rc         # or move to release candidates first
```

Commit the change to `.changeset/pre.json` in a pull request like any other change.

## How a change becomes a release

1. A pull request that changes what users get includes a changeset (`npm run changeset`, which writes a small file
   in `.changeset/`). Pick `patch` for fixes, `minor` for features, and `major` only after 1.0 for breaking changes.
2. When it merges, the release workflow opens (or updates) a pull request named **"Release: version packages"**. It
   bumps both versions and adds the changeset lines to `apps/cli/CHANGELOG.md` and `apps/dashboard/CHANGELOG.md`.
3. Merging that pull request is the release decision. The workflow sees a version that is not on npm yet, builds and
   tests from scratch, publishes both packages, tags the commit (`shipzy@x.y.z`, `shipzy-dashboard@x.y.z`) and
   creates a GitHub release with the changelog.

If publishing fails halfway, re-run the workflow: versions already on npm are skipped.

**About the version pull request's checks.** GitHub does not run workflows for pull requests opened by the
workflow's own token, so the required CI checks never start on it. Either close and reopen it yourself, which starts CI as
your own action, or merge it with your admin bypass (the publish job builds and runs every test again before it
publishes anything). A personal access token in the workflow would avoid this, at the cost of
storing one.

## One-time setup

1. **Trusted publishing on npm.** On npmjs.com, for each of `shipzy` and `shipzy-dashboard`: Settings, Trusted
   publisher, GitHub Actions, with organization or user `vaibhav0725`, repository `Shipzy`, workflow `release.yml`
   and environment `npm`. With this, no npm token is stored anywhere. Then, under Publishing access, choose "Require
   two-factor authentication and disallow tokens", so only this workflow can publish.
2. **The `npm` environment in GitHub.** Settings, Environments, New environment, named `npm`. Add yourself as a
   required reviewer if you want to approve each publish by hand, and limit deployment branches to `main`.
3. **Know where `latest` points.** The first manual publish set `latest` to `0.1.0-beta.1`, so `npm install -g
   shipzy` currently installs that beta. npm always keeps a `latest` tag, so it stays there until the first stable
   release replaces it. Never publish a prerelease with `--tag latest`.

## Release checklist

Before merging the version pull request:

- [ ] CI is green on `main`.
- [ ] The changelog lines read well to someone who installs shipzy, and nothing user-visible is missing.
- [ ] Any template change was checked for replacements (the snapshots in `packages/stack/test/templates/` show the
      diff; `init` also refuses to replace live resources without `SHIPZY_ALLOW_REPLACEMENT=1`).
- [ ] If the IAM policy changed: both copies match (`npm run check:iam`), and the release notes tell existing users to
      re-run `docs/iam/create-limited-user.sh`.
- [ ] For an `rc` or stable release: the end-to-end test passed on a throwaway stack (`scripts/e2e/`), both a fresh
      install and an upgrade from the previous release.
- [ ] For a stable release: README and the website say the same thing about the version and what is supported.

After it publishes:

- [ ] `npm view shipzy dist-tags` shows the new version under the expected channel.
- [ ] `npm install -g shipzy@<channel>` on a clean machine, then `shipzy --version` and `shipzy doctor`.
- [ ] `shipzy dashboard --install` fetches the dashboard of the same version.
- [ ] The GitHub release exists and links the changelog.
