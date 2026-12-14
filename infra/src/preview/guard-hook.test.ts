import { App } from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { PreviewStack } from './stack.ts'

const account = '111111111111'

function synth() {
  const stack = new PreviewStack(new App(), 'test', {
    config: {
      account, region: 'ca-central-1', env: 'dev',
      repos: [{ owner: 'O', ownerId: '1', repo: 'hikers', repoId: '2', preview: { resourceTypes: [] } }],
    },
  })
  return Template.fromStack(stack)
}

const template = synth()
const rulesBucketId = Object.entries(template.findResources('AWS::S3::Bucket')).find(
  ([, r]) => r.Properties.BucketName === `dev-platform-infra-preview-rules-${account}-cac1`,
)![0]

describe('Guard Hook', () => {
  it('fails closed on pr-* stacks for STACK and RESOURCE targets', () => {
    template.hasResourceProperties('AWS::CloudFormation::GuardHook', {
      Alias: 'Private::Guard::PreviewGuard',
      FailureMode: 'FAIL',
      HookStatus: 'ENABLED',
      StackFilters: { FilteringCriteria: 'ALL', StackNames: { Include: ['pr-*'] } },
      TargetFilters: Match.objectLike({ Actions: ['CREATE', 'UPDATE', 'DELETE'], Targets: Match.arrayWith([{ Action: 'DELETE', InvocationPoint: 'PRE_PROVISION', TargetName: 'STACK' }]) }),
      TargetOperations: ['STACK', 'RESOURCE'],
      RuleLocation: { Uri: Match.anyValue() },
    })
  })

  it('reads the empty rules file from the rules bucket and waits for the deployment', () => {
    const [hook] = Object.values(template.findResources('AWS::CloudFormation::GuardHook'))
    expect(JSON.stringify(hook!.Properties.RuleLocation)).toContain(rulesBucketId)
    expect(JSON.stringify(hook!.Properties.RuleLocation)).toContain('preview.guard')
    expect(hook!.DependsOn).toEqual(expect.arrayContaining([expect.stringContaining('RulesDeployment')]))
    template.hasResourceProperties('Custom::CDKBucketDeployment', { DestinationBucketName: Match.anyValue() })
  })

  it('lets only the hooks service principal read the rules', () => {
    template.hasResourceProperties('AWS::IAM::Role', {
      AssumeRolePolicyDocument: {
        Statement: [
          Match.objectLike({
            Principal: { Service: 'hooks.cloudformation.amazonaws.com' },
            Condition: { StringEquals: { 'aws:SourceAccount': account } },
          }),
        ],
      },
    })
  })
})

describe('rules bucket', () => {
  it('is versioned, encrypted, private and kept on delete', () => {
    template.hasResource('AWS::S3::Bucket', {
      DeletionPolicy: 'Retain',
      Properties: Match.objectLike({
        VersioningConfiguration: { Status: 'Enabled' },
        PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
        BucketEncryption: Match.anyValue(),
      }),
    })
  })

  it('denies writes from anyone but the deployment handler role', () => {
    const policy = Object.values(template.findResources('AWS::S3::BucketPolicy')).find((p) =>
      JSON.stringify(p.Properties.Bucket).includes(rulesBucketId),
    )!
    const statement = policy.Properties.PolicyDocument.Statement.find((s: any) => s.Sid === 'DenyWriteExceptRulesDeployment')
    expect(statement.Effect).toBe('Deny')
    expect(statement.Principal).toEqual({ AWS: '*' })
    expect(statement.Action).toEqual(expect.arrayContaining(['s3:PutObject', 's3:DeleteObject', 's3:DeleteObjectVersion']))
    const role = JSON.stringify(statement.Condition.ArnNotEquals['aws:PrincipalArn'])
    const handlerId = Object.entries(template.findResources('AWS::IAM::Role')).find(([id]) => id.includes('RulesDeploymentRole'))![0]
    expect(role).toContain(handlerId)
    template.hasResourceProperties('AWS::Lambda::Function', {
      Role: { 'Fn::GetAtt': [handlerId, 'Arn'] },
    })
  })
})
