import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { boundaryStatements, execRoleStatements } from '../chain.ts'
import { generatePreviewRules } from '../guard-rules.ts'
import { COGNITO_CLIENT, COGNITO_CLIENT_TYPES } from './cognito-client.ts'
import { PREVIEW_CATALOG } from './index.ts'

const GUARD = process.env.CFN_GUARD ?? 'cfn-guard'
const hasGuard = spawnSync(GUARD, ['--version']).status === 0

const types = [...COGNITO_CLIENT_TYPES]
const poolRef = '{{resolve:ssm:/dev/platform-infra/preview-auth/user-pool-id}}'
const input = { repo: 'hikers', env: 'dev', partition: 'aws', region: 'ca-central-1', account: '111111111111', bucketArn: 'arn:aws:s3:::assets' }
const exec = execRoleStatements({ ...input, resourceTypes: types })

describe('Cognito client catalog entry', () => {
  it('is registered for both types', () => {
    for (const t of COGNITO_CLIENT_TYPES) expect(PREVIEW_CATALOG[t]).toBe(COGNITO_CLIENT)
  })

  it('gives the exec role client and branding actions on the exact preview pool, resolved from SSM', () => {
    expect(exec).toContainEqual({
      Effect: 'Allow',
      Action: [
        'cognito-idp:CreateUserPoolClient',
        'cognito-idp:UpdateUserPoolClient',
        'cognito-idp:DeleteUserPoolClient',
        'cognito-idp:DescribeUserPoolClient',
        'cognito-idp:CreateManagedLoginBranding',
        'cognito-idp:UpdateManagedLoginBranding',
        'cognito-idp:DeleteManagedLoginBranding',
        'cognito-idp:DescribeManagedLoginBranding',
        'cognito-idp:DescribeManagedLoginBrandingByClient',
      ],
      Resource: [`arn:*:cognito-idp:*:*:userpool/${poolRef}`],
    })
  })

  it('grants no pool, domain, group, user, IAM or Secrets Manager action, and no unscoped read', () => {
    const cognito = exec.filter((s) => s.Action.some((a) => a.startsWith('cognito-idp:')))
    expect(cognito).toHaveLength(1)
    expect(cognito[0]!.Action.filter((a) => /UserPool(?!Client)|Domain|Group|User$|Admin/.test(a.replace('cognito-idp:', '')))).toEqual([])
    expect(JSON.stringify(exec)).not.toContain('secretsmanager')
    expect(COGNITO_CLIENT.readOnlyActions).toEqual([])
  })

  it('adds nothing to the boundary', () => {
    const b = boundaryStatements({ repo: 'hikers', env: 'dev', partition: 'aws', account: '111111111111', resourceTypes: types })
    expect(JSON.stringify(b)).not.toContain('cognito-idp')
  })

  it('appears once when both types are listed, and not at all when neither is', () => {
    expect(exec.filter((s) => s.Action.includes('cognito-idp:CreateUserPoolClient'))).toHaveLength(1)
    expect(JSON.stringify(execRoleStatements({ ...input, resourceTypes: [] }))).not.toContain('cognito-idp')
  })
})

