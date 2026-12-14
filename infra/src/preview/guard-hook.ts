import { Duration, RemovalPolicy } from 'aws-cdk-lib'
import { CfnGuardHook } from 'aws-cdk-lib/aws-cloudformation'
import { AnyPrincipal, Effect, PolicyStatement, Role, ServicePrincipal } from 'aws-cdk-lib/aws-iam'
import { BlockPublicAccess, Bucket, BucketEncryption, ObjectOwnership } from 'aws-cdk-lib/aws-s3'
import { BucketDeployment, Source } from 'aws-cdk-lib/aws-s3-deployment'
import { Construct } from 'constructs'
import { PREVIEW_HOOK_ALIAS, PREVIEW_RULES_KEY, previewRulesBucketName } from './naming.ts'

export interface PreviewGuardHookProps {
  readonly env: string
  readonly account: string
  readonly region: string | undefined
}

const HOOK_ACTIONS = ['CREATE', 'UPDATE', 'DELETE']

/** Content of the rules file; the generic rules arrive with #96. */
export const EMPTY_RULES = '# Generic preview rules: added by #96.\n'

/** Account-wide Guard Hook (FAIL mode, `pr-*` stacks) and the versioned bucket holding its rules. */
export class PreviewGuardHook extends Construct {
  readonly rulesBucket: Bucket
  readonly deploymentRole: Role
  readonly hook: CfnGuardHook

  constructor(scope: Construct, id: string, props: PreviewGuardHookProps) {
    super(scope, id)
    const { env, account, region } = props

    this.rulesBucket = new Bucket(this, 'RulesBucket', {
      bucketName: previewRulesBucketName(env, account, region),
      encryption: BucketEncryption.S3_MANAGED,
      blockPublicAccess: BlockPublicAccess.BLOCK_ALL,
      objectOwnership: ObjectOwnership.BUCKET_OWNER_ENFORCED,
      enforceSSL: true,
      versioned: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [{ noncurrentVersionExpiration: Duration.days(90), abortIncompleteMultipartUploadAfter: Duration.days(1) }],
    })

    // Handler role of the deployment: the only principal allowed to write.
    this.deploymentRole = new Role(this, 'RulesDeploymentRole', {
      assumedBy: new ServicePrincipal('lambda.amazonaws.com'),
    })
    this.rulesBucket.addToResourcePolicy(
      new PolicyStatement({
        sid: 'DenyWriteExceptRulesDeployment',
        effect: Effect.DENY,
        principals: [new AnyPrincipal()],
        actions: ['s3:PutObject', 's3:PutObjectVersionTagging', 's3:DeleteObject', 's3:DeleteObjectVersion', 's3:AbortMultipartUpload'],
        resources: [this.rulesBucket.arnForObjects('*')],
        conditions: { ArnNotEquals: { 'aws:PrincipalArn': this.deploymentRole.roleArn } },
      }),
    )

    const deployment = new BucketDeployment(this, 'RulesDeployment', {
      destinationBucket: this.rulesBucket,
      sources: [Source.data(PREVIEW_RULES_KEY, EMPTY_RULES)],
      role: this.deploymentRole,
      prune: false,
    })

    const executionRole = new Role(this, 'HookExecutionRole', {
      assumedBy: new ServicePrincipal('hooks.cloudformation.amazonaws.com', {
        conditions: { StringEquals: { 'aws:SourceAccount': account } },
      }),
    })
    this.rulesBucket.grantRead(executionRole)

    this.hook = new CfnGuardHook(this, 'Hook', {
      alias: PREVIEW_HOOK_ALIAS,
      executionRole: executionRole.roleArn,
      failureMode: 'FAIL',
      hookStatus: 'ENABLED',
      ruleLocation: { uri: `s3://${this.rulesBucket.bucketName}/${PREVIEW_RULES_KEY}` },
      stackFilters: { filteringCriteria: 'ALL', stackNames: { include: ['pr-*'] } },
      targetFilters: {
        actions: HOOK_ACTIONS,
        invocationPoints: ['PRE_PROVISION'],
        targets: HOOK_ACTIONS.flatMap((action) =>
          ['STACK', 'AWS::*'].map((targetName) => ({ action, invocationPoint: 'PRE_PROVISION', targetName })),
        ),
      },
      targetOperations: ['STACK', 'RESOURCE'],
    })
    this.hook.node.addDependency(deployment)
  }
}
