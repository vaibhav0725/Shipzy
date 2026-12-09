// The IAM policy and setup script are kept in docs/iam/ and served by the website from apps/website/public/iam/.
// The website keeps its own copy so it can be built and deployed on its own (for example by `shipzy deploy --remote`,
// which uploads only that folder). This check, run in CI, makes sure the two copies never drift apart.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const source = 'docs/iam';
const copy = 'apps/website/public/iam';
const names = new Set([...readdirSync(source), ...readdirSync(copy)]);
let drift = 0;
for (const name of names) {
  let a, b;
  try {
    a = readFileSync(join(source, name));
    b = readFileSync(join(copy, name));
  } catch {
    console.error(`${name} exists in only one of ${source}/ and ${copy}/`);
    drift++;
    continue;
  }
  if (!a.equals(b)) {
    console.error(`${copy}/${name} differs from ${source}/${name}. Copy it over: cp ${source}/${name} ${copy}/`);
    drift++;
  }
}
if (drift) process.exit(1);
console.log(`IAM files match (${names.size} checked).`);
