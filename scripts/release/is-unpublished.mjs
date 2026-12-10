#!/usr/bin/env node
// Prints "true" when the CLI's version is not on npm yet, else "false". The release workflow uses it to decide
// whether the publish job (and its approval, if the npm environment requires one) is needed at all.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const { name, version } = JSON.parse(fs.readFileSync(new URL('../../apps/cli/package.json', import.meta.url), 'utf8'));
let found = false;
try {
  found =
    execFileSync('npm', ['view', `${name}@${version}`, 'version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() ===
    version;
} catch {
  found = false;
}
console.log(found ? 'false' : 'true');