const stackId = 'arn:aws:cloudformation:ca-central-1:111111111111:stack/pr-12-hikers/6a2f1c1e-0000-4000-8000-000000000000'
const stackInput = (resources: Record<string, unknown> | undefined, point = 'CREATE_PRE_PROVISION', parameters?: unknown) => ({
  ...(resources ? { Resources: resources } : { Previous: { Resources: {} } }),
  ...(parameters ? { Parameters: parameters } : {}),
  HookContext: { StackId: stackId, InvocationPoint: point, TargetName: 'STACK', TargetType: 'STACK', TargetLogicalId: 'pr-12-hikers' },
})
const apiUrl = 'https://abc123.execute-api.ca-central-1.amazonaws.com/callback'
const goodClient = {
  ClientName: 'pr-12-hikers-web',
  UserPoolId: poolRef,
  GenerateSecret: false,
  AllowedOAuthFlows: ['code'],
  AllowedOAuthFlowsUserPoolClient: true,
  AllowedOAuthScopes: ['openid', 'email'],
  SupportedIdentityProviders: ['COGNITO'],
  CallbackURLs: [apiUrl, 'http://localhost:3000/cb'],
  LogoutURLs: ['https://abc123.execute-api.ca-central-1.amazonaws.com'],
  ExplicitAuthFlows: ['ALLOW_USER_SRP_AUTH', 'ALLOW_REFRESH_TOKEN_AUTH'],
}
const client = (over: Record<string, unknown> = {}, drop: string[] = []) => {
  const props: Record<string, unknown> = { ...goodClient, ...over }
  for (const k of drop) delete props[k]
  return { Type: 'AWS::Cognito::UserPoolClient', Properties: props }
}
const branding = (clientId: unknown) => ({ Type: 'AWS::Cognito::ManagedLoginBranding', Properties: { ClientId: clientId, UserPoolId: poolRef } })
const R = 'cognito_client_properties'
const B = 'cognito_branding_client_owned'

