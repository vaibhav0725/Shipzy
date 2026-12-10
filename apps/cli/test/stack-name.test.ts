import { describe, expect, it } from 'vitest';
import { coveredByPolicy, permissionHint, stackNameNotice } from '../src/lib/stack-name.js';

const DENIED =
  'User: arn:aws:iam::123456789012:user/deployer-cli is not authorized to perform: cloudformation:DescribeStacks on resource: arn:aws:cloudformation:us-east-1:123456789012:stack/ShipzyTest/*';

describe('stack names and the shipped IAM policy', () => {
  it('covers the default name and any name starting with Deployer', () => {
    for (const name of ['Deployer', 'DeployerStaging', 'DeployerSmokeTest']) expect(coveredByPolicy(name)).toBe(true);
    for (const name of ['ShipzyTest', 'Staging', 'deployer']) expect(coveredByPolicy(name)).toBe(false);
  });

  it('notes the rule at init only for an uncovered name, and suggests one that works', () => {
    expect(stackNameNotice('Deployer')).toBeUndefined();
    expect(stackNameNotice('staging')).toContain('"DeployerStaging"');
  });

  it('explains a permission error caused by the name', () => {
    expect(permissionHint('ShipzyTest', DENIED)).toContain('--stack-name DeployerShipzyTest');
    expect(permissionHint('ShipzyTest', 'AccessDenied: Access Denied')).not.toBe('');
  });

  it('adds nothing when the name is covered or the error is something else', () => {
    expect(permissionHint('Deployer', DENIED)).toBe('');
    expect(permissionHint('ShipzyTest', 'Stack "ShipzyTest" not found. Run `shipzy init` first.')).toBe('');
  });
});

describe('permissionHint for an out-of-date policy', () => {
  it('points at the policy when a newer action is refused', () => {
    const msg =
      'AlertTopic: User: arn:aws:iam::1:user/deployer-cli is not authorized to perform: SNS:GetTopicAttributes on resource: arn:aws:sns:us-east-1:1:DeployerSmokeTest-alerts';
    expect(permissionHint('DeployerSmokeTest', msg)).toMatch(/IAM policy is older/);
  });

  it('says nothing for an older action on a covered stack', () => {
    expect(permissionHint('Deployer', 'User x is not authorized to perform: s3:PutObject')).toBe('');
  });
});
