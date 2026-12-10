# End-to-end tests

`run.mjs` tests shipzy against a real AWS account: it creates a throwaway stack, deploys the sample app, checks what
visitors are served after each deploy and a rollback, and destroys the stack again, even when a step fails.

It creates real resources (a few cents) and takes 20 to 30 minutes, mostly CloudFront creating and deleting
distributions. Use a sandbox account if you have one.

```sh
npm run build

# a fresh install of this build
node scripts/e2e/run.mjs --profile <aws-profile> --stack-name DeployerE2e --yes

# an upgrade: set the stack up with a published version, then update it with this build
node scripts/e2e/run.mjs --profile <aws-profile> --stack-name DeployerE2e --from 0.1.0-beta.1 --yes
```

| Option | Meaning |
|---|---|
| `--profile`, `--region` | AWS credentials and region |
| `--stack-name <name>` | The throwaway stack. Must start with `Deployer` (the shipped IAM policy) and must not be `Deployer` itself. The run refuses a stack that already exists. |
| `--from <version>` | Upgrade test from this published version |
| `--remote` | Also run a remote build in CodeBuild |
| `--keep` | Leave the stack in place at the end, to debug it (destroy it yourself) |
| `--yes` | Required |

What it checks:

1. `init` creates the stack (with the old version when `--from` is given).
2. A deploy of the sample app, stamped with a marker, is served on the project's address.
3. With `--from`: `init` with this build updates the stack without stopping on a replacement, and the site stays up.
4. `doctor` finds no problems (when the CLI has `doctor`).
5. A second deploy is served, a missing path answers 404, and `rollback` brings the first deploy back.
6. With `--remote`: a build in CodeBuild is served.
7. `list` and `status` work, and `destroy` removes everything.

The GitHub workflow `End-to-end (AWS)` runs the same script by hand (Actions, Run workflow), with an AWS role that
GitHub assumes through OIDC. It never runs on pull requests. See the comment at the top of
`.github/workflows/e2e.yml` for the one-time setup.
