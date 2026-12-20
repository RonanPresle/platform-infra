import { previewProfile } from '../chain.ts'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { boundaryStatements, execRoleStatements } from '../chain.ts'
import { generatePreviewRules } from '../guard-rules.ts'
import { PREVIEW_CATALOG } from './index.ts'

const GUARD = process.env.CFN_GUARD ?? 'cfn-guard'
const hasGuard = spawnSync(GUARD, ['--version']).status === 0

const types = ['AWS::Lambda::Function', 'AWS::Lambda::Permission', 'AWS::Logs::LogGroup']
const exec = execRoleStatements({
  profile: previewProfile('hikers', 'dev'),
  env: 'dev',
  partition: 'aws',
  region: 'ca-central-1',
  account: '111111111111',
  bucketArn: 'arn:aws:s3:::assets',
  resourceTypes: types,
})
const boundary = boundaryStatements({ profile: previewProfile('hikers', 'dev'), env: 'dev', partition: 'aws', account: '111111111111', resourceTypes: types })

describe('lambda and log group catalog entries', () => {
  it('scope the exec role to pr-*-<repo>-* functions and /aws/lambda/ log groups', () => {
    expect(exec).toContainEqual(
      expect.objectContaining({
        Action: expect.arrayContaining(['lambda:CreateFunction', 'lambda:DeleteFunction']),
        Resource: ['arn:*:lambda:*:*:function:pr-*-hikers-*'],
      }),
    )
    expect(exec).toContainEqual({
      Effect: 'Allow',
      Action: ['lambda:AddPermission', 'lambda:RemovePermission'],
      Resource: ['arn:*:lambda:*:*:function:pr-*-hikers-*'],
      Condition: { StringEquals: { 'lambda:Principal': 'apigateway.amazonaws.com' } },
    })
    expect(exec).toContainEqual(
      expect.objectContaining({
        Action: expect.arrayContaining(['logs:CreateLogGroup', 'logs:DeleteLogGroup']),
        Resource: ['arn:*:logs:*:*:log-group:/aws/lambda/pr-*-hikers-*', 'arn:*:logs:*:*:log-group:/aws/lambda/pr-*-hikers-*:*'],
      }),
    )
  })

  it('pass roles only from the repo path, to Lambda', () => {
    expect(exec).toContainEqual({
      Effect: 'Allow',
      Action: ['iam:PassRole'],
      Resource: ['arn:*:iam::*:role/preview/hikers/*'],
      Condition: { StringEquals: { 'iam:PassedToService': 'lambda.amazonaws.com' } },
    })
  })

  it('list logs:DescribeLogGroups as the only unscoped read', () => {
    expect(exec).toContainEqual({ Effect: 'Allow', Action: ['logs:DescribeLogGroups'], Resource: ['*'] })
    for (const s of exec.filter((x) => x.Effect === 'Allow' && x.Resource.includes('*'))) {
      expect(s.Action).toEqual(['logs:DescribeLogGroups'])
    }
  })

  it('give the boundary log writes on the repo\'s Lambda log groups', () => {
    expect(boundary).toContainEqual({
      Effect: 'Allow',
      Action: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'],
      Resource: ['arn:*:logs:*:*:log-group:/aws/lambda/pr-*-hikers-*', 'arn:*:logs:*:*:log-group:/aws/lambda/pr-*-hikers-*:*'],
    })
  })

  it('contribute nothing to a repo that does not list them', () => {
    expect(JSON.stringify(execRoleStatements({ profile: previewProfile('hikers', 'dev'), env: 'dev', partition: 'aws', region: 'r', account: '1', bucketArn: 'b', resourceTypes: [] }))).not.toContain('lambda:')
  })
})

