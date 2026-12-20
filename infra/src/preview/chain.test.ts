import { App } from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import type { Catalog } from './catalog/index.ts'
import { PreviewStack } from './stack.ts'
import { PREVIEW_CATALOG } from './catalog/index.ts'
import { expectBoundaryArnLike } from '../boundary-condition.test-support.ts'

const account = '111111111111'
const catalog: Catalog = {
  'AWS::Logs::LogGroup': {
    execRoleStatements: (p) => [{ Effect: 'Allow', Action: ['logs:CreateLogGroup'], Resource: [p.resource] }],
    readOnlyActions: ['logs:DescribeLogGroups'],
    runtimeStatements: (p) => [{ Effect: 'Allow', Action: ['logs:PutLogEvents'], Resource: [p.resource] }],
    guardRules: [],
  },
  'AWS::DynamoDB::Table': {
    execRoleStatements: () => [{ Effect: 'Allow', Action: ['dynamodb:CreateTable'], Resource: ['*'] }],
    readOnlyActions: ['logs:DescribeLogGroups', 'dynamodb:ListTables'],
    runtimeStatements: () => [{ Effect: 'Allow', Action: ['dynamodb:GetItem'], Resource: ['*'] }],
    guardRules: [],
  },
}

function synth(resourceTypes: string[]) {
  const stack = new PreviewStack(new App(), 'test', {
    config: {
      account, region: 'ca-central-1', env: 'dev',
      repos: [{ owner: 'O', ownerId: '1', repo: 'hikers', repoId: '2', resourceTypes }],
    },
    catalog,
  })
  return Template.fromStack(stack)
}

const roleProps = (t: Template) =>
  Object.values(t.findResources('AWS::IAM::Role')).find((r) => r.Properties.RoleName === 'preview-hikers-cfn-exec')!.Properties
const execStatements = (t: Template): any[] => roleProps(t).Policies[0].PolicyDocument.Statement
const boundary = (t: Template): any[] =>
  Object.values(t.findResources('AWS::IAM::ManagedPolicy'))[0]!.Properties.PolicyDocument.Statement

describe('preview exec role', () => {
  it('is trusted only by CloudFormation in this account', () => {
    const t = synth([])
    expect(roleProps(t).RoleName).toBe('preview-hikers-cfn-exec')
    expect(roleProps(t).AssumeRolePolicyDocument.Statement).toEqual([
      {
        Action: 'sts:AssumeRole',
        Condition: { StringEquals: { 'aws:SourceAccount': account } },
        Effect: 'Allow',
        Principal: { Service: 'cloudformation.amazonaws.com' },
      },
    ])
  })

  it('with an empty catalog list keeps only asset read and SSM read', () => {
    const statements = execStatements(synth([])).filter((s) => s.Effect === 'Allow')
    expect(statements.map((s) => s.Action)).toEqual(['s3:GetObject', 'ssm:GetParameters'])
    expect(JSON.stringify(statements)).toContain('/dev/platform-infra/*')
    expect(JSON.stringify(statements)).toContain('/dev/shared/*')
  })

  it('generates scoped statements, deduped unscoped reads and no Hook or Type actions', () => {
    const statements = execStatements(synth(['AWS::Logs::LogGroup', 'AWS::DynamoDB::Table']))
    expect(statements[0]).toEqual({
      Effect: 'Allow', Action: 'logs:CreateLogGroup', Resource: 'pr-*-hikers-*',
    })
    expect(statements).toContainEqual({
      Effect: 'Allow', Action: ['logs:DescribeLogGroups', 'dynamodb:ListTables'], Resource: '*',
    })
    const actions = JSON.stringify(statements.filter((s) => s.Effect === 'Allow'))
    expect(actions).not.toMatch(/cloudformation:|RegisterType|ActivateType|SetTypeConfiguration/)
  })

  it('rejects a type missing from the catalog', () => {
    expect(() => synth(['AWS::Nope::Thing'])).toThrow(/not in the preview catalog/)
  })
})

describe('preview boundary', () => {
  it('with an empty catalog list has only the fixed Denies', () => {
    const statements = boundary(synth([]))
    expect(statements.every((s) => s.Effect === 'Deny')).toBe(true)
    expect(statements[0].Action).toEqual(['iam:*', 'sts:AssumeRole', 'organizations:*', 'cloudformation:*'])
    expect(statements[1].Action).toContain('iam:CreatePolicyVersion')
    expect(statements[1].Action).not.toContain('iam:PutRolePermissionsBoundary')
    expect(JSON.stringify(statements[1].Resource)).toContain('policy/preview-hikers-boundary')
  })

  it('denies changing a role boundary on role resources, not on the policy', () => {
    const s = boundary(synth([])).find((x) => x.Action.includes('iam:PutRolePermissionsBoundary'))!
    expect(s.Action).toContain('iam:DeleteRolePermissionsBoundary')
    expect(s.Resource.every((r: unknown) => JSON.stringify(r).includes(':role/'))).toBe(true)
    expect(JSON.stringify(s.Resource)).toContain('role/preview/hikers/*')
  })

  it('is the union of runtime statements plus the Denies', () => {
    const t = synth(['AWS::Logs::LogGroup', 'AWS::DynamoDB::Table'])
    const statements = boundary(t)
    expect(statements.slice(0, 2).map((s) => s.Action)).toEqual(['logs:PutLogEvents', 'dynamodb:GetItem'])
    expect(statements.slice(2).every((s) => s.Effect === 'Deny')).toBe(true)
    t.hasResourceProperties('AWS::IAM::ManagedPolicy', { ManagedPolicyName: 'preview-hikers-boundary' })
  })
})

describe('Hook lockout', () => {
  const denies = (statements: any[]) => statements.filter((s) => s.Effect === 'Deny')
  const hookActions = ['cloudformation:ActivateType', 'cloudformation:RegisterType', 'cloudformation:SetTypeConfiguration']

  for (const [name, get] of [['exec role', execStatements], ['boundary', boundary]] as const) {
    it(`denies Hook admin actions and Hook resource types in the ${name}`, () => {
      const statements = denies(get(synth([])))
      const actions = statements.flatMap((s) => [s.Action].flat())
      for (const a of hookActions) expect(actions).toContain(a)
      expect(JSON.stringify(statements)).toContain('AWS::CloudFormation::GuardHook')
      expect(JSON.stringify(statements)).toContain('type/*')
    })
  }
})

describe('preview exec role with the real catalog', () => {
  it('guards role mutations with ArnLike on the repo boundary', () => {
    const stack = new PreviewStack(new App(), 'real', {
      config: { account, region: 'ca-central-1', env: 'dev', repos: [{ owner: 'O', ownerId: '1', repo: 'hikers', repoId: '2', resourceTypes: ['AWS::IAM::Role', 'AWS::IAM::Policy'] }] },
      catalog: PREVIEW_CATALOG,
    })
    expectBoundaryArnLike(execStatements(Template.fromStack(stack)), 'preview-hikers-boundary')
  })
})
