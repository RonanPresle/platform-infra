import { App, Stack } from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import type { PreviewConfig } from './config.ts'
import { PreviewStack } from './stack.ts'

const account = '111111111111'
const repo = (name: string) => ({
  owner: 'Owner',
  ownerId: '1',
  repo: name,
  repoId: '2',
  preview: { resourceTypes: [] },
})
const role = (name: string) => `arn:${'${AWS::Partition}'}:iam::${account}:role/${name}`

function synth(repos: PreviewConfig['repos'] = [repo('hikers'), repo('other')]) {
  const stack = new PreviewStack(new App(), 'test', {
    config: { account, region: 'ca-central-1', repos, env: 'dev' },
  })
  return Template.fromStack(stack)
}

function policyStatements(template: Template): Array<Record<string, any>> {
  const policies = Object.values(template.findResources('AWS::S3::BucketPolicy'))
  return policies[0]!.Properties.PolicyDocument.Statement
}

const sid = (statements: Array<Record<string, any>>, id: string) => statements.find((s) => s.Sid === id)

describe('PreviewStack bucket', () => {
  const template = synth()

  it('derives the bucket name and keeps it on delete', () => {
    template.hasResource('AWS::S3::Bucket', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
      Properties: { BucketName: `dev-platform-infra-preview-assets-${account}-cac1` },
    })
  })

  it('encrypts with SSE-S3, blocks public access and enforces bucket owner', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      BucketEncryption: {
        ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }],
      },
      PublicAccessBlockConfiguration: {
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      },
      OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
    })
  })

  it('expires objects after 30 days and aborts multipart uploads after 1 day', () => {
    template.hasResourceProperties('AWS::S3::Bucket', {
      LifecycleConfiguration: {
        Rules: [
          Match.objectLike({
            Status: 'Enabled',
            ExpirationInDays: 30,
            AbortIncompleteMultipartUpload: { DaysAfterInitiation: 1 },
          }),
        ],
      },
    })
  })

  it('has no versioning and no auto-delete custom resource', () => {
    const bucket = Object.values(template.findResources('AWS::S3::Bucket'))[0]!
    expect(bucket.Properties.VersioningConfiguration).toBeUndefined()
    template.resourceCountIs('Custom::S3AutoDeleteObjects', 0)
  })
})

describe('PreviewStack bucket policy', () => {
  const statements = policyStatements(synth())

  it('denies requests without TLS', () => {
    const tls = statements.find((s) => s.Condition?.Bool?.['aws:SecureTransport'] === 'false')
    expect(tls).toMatchObject({ Effect: 'Deny', Action: 's3:*' })
  })

  it('denies writes under a repo prefix unless from its file-publish role', () => {
    const s = sid(statements, 'DenyWriteHikers')
    expect(s).toMatchObject({
      Effect: 'Deny',
      Principal: { AWS: '*' },
      Action: ['s3:PutObject', 's3:DeleteObject', 's3:AbortMultipartUpload'],
      Condition: { ArnNotEquals: { 'aws:PrincipalArn': { 'Fn::Sub': role('preview-hikers-file-publish') } } },
    })
    expect(JSON.stringify(s!.Resource)).toContain('/hikers/*')
  })

  it('denies writes outside every repo prefix', () => {
    const s = sid(statements, 'DenyWriteOutsidePrefixes')
    expect(s).toMatchObject({ Effect: 'Deny', Action: ['s3:PutObject', 's3:DeleteObject', 's3:AbortMultipartUpload'] })
    expect(s!.NotResource).toHaveLength(2)
  })

  it('denies reads under a repo prefix unless from its chain roles', () => {
    const s = sid(statements, 'DenyReadOther')
    expect(s).toMatchObject({
      Effect: 'Deny',
      Action: 's3:GetObject',
      Condition: {
        ArnNotEquals: {
          'aws:PrincipalArn': [
            { 'Fn::Sub': role('preview-other-cdk-deploy') },
            { 'Fn::Sub': role('preview-other-cfn-exec') },
            { 'Fn::Sub': role('preview-other-file-publish') },
          ],
        },
      },
    })
    expect(JSON.stringify(s!.Resource)).toContain('/other/*')
  })

  it('denies all writes when no repo is configured', () => {
    const none = policyStatements(synth([]))
    const s = sid(none, 'DenyWriteOutsidePrefixes')
    expect(s!.Resource).toBeDefined()
    expect(s!.NotResource).toBeUndefined()
  })
})

describe('PreviewStack bootstrap version parameter', () => {
  it('publishes version 30 under the derived name', () => {
    synth().hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/dev/platform-infra/preview/bootstrap-version',
      Type: 'String',
      Value: '30',
    })
  })
})

describe('PreviewStack environment', () => {
  it('fails when the region is a token', () => {
    const stack = new Stack(new App(), 'x')
    expect(() => new PreviewStack(stack, 'p', { config: { account, region: stack.region, repos: [], env: 'dev' } })).toThrow()
  })
})
