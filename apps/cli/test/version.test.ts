import { describe, expect, it } from 'vitest';
import { compareVersions, stackVersionOf, versionMismatch } from '../src/lib/version.js';

describe('compareVersions', () => {
  it.each([
    ['0.1.0', '0.1.0', 0],
    ['0.2.0', '0.1.9', 1],
    ['1.0.0', '0.9.9', 1],
    ['0.1.0-beta.10', '0.1.0-beta.2', 1],
    ['0.1.0-rc.1', '0.1.0-beta.5', 1],
    ['0.1.0', '0.1.0-rc.3', 1],
    ['0.1.0-beta.2', '0.1.0-beta.2', 0],
  ])('%s against %s', (a, b, sign) => {
    expect(Math.sign(compareVersions(a, b)) + 0).toBe(sign);
    expect(Math.sign(compareVersions(b, a)) + 0).toBe(-sign + 0);
  });
});

describe('versionMismatch', () => {
  it('says nothing when they match, or for a development build', () => {
    expect(versionMismatch('0.1.0-beta.3', '0.1.0-beta.3', 'Deployer')).toBeUndefined();
    expect(versionMismatch('dev', '0.1.0-beta.3', 'Deployer')).toBeUndefined();
  });

  it('asks for init when the stack is older or unrecorded', () => {
    expect(versionMismatch('0.1.0-beta.3', '0.1.0-beta.2', 'Deployer')).toMatch(/last updated by shipzy 0.1.0-beta.2.*Run `shipzy init`/);
    expect(versionMismatch('0.1.0-beta.3', '', 'Deployer')).toMatch(/did not record itself.*shipzy init/);
  });

  it('asks for a CLI update when the stack is newer', () => {
    expect(versionMismatch('0.1.0-beta.2', '0.1.0-beta.3', 'Deployer')).toMatch(/newer than this CLI.*Update the CLI/);
  });
});

describe('stackVersionOf', () => {
  it('reads the ShipzyVersion parameter', () => {
    expect(stackVersionOf({ Parameters: [{ ParameterKey: 'ShipzyVersion', ParameterValue: '0.1.0' }] } as never)).toBe('0.1.0');
    expect(stackVersionOf({} as never)).toBe('');
  });
});
