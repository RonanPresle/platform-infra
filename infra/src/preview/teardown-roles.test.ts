import { App } from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { filePublishStatements } from './chain-statements.ts'
import { previewTeardownSubs, teardownStatements } from './teardown-roles.ts'
import { PreviewStack } from './stack.ts'

const account = '111111111111'
const region = 'ca-central-1'
const identity = { owner: 'RonanPresle', ownerId: '4003829', repo: 'hikers', repoId: '2' }
const execRole = `arn:aws:iam::${account}:role/preview-hikers-cfn-exec`
const bucketArn = 'arn:aws:s3:::bucket'
const wf = (x: string) => `job_workflow_ref:RonanPresle/rpsi-common/.github/workflows/${x}@refs/heads/main`
const R = 'repo:RonanPresle@4003829/hikers@2'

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

describe('preview teardown role trust', () => {
  const expected = [
    `${R}:pull_request:ref:refs/pull/*/merge:${wf('preview-destroy.yml')}`,
    `${R}:pull_request:ref:refs/heads/main:${wf('preview-destroy.yml')}`,
    `${R}:ref:refs/heads/main:ref:refs/heads/main:${wf('preview-sweep.yml')}`,
  ]

  it('accepts exactly the destroy (closed, merged) and sweep tokens', () => {
    expect(previewTeardownSubs(identity)).toEqual(expected)
    const statement = role(synth(), 'preview-hikers-github-teardown').AssumeRolePolicyDocument.Statement[0]
    expect(statement.Action).toBe('sts:AssumeRoleWithWebIdentity')
    expect(statement.Condition).toEqual({
      StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com' },
      StringLike: { 'token.actions.githubusercontent.com:sub': expected },
    })
  })

  it('never accepts pull_request:ref:refs/heads/* (pull_request_target)', () => {
    for (const sub of previewTeardownSubs(identity)) {
      expect(sub).not.toContain('pull_request:ref:refs/heads/*')
      expect(sub).not.toContain('refs/heads/*')
    }
  })
})

describe('preview teardown role policy', () => {
  const statements = teardownStatements({ repo: 'hikers', partition: 'aws', region, account })

  it('lists stacks, and describes and deletes only the repo preview stacks', () => {
    expect(statements[0]).toEqual({ Effect: 'Allow', Action: ['cloudformation:ListStacks'], Resource: ['*'] })
    expect(statements[1]).toEqual({
      Effect: 'Allow',
      Action: ['cloudformation:DescribeStacks', 'cloudformation:DeleteStack'],
      Resource: [`arn:aws:cloudformation:${region}:${account}:stack/pr-*-hikers/*`],
    })
  })

  it('pins DeleteStack to the exec role, with a Null guard', () => {
    expect(statements[2]).toEqual({
      Effect: 'Deny',
      Action: ['cloudformation:DeleteStack'],
      Resource: ['*'],
      Condition: { Null: { 'cloudformation:RoleArn': 'true' } },
    })
    expect(statements[3]).toEqual({
      Effect: 'Deny',
      Action: ['cloudformation:DeleteStack'],
      Resource: ['*'],
      Condition: { StringNotEquals: { 'cloudformation:RoleArn': execRole } },
    })
  })

  it('passes only the exec role, to CloudFormation, and has no S3 access', () => {
    expect(statements[4]).toEqual({
      Effect: 'Allow',
      Action: ['iam:PassRole'],
      Resource: [execRole],
      Condition: { StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' } },
    })
    expect(statements).toHaveLength(5)
    expect(JSON.stringify(statements)).not.toContain('s3:')
  })

  it('carries these statements on the deployed role', () => {
    expect(role(synth(), 'preview-hikers-github-teardown').Policies[0].PolicyDocument.Statement).toHaveLength(5)
  })
})

describe('preview file-publish role', () => {
  it('writes only under the repo prefix and lists only that prefix', () => {
    expect(filePublishStatements('hikers', bucketArn)).toEqual([
      { Effect: 'Allow', Action: ['s3:GetBucketLocation'], Resource: [bucketArn] },
      { Effect: 'Allow', Action: ['s3:ListBucket'], Resource: [bucketArn], Condition: { StringLike: { 's3:prefix': ['hikers/*'] } } },
      { Effect: 'Allow', Action: ['s3:PutObject'], Resource: [`${bucketArn}/hikers/*`] },
    ])
  })

  it('is assumable only by the repo OIDC role', () => {
    const props = role(synth(), 'preview-hikers-file-publish')
    expect(props.AssumeRolePolicyDocument.Statement[0].Condition).toEqual({
      ArnEquals: { 'aws:PrincipalArn': { 'Fn::Sub': `arn:\${AWS::Partition}:iam::${account}:role/preview-hikers-github` } },
    })
    expect(props.Policies[0].PolicyDocument.Statement).toHaveLength(3)
  })
})
