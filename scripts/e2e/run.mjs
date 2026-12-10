#!/usr/bin/env node
// End-to-end test of shipzy against a real AWS account. It creates a throwaway stack, deploys a small site, checks what
// visitors get, and destroys everything again, even when a step fails.
//
// It creates real resources and costs a few cents, and a full run takes 20 to 30 minutes (CloudFront is slow to create
// and delete distributions). Use a sandbox account if you have one. It never touches the stack named "Deployer".
//
//   npm run build
//   node scripts/e2e/run.mjs --profile <aws-profile> --stack-name DeployerE2e --yes
//   node scripts/e2e/run.mjs --profile <aws-profile> --stack-name DeployerE2e --from 0.1.0-beta.1 --yes   # upgrade
//
// Options:
//   --profile <name>      AWS profile (or AWS_PROFILE)
//   --region <region>     AWS region (default: AWS_REGION, else us-east-1)
//   --stack-name <name>   Throwaway stack; must start with "Deployer" (the shipped IAM policy) and must not be "Deployer"
//   --from <version>      Upgrade test: set the stack up with this published version first, then switch to this build
//   --remote              Also run a remote build in CodeBuild (adds about 3 minutes)
//   --keep                Leave the stack in place at the end (for debugging; destroy it yourself)
//   --yes                 Required: confirms you know this creates and deletes AWS resources

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { injectMarker, parseArgs, pickLiveHost, validateStackName } from './lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = parseArgs(process.argv.slice(2));
const problem = validateStackName(args.stackName) ?? (args.yes ? undefined : 'Pass --yes: this creates and deletes AWS resources.');
if (problem) {
  console.error(problem);
  process.exit(2);
}

const newCli = path.join(root, 'apps/cli/dist/shipzy.mjs');
if (!fs.existsSync(newCli)) {
  console.error('apps/cli/dist/shipzy.mjs is missing; run `npm run build` first.');
  process.exit(2);
}

const runId = `e2e${Date.now().toString(36)}`;
const project = `e2e-${runId}`.toLowerCase();
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'shipzy-e2e-'));
const globals = [
  '--stack-name',
  args.stackName,
  ...(args.profile ? ['--profile', args.profile] : []),
  ...(args.region ? ['--region', args.region] : []),
];

const steps = [];
const started = Date.now();
const elapsed = (t) => `${Math.round((Date.now() - t) / 1000)}s`;

/** Runs a shipzy command with the given CLI (the new build, or an older published version). */
function shipzy(cli, cmd, { cwd = work, capture = false } = {}) {
  const [bin, pre] = cli.endsWith('.mjs') ? [process.execPath, [cli]] : [cli, []];
  const res = spawnSync(bin, [...pre, ...globals, ...cmd], {
    cwd,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
    env: { ...process.env, NO_COLOR: '1' },
  });
  if (res.status !== 0) throw new Error(`shipzy ${cmd.join(' ')} exited with ${res.status}`);
  return res.stdout ?? '';
}

async function step(name, fn) {
  const t = Date.now();
  console.log(`\n=== ${name}`);
  try {
    await fn();
    steps.push({ name, ok: true, took: elapsed(t) });
  } catch (err) {
    steps.push({ name, ok: false, took: elapsed(t), error: err instanceof Error ? err.message : String(err) });
    throw err;
  }
}

/** Copies the sample app (once) and stamps it, so the test can tell which deployment a visitor is getting. */
function prepareSite(dir, marker) {
  if (!fs.existsSync(dir)) {
    fs.cpSync(path.join(root, 'examples/sample'), dir, { recursive: true, filter: (src) => !/[/\\](node_modules|dist)$/.test(src) });
    const pkgFile = path.join(dir, 'package.json');
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    fs.writeFileSync(pkgFile, JSON.stringify({ ...pkg, name: project }, null, 2));
    execFileSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: dir, stdio: 'inherit' });
  }
  const original = fs.readFileSync(path.join(root, 'examples/sample/index.html'), 'utf8');
  fs.writeFileSync(path.join(dir, 'index.html'), injectMarker(original, marker));
}

/** Waits until the site serves the marked version (routing changes take about 30 seconds to reach the edge). */
async function expectServed(host, marker, timeoutMs = 5 * 60_000) {
  const url = `https://${host}/?e2e=${Date.now()}`;
  const deadline = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url, { headers: { 'cache-control': 'no-cache' } });
      const body = await res.text();
      if (res.status === 200 && body.includes(marker)) return;
      last = `${res.status}, marker ${body.includes('shipzy-e2e') ? 'of another version' : 'missing'}`;
    } catch (err) {
      last = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 10_000));
  }
  throw new Error(`${url} did not serve ${marker} within ${timeoutMs / 1000}s (last: ${last})`);
}

