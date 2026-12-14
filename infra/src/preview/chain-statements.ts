import type { PolicyStatementJson } from './catalog/index.ts'
import { previewStackPattern } from './naming.ts'

export interface RepoIdentity {
  owner: string
  ownerId: string
  repo: string
  repoId: string
}

export const iamRole = (partition: string, account: string, name: string) => `arn:${partition}:iam::${account}:role/${name}`

/** ARN pattern of a repo's preview stacks. */
export const previewStacksArn = (partition: string, region: string, account: string, repo: string) =>
  `arn:${partition}:cloudformation:${region}:${account}:stack/${previewStackPattern(repo)}/*`

/** Denies `actions` unless they carry the given service role; a missing key would slip past StringNotEquals, hence the Null guard. */
export function requireExecRole(actions: string[], execRole: string): PolicyStatementJson[] {
  return [
    { Effect: 'Deny', Action: actions, Resource: ['*'], Condition: { Null: { 'cloudformation:RoleArn': 'true' } } },
    { Effect: 'Deny', Action: actions, Resource: ['*'], Condition: { StringNotEquals: { 'cloudformation:RoleArn': execRole } } },
  ]
}

/** PassRole of the exec role, to CloudFormation only. */
export function passExecRole(execRole: string): PolicyStatementJson {
  return {
    Effect: 'Allow',
    Action: ['iam:PassRole'],
    Resource: [execRole],
    Condition: { StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' } },
  }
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
