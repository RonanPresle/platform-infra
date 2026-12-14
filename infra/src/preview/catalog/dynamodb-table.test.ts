import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { PREVIEW_CATALOG } from './index.ts'
import { DYNAMODB_TABLE } from './dynamodb-table.ts'

const patterns = { stack: 'pr-*-hikers', resource: 'pr-*-hikers-*', rolePath: 'role/preview/hikers/*', previewUserPoolId: 'POOL' }
const arns = ['arn:*:dynamodb:*:*:table/pr-*-hikers-*', 'arn:*:dynamodb:*:*:table/pr-*-hikers-*/index/*']

describe('DynamoDB table catalog entry', () => {
  it('is registered under its resource type', () => {
    expect(PREVIEW_CATALOG['AWS::DynamoDB::Table']).toBe(DYNAMODB_TABLE)
  })

  it('gives the exec role table management on the repo\'s tables only', () => {
    const [statement, ...rest] = DYNAMODB_TABLE.execRoleStatements(patterns)
    expect(rest).toEqual([])
    expect(statement).toEqual({
      Effect: 'Allow',
      Action: expect.arrayContaining(['dynamodb:CreateTable', 'dynamodb:DeleteTable', 'dynamodb:UpdateTable', 'dynamodb:TagResource']),
      Resource: arns,
    })
    expect(statement!.Action.every((a) => !a.endsWith('*'))).toBe(true)
    expect(statement!.Action).not.toContain('dynamodb:GetItem')
  })

  it('keeps unscoped reads explicit', () => {
    expect(DYNAMODB_TABLE.readOnlyActions).toEqual(['dynamodb:ListTables'])
  })

  it('gives the boundary data-plane actions on the repo\'s tables and indexes', () => {
    expect(DYNAMODB_TABLE.runtimeStatements(patterns)).toEqual([
      {
        Effect: 'Allow',
        Action: ['dynamodb:GetItem', 'dynamodb:BatchGetItem', 'dynamodb:Query', 'dynamodb:Scan', 'dynamodb:PutItem', 'dynamodb:UpdateItem', 'dynamodb:DeleteItem', 'dynamodb:BatchWriteItem', 'dynamodb:ConditionCheckItem'],
        Resource: arns,
      },
    ])
  })
})

const GUARD = process.env.CFN_GUARD ?? 'cfn-guard'
const hasGuard = spawnSync(GUARD, ['--version']).status === 0

const stackInput = (resources: Record<string, unknown> | undefined, point = 'CREATE_PRE_PROVISION') => ({
  ...(resources ? { Resources: resources } : { Previous: { Resources: {} } }),
  HookContext: { StackId: 'arn:aws:cloudformation:ca-central-1:111111111111:stack/pr-1-hikers/x', InvocationPoint: point, TargetName: 'STACK', TargetType: 'STACK', TargetLogicalId: 'pr-1-hikers' },
})
const table = (props: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ T: { Type: 'AWS::DynamoDB::Table', Properties: props, ...extra } })
const rule = 'dynamodb_table_removable'

const cases = [
  { name: 'plain table', input: stackInput(table({ BillingMode: 'PAY_PER_REQUEST' })), expect: 'PASS' },
  { name: 'deletion protection off', input: stackInput(table({ DeletionProtectionEnabled: false })), expect: 'PASS' },
  { name: 'DeletionPolicy Delete', input: stackInput(table({}, { DeletionPolicy: 'Delete' })), expect: 'PASS' },
  { name: 'no table at all', input: stackInput({ F: { Type: 'AWS::Lambda::Function', Properties: {} } }), expect: 'SKIP' },
  { name: 'deletion protection on', input: stackInput(table({ DeletionProtectionEnabled: true })), expect: 'FAIL' },
  { name: 'DeletionPolicy Retain', input: stackInput(table({}, { DeletionPolicy: 'Retain' })), expect: 'FAIL' },
  { name: 'one bad table among good ones', input: stackInput({ ...table(), U: { Type: 'AWS::DynamoDB::Table', Properties: { DeletionProtectionEnabled: true } } }), expect: 'FAIL' },
  { name: 'delete of a protected stack', input: stackInput(undefined, 'DELETE_PRE_PROVISION'), expect: 'SKIP' },
  { name: 'delete with the table still in the input', input: stackInput(table({ DeletionProtectionEnabled: true }), 'DELETE_PRE_PROVISION'), expect: 'SKIP' },
  { name: 'resource target is not judged', input: { ...stackInput(table({ DeletionProtectionEnabled: true })), HookContext: { InvocationPoint: 'CREATE_PRE_PROVISION', TargetName: 'AWS::DynamoDB::Table', TargetType: 'AWS::DynamoDB::Table' } }, expect: 'SKIP' },
]

describe.skipIf(!hasGuard)('DynamoDB table Guard rules under cfn-guard test', () => {
  const run = (testCases: typeof cases) => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-ddb-'))
    writeFileSync(join(dir, 'r.guard'), DYNAMODB_TABLE.guardRules.join('\n'))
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