async function expectStatus(host, pathname, status) {
  const res = await fetch(`https://${host}${pathname}`);
  if (res.status !== status) throw new Error(`https://${host}${pathname} answered ${res.status}, expected ${status}`);
}

function liveHost(cli) {
  const projects = JSON.parse(shipzy(cli, ['list', '--json'], { capture: true }));
  const host = pickLiveHost(projects, project);
  if (!host) throw new Error(`Project ${project} is not live anywhere`);
  return host;
}

function installOldCli(version) {
  const prefix = path.join(work, `cli-${version}`);
  execFileSync('npm', ['install', '--prefix', prefix, '--no-audit', '--no-fund', `shipzy@${version}`], { stdio: 'inherit' });
  return path.join(prefix, 'node_modules/.bin/shipzy');
}

const site = path.join(work, 'site');
let created = false;

try {
  // Refuse to run over a stack that already exists: this test destroys what it creates.
  await step('Stack does not exist yet', () => {
    const res = spawnSync(process.execPath, [newCli, ...globals, 'status'], { encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } });
    if (res.status === 0) throw new Error(`Stack ${args.stackName} already exists; pick another --stack-name or destroy it first.`);
    if (!/not found/i.test(`${res.stdout}${res.stderr}`)) throw new Error(`Could not check the stack:\n${res.stderr}`);
  });

  const firstCli = args.from ? installOldCli(args.from) : newCli;
  const label = args.from ? `shipzy ${args.from}` : 'this build';

  await step(`init (${label})`, () => {
    created = true;
    shipzy(firstCli, ['init']);
  });

  const v1 = `${runId}-v1`;
  let host = '';
  await step(`deploy v1 (${label})`, async () => {
    prepareSite(site, v1);
    shipzy(firstCli, ['deploy', '.'], { cwd: site });
    host = liveHost(firstCli);
    await expectServed(host, v1);
  });

  if (args.from) {
    await step('init (this build) upgrades the stack without replacing anything', () => shipzy(newCli, ['init']));
    await step('v1 is still served after the upgrade', () => expectServed(host, v1));
  }

  // `doctor` arrived in a later version than some builds this may test; skip it where the CLI has no such command.
  if (spawnSync(process.execPath, [newCli, 'doctor', '--help'], { stdio: 'ignore' }).status === 0) {
    await step('doctor reports no problems', () => shipzy(newCli, ['doctor']));
  }

  const v2 = `${runId}-v2`;
  await step('deploy v2', async () => {
    prepareSite(site, v2);
    shipzy(newCli, ['deploy', '.'], { cwd: site });
    await expectServed(host, v2);
  });

  await step('a missing path answers 404', () => expectStatus(host, `/no-such-page-${runId}.html`, 404));

  await step('rollback serves v1 again', async () => {
    shipzy(newCli, ['rollback', '-p', project]);
    await expectServed(host, v1);
  });

  if (args.remote) {
    const v3 = `${runId}-v3`;
    await step('remote build in CodeBuild', async () => {
      prepareSite(site, v3);
      shipzy(newCli, ['deploy', '.', '--remote'], { cwd: site });
      await expectServed(host, v3);
    });
  }

  await step('list and status', () => {
    shipzy(newCli, ['list', '-p', project]);
    shipzy(newCli, ['status']);
  });
} catch {
  // reported below
} finally {
  if (created && !args.keep) {
    try {
      await step('destroy', () => shipzy(newCli, ['destroy', '--yes']));
    } catch {
      console.error(`\nDestroy failed. Remove the stack by hand: node apps/cli/dist/shipzy.mjs ${globals.join(' ')} destroy`);
    }
  } else if (created) {
    console.log(`\n--keep: the stack is still there. Remove it with: node apps/cli/dist/shipzy.mjs ${globals.join(' ')} destroy`);
  }
  fs.rmSync(work, { recursive: true, force: true });
}

console.log(`\nE2E ${args.from ? `upgrade from ${args.from}` : 'fresh install'} on ${args.stackName}, ${elapsed(started)}:`);
for (const s of steps) console.log(`${s.ok ? 'pass' : 'FAIL'}  ${s.name} (${s.took})${s.error ? `\n      ${s.error}` : ''}`);
process.exitCode = steps.every((s) => s.ok) ? 0 : 1;