const stackId = 'arn:aws:cloudformation:ca-central-1:111111111111:stack/pr-12-hikers/6a2f1c1e-0000-4000-8000-000000000000'
const stackInput = (resources: Record<string, unknown> | undefined, point = 'CREATE_PRE_PROVISION') => ({
  ...(resources ? { Resources: resources } : { Previous: { Resources: {} } }),
  HookContext: { StackId: stackId, InvocationPoint: point, TargetName: 'STACK', TargetType: 'STACK', TargetLogicalId: 'pr-12-hikers' },
})
const fn = (name?: string) => ({ Type: 'AWS::Lambda::Function', Properties: name ? { FunctionName: name } : {} })
const perm = (principal: string) => ({ Type: 'AWS::Lambda::Permission', Properties: { Principal: principal } })
const lg = (name?: string) => ({ Type: 'AWS::Logs::LogGroup', Properties: name ? { LogGroupName: name } : {} })
const apigw = 'apigateway.amazonaws.com'

type Verdict = 'PASS' | 'FAIL' | 'SKIP'
const cases: { name: string; input: unknown; expect: Record<string, Verdict> }[] = [
  { name: 'named function', input: stackInput({ F: fn('pr-12-hikers-web') }), expect: { lambda_function_named: 'PASS' } },
  { name: 'function without a name', input: stackInput({ F: fn() }), expect: { lambda_function_named: 'FAIL' } },
  { name: 'function named outside the preview prefix', input: stackInput({ F: fn('dev-hikers-web') }), expect: { lambda_function_named: 'FAIL' } },
  { name: 'one bad function among good ones', input: stackInput({ F: fn('pr-12-hikers-a'), G: fn('hikers-b') }), expect: { lambda_function_named: 'FAIL' } },
  { name: 'function rule skips a stack without functions', input: stackInput({ L: lg('/aws/lambda/pr-12-hikers-a') }), expect: { lambda_function_named: 'SKIP' } },
  { name: 'api gateway permission', input: stackInput({ P: perm(apigw) }), expect: { lambda_permission_principal: 'PASS' } },
  { name: 'permission for another principal', input: stackInput({ P: perm('events.amazonaws.com') }), expect: { lambda_permission_principal: 'FAIL' } },
  { name: 'permission rule skips a stack without permissions', input: stackInput({ F: fn('pr-12-hikers-a') }), expect: { lambda_permission_principal: 'SKIP' } },
  { name: 'named log group', input: stackInput({ L: lg('/aws/lambda/pr-12-hikers-web') }), expect: { log_group_named: 'PASS' } },
  { name: 'log group without a name', input: stackInput({ L: lg() }), expect: { log_group_named: 'FAIL' } },
  { name: 'log group outside /aws/lambda/', input: stackInput({ L: lg('/other/pr-12-hikers-web') }), expect: { log_group_named: 'FAIL' } },
  { name: 'log group outside the preview prefix', input: stackInput({ L: lg('/aws/lambda/dev-hikers-web') }), expect: { log_group_named: 'FAIL' } },
  // Delete invocations: the hook judges them too, so no rule may fail.
  { name: 'delete without resources', input: stackInput(undefined, 'DELETE_PRE_PROVISION'), expect: { lambda_function_named: 'SKIP', lambda_permission_principal: 'SKIP', log_group_named: 'SKIP' } },
  { name: 'delete with bad resources still in the input', input: stackInput({ F: fn(), P: perm('x'), L: lg() }, 'DELETE_PRE_PROVISION'), expect: { lambda_function_named: 'SKIP', lambda_permission_principal: 'SKIP', log_group_named: 'SKIP' } },
]

describe.skipIf(!hasGuard)('lambda and log group rules under cfn-guard test', () => {
  it('pass and fail on templates, delete included', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-lambda-'))
    writeFileSync(join(dir, 'preview.guard'), generatePreviewRules([{ repo: 'hikers', resourceTypes: types }], PREVIEW_CATALOG))
    const doc = cases.map((c) => ({ name: c.name, input: c.input, expectations: { rules: c.expect } }))
    writeFileSync(join(dir, 'tests.json'), JSON.stringify(doc))
    const result = spawnSync(GUARD, ['test', '-r', join(dir, 'preview.guard'), '-t', join(dir, 'tests.json')], { encoding: 'utf8' })
    expect(result.status, result.stdout + result.stderr).toBe(0)
  })
})
