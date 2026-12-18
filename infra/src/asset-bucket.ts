import { Duration, RemovalPolicy } from 'aws-cdk-lib'
import { AnyPrincipal, Effect, PolicyStatement } from 'aws-cdk-lib/aws-iam'
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from 'aws-cdk-lib/aws-s3'
import type { Construct } from 'constructs'


const WRITE_ACTIONS = ['s3:PutObject', 's3:DeleteObject', 's3:AbortMultipartUpload']
export const READER_ROLES = ['cdk-deploy', 'cfn-exec', 'file-publish'] as const
export type BucketRole = (typeof READER_ROLES)[number]

/** Tier asset bucket (docs/asset-buckets.md): SSE-S3, Block Public Access, BucketOwnerEnforced, TLS only, kept on stack delete. */
export function createAssetBucket(scope: Construct, id: string, bucketName: string, expiration?: Duration): Bucket {
  return new Bucket(scope, id, {
    bucketName,
    encryption: BucketEncryption.S3_MANAGED,
    blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
    objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
    enforceSSL: true,
    versioned: false,
    removalPolicy: RemovalPolicy.RETAIN,
    autoDeleteObjects: false,
    lifecycleRules: [{ ...(expiration ? { expiration } : {}), abortIncompleteMultipartUploadAfter: Duration.days(1) }],
  })
}

/**
 * Per-repo prefix policy: writes under `<repo>/*` only from the repo's file-publish role, reads only from its
 * deploy, exec and file-publish roles, and no write outside every repo prefix. `roleArn` gives a chain role's ARN.
 */
export function addRepoPrefixPolicies(bucket: Bucket, repos: readonly string[], roleArn: (repo: string, role: BucketRole) => string): void {
  const objects = (repo: string) => bucket.arnForObjects(`${repo}/*`)
  for (const repo of repos) {
    const label = repo.replace(/(^|[^a-zA-Z0-9]+)([a-zA-Z0-9])/g, (_m, _s, c: string) => c.toUpperCase())
    bucket.addToResourcePolicy(
      new PolicyStatement({
        sid: `DenyWrite${label}`,
        effect: Effect.DENY,
        principals: [new AnyPrincipal()],
        actions: WRITE_ACTIONS,
        resources: [objects(repo)],
        conditions: { ArnNotEquals: { 'aws:PrincipalArn': roleArn(repo, 'file-publish') } },
      }),
    )
    bucket.addToResourcePolicy(
      new PolicyStatement({
        sid: `DenyRead${label}`,
        effect: Effect.DENY,
        principals: [new AnyPrincipal()],
        actions: ['s3:GetObject'],
        resources: [objects(repo)],
        conditions: { ArnNotEquals: { 'aws:PrincipalArn': READER_ROLES.map((r) => roleArn(repo, r)) } },
      }),
    )
  }
  const outside = new PolicyStatement({
    sid: 'DenyWriteOutsidePrefixes',
    effect: Effect.DENY,
    principals: [new AnyPrincipal()],
    actions: WRITE_ACTIONS,
  })
  if (repos.length === 0) outside.addResources(bucket.arnForObjects('*'))
  else outside.addNotResources(...repos.map(objects))
  bucket.addToResourcePolicy(outside)
}
