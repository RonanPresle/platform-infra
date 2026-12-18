// Tier 1a (CD) chain statements: `<env>-<repo>-{github,cdk-deploy,file-publish}`. The exec role and boundary come from preview/chain.ts.
import type { Environment } from '../config.ts'
import { commonWorkflowRef, GITHUB_OIDC_HOST } from '../github-oidc.ts'
import { githubOidcProviderStackId } from '../github-oidc-provider/stack.ts'
import { iamRole, passExecRole, requireExecRole, type RepoIdentity } from '../preview/chain-statements.ts'
import type { PolicyStatementJson } from '../preview/catalog/index.ts'
import { previewStackId } from '../preview/stack.ts'
import { chainName, chainRoleName, type ChainRole } from '../tier-naming.ts'

export const cdStackId = (env: string) => `${env}-platform-infra-cd`
export const sandboxStackId = (env: string) => `${env}-platform-infra-sandbox`

/** Name of a role of the repo's CD chain, e.g. `dev-hikers-cdk-deploy`. */
export const cdRoleName = (env: string, repo: string, role: ChainRole) => chainRoleName(chainName('cd', repo, env), role)

const CFN_ACTIONS = [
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
const ROLE_ARN_ACTIONS = ['cloudformation:CreateChangeSet', 'cloudformation:CreateStack', 'cloudformation:UpdateStack', 'cloudformation:DeleteStack']

/** The only token the CD role accepts: a `cd.yml` run on `main` in the `<env>` environment. */
export function cdOidcSub({ owner, ownerId, repo, repoId }: RepoIdentity, env: string): string {
  return `repo:${owner}@${ownerId}/${repo}@${repoId}:environment:${env}:ref:refs/heads/main:${commonWorkflowRef('cd.yml')}`
}

/** Trust conditions of `<env>-<repo>-github`. The sub has no wildcard, so StringEquals. */
export function cdOidcConditions(identity: RepoIdentity, env: string): Record<string, Record<string, string>> {
  return { StringEquals: { [`${GITHUB_OIDC_HOST}:aud`]: 'sts.amazonaws.com', [`${GITHUB_OIDC_HOST}:sub`]: cdOidcSub(identity, env) } }
}

/** `<env>-<repo>-github` may assume only the deploy and file-publish roles. */
export function cdGithubRoleStatements(env: string, repo: string, partition: string, account: string): PolicyStatementJson[] {
  return [
    {
      Effect: 'Allow',
      Action: ['sts:AssumeRole'],
      Resource: [iamRole(partition, account, cdRoleName(env, repo, 'cdk-deploy')), iamRole(partition, account, cdRoleName(env, repo, 'file-publish'))],
    },
  ]
}

/** Admin stacks CD must never touch, even when a repo's stack pattern (`<env>-platform-infra-*`) would cover them. */
export const adminStackNames = (env: Environment) => [cdStackId(env), previewStackId(env), sandboxStackId(env), githubOidcProviderStackId(env)]

export interface CdDeployPolicyInput {
  repo: string
  env: Environment
  partition: string
  region: string
  account: string
  bucketArn: string
}

/** Statements of `<env>-<repo>-cdk-deploy`. */
export function cdDeployStatements({ repo, env, partition, region, account, bucketArn }: CdDeployPolicyInput): PolicyStatementJson[] {
  const execRole = iamRole(partition, account, cdRoleName(env, repo, 'cfn-exec'))
  const stack = (pattern: string) => `arn:${partition}:cloudformation:${region}:${account}:stack/${pattern}/*`
  return [
    { Effect: 'Allow', Action: CFN_ACTIONS, Resource: [stack(`${env}-${repo}`), stack(`${env}-${repo}-*`)] },
    { Effect: 'Deny', Action: ['cloudformation:*'], Resource: adminStackNames(env).map(stack) },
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

/** Trust conditions of `<env>-<repo>-github-diff`: PR merge refs and `main`, both from rpsi-common's `cdk-diff.yml` at `main`. */
export function diffOidcConditions({ owner, ownerId, repo, repoId }: RepoIdentity): Record<string, Record<string, unknown>> {
  const claim = `repo:${owner}@${ownerId}/${repo}@${repoId}`
  const workflow = commonWorkflowRef('cdk-diff.yml')
  return {
    StringEquals: { [`${GITHUB_OIDC_HOST}:aud`]: 'sts.amazonaws.com' },
    StringLike: {
      [`${GITHUB_OIDC_HOST}:sub`]: [`${claim}:pull_request:ref:refs/pull/*/merge:${workflow}`, `${claim}:ref:refs/heads/main:ref:refs/heads/main:${workflow}`],
    },
  }
}

/** Statements of `<env>-<repo>-github-diff`: read the repo's own stacks and templates, nothing else. */
export function diffStatements(env: string, repo: string, partition: string, region: string, account: string): PolicyStatementJson[] {
  const stack = (pattern: string) => `arn:${partition}:cloudformation:${region}:${account}:stack/${pattern}/*`
  return [{ Effect: 'Allow', Action: ['cloudformation:DescribeStacks', 'cloudformation:GetTemplate'], Resource: [stack(`${env}-${repo}`), stack(`${env}-${repo}-*`)] }]
}
