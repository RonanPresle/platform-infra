import { commonWorkflowRef, GITHUB_OIDC_HOST } from '../github-oidc.ts'
import type { PolicyStatementJson } from './catalog/index.ts'
import { iamRole, passExecRole, previewStacksArn, requireExecRole, type RepoIdentity } from './chain-statements.ts'
import { previewBootstrapVersionParameter, previewChainRoleName } from './naming.ts'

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
const ROLE_ARN_ACTIONS = [
  'cloudformation:CreateChangeSet',
  'cloudformation:CreateStack',
  'cloudformation:UpdateStack',
  'cloudformation:DeleteStack',
]

/** The only token the preview OIDC role accepts: a deploy job of `preview-deploy.yml` in the `preview` environment. */
export function previewOidcSub({ owner, ownerId, repo, repoId }: RepoIdentity): string {
  const workflow = commonWorkflowRef('preview-deploy.yml')
  return `repo:${owner}@${ownerId}/${repo}@${repoId}:environment:preview:ref:refs/pull/*/merge:${workflow}`
}

/** Trust conditions of `preview-<repo>-github`. `sub` contains `*`, so it needs StringLike. */
export function previewOidcConditions(identity: RepoIdentity): Record<string, Record<string, string>> {
  return {
    StringEquals: { [`${GITHUB_OIDC_HOST}:aud`]: 'sts.amazonaws.com' },
    StringLike: { [`${GITHUB_OIDC_HOST}:sub`]: previewOidcSub(identity) },
  }
}

/** `preview-<repo>-github` may assume only the deploy and file-publish roles. */
export function githubRoleStatements(repo: string, partition: string, account: string): PolicyStatementJson[] {
  return [
    {
      Effect: 'Allow',
      Action: ['sts:AssumeRole'],
      Resource: [
        iamRole(partition, account, previewChainRoleName(repo, 'cdk-deploy')),
        iamRole(partition, account, previewChainRoleName(repo, 'file-publish')),
      ],
    },
  ]
}

export interface DeployPolicyInput {
  repo: string
  env: string
  partition: string
  region: string
  account: string
  bucketArn: string
}

/** Statements of `preview-<repo>-cdk-deploy`. */
export function cdkDeployStatements(input: DeployPolicyInput): PolicyStatementJson[] {
  const { repo, env, partition, region, account, bucketArn } = input
  const execRole = iamRole(partition, account, previewChainRoleName(repo, 'cfn-exec'))
  const stacks = previewStacksArn(partition, region, account, repo)
  return [
    { Effect: 'Allow', Action: CFN_ACTIONS, Resource: [stacks] },
    ...requireExecRole(ROLE_ARN_ACTIONS, execRole),
    {
      Effect: 'Deny',
      Action: ['cloudformation:CreateChangeSet'],
      Resource: ['*'],
      Condition: { Null: { 'cloudformation:ImportResourceTypes': 'false' } },
    },
    passExecRole(execRole),
    {
      Effect: 'Allow',
      Action: ['ssm:GetParameter'],
      Resource: [`arn:${partition}:ssm:${region}:${account}:parameter${previewBootstrapVersionParameter(env)}`],
    },
    { Effect: 'Allow', Action: ['s3:GetObject'], Resource: [`${bucketArn}/${repo}/*`] },
  ]
}
