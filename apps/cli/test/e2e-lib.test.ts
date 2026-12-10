import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JavaScript test script without type declarations
import { injectMarker, parseArgs, pickLiveHost, validateStackName } from '../../../scripts/e2e/lib.mjs';

describe('end-to-end test helpers', () => {
  it('refuses the default stack and names outside the IAM policy', () => {
    expect(validateStackName('')).toMatch(/--stack-name/);
    expect(validateStackName('Deployer')).toMatch(/default stack/);
    expect(validateStackName('ShipzyE2e')).toMatch(/must start with "Deployer"/);
    expect(validateStackName('DeployerE2e')).toBeUndefined();
    expect(validateStackName('DeployerE2e123456789')).toBeUndefined();
  });

  it('parses options', () => {
    expect(parseArgs(['--stack-name', 'DeployerE2e', '--from', '0.1.0-beta.1', '--remote', '--yes'])).toMatchObject({
      stackName: 'DeployerE2e',
      from: '0.1.0-beta.1',
      remote: true,
      yes: true,
      keep: false,
    });
    expect(() => parseArgs(['--stack-name'])).toThrow(/needs a value/);
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown option/);
  });

  it('stamps the page once, replacing an earlier stamp', () => {
    const html = '<html><head><title>x</title></head><body></body></html>';
    const once = injectMarker(html, 'run-v1');
    expect(once).toContain('<meta name="shipzy-e2e" content="run-v1" />');
    const twice = injectMarker(once, 'run-v2');
    expect(twice).toContain('content="run-v2"');
    expect(twice).not.toContain('run-v1');
    expect(() => injectMarker('<p>no head</p>', 'x')).toThrow();
  });

  it('finds where a project is live', () => {
    const projects = [
      { name: 'a', live: [] },
      { name: 'b', live: [{ host: 'd123.cloudfront.net' }] },
    ];
    expect(pickLiveHost(projects, 'b')).toBe('d123.cloudfront.net');
    expect(pickLiveHost(projects, 'a')).toBeUndefined();
  });
});
