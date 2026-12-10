// The least-privilege IAM policy shipped in docs/iam/ grants access only to resources whose names start with
// "Deployer" (stacks, roles, functions, log groups) or "deployer" (buckets, parameters). A stack with any other name
// works for an admin but fails for a user on that policy with an "is not authorized" error that does not say why.

export const POLICY_PREFIX = 'Deployer';

/** True when the shipped IAM policy covers a stack of this name. */
export const coveredByPolicy = (stackName: string): boolean => stackName.startsWith(POLICY_PREFIX);

const isPermissionError = (message: string): boolean =>
  /not authorized to perform|AccessDenied|is not authorized|UnauthorizedOperation/i.test(message);

/** A short explanation of the name rule, for the start of `init`, or undefined when the name is covered. */
export function stackNameNotice(stackName: string): string | undefined {
  if (coveredByPolicy(stackName)) return undefined;
  return (
    `The IAM policy that comes with shipzy (docs/iam/shipzy-cli-policy.json) only covers stacks whose names start with ` +
    `"${POLICY_PREFIX}". With that policy "${stackName}" will be refused; use a name like "${POLICY_PREFIX}${capitalise(stackName)}" instead. ` +
    `An administrator, or a policy you widened yourself, is not affected.`
  );
}

// Actions added to the shipped policy after the first release: refusing one of these means the policy is out of date.
const NEWER_PERMISSIONS =
  /\b(sns:|cloudwatch:(PutMetricAlarm|DeleteAlarms|DescribeAlarms|TagResource)|cloudformation:(Create|Describe|Execute|Delete)ChangeSet)/i;

/** Extra advice for a failed command that was refused permission: an out-of-date policy, or a stack name it does not cover. */
export function permissionHint(stackName: string, message: string): string {
  if (!isPermissionError(message)) return '';
  if (coveredByPolicy(stackName) && NEWER_PERMISSIONS.test(message)) {
    return (
      `\n\nYour IAM policy is older than this version of shipzy, which needs a few new permissions. Update it from ` +
      `docs/iam/shipzy-cli-policy.json, or re-run docs/iam/create-limited-user.sh with an administrator profile.`
    );
  }
  if (coveredByPolicy(stackName)) return '';
  return (
    `\n\nThis may be the stack name: the IAM policy that comes with shipzy only allows stacks whose names start with ` +
    `"${POLICY_PREFIX}". Try --stack-name ${POLICY_PREFIX}${capitalise(stackName)}, or widen the policy.`
  );
}

const capitalise = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);
