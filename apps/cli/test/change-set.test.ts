import {
  CloudFormationClient,
  CreateChangeSetCommand,
  DeleteChangeSetCommand,
  DescribeChangeSetCommand,
  ExecuteChangeSetCommand,
  UpdateStackCommand,
} from '@aws-sdk/client-cloudformation';
import { mockClient } from 'aws-sdk-client-mock';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ALLOW_ENV, riskyChanges, updateThroughChangeSet } from '../src/lib/change-set.js';

const change = (type: string, action: string, replacement?: string, id = 'Res') => ({
  Type: 'Resource' as const,
  ResourceChange: { LogicalResourceId: id, ResourceType: type, Action: action as 'Modify', Replacement: replacement as 'True' },
});

describe('riskyChanges', () => {
  it('flags removing or replacing what holds live state', () => {
    expect(
      riskyChanges([
        change('AWS::CloudFront::Distribution', 'Modify', 'True', 'Distribution'),
        change('AWS::CloudFront::KeyValueStore', 'Remove', undefined, 'Routes'),
        change('AWS::S3::Bucket', 'Modify', 'Conditional', 'Sites'),
      ]),
    ).toEqual([
      { logicalId: 'Distribution', type: 'AWS::CloudFront::Distribution', action: 'replace' },
      { logicalId: 'Routes', type: 'AWS::CloudFront::KeyValueStore', action: 'remove' },
      { logicalId: 'Sites', type: 'AWS::S3::Bucket', action: 'may replace' },
    ]);
  });

  it('lets in-place changes, additions and other resource types through', () => {
    expect(
      riskyChanges([
        change('AWS::CloudFront::Distribution', 'Modify', 'False'),
        change('AWS::S3::Bucket', 'Add'),
        change('AWS::Lambda::Function', 'Modify', 'True'),
        change('AWS::IAM::Role', 'Remove'),
      ]),
    ).toEqual([]);
  });
});

describe('updateThroughChangeSet', () => {
  const cfn = mockClient(CloudFormationClient);
  const client = new CloudFormationClient({});
  const input = { StackName: 'Deployer', TemplateBody: '{}', Parameters: [] };

  beforeEach(() => {
    cfn.reset();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    cfn.on(CreateChangeSetCommand).resolves({});
    cfn.on(ExecuteChangeSetCommand).resolves({});
    cfn.on(DeleteChangeSetCommand).resolves({});
  });
  afterEach(() => vi.unstubAllEnvs());

  const changeSet = (status: string, changes: unknown[] = [], reason?: string) =>
    cfn.on(DescribeChangeSetCommand).resolves({ Status: status as 'CREATE_COMPLETE', StatusReason: reason, Changes: changes as [] });

  it('executes a safe change set', async () => {
    changeSet('CREATE_COMPLETE', [change('AWS::Lambda::Function', 'Modify', 'False')]);
    expect(await updateThroughChangeSet(client, input)).toBe(true);
    expect(cfn.commandCalls(ExecuteChangeSetCommand)).toHaveLength(1);
    expect(cfn.commandCalls(CreateChangeSetCommand)[0]!.args[0].input).toMatchObject({ StackName: 'Deployer', ChangeSetType: 'UPDATE' });
  });

  it('refuses a replacement, deletes the change set, and changes nothing', async () => {
    changeSet('CREATE_COMPLETE', [change('AWS::CloudFront::KeyValueStore', 'Modify', 'True', 'Routes')]);
    await expect(updateThroughChangeSet(client, input)).rejects.toThrow(/replace Routes \(AWS::CloudFront::KeyValueStore\)/);
    expect(cfn.commandCalls(ExecuteChangeSetCommand)).toHaveLength(0);
    expect(cfn.commandCalls(DeleteChangeSetCommand)).toHaveLength(1);
  });

  it(`goes ahead with a replacement when ${ALLOW_ENV}=1`, async () => {
    vi.stubEnv(ALLOW_ENV, '1');
    changeSet('CREATE_COMPLETE', [change('AWS::CloudFront::KeyValueStore', 'Modify', 'True', 'Routes')]);
    expect(await updateThroughChangeSet(client, input)).toBe(true);
    expect(cfn.commandCalls(ExecuteChangeSetCommand)).toHaveLength(1);
  });

  it('reports no changes, and cleans up', async () => {
    changeSet('FAILED', [], "The submitted information didn't contain changes. Submit different information to create a change set.");
    expect(await updateThroughChangeSet(client, input)).toBe(false);
    expect(cfn.commandCalls(DeleteChangeSetCommand)).toHaveLength(1);
  });

  it('explains a change set that could not be prepared', async () => {
    changeSet('FAILED', [], 'Parameter BudgetEmail is invalid');
    await expect(updateThroughChangeSet(client, input)).rejects.toThrow('Parameter BudgetEmail is invalid');
  });

  it('falls back to a plain update for credentials that may not create change sets', async () => {
    cfn
      .on(CreateChangeSetCommand)
      .rejects(Object.assign(new Error('User is not authorized to perform: cloudformation:CreateChangeSet'), { name: 'AccessDenied' }));
    cfn.on(UpdateStackCommand).resolves({});
    expect(await updateThroughChangeSet(client, input)).toBe(true);
    expect(cfn.commandCalls(UpdateStackCommand)).toHaveLength(1);
    expect(console.warn).toHaveBeenCalled();
  });
});
