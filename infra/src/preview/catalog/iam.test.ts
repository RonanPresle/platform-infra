import { previewProfile } from '../chain.ts'
import { expectBoundaryArnLike, wildcardMatches } from '../../boundary-condition.test-support.ts'
import { tierProfile } from '../../tier-profile.ts'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { generatePreviewRules } from '../guard-rules.ts'
import { boundaryStatements, execRoleStatements } from '../chain.ts'
import { PREVIEW_CATALOG } from './index.ts'

const GUARD = process.env.CFN_GUARD ?? 'cfn-guard'
const hasGuard = spawnSync(GUARD, ['--version']).status === 0

const types = ['AWS::IAM::Role', 'AWS::IAM::Policy']
const exec = () =>
  execRoleStatements({ profile: previewProfile('hikers', 'dev'), env: 'dev', partition: 'aws', region: 'ca-central-1', account: '111111111111', bucketArn: 'arn:aws:s3:::b', resourceTypes: types })
const BOUNDARY = 'arn:*:iam::*:policy/preview-hikers-boundary'
const ROLES = 'arn:*:iam::*:role/preview/hikers/*'
const iamStatements = () => exec().filter((s) => s.Action.some((a) => a.startsWith('iam:')))
const actionsOf = (s: { Action: string[] }[]) => s.flatMap((x) => x.Action)

describe('IAM catalog entries', () => {
  it('registers both types', () => {
    expect(Object.keys(PREVIEW_CATALOG)).toEqual(expect.arrayContaining(types))
  })

  it('requires the boundary on every role-mutating action, scoped to the repo path', () => {
    const guarded = ['iam:CreateRole', 'iam:PutRolePolicy', 'iam:AttachRolePolicy', 'iam:DeleteRolePolicy', 'iam:UpdateAssumeRolePolicy']
    for (const action of guarded) {
      const hits = iamStatements().filter((s) => s.Action.includes(action))
      expect(hits, action).toHaveLength(1)
      expect(hits[0]).toMatchObject({ Effect: 'Allow', Resource: [ROLES], Condition: { ArnLike: { 'iam:PermissionsBoundary': BOUNDARY } } })
    }
  })

  it.each(['preview', 'cd', 'sandbox'] as const)('matches the real boundary ARN of the %s profile with ArnLike', (tier) => {
    const profile = tierProfile(tier, 'hikers', 'dev')
    const statements = [...PREVIEW_CATALOG['AWS::IAM::Role']!.execRoleStatements(profile), ...PREVIEW_CATALOG['AWS::IAM::Policy']!.execRoleStatements(profile)]
    expectBoundaryArnLike(statements, profile.boundaryName)
  })

  it('wildcard matcher treats * as a wildcard and the rest literally', () => {
    expect(wildcardMatches('arn:*:iam::*:policy/a-boundary', 'arn:aws:iam::1:policy/a-boundary')).toBe(true)
    expect(wildcardMatches('arn:*:iam::*:policy/a-boundary', 'arn:aws:iam::1:policy/a-boundary-x')).toBe(false)
    expect(wildcardMatches('a.b', 'axb')).toBe(false)
  })

  it('scopes the other role actions to the path, without the condition', () => {
    const plain = iamStatements().filter((s) => !s.Condition && !s.Action.includes('iam:PassRole'))
    expect(actionsOf(plain)).toEqual(expect.arrayContaining(['iam:DeleteRole', 'iam:DetachRolePolicy', 'iam:GetRole', 'iam:TagRole']))
    for (const s of plain) expect(s.Resource).toEqual([ROLES])
  })

  it('limits PassRole to roles under the path', () => {
    const pass = iamStatements().filter((s) => s.Action.includes('iam:PassRole'))
    expect(pass).toEqual([
      { Effect: 'Allow', Action: ['iam:PassRole'], Resource: [ROLES], Condition: { StringEquals: { 'iam:PassedToService': 'lambda.amazonaws.com' } } },
    ])
  })

  it('grants nothing beyond the path and adds no unscoped reads or runtime statements', () => {
    for (const s of iamStatements()) expect(s.Resource).toEqual([ROLES])
    expect(PREVIEW_CATALOG['AWS::IAM::Role']!.readOnlyActions).toEqual([])
    expect(boundaryStatements({ profile: previewProfile('hikers', 'dev'), env: 'dev', partition: 'aws', account: '1', resourceTypes: types }).filter((s) => s.Effect === 'Allow')).toEqual([])
  })
})

