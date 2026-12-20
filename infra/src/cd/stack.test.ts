import { App } from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { expectBoundaryArnLike } from '../boundary-condition.test-support.ts'
import { loadCdConfig, type CdConfig } from './config.ts'
import { CdStack } from './stack.ts'

const account = '111111111111'
const hikers = { owner: 'Owner', ownerId: '1', repo: 'hikers', repoId: '2', resourceTypes: ['AWS::Lambda::Function', 'AWS::IAM::Role'] }
const platform = { owner: 'Owner', ownerId: '1', repo: 'platform-infra', repoId: '3', resourceTypes: ['AWS::SSM::Parameter', 'AWS::Cognito::UserPool'] }
const config: CdConfig = { env: 'dev', account, region: 'ca-central-1', repos: [hikers, platform], diffRepos: [hikers, platform] }

const template = Template.fromStack(new CdStack(new App(), 'test', { config }))
const role = (name: string): any => Object.values(template.findResources('AWS::IAM::Role')).find((r: any) => r.Properties.RoleName === name)
const inline = (name: string): any[] => role(name).Properties.Policies[0].PolicyDocument.Statement
const arn = (name: string) => ({ 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, `:iam::${account}:role/${name}`]] })

describe.each(['hikers', 'platform-infra'])('CD chain of %s', (repo) => {
  const p = `dev-${repo}`
  const sub = `repo:Owner@1/${repo}@${repo === 'hikers' ? 2 : 3}:environment:dev:ref:refs/heads/main:job_workflow_ref:RonanPresle/rpsi-common/.github/workflows/cd.yml@refs/heads/main`

  it('sits at path / with the chain names', () => {
    for (const r of ['github', 'cdk-deploy', 'cfn-exec', 'file-publish']) {
      expect(role(`${p}-${r}`), r).toBeDefined()
      expect(role(`${p}-${r}`).Properties.Path).toBeUndefined()
    }
    template.hasResourceProperties('AWS::IAM::ManagedPolicy', { ManagedPolicyName: `${p}-boundary` })
  })

  it('trusts GitHub OIDC for the dev environment, main and cd.yml only', () => {
    const [stmt] = role(`${p}-github`).Properties.AssumeRolePolicyDocument.Statement
    expect(stmt.Condition).toEqual({
      StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com', 'token.actions.githubusercontent.com:sub': sub },
    })
    expect(stmt.Action).toBe('sts:AssumeRoleWithWebIdentity')
  })

  it('lets github assume only cdk-deploy and file-publish', () => {
    const [stmt, ...rest] = inline(`${p}-github`)
    expect(rest).toEqual([])
    expect(stmt).toEqual({ Effect: 'Allow', Action: 'sts:AssumeRole', Resource: [arn(`${p}-cdk-deploy`), arn(`${p}-file-publish`)] })
  })

  it.each(['cdk-deploy', 'file-publish'])('trusts only the github role in %s, never the account', (r) => {
    const [stmt] = role(`${p}-${r}`).Properties.AssumeRolePolicyDocument.Statement
    const text = JSON.stringify(stmt)
    expect(stmt.Principal.AWS).toEqual({ 'Fn::GetAtt': [expect.stringContaining('GithubRole'), 'Arn'] })
    expect(text).not.toContain(':root')
    expect(stmt.Condition).toBeUndefined()
  })

  it('scopes cdk-deploy to its stacks and requires the exec role', () => {
    const stmts = inline(`${p}-cdk-deploy`)
    const execArn = `arn:\${AWS::Partition}:iam::${account}:role/${p}-cfn-exec`
    const allow = stmts[0]
    expect(allow.Resource.map((r: any) => (typeof r === 'string' ? r : JSON.stringify(r)))).toEqual([
      expect.stringContaining(`stack/${p}/*`),
      expect.stringContaining(`stack/${p}-*/*`),
    ])
    const denies = stmts.filter((s) => s.Effect === 'Deny')
    const roleActions = ['cloudformation:CreateChangeSet', 'cloudformation:CreateStack', 'cloudformation:UpdateStack', 'cloudformation:DeleteStack']
    const nullGuard = denies.find((s) => s.Condition?.Null?.['cloudformation:RoleArn'] === 'true')
    const notEquals = denies.find((s) => s.Condition?.StringNotEquals?.['cloudformation:RoleArn'])
    expect(nullGuard.Action).toEqual(roleActions)
    expect(notEquals.Action).toEqual(roleActions)
    expect(JSON.stringify(notEquals.Condition.StringNotEquals['cloudformation:RoleArn'])).toContain(`${p}-cfn-exec`)
    expect(execArn).toContain(p)
    expect(denies.some((s) => s.Condition?.Null?.['cloudformation:ImportResourceTypes'] === 'false')).toBe(true)
    const pass = stmts.find((s) => s.Action === 'iam:PassRole')
    expect(pass.Condition).toEqual({ StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' } })
    expect(JSON.stringify(pass.Resource)).toContain(`${p}-cfn-exec`)
  })

  it('reads only the CDK bootstrap version parameter', () => {
    const allow = inline(`${p}-cdk-deploy`).find((s) => s.Action === 'ssm:GetParameter')
    expect(allow.Effect).toBe('Allow')
    expect(JSON.stringify(allow.Resource)).toContain(':ssm:ca-central-1:111111111111:parameter/cdk-bootstrap/hnb659fds/version')
    expect([allow.Resource].flat()).toHaveLength(1)
  })

  it('denies the admin stacks', () => {
    const deny = inline(`${p}-cdk-deploy`).find((s) => s.Action === 'cloudformation:*')
    const text = JSON.stringify(deny.Resource)
    for (const stack of ['cd', 'preview', 'sandbox', 'github-oidc-provider']) expect(text).toContain(`stack/dev-platform-infra-${stack}/*`)
  })

  it('writes with file-publish only under its prefix', () => {
    const text = JSON.stringify(inline(`${p}-file-publish`))
    expect(text).toContain(`/${repo}/*`)
    expect(text).not.toContain('GetObject')
  })

  it('puts the roles the exec role creates under /cd/<repo>/dev/ with the boundary', () => {
    const text = JSON.stringify(inline(`${p}-cfn-exec`))
    expect(text).not.toContain('role/*')
    expect(text).not.toMatch(/iam::\*:role\/\*"/)
    for (const s of inline(`${p}-cfn-exec`)) {
      const iam = [s.Action].flat().some((a: string) => a.startsWith('iam:') && !a.startsWith('iam:*'))
      if (iam) for (const r of [s.Resource].flat()) expect(r).toBe(`arn:*:iam::*:role/cd/${repo}/dev/*`)
    }
    if (text.includes("iam:CreateRole")) expect(text).toContain(`policy/${p}-boundary`)
    expectBoundaryArnLike(inline(`${p}-cfn-exec`), `${p}-boundary`, undefined, false)
  })
})

describe('cfn-exec transition and unions', () => {
  it('reads SSM under both prefixes', () => {
    const ssm = inline('dev-hikers-cfn-exec').find((s) => s.Action === 'ssm:GetParameters')
    expect(JSON.stringify(ssm.Resource)).toContain('parameter/dev/platform-infra/*')
    expect(JSON.stringify(ssm.Resource)).toContain('parameter/dev/shared/*')
  })

  it('scopes the Hikers exec role to the dev pool published by dev-platform-infra-auth', () => {
    const withClient = { ...hikers, resourceTypes: [...hikers.resourceTypes, 'AWS::Cognito::UserPoolClient'] }
    const t = Template.fromStack(new CdStack(new App(), 'pool', { config: { ...config, repos: [withClient, platform] } }))
    const exec: any = Object.values(t.findResources('AWS::IAM::Role')).find((r: any) => r.Properties.RoleName === 'dev-hikers-cfn-exec')
    const text = JSON.stringify(exec.Properties.Policies[0].PolicyDocument.Statement)
    expect(text).toContain('{{resolve:ssm:/dev/platform-infra/auth/user-pool-id}}')
    expect(text).not.toContain('/dev/shared/auth')
  })

  it('gives platform-infra its own parameter and pool actions only', () => {
    const text = JSON.stringify(inline('dev-platform-infra-cfn-exec'))
    expect(text).toContain('cognito-idp:CreateUserPool')
    expect(text).toContain('parameter/dev/platform-infra/*')
    expect(JSON.stringify(inline('dev-hikers-cfn-exec'))).not.toContain('cognito-idp:CreateUserPool')
  })

  it('assumes nothing outside the chain', () => {
    for (const name of ['dev-hikers-cdk-deploy', 'dev-hikers-cfn-exec', 'dev-hikers-file-publish']) {
      expect(JSON.stringify(inline(name))).not.toContain('sts:AssumeRole"')
    }
  })
})

describe('CD asset bucket', () => {
  it('is named per the asset bucket doc and kept on delete', () => {
    template.hasResource('AWS::S3::Bucket', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
      Properties: {
        BucketName: `dev-platform-infra-cd-assets-${account}-cac1`,
        BucketEncryption: { ServerSideEncryptionConfiguration: [{ ServerSideEncryptionByDefault: { SSEAlgorithm: 'AES256' } }] },
        PublicAccessBlockConfiguration: { BlockPublicAcls: true, BlockPublicPolicy: true, IgnorePublicAcls: true, RestrictPublicBuckets: true },
        OwnershipControls: { Rules: [{ ObjectOwnership: 'BucketOwnerEnforced' }] },
      },
    })
  })

  it('has a per-repo prefix policy and TLS only', () => {
    const [policy] = Object.values(template.findResources('AWS::S3::BucketPolicy')) as any[]
    const sids = policy.Properties.PolicyDocument.Statement.map((s: any) => s.Sid).filter(Boolean)
    expect(sids).toEqual(expect.arrayContaining(['DenyWriteHikers', 'DenyReadHikers', 'DenyWritePlatformInfra', 'DenyReadPlatformInfra', 'DenyWriteOutsidePrefixes']))
    expect(JSON.stringify(policy)).toContain('aws:SecureTransport')
  })
})

describe('dev config', () => {
  it('lists hikers and platform-infra with cd blocks', () => {
    const real = loadCdConfig('dev')
    expect(real.repos.map((r) => r.repo)).toEqual(['hikers', 'platform-infra'])
    expect(real.repos[1]!.resourceTypes).toEqual(['AWS::Cognito::UserPool', 'AWS::Cognito::UserPoolDomain', 'AWS::Cognito::UserPoolGroup', 'AWS::SSM::Parameter'])
  })
})

describe('admin app wiring', () => {
  it('synthesizes the CD stack in the admin app only, without the lookup role', async () => {
    const { readFileSync } = await import('node:fs')
    const bin = (n: string) => readFileSync(new URL(`../../bin/${n}`, import.meta.url), 'utf8')
    expect(bin('admin.ts')).toMatch(/new CdStack/)
    expect(bin('platform.ts')).not.toMatch(/CdStack/)
    const { adminSynthesizer } = await import('../synthesizer.ts')
    expect((adminSynthesizer() as any).props.useLookupRoleForStackOperations).toBe(false)
  })
})

describe.each(['hikers', 'platform-infra'])('diff role of %s', (repo) => {
  const name = `dev-${repo}-github-diff`
  const claim = `repo:Owner@1/${repo}@${repo === 'hikers' ? 2 : 3}`
  const wf = 'job_workflow_ref:RonanPresle/rpsi-common/.github/workflows/cdk-diff.yml@refs/heads/main'

  it('trusts the PR merge ref and main of cdk-diff.yml only', () => {
    const [stmt] = role(name).Properties.AssumeRolePolicyDocument.Statement
    expect(stmt.Action).toBe('sts:AssumeRoleWithWebIdentity')
    expect(stmt.Condition).toEqual({
      StringEquals: { 'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com' },
      StringLike: {
        'token.actions.githubusercontent.com:sub': [`${claim}:pull_request:ref:refs/pull/*/merge:${wf}`, `${claim}:ref:refs/heads/main:ref:refs/heads/main:${wf}`],
      },
    })
  })

  it('may only describe stacks and read templates of its own stacks', () => {
    const stmts = inline(name)
    expect(stmts).toHaveLength(1)
    expect(stmts[0].Effect).toBe('Allow')
    expect(stmts[0].Action).toEqual(['cloudformation:DescribeStacks', 'cloudformation:GetTemplate'])
    expect(stmts[0].Resource.map((r: any) => JSON.stringify(r))).toEqual([
      expect.stringContaining(`stack/dev-${repo}/*`),
      expect.stringContaining(`stack/dev-${repo}-*/*`),
    ])
    expect(JSON.stringify(stmts)).not.toContain('aws:ResourceTag')
  })

  it('has no managed policy and no other inline policy', () => {
    expect(role(name).Properties.Policies).toHaveLength(1)
    expect(role(name).Properties.ManagedPolicyArns).toBeUndefined()
  })
})

it('creates no diff role for a repo without a diff block', () => {
  const t = Template.fromStack(new CdStack(new App(), 'nodiff', { config: { ...config, diffRepos: [] } }))
  const names = Object.values(t.findResources('AWS::IAM::Role')).map((r: any) => r.Properties.RoleName)
  expect(names.filter((n) => n.endsWith('-github-diff'))).toEqual([])
})
