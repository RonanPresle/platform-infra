import { commonWorkflowRef, GITHUB_OIDC_HOST } from '../github-oidc.ts'
import type { PolicyStatementJson } from './catalog/index.ts'
import { iamRole, passExecRole, previewStacksArn, requireExecRole, type RepoIdentity } from './chain-statements.ts'
import { previewChainRoleName } from './naming.ts'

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
  const stacks = previewStacksArn(partition, region, account, repo)
  return [
    // ListStacks does not support resource-level permissions.
    { Effect: 'Allow', Action: ['cloudformation:ListStacks'], Resource: ['*'] },
    { Effect: 'Allow', Action: ['cloudformation:DescribeStacks', 'cloudformation:DeleteStack'], Resource: [stacks] },
    ...requireExecRole(['cloudformation:DeleteStack'], execRole),
    passExecRole(execRole),
  ]
}
