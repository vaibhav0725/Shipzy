import type { Stack } from '@aws-sdk/client-cloudformation';
import { uiErr } from './ui.js';

// Injected by the bundler; plain `tsc` builds (and tests) have no value for it.
declare const __SHIPZY_VERSION__: string | undefined;

export const CLI_VERSION: string = typeof __SHIPZY_VERSION__ === 'undefined' ? 'dev' : __SHIPZY_VERSION__;

/** The shipzy version that last ran `init` on a stack ("" for a stack set up before versions were recorded). */
export const stackVersionOf = (stack: Stack): string =>
  stack.Parameters?.find((p) => p.ParameterKey === 'ShipzyVersion')?.ParameterValue ?? '';

/** Compares two versions like 0.1.0, 0.1.0-beta.2 or 1.2.0-rc.1: negative, zero or positive. */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => {
    const [core = '', pre] = v.split('-', 2);
    return { nums: core.split('.').map((n) => Number(n) || 0), pre };
  };
  const x = parse(a);
  const y = parse(b);
  for (let i = 0; i < 3; i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d !== 0) return d;
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === undefined) return 1; // 1.0.0 is newer than 1.0.0-rc.1
  if (y.pre === undefined) return -1;
  const xp = x.pre.split('.');
  const yp = y.pre.split('.');
  for (let i = 0; i < Math.max(xp.length, yp.length); i++) {
    const p = xp[i];
    const q = yp[i];
    if (p === undefined) return -1;
    if (q === undefined) return 1;
    const pn = Number(p);
    const qn = Number(q);
    const d = !Number.isNaN(pn) && !Number.isNaN(qn) ? pn - qn : p.localeCompare(q);
    if (d !== 0) return d;
  }
  return 0;
}

/** A warning when this CLI and the stack it talks to are out of step, or undefined when they match. */
export function versionMismatch(cliVersion: string, stackVersion: string, stackName: string): string | undefined {
  if (cliVersion === 'dev') return undefined;
  if (!stackVersion) {
    return `Stack "${stackName}" was set up by a shipzy version that did not record itself. Run \`shipzy init\` to bring it up to date with ${cliVersion}.`;
  }
  const order = compareVersions(cliVersion, stackVersion);
  if (order > 0)
    return `Stack "${stackName}" was last updated by shipzy ${stackVersion}; this is ${cliVersion}. Run \`shipzy init\` to update it.`;
  if (order < 0)
    return `Stack "${stackName}" was last updated by shipzy ${stackVersion}, newer than this CLI (${cliVersion}). Update the CLI: npm install -g shipzy@beta`;
  return undefined;
}

let warned = false;
/** Prints the mismatch warning once per run. */
export function warnOnVersionMismatch(stack: Stack, stackName: string): void {
  if (warned) return;
  const message = versionMismatch(CLI_VERSION, stackVersionOf(stack), stackName);
  if (!message) return;
  warned = true;
  console.warn(`${uiErr.yellow(uiErr.bold('Note:'))} ${message}`);
}
