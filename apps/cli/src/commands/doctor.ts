// `shipzy doctor`: checks the things that most often break a deploy, one line each, and says how to fix what fails.
// It only reads: nothing in AWS or on GitHub is changed.

import * as dns from 'node:dns/promises';
import { engineKeyOf, errorMessage, findStack, GlobalOptions, readOutputs, whoAmI } from '../lib/aws.js';
import { getSecret } from '../lib/secrets.js';
import { stackNameNotice } from '../lib/stack-name.js';
import { ui } from '../lib/ui.js';
import { CLI_VERSION, stackVersionOf, versionMismatch } from '../lib/version.js';

export type CheckState = 'ok' | 'warn' | 'fail' | 'skip';

export interface CheckResult {
  name: string;
  state: CheckState;
  detail: string;
  /** what to do about a warn or fail */
  fix?: string;
}

const MIN_NODE = 20;
const HEALTHY = new Set(['CREATE_COMPLETE', 'UPDATE_COMPLETE', 'UPDATE_ROLLBACK_COMPLETE']);
const IN_PROGRESS = /_IN_PROGRESS$/;

export function checkNode(version: string = process.versions.node): CheckResult {
  const major = Number(version.split('.')[0]);
  if (major >= MIN_NODE) return { name: 'Node.js', state: 'ok', detail: `v${version}` };
  return { name: 'Node.js', state: 'fail', detail: `v${version}`, fix: `Install Node.js ${MIN_NODE} or newer.` };
}

export function checkStackState(stackName: string, status: string | undefined): CheckResult {
  const name = 'Stack';
  if (!status)
    return { name, state: 'fail', detail: `"${stackName}" not found`, fix: 'Run `shipzy init` (or pass --stack-name / --region).' };
  if (HEALTHY.has(status)) return { name, state: 'ok', detail: `${stackName} ${status}` };
  if (IN_PROGRESS.test(status))
    return { name, state: 'warn', detail: `${stackName} ${status}`, fix: 'An update is running; wait for it to finish.' };
  return {
    name,
    state: 'fail',
    detail: `${stackName} ${status}`,
    fix: 'Open the stack in the CloudFormation console to see which resource failed, then run `shipzy init` again.',
  };
}

export function checkVersion(stackName: string, stackVersion: string, cliVersion: string = CLI_VERSION): CheckResult {
  const name = 'Versions';
  const mismatch = versionMismatch(cliVersion, stackVersion, stackName);
  if (mismatch) return { name, state: 'warn', detail: mismatch };
  return { name, state: 'ok', detail: `CLI ${cliVersion}, stack ${stackVersion || 'not recorded'}` };
}

/** GitHub tokens have a recognisable prefix; anything else is the random value the stack starts with. */
export const looksLikeGithubToken = (value: string): boolean => /^(ghp_|github_pat_|gho_|ghu_|ghs_)/.test(value.trim());

/**
 * Judges a token from GitHub's answer to GET /user. Classic tokens list their scopes in X-OAuth-Scopes;
 * fine-grained tokens send no such header, and their per-repository permissions cannot be read this way.
 */
export function judgeGithubToken(status: number, scopesHeader: string | null, expiresHeader: string | null): CheckResult {
  const name = 'GitHub token';
  if (status === 401)
    return {
      name,
      state: 'fail',
      detail: 'GitHub refused the stored token (revoked or expired)',
      fix: 'Run `shipzy github connect` with a new token.',
    };
  if (status !== 200) return { name, state: 'warn', detail: `GitHub answered ${status}`, fix: 'Try again later.' };
  const expiry = expiresHeader ? `, expires ${expiresHeader}` : '';
  if (scopesHeader === null) return { name, state: 'ok', detail: `fine-grained token${expiry}` };
  const scopes = scopesHeader
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const missing = ['repo', 'admin:repo_hook'].filter((s) => !scopes.includes(s));
  if (missing.length) {
    return {
      name,
      state: 'warn',
      detail: `classic token without ${missing.join(' and ')}${expiry}`,
      fix: 'Private repositories, preview comments and automatic webhooks need the repo and admin:repo_hook scopes.',
    };
  }
  return { name, state: 'ok', detail: `classic token (${scopes.join(', ')})${expiry}` };
}

async function checkGithub(secretArn: string | undefined): Promise<CheckResult> {
  const name = 'GitHub token';
  if (!secretArn) return { name, state: 'skip', detail: 'this stack has no GitHub integration yet' };
  let token: string;
  try {
    token = await getSecret(secretArn);
  } catch (err) {
    return { name, state: 'warn', detail: `could not read the stored token (${errorMessage(err)})` };
  }
  if (!looksLikeGithubToken(token)) return { name, state: 'skip', detail: 'not connected (`shipzy github connect` sets one)' };
  try {
    const res = await fetch('https://api.github.com/user', {
      headers: { authorization: `Bearer ${token.trim()}`, accept: 'application/vnd.github+json', 'user-agent': 'shipzy-cli' },
      signal: AbortSignal.timeout(10_000),
    });
    return judgeGithubToken(res.status, res.headers.get('x-oauth-scopes'), res.headers.get('github-authentication-token-expiration'));
  } catch (err) {
    return { name, state: 'warn', detail: `could not reach GitHub (${errorMessage(err)})` };
  }
}

