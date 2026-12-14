import { App } from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { cdkDeployStatements, githubRoleStatements, previewOidcSub } from './deploy-roles.ts'
import { PreviewStack } from './stack.ts'

const account = '111111111111'
const region = 'ca-central-1'
const identity = { owner: 'RonanPresle', ownerId: '4003829', repo: 'hikers', repoId: '2' }
const execRole = `arn:aws:iam::${account}:role/preview-hikers-cfn-exec`
const bucketArn = 'arn:aws:s3:::bucket'

function synth() {
  return Template.fromStack(
    new PreviewStack(new App(), 'test', {
      config: { account, region, env: 'dev', repos: [{ ...identity, preview: { resourceTypes: [] } }] },
    }),
  )
}

/** Collapses `Fn::Join` over `AWS::Partition` into plain `aws` strings. */
function flat(value: any): any {
  if (Array.isArray(value)) return value.map(flat)
  if (value && typeof value === 'object') {
    if (value['Fn::Join']) return value['Fn::Join'][1].map((p: any) => (p?.Ref === 'AWS::Partition' ? 'aws' : flat(p))).join(value['Fn::Join'][0])
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, flat(v)]))
  }
  return value
}

const role = (t: Template, name: string) =>
  flat(Object.values(t.findResources('AWS::IAM::Role')).find((r) => r.Properties.RoleName === name)!.Properties)

describe('preview OIDC role', () => {
  it('trusts exactly the preview-deploy workflow in the preview environment on PR merge refs', () => {
    const expected =
      'repo:RonanPresle@4003829/hikers@2:environment:preview:ref:refs/pull/*/merge:' +
      'job_workflow_ref:RonanPresle/rpsi-common/.github/workflows/preview-deploy.yml@refs/heads/main'
    expect(previewOidcSub(identity)).toBe(expected)
    const statement = role(synth(), 'preview-hikers-github').AssumeRolePolicyDocument.Statement[0]
    expect(statement.Action).toBe('sts:AssumeRoleWithWebIdentity')
    expect(statement.Condition).toEqual({
      StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com' },
      StringLike: { 'token.actions.githubusercontent.com:sub': expected },
    })
  })

  it('may assume only the deploy and file-publish roles', () => {
    const expected = [
      `arn:aws:iam::${account}:role/preview-hikers-cdk-deploy`,
      `arn:aws:iam::${account}:role/preview-hikers-file-publish`,
    ]
    expect(githubRoleStatements('hikers', 'aws', account)).toEqual([
      { Effect: 'Allow', Action: ['sts:AssumeRole'], Resource: expected },
    ])
    expect(role(synth(), 'preview-hikers-github').Policies[0].PolicyDocument.Statement).toEqual([
      { Effect: 'Allow', Action: 'sts:AssumeRole', Resource: expected },
    ])
  })
})

describe('preview deploy role', () => {
  const statements = cdkDeployStatements({ repo: 'hikers', env: 'dev', partition: 'aws', region, account, bucketArn })

  it('allows CloudFormation only on the repo preview stacks', () => {
    const s = statements[0]!
    expect(s.Effect).toBe('Allow')
    expect(s.Resource).toEqual([`arn:aws:cloudformation:${region}:${account}:stack/pr-*-hikers/*`])
    expect(s.Action.every((a) => a.startsWith('cloudformation:'))).toBe(true)
  })

  it('denies RoleArn-taking actions without a RoleArn (Null guard)', () => {
    expect(statements[1]).toEqual({
      Effect: 'Deny',
      Action: [
        'cloudformation:CreateChangeSet',
        'cloudformation:CreateStack',
        'cloudformation:UpdateStack',
        'cloudformation:DeleteStack',
      ],
      Resource: ['*'],
      Condition: { Null: { 'cloudformation:RoleArn': 'true' } },
    })
  })

  it('denies any RoleArn other than the exec role', () => {
    expect(statements[2]).toMatchObject({
      Effect: 'Deny',
      Action: statements[1]!.Action,
      Condition: { StringNotEquals: { 'cloudformation:RoleArn': execRole } },
    })
  })

  it('denies imports', () => {
    expect(statements[3]).toEqual({
      Effect: 'Deny',
      Action: ['cloudformation:CreateChangeSet'],
      Resource: ['*'],
      Condition: { Null: { 'cloudformation:ImportResourceTypes': 'false' } },
    })
  })

  it('passes only the exec role, to CloudFormation', () => {
    expect(statements[4]).toEqual({
      Effect: 'Allow',
      Action: ['iam:PassRole'],
      Resource: [execRole],
      Condition: { StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' } },
    })
  })

  it('reads only the bootstrap-version parameter and the repo asset prefix', () => {
    expect(statements[5]).toEqual({
      Effect: 'Allow',
      Action: ['ssm:GetParameter'],
      Resource: [`arn:aws:ssm:${region}:${account}:parameter/dev/platform-infra/preview/bootstrap-version`],
    })
    expect(statements[6]).toEqual({ Effect: 'Allow', Action: ['s3:GetObject'], Resource: [`${bucketArn}/hikers/*`] })
    expect(statements).toHaveLength(7)
  })

  it('is assumable only by the repo OIDC role and carries these statements', () => {
    const props = role(synth(), 'preview-hikers-cdk-deploy')
    expect(props.AssumeRolePolicyDocument.Statement[0].Condition.ArnEquals['aws:PrincipalArn']).toBeDefined()
    expect(props.Policies[0].PolicyDocument.Statement).toHaveLength(7)
  })
})
