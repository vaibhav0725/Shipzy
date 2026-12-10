# shipzy-dashboard

## 0.1.0-beta.2

### Minor Changes

- The dashboard can run in your own AWS account (`shipzy dashboard --deploy`), with GitHub sign-in.
- Stack names outside the shipped IAM policy's `Deployer` prefix are explained at `init` and in permission errors.
- GitHub repository names are validated more strictly (an owner cannot start with a dash).
- Next.js 16.5.1 in the dashboard.
- First release published from CI, with npm provenance.
