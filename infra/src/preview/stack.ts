import { Duration, Fn, Stack, type StackProps } from 'aws-cdk-lib'
import { AccountPrincipal, OidcProviderNative, WebIdentityPrincipal, ManagedPolicy, PolicyDocument, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam'
import type { Bucket } from 'aws-cdk-lib/aws-s3'
import { StringParameter } from 'aws-cdk-lib/aws-ssm'
import type { Construct } from 'constructs'
import type { PreviewConfig } from './config.ts'
import type { Catalog, PolicyStatementJson } from './catalog/index.ts'
import { boundaryStatements, execRoleStatements, previewProfile } from './chain.ts'
import { addRepoPrefixPolicies, createAssetBucket } from '../asset-bucket.ts'
import { GITHUB_OIDC_HOST } from '../github-oidc.ts'
import { cdkDeployStatements, githubRoleStatements, previewOidcConditions } from './deploy-roles.ts'
import { filePublishStatements } from './chain-statements.ts'
import { previewTeardownConditions, teardownStatements } from './teardown-roles.ts'
import { PreviewGuardHook } from './guard-hook.ts'
import { generatePreviewRules } from './guard-rules.ts'
import { previewAssetBucketName, previewBootstrapVersionParameter, previewChainRoleName } from './naming.ts'

/** Version the CDK CLI reads as the deploy role; 30 satisfies the minimum (22 with session tags). */
export const PREVIEW_BOOTSTRAP_VERSION = '30'

export const previewStackId = (env: string) => `${env}-platform-infra-preview`

export interface PreviewStackProps extends StackProps {
  readonly config: PreviewConfig
  /** Defaults to the real catalog; tests inject a fake one. */
  readonly catalog?: Catalog
}

/** Admin-only stack (tier 0): never deployed by CD, see infra/src/preview/README.md. */
export class PreviewStack extends Stack {
  readonly assetBucket: Bucket

  constructor(scope: Construct, id: string, props: PreviewStackProps) {
    const { account, region, repos, env } = props.config
    super(scope, id, { ...props, env: { account, region } })

    this.assetBucket = createAssetBucket(this, 'AssetBucket', previewAssetBucketName(env, account, region), Duration.days(30))

    const roleArn = (repo: string, role: Parameters<typeof previewChainRoleName>[1]) =>
      Fn.sub(`arn:\${AWS::Partition}:iam::${account}:role/${previewChainRoleName(repo, role)}`)
    const policyDoc = (statements: PolicyStatementJson[]) => PolicyDocument.fromJson({ Version: '2012-10-17', Statement: statements })
    addRepoPrefixPolicies(this.assetBucket, repos.map(({ repo }) => repo), roleArn)

    const provider = OidcProviderNative.fromOidcProviderArn(
      this,
      'GithubOidcProvider',
      `arn:${this.partition}:iam::${account}:oidc-provider/${GITHUB_OIDC_HOST}`,
    )

    for (const { repo, resourceTypes, owner, ownerId, repoId } of repos) {
      new Role(this, `${repo}GithubRole`, {
        roleName: previewChainRoleName(repo, 'github'),
        assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, previewOidcConditions({ owner, ownerId, repo, repoId })),
        inlinePolicies: {
          AssumeChain: policyDoc(githubRoleStatements(repo, this.partition, account)),
        },
      })
      new Role(this, `${repo}CdkDeployRole`, {
        roleName: previewChainRoleName(repo, 'cdk-deploy'),
        assumedBy: new AccountPrincipal(account).withConditions({
          ArnEquals: { 'aws:PrincipalArn': roleArn(repo, 'github') },
        }),
        inlinePolicies: {
          Deploy: policyDoc(
            cdkDeployStatements({ repo, env, partition: this.partition, region, account, bucketArn: this.assetBucket.bucketArn }),
          ),
        },
      })
      new Role(this, `${repo}GithubTeardownRole`, {
        roleName: previewChainRoleName(repo, 'github-teardown'),
        assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, previewTeardownConditions({ owner, ownerId, repo, repoId })),
        inlinePolicies: {
          Teardown: policyDoc(teardownStatements({ repo, partition: this.partition, region, account })),
        },
      })
      new Role(this, `${repo}FilePublishRole`, {
        roleName: previewChainRoleName(repo, 'file-publish'),
        assumedBy: new AccountPrincipal(account).withConditions({
          ArnEquals: { 'aws:PrincipalArn': roleArn(repo, 'github') },
        }),
        inlinePolicies: {
          Publish: policyDoc(filePublishStatements(repo, this.assetBucket.bucketArn)),
        },
      })
      new Role(this, `${repo}CfnExecRole`, {
        roleName: previewChainRoleName(repo, 'cfn-exec'),
        assumedBy: new ServicePrincipal('cloudformation.amazonaws.com', {
          conditions: { StringEquals: { 'aws:SourceAccount': account } },
        }),
        inlinePolicies: {
          Exec: policyDoc(
            execRoleStatements({
              profile: previewProfile(repo, env), env, partition: this.partition, region, account, resourceTypes,
              bucketArn: this.assetBucket.bucketArn, catalog: props.catalog,
            }),
          ),
        },
      })
      new ManagedPolicy(this, `${repo}Boundary`, {
        managedPolicyName: previewChainRoleName(repo, 'boundary'),
        document: policyDoc(boundaryStatements({ profile: previewProfile(repo, env), env, partition: this.partition, account, resourceTypes, catalog: props.catalog })),
      })
    }

    new PreviewGuardHook(this, 'GuardHook', {
      env, account, region,
      rules: generatePreviewRules(repos.map(({ repo, resourceTypes }) => ({ repo, resourceTypes })), props.catalog),
    })

    new StringParameter(this, 'BootstrapVersion', {
      parameterName: previewBootstrapVersionParameter(env),
      stringValue: PREVIEW_BOOTSTRAP_VERSION,
    })
  }
}
