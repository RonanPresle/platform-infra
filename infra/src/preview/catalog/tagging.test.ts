import { describe, expect, it } from 'vitest'
import { tierProfile } from '../../tier-profile.ts'
import { execRoleStatements } from '../chain.ts'
import type { EnvTier } from '../../tiers.ts'

// The Hikers allowlist (config/repos/config.dev.json5): CloudFormation creates these in parallel and reports only the first denials,
// so every action a type needs (create, update, delete, tagging, handler reads) is asserted here, per tier.
const HIKERS_TYPES = [
  'AWS::Lambda::Function',
  'AWS::Lambda::Permission',
  'AWS::Logs::LogGroup',
  'AWS::DynamoDB::Table',
  'AWS::IAM::Role',
  'AWS::IAM::Policy',
  'AWS::ApiGatewayV2::Api',
  'AWS::ApiGatewayV2::Integration',
  'AWS::ApiGatewayV2::Route',
  'AWS::ApiGatewayV2::Authorizer',
  'AWS::ApiGatewayV2::Stage',
  'AWS::Cognito::UserPoolClient',
  'AWS::Cognito::ManagedLoginBranding',
]

const tiers: [EnvTier, string][] = [
  ['preview', 'preview'],
  ['cd', 'dev'],
  ['sandbox', 'dev'],
]

/** Whether some statement allows `action` on a resource that is exactly `resource` (a literal pattern string from the catalog). */
const allowed = (stmts: ReturnType<typeof execRoleStatements>, action: string, resource: string) =>
  stmts.some((s) => s.Effect === 'Allow' && s.Action.includes(action) && s.Resource.includes(resource))

describe.each(tiers)('%s tier exec role covers the Hikers resource types', (tier, env) => {
  const profile = tierProfile(tier, 'hikers', env, tier === 'sandbox' ? 'ana' : undefined)
  const stmts = execRoleStatements({ profile, env, partition: 'aws', region: 'ca-central-1', account: '111111111111', bucketArn: 'arn:aws:s3:::assets', resourceTypes: HIKERS_TYPES })
  const fn = `arn:*:lambda:*:*:function:${profile.resource}`
  const logGroup = `arn:*:logs:*:*:log-group:/aws/lambda/${profile.resource}`
  const table = `arn:*:dynamodb:*:*:table/${profile.resource}`
  const role = `arn:*:iam::*:${profile.rolePath}`

  it.each(['lambda:TagResource', 'lambda:UntagResource', 'lambda:ListTags', 'lambda:GetFunctionConfiguration'])('lets Lambda functions use %s', (a) => {
    expect(allowed(stmts, a, fn)).toBe(true)
  })

  it('lets Lambda permissions be read back with lambda:GetPolicy', () => {
    expect(allowed(stmts, 'lambda:GetPolicy', fn)).toBe(true)
  })

  it.each(['logs:TagResource', 'logs:UntagResource', 'logs:ListTagsForResource', 'logs:TagLogGroup', 'logs:UntagLogGroup', 'logs:ListTagsLogGroup', 'logs:CreateLogGroup', 'logs:PutRetentionPolicy', 'logs:DeleteLogGroup'])(
    'lets log groups use %s on both ARN forms',
    (a) => {
      expect(allowed(stmts, a, logGroup)).toBe(true)
      expect(allowed(stmts, a, `${logGroup}:*`)).toBe(true)
    },
  )

  it.each([
    'dynamodb:TagResource',
    'dynamodb:UntagResource',
    'dynamodb:ListTagsOfResource',
    'dynamodb:DescribeContinuousBackups',
    'dynamodb:UpdateContinuousBackups',
    'dynamodb:DescribeTimeToLive',
    'dynamodb:DescribeKinesisStreamingDestination',
  ])('lets tables use %s', (a) => {
    expect(allowed(stmts, a, table)).toBe(true)
  })

  it.each(['iam:TagRole', 'iam:UntagRole', 'iam:ListRoleTags', 'iam:GetRole'])('lets roles use %s on the tier path', (a) => {
    expect(allowed(stmts, a, role)).toBe(true)
  })

  it('keeps role boundary mutations behind the boundary condition', () => {
    const s = stmts.find((x) => x.Action.includes('iam:PutRolePermissionsBoundary'))
    expect(s?.Condition).toEqual({ ArnLike: { 'iam:PermissionsBoundary': `arn:*:iam::*:policy/${profile.boundaryName}` } })
  })

  it.each([
    'apigateway:GET',
    'apigateway:POST',
    'apigateway:PUT',
    'apigateway:PATCH',
    'apigateway:DELETE',
    'apigateway:TagResource',
    'apigateway:UntagResource',
  ])('lets API Gateway use %s on apis, stages and tags', (a) => {
    for (const r of ['arn:*:apigateway:*::/apis', 'arn:*:apigateway:*::/apis/*', 'arn:*:apigateway:*::/apis/*/stages', 'arn:*:apigateway:*::/apis/*/stages/*', 'arn:*:apigateway:*::/tags/*']) {
      expect(allowed(stmts, a, r), `${a} on ${r}`).toBe(true)
    }
  })

  it.each(['cognito-idp:TagResource', 'cognito-idp:ListTagsForResource', 'cognito-idp:ListUserPoolClients'])('lets the tier pool use %s', (a) => {
    expect(allowed(stmts, a, `arn:*:cognito-idp:*:*:userpool/${profile.userPoolId}`)).toBe(true)
  })
})