const stackId = (name: string) => `arn:aws:cloudformation:ca-central-1:111111111111:stack/${name}/6a2f1c1e-0000-4000-8000-000000000000`
const roleInput = (stack: string, props: Record<string, unknown> | undefined, point = 'CREATE_PRE_PROVISION') => ({
  ...(props ? { Resources: { Role: { Type: 'AWS::IAM::Role', Properties: props } } } : {}),
  HookContext: { StackId: stackId(stack), InvocationPoint: point, TargetName: 'AWS::IAM::Role', TargetType: 'AWS::IAM::Role', TargetLogicalId: 'Role' },
})
const boundary = (repo: string, account = '111111111111') => `arn:aws:iam::${account}:policy/preview-${repo}-boundary`

const cases = [
  { name: 'boundary of the repo', input: roleInput('pr-12-hikers', { PermissionsBoundary: boundary('hikers') }), expect: { iam_role_boundary: 'PASS' } },
  { name: 'dashed repo', input: roleInput('pr-4-my-app', { PermissionsBoundary: boundary('my-app') }), expect: { iam_role_boundary: 'PASS' } },
  { name: 'no boundary', input: roleInput('pr-12-hikers', {}), expect: { iam_role_boundary: 'FAIL' } },
  { name: 'boundary of another repo', input: roleInput('pr-12-hikers', { PermissionsBoundary: boundary('my-app') }), expect: { iam_role_boundary: 'FAIL' } },
  { name: 'another policy', input: roleInput('pr-12-hikers', { PermissionsBoundary: 'arn:aws:iam::aws:policy/AdministratorAccess' }), expect: { iam_role_boundary: 'FAIL' } },
  { name: 'boundary name with a suffix', input: roleInput('pr-12-hikers', { PermissionsBoundary: boundary('hikers') + '-x' }), expect: { iam_role_boundary: 'FAIL' } },
  { name: 'delete of a role', input: roleInput('pr-12-hikers', undefined, 'DELETE_PRE_PROVISION'), expect: { iam_role_boundary: 'SKIP' } },
  { name: 'delete with the role still present', input: roleInput('pr-12-hikers', {}, 'DELETE_PRE_PROVISION'), expect: { iam_role_boundary: 'SKIP' } },
  {
    name: 'other types are not checked',
    input: { ...roleInput('pr-12-hikers', {}), HookContext: { ...roleInput('pr-12-hikers', {}).HookContext, TargetType: 'AWS::Lambda::Function' } },
    expect: { iam_role_boundary: 'SKIP' },
  },
]

describe.skipIf(!hasGuard)('IAM role Guard rule under cfn-guard test', () => {
  it('passes and fails the right templates, delete included', () => {
    const dir = mkdtempSync(join(tmpdir(), 'guard-iam-'))
    writeFileSync(join(dir, 'p.guard'), generatePreviewRules([{ repo: 'hikers', resourceTypes: types }]))
    writeFileSync(join(dir, 't.json'), JSON.stringify(cases.map((c) => ({ name: c.name, input: c.input, expectations: { rules: c.expect } }))))
    const r = spawnSync(GUARD, ['test', '-r', join(dir, 'p.guard'), '-t', join(dir, 't.json')], { encoding: 'utf8' })
    expect(r.status, r.stdout + r.stderr).toBe(0)
  })
})
