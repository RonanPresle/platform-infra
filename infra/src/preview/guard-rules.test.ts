import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { CatalogEntry } from './catalog/index.ts'
import { generatePreviewRules } from './guard-rules.ts'

const GUARD = process.env.CFN_GUARD ?? 'cfn-guard'
const hasGuard = spawnSync(GUARD, ['--version']).status === 0

const catalog: Record<string, CatalogEntry> = {
  'AWS::DynamoDB::Table': {
    execRoleStatements: () => [],
    readOnlyActions: [],
    runtimeStatements: () => [],
    guardRules: ['rule table_pitr when HookContext.TargetName == "STACK" {\n  Resources exists\n}'],
  },
  'AWS::IAM::Role': { execRoleStatements: () => [], readOnlyActions: [], runtimeStatements: () => [], guardRules: [] },
  'AWS::Lambda::Function': { execRoleStatements: () => [], readOnlyActions: [], runtimeStatements: () => [], guardRules: [] },
}

const repos = [
  { repo: 'hikers', resourceTypes: ['AWS::DynamoDB::Table', 'AWS::IAM::Role'] },
  { repo: 'my-app', resourceTypes: ['AWS::Lambda::Function'] },
]

describe('generatePreviewRules', () => {
  it('collects each configured catalog entry\'s own rules, once', () => {
    const rules = generatePreviewRules([...repos, { repo: 'other', resourceTypes: ['AWS::DynamoDB::Table'] }], catalog)
    expect(rules).toContain('rule table_pitr')
    expect(rules.match(/rule table_pitr/g)).toHaveLength(1)
  })

  it('leaves out the rules of entries no repo uses', () => {
    expect(generatePreviewRules([{ repo: 'my-app', resourceTypes: ['AWS::Lambda::Function'] }], catalog)).not.toContain('table_pitr')
  })

  it('has one allowlist rule per repo and a stack-name rule', () => {
    const rules = generatePreviewRules(repos, catalog)
    expect(rules).toContain('rule stack_name')
    expect(rules).toContain('Resources.*.Type IN ["AWS::DynamoDB::Table", "AWS::IAM::Role"]')
    expect(rules).toContain('Resources.*.Type IN ["AWS::Lambda::Function"]')
    expect(rules).not.toContain('CDK::Metadata')
  })
})

const stackId = (name: string) => `arn:aws:cloudformation:ca-central-1:111111111111:stack/${name}/6a2f1c1e-0000-4000-8000-000000000000`
const hc = (over: Record<string, string>) => ({ HookContext: { InvocationPoint: 'CREATE_PRE_PROVISION', ...over } })
const stackInput = (name: string, resources: Record<string, unknown> | undefined, point = 'CREATE_PRE_PROVISION') => ({
  ...(resources ? { Resources: resources } : { Previous: { Resources: {} } }),
  HookContext: { StackId: stackId(name), InvocationPoint: point, TargetName: 'STACK', TargetType: 'STACK', TargetLogicalId: name },
})
const roleInput = (stack: string, path: string | undefined) => ({
  Resources: { Role: { Type: 'AWS::IAM::Role', Properties: path ? { Path: path } : {} } },
  HookContext: { StackId: stackId(stack), InvocationPoint: 'CREATE_PRE_PROVISION', TargetName: 'AWS::IAM::Role', TargetType: 'AWS::IAM::Role', TargetLogicalId: 'Role' },
})
const table = { Type: 'AWS::DynamoDB::Table', Properties: {} }
const fn = { Type: 'AWS::Lambda::Function', Properties: {} }

interface Case { name: string; input: unknown; expect: Record<string, 'PASS' | 'FAIL' | 'SKIP'> }

