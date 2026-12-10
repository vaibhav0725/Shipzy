# Security policy

shipzy runs in your own AWS account and can create, change and delete resources there, so security reports matter a
lot to us.

## Reporting a vulnerability

Please **do not open a public issue** for a security problem. Report it privately through GitHub instead:
[Report a vulnerability](https://github.com/vaibhav0725/Shipzy/security/advisories/new) (the repository's
**Security** tab, then **Report a vulnerability**).

Include what you found, how to reproduce it, and what an attacker could do with it. You will get an answer within a
few days. Once a fix is released we will credit you in the advisory, unless you would rather not be named.

## What is in scope

- The `shipzy` CLI and the CloudFormation stacks it creates (IAM roles, bucket policies, the edge router).
- The GitHub webhook and engine Lambdas, including signature checks and what a build can reach.
- The dashboard, both local (`shipzy dashboard`) and in your AWS account (`shipzy dashboard --deploy`).
- The published IAM policy and setup script in `docs/iam/`.

A project's own build code runs without AWS credentials (see the security model in
[docs/GUIDE.md](docs/GUIDE.md#9-security-model)). A way for build code, an install script or a pull request to reach
AWS, another project or the routing engine anyway is in scope.

## Supported versions

Only the latest release on npm (`shipzy@beta` until 1.0) gets security fixes.
