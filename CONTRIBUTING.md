# Contributing to shipzy

Thanks for helping. This page covers how to set up the repository, what has to pass before a change is merged, and
the few rules that keep live sites safe.

## Setup

You need Node.js 22 or newer (the CLI itself runs on Node 20, but the test runner needs 22) and git.

```sh
npm ci
npm run build   # shared code, the Lambda zip, the stack templates, the dashboard and the single-file CLI
npm test        # unit tests; no AWS account needed
```

To try the CLI against your own AWS account, see the setup section of the [README](README.md#setup). Use a throwaway
`--stack-name` so you never touch a stack that serves real sites.

## Before you open a pull request

CI runs all of these, and so can you:

```sh
npm run build
npm run typecheck
npm run lint
npm run format:check   # npm run format fixes it
npm run check:iam
npm test
```

If your change affects people who install shipzy (the CLI, the dashboard, the stack or the docs they read), add a
changeset: run `npm run changeset`, pick the packages (`shipzy` and `shipzy-dashboard` always release together), the
kind of change, and write one line for the changelog. Changes to tests, CI or the website alone do not need one. See
[docs/RELEASING.md](docs/RELEASING.md).

## How the repository fits together

- `packages/core`: everything the CLI and the Lambdas both do (routing table, deployment history, pruning). Put shared
  logic here so a local deploy and a remote one behave the same.
- `packages/engine`: the promote and webhook Lambdas.
- `packages/stack`: the CDK app, synthesized to plain CloudFormation templates.
- `packages/stack/edge/router.js`: the CloudFront Function that serves every request. It runs in the CloudFront
  Functions runtime, not Node, so keep it to plain JavaScript and test it in `packages/stack/test/router.test.ts`.
- `apps/cli`, `apps/dashboard`, `apps/website`: the CLI, the dashboard and the website with the docs.

[docs/GUIDE.md](docs/GUIDE.md) section 12 has more detail.

## Rules that protect live sites

- **Writes to the history file and the routing table go through `updateManifest` and `setRoute`.** Both use
  optimistic locking, so concurrent deploys do not lose updates. Do not write those objects any other way.
- **Template changes show up as a diff** in `packages/stack/test/templates/`. A changed logical id, or a property
  change that forces replacement, deletes and recreates that resource on every existing install. Avoid it, or explain
  in the pull request why it is safe. Accept an intended change with `npm test -- -u`.
- **Before releasing a stack change,** preview it on a live stack with a CloudFormation change set, and test a
  from-scratch `init` on a throwaway stack name.
- **Values from users never reach a shell.** The dashboard validates every value (`apps/dashboard/lib/validate.ts`)
  and passes arguments as an array.

## Tests

Tests live in `test/` folders next to each package's `src/`, and run against the TypeScript sources with Vitest.
AWS calls are mocked with `aws-sdk-client-mock`. `packages/core/test/fake-aws.ts` is an in-memory S3 bucket and
KeyValueStore with S3's conditional-write behaviour. A bug fix should come with a test that fails without it.

## Security issues

Please report them privately, as described in [SECURITY.md](SECURITY.md), not in a public issue.
