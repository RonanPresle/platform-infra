import { Fn, Stack, type StackProps } from 'aws-cdk-lib'
import { ArnPrincipal, ManagedPolicy, OidcProviderNative, PolicyDocument, Role, ServicePrincipal, WebIdentityPrincipal } from 'aws-cdk-lib/aws-iam'
import type { Bucket } from 'aws-cdk-lib/aws-s3'
import type { Construct } from 'constructs'
import { addRepoPrefixPolicies, createAssetBucket } from '../asset-bucket.ts'
import { GITHUB_OIDC_HOST } from '../github-oidc.ts'
import type { Catalog, PolicyStatementJson } from '../preview/catalog/index.ts'
import { boundaryStatements, execRoleStatements } from '../preview/chain.ts'
import { filePublishStatements } from '../preview/chain-statements.ts'
import { tierAssetBucketName } from '../tier-naming.ts'
import { tierProfile } from '../tier-profile.ts'
import type { CdConfig } from './config.ts'
import { cdDeployStatements, cdGithubRoleStatements, diffOidcConditions, diffStatements, cdOidcConditions, cdRoleName, cdStackId } from './chain.ts'

export { cdStackId }

export interface CdStackProps extends StackProps {
  readonly config: CdConfig
  /** Defaults to the real catalog; tests inject a fake one. */
  readonly catalog?: Catalog
}

/** Admin-only stack (tier 0): the CD asset bucket and every repo's tier 1a chain. CD never deploys it. */
export class CdStack extends Stack {
  readonly assetBucket: Bucket

  constructor(scope: Construct, id: string, props: CdStackProps) {
    const { account, region, repos, env } = props.config
    super(scope, id, { ...props, env: { account, region } })

    this.assetBucket = createAssetBucket(this, 'AssetBucket', tierAssetBucketName(env, 'cd', account, region))
    const roleArn = (repo: string, role: Parameters<typeof cdRoleName>[2]) =>
      Fn.sub(`arn:\${AWS::Partition}:iam::${account}:role/${cdRoleName(env, repo, role)}`)
    const policyDoc = (statements: PolicyStatementJson[]) => PolicyDocument.fromJson({ Version: '2012-10-17', Statement: statements })
    addRepoPrefixPolicies(this.assetBucket, repos.map(({ repo }) => repo), roleArn)

    const provider = OidcProviderNative.fromOidcProviderArn(
      this,
      'GithubOidcProvider',
      `arn:${this.partition}:iam::${account}:oidc-provider/${GITHUB_OIDC_HOST}`,
    )

    for (const { owner, ownerId, repo, repoId } of props.config.diffRepos ?? []) {
      new Role(this, `${repo}GithubDiffRole`, {
        roleName: cdRoleName(env, repo, 'github-diff'),
        assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, diffOidcConditions({ owner, ownerId, repo, repoId })),
        inlinePolicies: { Diff: policyDoc(diffStatements(env, repo, this.partition, region, account)) },
      })
    }

    for (const { repo, resourceTypes, owner, ownerId, repoId } of repos) {
      const profile = tierProfile('cd', repo, env)
      const github = new Role(this, `${repo}GithubRole`, {
        roleName: cdRoleName(env, repo, 'github'),
        assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, cdOidcConditions({ owner, ownerId, repo, repoId }, env)),
        inlinePolicies: { AssumeChain: policyDoc(cdGithubRoleStatements(env, repo, this.partition, account)) },
      })
      // Trusted by the github role alone, never by the account.
      new Role(this, `${repo}CdkDeployRole`, {
        roleName: cdRoleName(env, repo, 'cdk-deploy'),
        assumedBy: new ArnPrincipal(github.roleArn),
        inlinePolicies: {
          Deploy: policyDoc(cdDeployStatements({ repo, env, partition: this.partition, region, account, bucketArn: this.assetBucket.bucketArn })),
        },
      })
      new Role(this, `${repo}FilePublishRole`, {
        roleName: cdRoleName(env, repo, 'file-publish'),
        assumedBy: new ArnPrincipal(github.roleArn),
        inlinePolicies: { Publish: policyDoc(filePublishStatements(repo, this.assetBucket.bucketArn)) },
      })
      new Role(this, `${repo}CfnExecRole`, {
        roleName: cdRoleName(env, repo, 'cfn-exec'),
        assumedBy: new ServicePrincipal('cloudformation.amazonaws.com', { conditions: { StringEquals: { 'aws:SourceAccount': account } } }),
        inlinePolicies: {
          Exec: policyDoc(
            execRoleStatements({ profile, env, partition: this.partition, region, account, resourceTypes, bucketArn: this.assetBucket.bucketArn, catalog: props.catalog }),
          ),
        },
      })
      new ManagedPolicy(this, `${repo}Boundary`, {
        managedPolicyName: profile.boundaryName,
        document: policyDoc(boundaryStatements({ profile, env, partition: this.partition, account, resourceTypes, catalog: props.catalog })),
      })
    }
  }
}
