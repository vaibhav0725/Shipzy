// Pure helpers for the end-to-end test, kept apart so they can be unit tested without AWS.

const FLAGS = new Set(['--remote', '--keep', '--yes']);
const VALUES = new Set(['--profile', '--region', '--stack-name', '--from']);

/** @param {string[]} argv */
export function parseArgs(argv) {
  const out = {
    profile: process.env.AWS_PROFILE,
    region: undefined,
    stackName: '',
    from: undefined,
    remote: false,
    keep: false,
    yes: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (FLAGS.has(a)) out[a.slice(2)] = true;
    else if (VALUES.has(a)) {
      const value = argv[++i];
      if (!value || value.startsWith('--')) throw new Error(`${a} needs a value`);
      const key = a === '--stack-name' ? 'stackName' : a.slice(2);
      out[key] = value;
    } else throw new Error(`Unknown option ${a}`);
  }
  return out;
}

/** A reason to refuse the stack name, or undefined when it is a safe throwaway name. */
export function validateStackName(name) {
  if (!name) return 'Pass --stack-name, for example --stack-name DeployerE2e.';
  if (name === 'Deployer')
    return 'Refusing to run against "Deployer", the default stack that real sites use. Pick a throwaway name like DeployerE2e.';
  if (!name.startsWith('Deployer')) return `"${name}" must start with "Deployer", because the shipped IAM policy only covers those stacks.`;
  if (!/^[A-Za-z][A-Za-z0-9-]{0,40}$/.test(name))
    return `"${name}" is not a valid stack name (letters, digits and dashes, at most 41 characters).`;
  return undefined;
}

/** Adds <meta name="shipzy-e2e" content="..."> to the page's head. */
export function injectMarker(html, marker) {
  const tag = `<meta name="shipzy-e2e" content="${marker}" />`;
  if (!html.includes('</head>')) throw new Error('index.html has no </head>');
  return html.replace(/<meta name="shipzy-e2e"[^>]*>\s*/g, '').replace('</head>', `  ${tag}\n  </head>`);
}

/** The first host a project is live on, from `shipzy list --json`. */
export function pickLiveHost(projects, name) {
  return projects.find((p) => p.name === name)?.live?.[0]?.host;
}