type Verdict = 'PASS' | 'FAIL' | 'SKIP'
const clientCase = (name: string, c: unknown, expected: Verdict, params?: unknown) => ({ name, input: stackInput({ C: c }, 'CREATE_PRE_PROVISION', params), expect: { [R]: expected } as Record<string, Verdict> })
const cases = [
  clientCase('a fully compliant client', client(), 'PASS'),
  clientCase('a minimal client', client({}, ['GenerateSecret', 'AllowedOAuthFlows', 'AllowedOAuthScopes', 'SupportedIdentityProviders', 'CallbackURLs', 'LogoutURLs', 'ExplicitAuthFlows']), 'PASS'),
  clientCase('a Ref to a parameter defaulting to the preview pool parameter', client({ UserPoolId: { Ref: 'Pool' } }), 'PASS', { Pool: { Type: 'AWS::SSM::Parameter::Value<String>', Default: '/dev/platform-infra/preview-auth/user-pool-id' } }),
  clientCase('a Ref to a parameter defaulting to another parameter', client({ UserPoolId: { Ref: 'Pool' } }), 'FAIL', { Pool: { Type: 'AWS::SSM::Parameter::Value<String>', Default: '/dev/shared/auth/user-pool-id' } }),
  clientCase('a literal pool id', client({ UserPoolId: 'ca-central-1_AbC123' }), 'FAIL'),
  clientCase('the dev pool parameter', client({ UserPoolId: '{{resolve:ssm:/dev/shared/auth/user-pool-id}}' }), 'FAIL'),
  clientCase('no pool id', client({}, ['UserPoolId']), 'FAIL'),
  clientCase('no client name', client({}, ['ClientName']), 'FAIL'),
  clientCase('a client name outside the preview prefix', client({ ClientName: 'dev-hikers-web' }), 'FAIL'),
  clientCase('a generated secret', client({ GenerateSecret: true }), 'FAIL'),
  clientCase('analytics configuration', client({ AnalyticsConfiguration: { ApplicationId: 'x' } }), 'FAIL'),
  clientCase('implicit OAuth flow', client({ AllowedOAuthFlows: ['code', 'implicit'] }), 'FAIL'),
  clientCase('client credentials flow', client({ AllowedOAuthFlows: ['client_credentials'] }), 'FAIL'),
  clientCase('an admin scope', client({ AllowedOAuthScopes: ['openid', 'aws.cognito.signin.user.admin'] }), 'FAIL'),
  clientCase('an external identity provider', client({ SupportedIdentityProviders: ['COGNITO', 'Google'] }), 'FAIL'),
  clientCase('an external callback URL', client({ CallbackURLs: [apiUrl, 'https://evil.example.com/cb'] }), 'FAIL'),
  clientCase('a look-alike callback URL', client({ CallbackURLs: ['https://x.execute-api.ca-central-1.amazonaws.com.evil.com/cb'] }), 'FAIL'),
  clientCase('a plain http non-local callback URL', client({ CallbackURLs: ['http://abc123.execute-api.ca-central-1.amazonaws.com/cb'] }), 'FAIL'),
  clientCase('an external logout URL', client({ LogoutURLs: ['https://evil.example.com'] }), 'FAIL'),
  clientCase('password auth flow', client({ ExplicitAuthFlows: ['ALLOW_USER_SRP_AUTH', 'ALLOW_USER_PASSWORD_AUTH'] }), 'FAIL'),
  clientCase('one bad client among good ones', client({ ClientName: 'x' }), 'FAIL'),
  { name: 'one good and one bad client', input: stackInput({ A: client(), B: client({ GenerateSecret: true }) }), expect: { [R]: 'FAIL' as Verdict } },
  { name: 'no client in the stack', input: stackInput({ F: { Type: 'AWS::Lambda::Function', Properties: {} } }), expect: { [R]: 'SKIP' as Verdict, [B]: 'SKIP' as Verdict } },
  { name: 'branding on a client of the template (Ref)', input: stackInput({ C: client(), M: branding({ Ref: 'C' }) }), expect: { [B]: 'PASS' as Verdict } },
  { name: 'branding on a literal client id', input: stackInput({ C: client(), M: branding('abcdef') }), expect: { [B]: 'FAIL' as Verdict } },
  { name: 'branding on an imported client id', input: stackInput({ M: branding({ 'Fn::ImportValue': 'x' }) }), expect: { [B]: 'FAIL' as Verdict } },
  { name: 'branding on a Ref to a non-client', input: stackInput({ R: { Type: 'AWS::IAM::Role', Properties: {} }, M: branding({ Ref: 'R' }) }), expect: { [B]: 'FAIL' as Verdict } },
  { name: 'branding on a Ref to a missing resource', input: stackInput({ M: branding({ Ref: 'Gone' }) }), expect: { [B]: 'FAIL' as Verdict } },
  // Delete invocations: the hook judges them too, so no rule may fail.
  { name: 'delete without resources', input: stackInput(undefined, 'DELETE_PRE_PROVISION'), expect: { [R]: 'SKIP' as Verdict, [B]: 'SKIP' as Verdict } },
  { name: 'delete with bad resources still in the input', input: stackInput({ C: client({ GenerateSecret: true }), M: branding('abc') }, 'DELETE_PRE_PROVISION'), expect: { [R]: 'SKIP' as Verdict, [B]: 'SKIP' as Verdict } },
  { name: 'resource targets are not judged', input: { ...stackInput({ C: client({ GenerateSecret: true }) }), HookContext: { StackId: stackId, InvocationPoint: 'CREATE_PRE_PROVISION', TargetName: 'AWS::Cognito::UserPoolClient', TargetType: 'RESOURCE' } }, expect: { [R]: 'SKIP' as Verdict } },
]

describe.skipIf(!hasGuard)('Cognito client rules under cfn-guard test', () => {
  const run = (testCases: typeof cases) => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-cognito-'))
    writeFileSync(join(dir, 'preview.guard'), generatePreviewRules([{ repo: 'hikers', resourceTypes: types }], PREVIEW_CATALOG))
    writeFileSync(join(dir, 'tests.json'), JSON.stringify(testCases.map((c) => ({ name: c.name, input: c.input, expectations: { rules: c.expect } }))))
    return spawnSync(GUARD, ['test', '-r', join(dir, 'preview.guard'), '-t', join(dir, 'tests.json')], { encoding: 'utf8' })
  }

  it('pass, fail and skip as expected, delete cases included', () => {
    const result = run(cases)
    expect(result.status, result.stdout + result.stderr).toBe(0)
  })

  it('catches a wrong expectation (the harness is not vacuous)', () => {
    expect(run([{ ...cases[9]!, expect: { [R]: 'PASS' } }]).status).not.toBe(0)
  })
})
