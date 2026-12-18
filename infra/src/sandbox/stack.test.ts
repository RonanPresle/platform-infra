import { App } from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadSandboxConfig, type SandboxConfig } from './config.ts'
import { SandboxStack } from './stack.ts'

const account = '111111111111'
const hikers = { owner: 'Owner', ownerId: '1', repo: 'hikers', repoId: '2', resourceTypes: ['AWS::Lambda::Function', 'AWS::IAM::Role', 'AWS::Cognito::UserPoolClient'] }
const make = (sandboxUsers: string[]) => {
  const config: SandboxConfig = { env: 'dev', account, region: 'ca-central-1', sandboxUsers, repos: [hikers] }
  return Template.fromStack(new SandboxStack(new App(), 'test', { config }))
}
const template = make(['rpe', 'bob'])
const role = (t: Template, name: string): any => Object.values(t.findResources('AWS::IAM::Role')).find((r: any) => r.Properties.RoleName === name)
const inline = (t: Template, name: string): any[] => role(t, name).Properties.Policies[0].PolicyDocument.Statement
const p = 'sandbox-hikers'

describe('sandbox chain', () => {
  it('has no github role and sits at path /', () => {
    expect(role(template, `${p}-github`)).toBeUndefined()
    for (const r of ['cdk-deploy', 'file-publish', 'cfn-exec']) {
      expect(role(template, `${p}-${r}`), r).toBeDefined()
      expect(role(template, `${p}-${r}`).Properties.Path).toBeUndefined()
    }
    template.hasResourceProperties('AWS::IAM::ManagedPolicy', { ManagedPolicyName: `${p}-boundary` })
  })

  it.each(['cdk-deploy', 'file-publish'])('trusts the account only through the admin SSO PrincipalArn in %s', (r) => {
    const [stmt] = role(template, `${p}-${r}`).Properties.AssumeRolePolicyDocument.Statement
    expect(JSON.stringify(stmt.Principal)).toContain(`${account}:root`)
    expect(stmt.Condition).toEqual({
      ArnLike: {
        'aws:PrincipalArn': {
          'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:iam::${account}:role/aws-reserved/sso.amazonaws.com/*/AWSReservedSSO_AdministratorAccess_*`]],
        },
      },
    })
  })

  it('lists each user stack by exact name and never sb-*', () => {
    const [allow] = inline(template, `${p}-cdk-deploy`)
    const stacks = allow.Resource.map((r: any) => JSON.stringify(r).match(/stack\/([^"]*)"/)![1])
    expect(stacks).toEqual(['sb-rpe-hikers/*', 'sb-rpe-hikers-*/*', 'sb-bob-hikers/*', 'sb-bob-hikers-*/*'])
    expect(JSON.stringify(inline(template, `${p}-cdk-deploy`))).not.toContain('stack/sb-*')
  })

  it('adding a user adds exactly that user\'s two patterns', () => {
    const resources = (t: Template) => inline(t, `${p}-cdk-deploy`)[0].Resource.map((r: any) => JSON.stringify(r))
    const before = resources(make(['rpe']))
    const after = resources(make(['rpe', 'bob']))
    expect(after.filter((r: string) => !before.includes(r))).toEqual([expect.stringContaining('stack/sb-bob-hikers/*'), expect.stringContaining('stack/sb-bob-hikers-*/*')])
    expect(before.every((r: string) => after.includes(r))).toBe(true)
    const strip = (t: Template) => JSON.stringify(inline(t, `${p}-cdk-deploy`).slice(1))
    expect(strip(make(['rpe']))).toBe(strip(make(['rpe', 'bob'])))
    expect(JSON.stringify(inline(make(['rpe']), `${p}-cfn-exec`))).toBe(JSON.stringify(inline(make(['rpe', 'bob']), `${p}-cfn-exec`)))
  })

  it('keeps the tier 1a guards', () => {
    const stmts = inline(template, `${p}-cdk-deploy`)
    const denies = stmts.filter((s) => s.Effect === 'Deny')
    const roleActions = ['cloudformation:CreateChangeSet', 'cloudformation:CreateStack', 'cloudformation:UpdateStack', 'cloudformation:DeleteStack']
    expect(denies.find((s) => s.Condition?.Null?.['cloudformation:RoleArn'] === 'true').Action).toEqual(roleActions)
    const notEquals = denies.find((s) => s.Condition?.StringNotEquals?.['cloudformation:RoleArn'])
    expect(notEquals.Action).toEqual(roleActions)
    expect(JSON.stringify(notEquals.Condition)).toContain(`${p}-cfn-exec`)
    expect(denies.some((s) => s.Condition?.Null?.['cloudformation:ImportResourceTypes'] === 'false')).toBe(true)
    const pass = stmts.find((s) => s.Action === 'iam:PassRole')
    expect(pass.Condition).toEqual({ StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' } })
    expect(JSON.stringify(pass.Resource)).toContain(`${p}-cfn-exec`)
    expect(JSON.stringify(stmts)).not.toContain('sts:AssumeRole')
  })

  it('puts created roles under /sandbox/<repo>/ with the boundary', () => {
    const exec = inline(template, `${p}-cfn-exec`)
    const text = JSON.stringify(exec)
    expect(text).not.toMatch(/iam::\*:role\/\*"/)
    for (const s of exec) {
      const iam = [s.Action].flat().some((a: string) => a.startsWith('iam:') && !a.startsWith('iam:*'))
      if (iam) for (const r of [s.Resource].flat()) expect(r).toBe('arn:*:iam::*:role/sandbox/hikers/*')
    }
    expect(text).toContain(`policy/${p}-boundary`)
  })

  it('scopes Cognito client actions to the sandbox pool', () => {
    const text = JSON.stringify(inline(template, `${p}-cfn-exec`))
    expect(text).toContain('cognito-idp:CreateUserPoolClient')
    expect(text).toContain('{{resolve:ssm:/dev/platform-infra/sandbox-auth/user-pool-id}}')
    expect(text).not.toContain('/auth/user-pool-id')
  })
})

describe('sandbox asset bucket', () => {
  it('is named per the asset bucket doc, expires after 30 days and is kept on delete', () => {
    template.hasResource('AWS::S3::Bucket', {
      DeletionPolicy: 'Retain',
      Properties: {
        BucketName: `dev-platform-infra-sandbox-assets-${account}-cac1`,
        LifecycleConfiguration: { Rules: [Match.objectLike({ ExpirationInDays: 30 })] },
      },
    })
  })

  it('has a per-repo prefix policy', () => {
    const [policy] = Object.values(template.findResources('AWS::S3::BucketPolicy')) as any[]
    const sids = policy.Properties.PolicyDocument.Statement.map((s: any) => s.Sid).filter(Boolean)
    expect(sids).toEqual(expect.arrayContaining(['DenyWriteHikers', 'DenyReadHikers', 'DenyWriteOutsidePrefixes']))
  })
})

describe('dev config and admin app', () => {
  it('loads the sandbox users and no repo yet', () => {
    const real = loadSandboxConfig('dev')
    expect(real.sandboxUsers).toEqual(['rpe'])
    expect(real.repos).toEqual([])
  })

  it('is wired in the admin app only', async () => {
    const { readFileSync } = await import('node:fs')
    const bin = (n: string) => readFileSync(new URL(`../../bin/${n}`, import.meta.url), 'utf8')
    expect(bin('admin.ts')).toMatch(/new SandboxStack/)
    expect(bin('platform.ts')).not.toMatch(/SandboxStack/)
  })
})