const cases: Case[] = [
  { name: 'valid stack and types', input: stackInput('pr-12-hikers', { T: table }), expect: { stack_name: 'PASS', allowed_types_0: 'PASS', allowed_types_1: 'SKIP' } },
  { name: 'repo name with a dash', input: stackInput('pr-3-my-app', { F: fn }), expect: { stack_name: 'PASS', allowed_types_0: 'SKIP', allowed_types_1: 'PASS' } },
  { name: 'unknown repo', input: stackInput('pr-12-nope', { T: table }), expect: { stack_name: 'FAIL' } },
  { name: 'no number', input: stackInput('pr-x-hikers', { T: table }), expect: { stack_name: 'FAIL' } },
  { name: 'trailing suffix', input: stackInput('pr-12-hikers-extra', { T: table }), expect: { stack_name: 'FAIL' } },
  { name: 'type of another repo', input: stackInput('pr-12-hikers', { F: fn }), expect: { allowed_types_0: 'FAIL' } },
  { name: 'one type off the list among valid ones', input: stackInput('pr-12-hikers', { T: table, F: fn }), expect: { allowed_types_0: 'FAIL' } },
  { name: 'CDK metadata is not exempt', input: stackInput('pr-12-hikers', { T: table, M: { Type: 'AWS::CDK::Metadata' } }), expect: { allowed_types_0: 'FAIL' } },
  { name: 'valid role path', input: roleInput('pr-12-hikers', '/preview/hikers/pr-12/'), expect: { role_path: 'PASS' } },
  { name: 'role path of another PR', input: roleInput('pr-12-hikers', '/preview/hikers/pr-13/'), expect: { role_path: 'FAIL' } },
  { name: 'role path of another repo', input: roleInput('pr-12-hikers', '/preview/my-app/pr-12/'), expect: { role_path: 'FAIL' } },
  { name: 'role with a dashed repo', input: roleInput('pr-4-my-app', '/preview/my-app/pr-4/'), expect: { role_path: 'PASS' } },
  { name: 'role without a path', input: roleInput('pr-12-hikers', undefined), expect: { role_path: 'FAIL' } },
  { name: 'role path is not checked on other types', input: { ...roleInput('pr-12-hikers', '/x/'), HookContext: hc({ TargetType: 'AWS::Lambda::Function', StackId: stackId('pr-12-hikers') }).HookContext }, expect: { role_path: 'SKIP' } },
  // Delete invocations: the hook judges them too, so no rule may fail.
  { name: 'delete of a valid stack', input: stackInput('pr-12-hikers', undefined, 'DELETE_PRE_PROVISION'), expect: { stack_name: 'SKIP', allowed_types_0: 'SKIP', role_path: 'SKIP' } },
  { name: 'delete of a stack with an unknown name', input: stackInput('pr-12-nope', undefined, 'DELETE_PRE_PROVISION'), expect: { stack_name: 'SKIP' } },
  { name: 'delete with resources still in the input', input: stackInput('pr-12-hikers', { F: fn }, 'DELETE_PRE_PROVISION'), expect: { allowed_types_0: 'SKIP' } },
  { name: 'delete of a role resource', input: { ...roleInput('pr-12-hikers', '/preview/hikers/pr-13/'), Resources: undefined }, expect: { role_path: 'SKIP' } },
]

function guardTest(rules: string, testCases: Case[]) {
  const dir = mkdtempSync(join(tmpdir(), 'guard-'))
  writeFileSync(join(dir, 'preview.guard'), rules)
  const doc = testCases.map((c) => ({ name: c.name, input: c.input, expectations: { rules: c.expect } }))
  writeFileSync(join(dir, 'preview-tests.json'), JSON.stringify(doc))
  return spawnSync(GUARD, ['test', '-r', join(dir, 'preview.guard'), '-t', join(dir, 'preview-tests.json')], { encoding: 'utf8' })
}

describe.skipIf(!hasGuard)('generated rules under cfn-guard test', () => {
  const rules = generatePreviewRules(repos, catalog)

  it('behave as expected on passing, failing and delete templates', () => {
    const result = guardTest(rules, cases)
    expect(result.status, result.stdout + result.stderr).toBe(0)
  })

  it('catches a wrong expectation (the harness is not vacuous)', () => {
    const wrong = guardTest(rules, [{ ...cases[0]!, expect: { stack_name: 'FAIL' } }])
    expect(wrong.status).not.toBe(0)
  })

  it('refuses every preview stack when no repo is configured', () => {
    const empty = guardTest(generatePreviewRules([], catalog), [
      { name: 'any stack', input: stackInput('pr-1-hikers', { T: table }), expect: { stack_name: 'FAIL' } },
    ])
    expect(empty.status, empty.stdout + empty.stderr).toBe(0)
  })

  it('runs the rules of a catalog entry', () => {
    const result = guardTest(rules, [{ name: 'entry rule', input: stackInput('pr-12-hikers', { T: table }), expect: { table_pitr: 'PASS' } }])
    expect(result.status, result.stdout + result.stderr).toBe(0)
  })
})