/** Resolves and fetches the CloudFront address over IPv4 and IPv6, since a network that drops one stalls requests. */
async function checkSite(domain: string): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const [v4, v6] = await Promise.all([dns.resolve4(domain).catch(() => []), dns.resolve6(domain).catch(() => [])]);
  results.push(
    v4.length
      ? { name: 'DNS', state: 'ok', detail: `${domain}: ${v4.length} IPv4, ${v6.length} IPv6 address(es)` }
      : { name: 'DNS', state: 'fail', detail: `${domain} has no IPv4 address`, fix: 'Check your DNS resolver or VPN.' },
  );
  try {
    const res = await fetch(`https://${domain}/`, { method: 'HEAD', signal: AbortSignal.timeout(10_000) });
    // 404 is the normal answer when no project owns the bare CloudFront address.
    results.push({ name: 'CloudFront', state: res.status < 500 ? 'ok' : 'warn', detail: `https://${domain}/ answered ${res.status}` });
  } catch (err) {
    results.push({
      name: 'CloudFront',
      state: 'warn',
      detail: `could not reach https://${domain}/ (${errorMessage(err)})`,
      fix: 'If other sites work, your network may advertise IPv6 but drop it; try another network or turn IPv6 off.',
    });
  }
  return results;
}

/** Runs every check that can run; a failed prerequisite (credentials, stack) skips the checks that need it. */
export async function runChecks(global: GlobalOptions): Promise<CheckResult[]> {
  const results: CheckResult[] = [checkNode()];
  const region = process.env.AWS_REGION ?? '';
  results.push({ name: 'Region', state: 'ok', detail: region });
  const notice = stackNameNotice(global.stackName);
  if (notice) results.push({ name: 'Stack name', state: 'warn', detail: notice });

  try {
    const me = await whoAmI();
    const root = me.arn.endsWith(':root');
    results.push({
      name: 'AWS credentials',
      state: root ? 'warn' : 'ok',
      detail: `${me.arn}`,
      fix: root ? 'You are using root credentials; prefer an IAM user or SSO profile.' : undefined,
    });
  } catch (err) {
    results.push({
      name: 'AWS credentials',
      state: 'fail',
      detail: errorMessage(err),
      fix: 'Pass --profile, set AWS_PROFILE, or run `aws sso login`.',
    });
    return results;
  }

  let stack: Awaited<ReturnType<typeof findStack>>;
  try {
    stack = await findStack(global.stackName);
  } catch (err) {
    results.push({ name: 'Stack', state: 'fail', detail: errorMessage(err) });
    return results;
  }
  results.push(checkStackState(global.stackName, stack?.StackStatus));
  if (!stack) return results;

  results.push(checkVersion(global.stackName, stackVersionOf(stack)));
  results.push(
    engineKeyOf(stack)
      ? { name: 'Remote builds', state: 'ok', detail: 'engine installed' }
      : { name: 'Remote builds', state: 'warn', detail: 'engine not installed', fix: 'Run `shipzy init` to finish setting up the stack.' },
  );

  let out: ReturnType<typeof readOutputs>;
  try {
    out = readOutputs(stack);
  } catch (err) {
    results.push({ name: 'Stack outputs', state: 'fail', detail: errorMessage(err), fix: 'Run `shipzy init` again.' });
    return results;
  }
  const [github, site] = await Promise.all([checkGithub(out.githubTokenSecretArn), checkSite(out.domain)]);
  results.push(github, ...site);
  return results;
}

const MARK: Record<CheckState, string> = { ok: 'ok  ', warn: 'warn', fail: 'FAIL', skip: 'skip' };

export function formatResult(r: CheckResult): string {
  const color = { ok: ui.green, warn: ui.yellow, fail: ui.red, skip: ui.dim }[r.state];
  const line = `${color(MARK[r.state])}  ${r.name.padEnd(16)} ${r.detail}`;
  return r.fix ? `${line}\n${' '.repeat(23)}${ui.dim(r.fix)}` : line;
}

export async function doctor(opts: { json?: boolean }, global: GlobalOptions): Promise<void> {
  const results = await runChecks(global);
  if (opts.json) console.log(JSON.stringify(results, null, 2));
  else for (const r of results) console.log(formatResult(r));
  const failed = results.filter((r) => r.state === 'fail').length;
  const warned = results.filter((r) => r.state === 'warn').length;
  if (!opts.json)
    console.log(`\n${failed ? ui.red(`${failed} problem(s)`) : ui.green('No problems')}${warned ? `, ${warned} warning(s)` : ''}.`);
  if (failed) process.exitCode = 1;
}
