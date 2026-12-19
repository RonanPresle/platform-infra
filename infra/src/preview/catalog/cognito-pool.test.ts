import { describe, expect, it } from 'vitest'
import { tierProfile } from '../../tier-profile.ts'
import { PREVIEW_CATALOG } from './index.ts'
import { COGNITO_USER_POOL, COGNITO_USER_POOL_DOMAIN, COGNITO_USER_POOL_GROUP } from './cognito-pool.ts'
import { SSM_PARAMETER } from './ssm-parameter.ts'

const cd = tierProfile('cd', 'platform-infra', 'dev')

describe('platform auth catalog entries', () => {
  it('registers the four types', () => {
    expect(PREVIEW_CATALOG['AWS::Cognito::UserPool']).toBe(COGNITO_USER_POOL)
    expect(PREVIEW_CATALOG['AWS::Cognito::UserPoolDomain']).toBe(COGNITO_USER_POOL_DOMAIN)
    expect(PREVIEW_CATALOG['AWS::Cognito::UserPoolGroup']).toBe(COGNITO_USER_POOL_GROUP)
    expect(PREVIEW_CATALOG['AWS::SSM::Parameter']).toBe(SSM_PARAMETER)
  })

  it('never grants a wildcard action', () => {
    for (const entry of [COGNITO_USER_POOL, COGNITO_USER_POOL_DOMAIN, COGNITO_USER_POOL_GROUP, SSM_PARAMETER]) {
      for (const s of entry.execRoleStatements(cd)) expect(s.Action.every((a) => !a.endsWith('*'))).toBe(true)
    }
  })

  it('puts only the actions without resource-level scoping on *', () => {
    const star = [COGNITO_USER_POOL, COGNITO_USER_POOL_DOMAIN].flatMap((e) => e.execRoleStatements(cd)).filter((s) => s.Resource.includes('*'))
    expect(star.flatMap((s) => s.Action).sort()).toEqual(['cognito-idp:CreateUserPool', 'cognito-idp:DescribeUserPoolDomain'])
  })

  it('scopes SSM parameters to the repo namespace of the tier', () => {
    expect(SSM_PARAMETER.execRoleStatements(cd)[0]!.Resource).toEqual(['arn:*:ssm:*:*:parameter/dev/platform-infra/*'])
  })
})
