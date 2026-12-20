import { previewProfile } from '../chain.ts'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { APIGATEWAY_V2, APIGATEWAY_V2_TYPES } from './apigatewayv2.ts'
import { PREVIEW_CATALOG } from './index.ts'
import { boundaryStatements, execRoleStatements } from '../chain.ts'

const patterns = previewProfile('hikers', 'dev')

describe('ApiGatewayV2 catalog entry', () => {
  it('is registered for all five types', () => {
    expect(APIGATEWAY_V2_TYPES).toHaveLength(5)
    for (const t of APIGATEWAY_V2_TYPES) expect(PREVIEW_CATALOG[t]).toBe(APIGATEWAY_V2)
  })

  it('gives the exec role API Gateway V2 on /apis/* only', () => {
    expect(APIGATEWAY_V2.execRoleStatements(patterns)).toEqual([
      {
        Effect: 'Allow',
        Action: ['apigateway:GET', 'apigateway:POST', 'apigateway:PUT', 'apigateway:PATCH', 'apigateway:DELETE', 'apigateway:TagResource', 'apigateway:UntagResource'],
        Resource: ['arn:*:apigateway:*::/apis', 'arn:*:apigateway:*::/apis/*', 'arn:*:apigateway:*::/apis/*/stages', 'arn:*:apigateway:*::/apis/*/stages/*', 'arn:*:apigateway:*::/tags/*'],
      },
    ])
    expect(APIGATEWAY_V2.readOnlyActions).toEqual([])
  })

  it('adds nothing to the boundary', () => {
    expect(APIGATEWAY_V2.runtimeStatements(patterns)).toEqual([])
  })

  it('appears once in the generated exec role when all five types are listed', () => {
    const input = { profile: previewProfile('hikers', 'dev'), env: 'dev', partition: 'aws', region: 'ca-central-1', account: '111111111111', bucketArn: 'arn:aws:s3:::b', resourceTypes: [...APIGATEWAY_V2_TYPES] }
    const stmts = execRoleStatements(input).filter((s) => s.Action.includes('apigateway:GET'))
    expect(stmts).toHaveLength(1)
    expect(boundaryStatements({ profile: previewProfile('hikers', 'dev'), env: 'dev', partition: 'aws', account: '111111111111', resourceTypes: [...APIGATEWAY_V2_TYPES] }).some((s) => s.Action.some((a) => a.startsWith('apigateway')))).toBe(false)
  })
})

const GUARD = process.env.CFN_GUARD ?? 'cfn-guard'
const hasGuard = spawnSync(GUARD, ['--version']).status === 0

const stackInput = (resources: Record<string, unknown> | undefined, point = 'CREATE_PRE_PROVISION') => ({
  ...(resources ? { Resources: resources } : { Previous: { Resources: {} } }),
  HookContext: { StackId: 'arn:aws:cloudformation:ca-central-1:111111111111:stack/pr-1-hikers/x', InvocationPoint: point, TargetName: 'STACK', TargetType: 'STACK', TargetLogicalId: 'pr-1-hikers' },
})
const api = { Api: { Type: 'AWS::ApiGatewayV2::Api', Properties: { ProtocolType: 'HTTP' } } }
const child = (type: string, apiId: unknown) => ({ Child: { Type: `AWS::ApiGatewayV2::${type}`, Properties: { ApiId: apiId } } })
const ref = (name: string) => ({ Ref: name })
const rule = 'apigwv2_api_owned'

const cases = [
  { name: 'api alone', input: stackInput(api), expect: 'SKIP' },
  { name: 'route on own api', input: stackInput({ ...api, ...child('Route', ref('Api')) }), expect: 'PASS' },
  { name: 'all four children on own api', input: stackInput({ ...api, I: child('Integration', ref('Api')).Child, R: child('Route', ref('Api')).Child, A: child('Authorizer', ref('Api')).Child, S: child('Stage', ref('Api')).Child }), expect: 'PASS' },
  { name: 'no api types at all', input: stackInput({ F: { Type: 'AWS::Lambda::Function', Properties: {} } }), expect: 'SKIP' },
  { name: 'literal ApiId', input: stackInput({ ...api, ...child('Route', 'abc123') }), expect: 'FAIL' },
  { name: 'ref to a non-api resource', input: stackInput({ ...api, Role: { Type: 'AWS::IAM::Role', Properties: {} }, ...child('Stage', ref('Role')) }), expect: 'FAIL' },
  { name: 'ref to a missing resource', input: stackInput({ ...child('Integration', ref('Gone')) }), expect: 'FAIL' },
  { name: 'imported ApiId', input: stackInput({ ...child('Authorizer', { 'Fn::ImportValue': 'x' }) }), expect: 'FAIL' },
  { name: 'one bad child among good ones', input: stackInput({ ...api, G: child('Route', ref('Api')).Child, B: child('Route', 'abc').Child }), expect: 'FAIL' },
  { name: 'delete with no resources', input: stackInput(undefined, 'DELETE_PRE_PROVISION'), expect: 'SKIP' },
  { name: 'delete with a bad child still present', input: stackInput(child('Route', 'abc'), 'DELETE_PRE_PROVISION'), expect: 'SKIP' },
  { name: 'resource target is not judged', input: { ...stackInput(child('Route', 'abc')), HookContext: { InvocationPoint: 'CREATE_PRE_PROVISION', TargetName: 'AWS::ApiGatewayV2::Route', TargetType: 'AWS::ApiGatewayV2::Route' } }, expect: 'SKIP' },
]

describe.skipIf(!hasGuard)('ApiGatewayV2 Guard rules under cfn-guard test', () => {
  const run = (testCases: typeof cases) => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-apigw-'))
    writeFileSync(join(dir, 'r.guard'), APIGATEWAY_V2.guardRules.join('\n'))
    writeFileSync(join(dir, 'r-tests.json'), JSON.stringify(testCases.map((c) => ({ name: c.name, input: c.input, expectations: { rules: { [rule]: c.expect } } }))))
    return spawnSync(GUARD, ['test', '-r', join(dir, 'r.guard'), '-t', join(dir, 'r-tests.json')], { encoding: 'utf8' })
  }

  it('pass, fail and skip as expected, delete cases included', () => {
    const result = run(cases)
    expect(result.status, result.stdout + result.stderr).toBe(0)
  })

  it('catches a wrong expectation (the harness is not vacuous)', () => {
    expect(run([{ ...cases[4]!, expect: 'PASS' }]).status).not.toBe(0)
  })
})
