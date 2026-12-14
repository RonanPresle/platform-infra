import { commonWorkflowRef, GITHUB_OIDC_HOST } from '../github-deploy-roles/stack.ts'
import type { PolicyStatementJson } from './catalog/index.ts'
import { iamRole, type RepoIdentity } from './deploy-roles.ts'
import { previewChainRoleName, previewStackPattern } from './naming.ts'

/**
 * The only tokens `preview-<repo>-github-teardown` accepts: `preview-destroy.yml` on a PR closed without merging
 * (merge ref) or after merging (`main`), and `preview-sweep.yml` on `main`.
 * `pull_request:ref:refs/heads/*` is never accepted, because it also admits `pull_request_target`.
 */
export function previewTeardownSubs({ owner, ownerId, repo, repoId }: RepoIdentity): string[] {
  const r = `repo:${owner}@${ownerId}/${repo}@${repoId}`
  const destroy = commonWorkflowRef('preview-destroy.yml')
  const sweep = commonWorkflowRef('preview-sweep.yml')
  return [
    `${r}:pull_request:ref:refs/pull/*/merge:${destroy}`,
    `${r}:pull_request:ref:refs/heads/main:${destroy}`,
    `${r}:ref:refs/heads/main:ref:refs/heads/main:${sweep}`,
  ]
}

export function previewTeardownConditions(identity: RepoIdentity): Record<string, Record<string, string | string[]>> {
  return {
    StringEquals: { [`${GITHUB_OIDC_HOST}:aud`]: 'sts.amazonaws.com' },
    StringLike: { [`${GITHUB_OIDC_HOST}:sub`]: previewTeardownSubs(identity) },
  }
}

export interface TeardownPolicyInput {
  repo: string
  partition: string
  region: string
  account: string
}

/** Statements of `preview-<repo>-github-teardown`: delete preview stacks only, no S3. */
export function teardownStatements({ repo, partition, region, account }: TeardownPolicyInput): PolicyStatementJson[] {
  const execRole = iamRole(partition, account, previewChainRoleName(repo, 'cfn-exec'))
  const stacks = `arn:${partition}:cloudformation:${region}:${account}:stack/${previewStackPattern(repo)}/*`
  return [
    // ListStacks does not support resource-level permissions.
    { Effect: 'Allow', Action: ['cloudformation:ListStacks'], Resource: ['*'] },
    { Effect: 'Allow', Action: ['cloudformation:DescribeStacks', 'cloudformation:DeleteStack'], Resource: [stacks] },
    // A missing key makes StringNotEquals false, so the Null guard closes that gap.
    {
      Effect: 'Deny',
      Action: ['cloudformation:DeleteStack'],
      Resource: ['*'],
      Condition: { Null: { 'cloudformation:RoleArn': 'true' } },
    },
    {
      Effect: 'Deny',
      Action: ['cloudformation:DeleteStack'],
      Resource: ['*'],
      Condition: { StringNotEquals: { 'cloudformation:RoleArn': execRole } },
    },
    {
      Effect: 'Allow',
      Action: ['iam:PassRole'],
      Resource: [execRole],
      Condition: { StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' } },
    },
  ]
}

/** Statements of `preview-<repo>-file-publish`: write only under the repo prefix. */
export function filePublishStatements(repo: string, bucketArn: string): PolicyStatementJson[] {
  return [
    { Effect: 'Allow', Action: ['s3:GetBucketLocation'], Resource: [bucketArn] },
    {
      Effect: 'Allow',
      Action: ['s3:ListBucket'],
      Resource: [bucketArn],
      Condition: { StringLike: { 's3:prefix': [`${repo}/*`] } },
    },
    { Effect: 'Allow', Action: ['s3:PutObject'], Resource: [`${bucketArn}/${repo}/*`] },
  ]
}
