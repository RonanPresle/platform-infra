import { Duration, Fn, Stack, type StackProps } from 'aws-cdk-lib'
import { AccountPrincipal, ManagedPolicy, PolicyDocument, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam'
import type { Bucket } from 'aws-cdk-lib/aws-s3'
import type { Construct } from 'constructs'
import { addRepoPrefixPolicies, createAssetBucket } from '../asset-bucket.ts'
import type { Catalog, PolicyStatementJson } from '../preview/catalog/index.ts'
import { boundaryStatements, execRoleStatements } from '../preview/chain.ts'
import { filePublishStatements } from '../preview/chain-statements.ts'
import { tierAssetBucketName, type ChainRole } from '../tier-naming.ts'
import { tierProfile } from '../tier-profile.ts'
import { sandboxDeployStatements, sandboxRoleName, sandboxStackId, sandboxTrustConditions } from './chain.ts'
import type { SandboxConfig } from './config.ts'

export { sandboxStackId }

export interface SandboxStackProps extends StackProps {
  readonly config: SandboxConfig
  /** Defaults to the real catalog; tests inject a fake one. */
  readonly catalog?: Catalog
}

/** Admin-only stack (tier 0): the sandbox asset bucket and every sandbox repo's tier 1b chain. Phase 4, after `-sandbox-auth`. */
export class SandboxStack extends Stack {
  readonly assetBucket: Bucket

  constructor(scope: Construct, id: string, props: SandboxStackProps) {
    const { account, region, repos, env, sandboxUsers } = props.config
    super(scope, id, { ...props, env: { account, region } })

    this.assetBucket = createAssetBucket(this, 'AssetBucket', tierAssetBucketName(env, 'sandbox', account, region), Duration.days(30))
    const roleArn = (repo: string, role: ChainRole) =>
      Fn.sub(`arn:\${AWS::Partition}:iam::${account}:role/${sandboxRoleName(repo, role)}`)
    const policyDoc = (statements: PolicyStatementJson[]) => PolicyDocument.fromJson({ Version: '2012-10-17', Statement: statements })
    addRepoPrefixPolicies(this.assetBucket, repos.map(({ repo }) => repo), roleArn)

    for (const { repo, resourceTypes } of repos) {
      const profile = tierProfile('sandbox', repo, env)
      // One scope per listed user: roles under /sandbox/<repo>/sb-<user>/, stacks and resources by exact user name, never sb-*.
      const scopes = sandboxUsers.map((user) => tierProfile('sandbox', repo, env, user))
      const trust = () => new AccountPrincipal(account).withConditions(sandboxTrustConditions(this.partition, account))
      new Role(this, `${repo}CdkDeployRole`, {
        roleName: sandboxRoleName(repo, 'cdk-deploy'),
        assumedBy: trust(),
        inlinePolicies: {
          Deploy: policyDoc(
            sandboxDeployStatements({ repo, users: sandboxUsers, partition: this.partition, region, account, bucketArn: this.assetBucket.bucketArn }),
          ),
        },
      })
      new Role(this, `${repo}FilePublishRole`, {
        roleName: sandboxRoleName(repo, 'file-publish'),
        assumedBy: trust(),
        inlinePolicies: { Publish: policyDoc(filePublishStatements(repo, this.assetBucket.bucketArn)) },
      })
      new Role(this, `${repo}CfnExecRole`, {
        roleName: sandboxRoleName(repo, 'cfn-exec'),
        assumedBy: new ServicePrincipal('cloudformation.amazonaws.com', { conditions: { StringEquals: { 'aws:SourceAccount': account } } }),
        inlinePolicies: {
          Exec: policyDoc(
            execRoleStatements({ profile, scopes, env, partition: this.partition, region, account, resourceTypes, bucketArn: this.assetBucket.bucketArn, catalog: props.catalog }),
          ),
        },
      })
      new ManagedPolicy(this, `${repo}Boundary`, {
        managedPolicyName: profile.boundaryName,
        document: policyDoc(boundaryStatements({ profile, scopes, env, partition: this.partition, account, resourceTypes, catalog: props.catalog })),
      })
    }
  }
}
