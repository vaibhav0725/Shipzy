import {
  type Change,
  type CloudFormationClient,
  CreateChangeSetCommand,
  DeleteChangeSetCommand,
  DescribeChangeSetCommand,
  ExecuteChangeSetCommand,
  UpdateStackCommand,
  type UpdateStackCommandInput,
  waitUntilChangeSetCreateComplete,
} from '@aws-sdk/client-cloudformation';
import { errorMessage } from './aws.js';
import { uiErr } from './ui.js';

// Every stack update goes through a change set first, so an update that would delete or replace something that
// holds live state (a distribution, the routing table, a bucket, a certificate, a DNS record) is stopped before it
// runs. On an existing install, a replacement means downtime or lost data: a new distribution gets a new address, a
// new routing table starts empty, and a bucket cannot be replaced while it holds files.

/** Resource types whose deletion or replacement would take sites down or lose data. */
export const PROTECTED_TYPES = new Set([
  'AWS::CloudFront::Distribution',
  'AWS::CloudFront::KeyValueStore',
  'AWS::CloudFront::Function',
  'AWS::CloudFront::OriginAccessControl',
  'AWS::S3::Bucket',
  'AWS::SecretsManager::Secret',
  'AWS::CertificateManager::Certificate',
  'AWS::Route53::RecordSet',
  'AWS::Route53::RecordSetGroup',
  'AWS::Lambda::Url',
]);

/** Set this to go ahead with an update that replaces or removes a protected resource. */
export const ALLOW_ENV = 'SHIPZY_ALLOW_REPLACEMENT';

export interface RiskyChange {
  logicalId: string;
  type: string;
  /** what CloudFormation would do */
  action: 'remove' | 'replace' | 'may replace';
}

/** The changes in a change set that would remove or replace a protected resource. */
export function riskyChanges(changes: Change[]): RiskyChange[] {
  const risky: RiskyChange[] = [];
  for (const { ResourceChange: rc } of changes) {
    if (!rc?.ResourceType || !PROTECTED_TYPES.has(rc.ResourceType)) continue;
    const action =
      rc.Action === 'Remove'
        ? 'remove'
        : rc.Action === 'Modify' && rc.Replacement === 'True'
          ? 'replace'
          : rc.Action === 'Modify' && rc.Replacement === 'Conditional'
            ? 'may replace'
            : undefined;
    if (action) risky.push({ logicalId: rc.LogicalResourceId ?? '?', type: rc.ResourceType, action });
  }
  return risky;
}

const isNoChanges = (reason: string) => /didn't contain changes|No updates are to be performed|no changes/i.test(reason);
const isAccessDenied = (message: string) => /AccessDenied|not authorized to perform/i.test(message);

/**
 * Updates a stack through a change set: creates it, refuses it when it would remove or replace a protected resource
 * (unless SHIPZY_ALLOW_REPLACEMENT=1), otherwise executes it. Returns false when there was nothing to change.
 * The caller waits for the update to finish, as after UpdateStack.
 *
 * Credentials that may not create change sets (a policy from before this existed) fall back to a plain update,
 * with a warning, so an older install keeps working.
 */
export async function updateThroughChangeSet(cfn: CloudFormationClient, input: UpdateStackCommandInput): Promise<boolean> {
  const stackName = input.StackName!;
  const changeSetName = `shipzy-${Date.now()}`;
  try {
    await cfn.send(new CreateChangeSetCommand({ ...input, StackName: stackName, ChangeSetName: changeSetName, ChangeSetType: 'UPDATE' }));
  } catch (err) {
    if (!isAccessDenied(errorMessage(err))) throw err;
    console.warn(
      `${uiErr.yellow(uiErr.bold('Warning:'))} these credentials may not create CloudFormation change sets, so this update of ` +
        `${stackName} is not checked for replaced resources first. Update the IAM policy from docs/iam/shipzy-cli-policy.json.`,
    );
    try {
      await cfn.send(new UpdateStackCommand(input));
      return true;
    } catch (updateErr) {
      if (isNoChanges(errorMessage(updateErr))) return false;
      throw updateErr;
    }
  }

  const ref = { StackName: stackName, ChangeSetName: changeSetName };
  const discard = () => cfn.send(new DeleteChangeSetCommand(ref)).catch(() => undefined);
  try {
    await waitUntilChangeSetCreateComplete({ client: cfn, maxWaitTime: 600 }, ref);
  } catch {
    const failed = await cfn.send(new DescribeChangeSetCommand(ref)).catch(() => undefined);
    await discard();
    if (isNoChanges(failed?.StatusReason ?? '')) return false;
    throw new Error(`CloudFormation could not prepare the update of ${stackName}: ${failed?.StatusReason ?? 'unknown reason'}`);
  }

  const changes: Change[] = [];
  let token: string | undefined;
  do {
    const page = await cfn.send(new DescribeChangeSetCommand({ ...ref, NextToken: token }));
    changes.push(...(page.Changes ?? []));
    token = page.NextToken;
  } while (token);

  const risky = riskyChanges(changes);
  if (risky.length > 0 && process.env[ALLOW_ENV] !== '1') {
    await discard();
    const lines = risky.map((r) => `  ${r.action} ${r.logicalId} (${r.type})`);
    throw new Error(
      `Stopped before updating ${stackName}: the update would\n${lines.join('\n')}\n` +
        `On a running install that means downtime or lost data, so nothing was changed. If this is intended (for example ` +
        `on a test stack), run the command again with ${ALLOW_ENV}=1.`,
    );
  }
  if (risky.length > 0)
    console.warn(`${uiErr.yellow(uiErr.bold('Warning:'))} ${ALLOW_ENV}=1: replacing or removing ${risky.length} protected resource(s).`);

  await cfn.send(new ExecuteChangeSetCommand(ref));
  return true;
}
