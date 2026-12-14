import { RemovalPolicy, Stack, type StackProps, Duration, Fn } from 'aws-cdk-lib'
import { PolicyStatement, AnyPrincipal, AccountPrincipal, OidcProviderNative, WebIdentityPrincipal, Effect, ManagedPolicy, PolicyDocument, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam'
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from 'aws-cdk-lib/aws-s3'
import { StringParameter } from 'aws-cdk-lib/aws-ssm'
import type { Construct } from 'constructs'
import type { Environment } from '../config.ts'
import type { PreviewConfig } from './config.ts'
import type { Catalog } from './catalog/index.ts'
import { boundaryStatements, execRoleStatements } from './chain.ts'
import { GITHUB_OIDC_HOST } from '../github-oidc.ts'
import { cdkDeployStatements, githubRoleStatements, previewOidcConditions } from './deploy-roles.ts'
import { filePublishStatements } from './chain-statements.ts'
import { previewTeardownConditions, teardownStatements } from './teardown-roles.ts'
import { PreviewGuardHook } from './guard-hook.ts'
import { generatePreviewRules } from './guard-rules.ts'
import { previewAssetBucketName, previewBootstrapVersionParameter, previewChainRoleName } from './naming.ts'

/** Version the CDK CLI reads as the deploy role; 30 satisfies the minimum (22 with session tags). */
export const PREVIEW_BOOTSTRAP_VERSION = '30'

const WRITE_ACTIONS = ['s3:PutObject', 's3:DeleteObject', 's3:AbortMultipartUpload']
const READER_ROLES = ['cdk-deploy', 'cfn-exec', 'file-publish'] as const

export const previewStackId = (env: string) => `${env}-platform-infra-preview`

export interface PreviewStackProps extends StackProps {
  readonly config: PreviewConfig & { env: Environment }
  /** Defaults to the real catalog; tests inject a fake one. */
  readonly catalog?: Catalog
}

/** Admin-only stack (tier 0): never deployed by CD, see infra/src/preview/README.md. */
export class PreviewStack extends Stack {
  readonly assetBucket: Bucket

  constructor(scope: Construct, id: string, props: PreviewStackProps) {
    const { account, region, repos, env } = props.config
    super(scope, id, { ...props, env: { account, region } })

    this.assetBucket = new Bucket(this, 'AssetBucket', {
      bucketName: previewAssetBucketName(env, account, region),
      encryption: BucketEncryption.S3_MANAGED,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      enforceSSL: true,
      versioned: false,
      removalPolicy: RemovalPolicy.RETAIN,
      autoDeleteObjects: false,
      lifecycleRules: [{ expiration: Duration.days(30), abortIncompleteMultipartUploadAfter: Duration.days(1) }],
    })

    const roleArn = (repo: string, role: Parameters<typeof previewChainRoleName>[1]) =>
      Fn.sub(`arn:\${AWS::Partition}:iam::${account}:role/${previewChainRoleName(repo, role)}`)
    const objects = (repo: string) => this.assetBucket.arnForObjects(`${repo}/*`)

    for (const { repo } of repos) {
      const label = repo.replace(/(^|[^a-zA-Z0-9]+)([a-zA-Z0-9])/g, (_m, _s, c: string) => c.toUpperCase())
      this.assetBucket.addToResourcePolicy(
        new PolicyStatement({
          sid: `DenyWrite${label}`,
          effect: Effect.DENY,
          principals: [new AnyPrincipal()],
          actions: WRITE_ACTIONS,
          resources: [objects(repo)],
          conditions: { ArnNotEquals: { 'aws:PrincipalArn': roleArn(repo, 'file-publish') } },
        }),
      )
      this.assetBucket.addToResourcePolicy(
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
    if (repos.length === 0) outside.addResources(this.assetBucket.arnForObjects('*'))
    else outside.addNotResources(...repos.map(({ repo }) => objects(repo)))
    this.assetBucket.addToResourcePolicy(outside)

    const provider = OidcProviderNative.fromOidcProviderArn(
      this,
      'GithubOidcProvider',
      `arn:${this.partition}:iam::${account}:oidc-provider/${GITHUB_OIDC_HOST}`,
    )

    for (const { repo, preview, owner, ownerId, repoId } of repos) {
      const { resourceTypes } = preview
      new Role(this, `${repo}GithubRole`, {
        roleName: previewChainRoleName(repo, 'github'),
        assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, previewOidcConditions({ owner, ownerId, repo, repoId })),
        inlinePolicies: {
          AssumeChain: PolicyDocument.fromJson({
            Version: '2012-10-17',
            Statement: githubRoleStatements(repo, this.partition, account),
          }),
        },
      })
      new Role(this, `${repo}CdkDeployRole`, {
        roleName: previewChainRoleName(repo, 'cdk-deploy'),
        assumedBy: new AccountPrincipal(account).withConditions({
          ArnEquals: { 'aws:PrincipalArn': Fn.sub(`arn:\${AWS::Partition}:iam::${account}:role/${previewChainRoleName(repo, 'github')}`) },
        }),
        inlinePolicies: {
          Deploy: PolicyDocument.fromJson({
            Version: '2012-10-17',
            Statement: cdkDeployStatements({
              repo, env, partition: this.partition, region, account, bucketArn: this.assetBucket.bucketArn,
            }),
          }),
        },
      })
      new Role(this, `${repo}GithubTeardownRole`, {
        roleName: previewChainRoleName(repo, 'github-teardown'),
        assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, previewTeardownConditions({ owner, ownerId, repo, repoId })),
        inlinePolicies: {
          Teardown: PolicyDocument.fromJson({
            Version: '2012-10-17',
            Statement: teardownStatements({ repo, partition: this.partition, region, account }),
          }),
        },
      })
      new Role(this, `${repo}FilePublishRole`, {
        roleName: previewChainRoleName(repo, 'file-publish'),
        assumedBy: new AccountPrincipal(account).withConditions({
          ArnEquals: { 'aws:PrincipalArn': Fn.sub(`arn:\${AWS::Partition}:iam::${account}:role/${previewChainRoleName(repo, 'github')}`) },
        }),
        inlinePolicies: {
          Publish: PolicyDocument.fromJson({
            Version: '2012-10-17',
            Statement: filePublishStatements(repo, this.assetBucket.bucketArn),
          }),
        },
      })
      new Role(this, `${repo}CfnExecRole`, {
        roleName: previewChainRoleName(repo, 'cfn-exec'),
        assumedBy: new ServicePrincipal('cloudformation.amazonaws.com', {
          conditions: { StringEquals: { 'aws:SourceAccount': account } },
        }),
        inlinePolicies: {
          Exec: PolicyDocument.fromJson({
            Version: '2012-10-17',
            Statement: execRoleStatements({
              repo, env, partition: this.partition, region, account, resourceTypes,
              bucketArn: this.assetBucket.bucketArn, catalog: props.catalog,
            }),
          }),
        },
      })
      new ManagedPolicy(this, `${repo}Boundary`, {
        managedPolicyName: previewChainRoleName(repo, 'boundary'),
        document: PolicyDocument.fromJson({
          Version: '2012-10-17',
          Statement: boundaryStatements({ repo, env, partition: this.partition, account, resourceTypes, catalog: props.catalog }),
        }),
      })
    }

    new PreviewGuardHook(this, 'GuardHook', {
      env, account, region,
      rules: generatePreviewRules(repos.map(({ repo, preview }) => ({ repo, resourceTypes: preview.resourceTypes })), props.catalog),
    })

    new StringParameter(this, 'BootstrapVersion', {
      parameterName: previewBootstrapVersionParameter(env),
      stringValue: PREVIEW_BOOTSTRAP_VERSION,
    })
  }
}
