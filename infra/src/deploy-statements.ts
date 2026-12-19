// Deploy-role statements shared by the tier 1a (cd/chain.ts) and tier 1b (sandbox/chain.ts) chains.
import type { PolicyStatementJson } from './preview/catalog/index.ts'
import { iamRole, passExecRole, requireExecRole } from './preview/chain-statements.ts'

/** CloudFormation actions a deploy role may run on the stacks it is scoped to. */
export const CFN_ACTIONS = [
  'cloudformation:CreateChangeSet',
  'cloudformation:CreateStack',
  'cloudformation:DeleteChangeSet',
  'cloudformation:DeleteStack',
  'cloudformation:DescribeChangeSet',
  'cloudformation:DescribeStackEvents',
  'cloudformation:DescribeStackResources',
  'cloudformation:DescribeStacks',
  'cloudformation:ExecuteChangeSet',
  'cloudformation:GetTemplate',
  'cloudformation:ListStackResources',
  'cloudformation:UpdateStack',
]
// Actions that take a service role; each must carry the repo's exec role.
export const ROLE_ARN_ACTIONS = ['cloudformation:CreateChangeSet', 'cloudformation:CreateStack', 'cloudformation:UpdateStack', 'cloudformation:DeleteStack']

/** ARN pattern of the stacks named `pattern` in a region and account. */
export const stackArn = (partition: string, region: string, account: string, pattern: string) =>
  `arn:${partition}:cloudformation:${region}:${account}:stack/${pattern}/*`

/** Statements every deploy role carries after its stack Allow: bootstrap version read, exec role pinned, no resource import, PassRole to CloudFormation, asset read. */
export function execRoleDeployStatements(
  partition: string,
  region: string,
  account: string,
  execRoleName: string,
  bucketArn: string,
  repo: string,
): PolicyStatementJson[] {
  const execRole = iamRole(partition, account, execRoleName)
  return [
    // The CDK CLI checks the bootstrap version before deploying (BootstrapVersionSsmConfirmationFailed without it).
    { Effect: 'Allow', Action: ['ssm:GetParameter'], Resource: [`arn:${partition}:ssm:${region}:${account}:parameter/cdk-bootstrap/hnb659fds/version`] },
    ...requireExecRole(ROLE_ARN_ACTIONS, execRole),
    {
      Effect: 'Deny',
      Action: ['cloudformation:CreateChangeSet'],
      Resource: ['*'],
      Condition: { Null: { 'cloudformation:ImportResourceTypes': 'false' } },
    },
    passExecRole(execRole),
    { Effect: 'Allow', Action: ['s3:GetObject'], Resource: [`${bucketArn}/${repo}/*`] },
  ]
}
