#!/usr/bin/env node
// Publishes the two npm packages: the CLI (apps/cli) and the optional dashboard (apps/dashboard/dist-package, staged
// by `npm run build`). Run by .github/workflows/release.yml only, after the build and tests, so every release has
// npm provenance tying it to this repository and that workflow run. Usage: node scripts/release/publish.mjs [--dry-run]
//
// - Both packages must have the same version (the CLI installs the dashboard of its own version).
// - The channel (dist-tag) comes from the version: x.y.z-beta.n -> beta, x.y.z-rc.n -> rc, x.y.z -> latest.
// - A version already on npm is skipped, so re-running the workflow is safe.
// - The dashboard is published first, so a published CLI can always find its dashboard.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { channelOf } from './channel.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const dryRun = process.argv.includes('--dry-run');

const readPkg = (dir) => JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8'));
const packages = [
  { dir: 'apps/dashboard/dist-package', source: 'apps/dashboard' },
  { dir: 'apps/cli', source: 'apps/cli' },
];

for (const p of packages) {
  if (!fs.existsSync(path.join(root, p.dir, 'package.json'))) throw new Error(`${p.dir} is missing; run \`npm run build\` first.`);
  p.pkg = readPkg(p.dir);
  if (p.pkg.private) throw new Error(`${p.pkg.name} is marked private.`);
}
const versions = new Set(packages.map((p) => p.pkg.version));
if (versions.size !== 1) throw new Error(`The packages have different versions (${[...versions].join(', ')}); they must match.`);
const version = packages[0].pkg.version;
const channel = channelOf(version);

const onNpm = (name) => {
  try {
    return (
      execFileSync('npm', ['view', `${name}@${version}`, 'version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() ===
      version
    );
  } catch {
    return false; // E404: never published
  }
};

let published = 0;
for (const p of packages) {
  const { name } = p.pkg;
  if (onNpm(name)) {
    console.log(`${name}@${version} is already on npm; skipping.`);
    continue;
  }
  const args = ['publish', path.join(root, p.dir), '--access', 'public', '--tag', channel, '--provenance'];
  if (dryRun) args.push('--dry-run');
  console.log(`Publishing ${name}@${version} to the "${channel}" channel${dryRun ? ' (dry run)' : ''}`);
  execFileSync('npm', args, { stdio: 'inherit' });
  if (!dryRun) {
    const tag = `${name}@${version}`;
    execFileSync('git', ['tag', tag], { cwd: root, stdio: 'inherit' });
    // changesets/action reads this line to push the tag and create the GitHub release.
    console.log(`New tag: ${tag}`);
    published++;
  }
}
if (!dryRun && published === 0) console.log('Nothing to publish.');
