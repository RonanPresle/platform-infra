// Tier 1b (sandbox) chain statements: `sandbox-<repo>-{cdk-deploy,file-publish}`. The exec role and boundary come from preview/chain.ts.
import { CFN_ACTIONS, execRoleDeployStatements, stackArn } from '../deploy-statements.ts'
import type { PolicyStatementJson } from '../preview/catalog/index.ts'
import { chainName, chainRoleName, type ChainRole } from '../tier-naming.ts'

export const sandboxStackId = (env: string) => `${env}-platform-infra-sandbox`

/** Name of a role of the repo's sandbox chain, e.g. `sandbox-hikers-cdk-deploy`. */
export const sandboxRoleName = (repo: string, role: ChainRole) => chainRoleName(chainName('sandbox', repo), role)

/** Stack of a user's sandbox: `sb-<user>-<repo>`. */
export const sandboxStackName = (user: string, repo: string) => `sb-${user}-${repo}`

/** `aws:PrincipalArn` pattern of the admin SSO role (the region segment of the path varies). */
export const adminSsoRolePattern = (partition: string, account: string) =>
  `arn:${partition}:iam::${account}:role/aws-reserved/sso.amazonaws.com/*/AWSReservedSSO_AdministratorAccess_*`

/** Trust of the deploy and file-publish roles: the account, but only for the admin SSO role. There is no github role. */
export const sandboxTrustConditions = (partition: string, account: string) => ({
  ArnLike: { 'aws:PrincipalArn': adminSsoRolePattern(partition, account) },
})

export interface SandboxDeployPolicyInput {
  repo: string
  users: readonly string[]
  partition: string
  region: string
  account: string
  bucketArn: string
}

/** Statements of `sandbox-<repo>-cdk-deploy`: each user's stacks by exact name, never `sb-*`. */
export function sandboxDeployStatements({ repo, users, partition, region, account, bucketArn }: SandboxDeployPolicyInput): PolicyStatementJson[] {
  const stack = (pattern: string) => stackArn(partition, region, account, pattern)
  const stacks = users.flatMap((user) => [stack(sandboxStackName(user, repo)), stack(`${sandboxStackName(user, repo)}-*`)])
  return [
    // An empty Resource list is invalid: with no user the role simply has no stack to act on.
    ...(stacks.length > 0 ? [{ Effect: 'Allow' as const, Action: CFN_ACTIONS, Resource: stacks }] : []),
    ...execRoleDeployStatements(partition, region, account, sandboxRoleName(repo, 'cfn-exec'), bucketArn, repo),
  ]
}
