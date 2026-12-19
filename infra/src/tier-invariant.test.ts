import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeAll, describe, expect, it } from 'vitest'

const infraDir = fileURLToPath(new URL('..', import.meta.url))

interface Statement {
  Effect: string
  Action?: string | string[]
  NotAction?: string | string[]
  Resource?: unknown
  NotResource?: unknown
}

const list = <T>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v])

/** Every identity policy statement (managed, inline on policies and on roles) of a template, with where it came from. */
function policies(template: any): { where: string; name?: string; managed: boolean; statements: Statement[] }[] {
  const found: { where: string; name?: string; managed: boolean; statements: Statement[] }[] = []
  for (const [id, r] of Object.entries<any>(template.Resources ?? {})) {
    const p = r.Properties ?? {}
    if (r.Type === 'AWS::IAM::ManagedPolicy') found.push({ where: id, name: p.ManagedPolicyName, managed: true, statements: list(p.PolicyDocument?.Statement) })
    if (r.Type === 'AWS::IAM::Policy') found.push({ where: id, managed: false, statements: list(p.PolicyDocument?.Statement) })
    if (r.Type === 'AWS::IAM::Role') {
      for (const inline of p.Policies ?? []) found.push({ where: `${id}/${inline.PolicyName}`, managed: false, statements: list(inline.PolicyDocument?.Statement) })
    }
  }
  return found
}

const resources = (s: Statement) => list(s.Resource as unknown).map((r) => JSON.stringify(r))

/** A Resource as a flat string: partition references become `aws`, other unresolved tokens `*` (the conservative reading). */
function render(r: unknown): string {
  if (typeof r === 'string') return r
  const o = r as Record<string, any>
  if (o?.Ref === 'AWS::Partition') return 'aws'
  if (o?.['Fn::Join']) return o['Fn::Join'][1].map(render).join(o['Fn::Join'][0])
  if (o?.['Fn::Sub']) return String(Array.isArray(o['Fn::Sub']) ? o['Fn::Sub'][0] : o['Fn::Sub']).replaceAll('${AWS::Partition}', 'aws')
  return '*'
}
const globToRegex = (glob: string) => new RegExp(`^${glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replaceAll('*', '.*').replaceAll('?', '.')}$`)
/** A real bootstrap role ARN: any Resource pattern matching it would let the statement reach tier 0. */
const HNB_ROLE_ARNS = ['deploy-role', 'cfn-exec-role', 'file-publishing-role', 'image-publishing-role', 'lookup-role'].map(
  (r) => `arn:aws:iam::123456789012:role/cdk-hnb659fds-${r}-123456789012-ca-central-1`,
)
const reachesHnb = (s: Statement) => list(s.Resource as unknown).some((r) => HNB_ROLE_ARNS.some((arn) => globToRegex(render(r)).test(arn)))

/** The chain boundaries both apps must synthesize: preview, CD (one per repo and env) and sandbox. */
const EXPECTED_BOUNDARIES = ['preview-hikers-boundary', 'dev-hikers-boundary', 'dev-platform-infra-boundary', 'sandbox-hikers-boundary']
const assumes = (s: Statement) => list(s.Action).some((a) => a === '*' || a === 'sts:*' || a === 'sts:AssumeRole' || a === 'sts:Assume*')

function synth(entry: string): any[] {
  const out = mkdtempSync(join(tmpdir(), `invariant-${entry}-`))
  try {
    execFileSync('pnpm', ['cdk', 'synth', '-q', '-a', `node bin/${entry}.ts`, '-c', 'env=dev', '--output', out], {
      cwd: infraDir,
      stdio: 'pipe',
      env: { ...process.env, CDK_DEFAULT_ACCOUNT: process.env.CDK_DEFAULT_ACCOUNT ?? '123456789012', CDK_DEFAULT_REGION: process.env.CDK_DEFAULT_REGION ?? 'ca-central-1' },
    })
    return readdirSync(out)
      .filter((f) => f.endsWith('.template.json'))
      .map((f) => JSON.parse(readFileSync(join(out, f), 'utf8')))
  } finally {
    rmSync(out, { recursive: true, force: true })
  }
}

// The hnb659fds roles are tier 0 (ADR 0001): no policy of either app may let a role assume them, directly or through `*`.
describe('hnb659fds invariant, both apps', () => {
  const templates: any[] = []
  beforeAll(() => {
    templates.push(...synth('admin'), ...synth('platform'))
  }, 300_000)

  it('synthesizes IAM policies to check', () => {
    expect(templates.length).toBeGreaterThan(0)
    expect(templates.flatMap(policies).length).toBeGreaterThan(0)
  })

  it('no policy allows sts:AssumeRole on a resource pattern that matches a hnb659fds role', () => {
    const offending = templates.flatMap(policies).flatMap((p) =>
      p.statements.filter((s) => s.Effect === 'Allow' && assumes(s) && s.NotResource === undefined && reachesHnb(s)).map(() => p.where),
    )
    expect(offending).toEqual([])
  })

  it('no policy allows sts:AssumeRole on cdk-hnb659fds-* or on *', () => {
    const offending = templates.flatMap(policies).flatMap((p) =>
      p.statements
        .filter((s) => s.Effect === 'Allow' && (assumes(s) || s.NotAction !== undefined))
        .filter((s) => s.NotResource !== undefined || resources(s).some((r) => r === '"*"' || r.includes('hnb659fds')))
        .map(() => p.where),
    )
    expect(offending).toEqual([])
  })

  it('every boundary denies sts:AssumeRole on cdk-hnb659fds-*', () => {
    const boundaries = templates.flatMap(policies).filter((p) => p.managed && p.name?.endsWith('-boundary'))
    expect(boundaries.map((b) => b.name).sort()).toEqual([...EXPECTED_BOUNDARIES].sort())
    for (const b of boundaries) {
      const deny = b.statements.some((s) => s.Effect === 'Deny' && list(s.Action).includes('sts:AssumeRole') && resources(s).some((r) => r.includes('role/cdk-hnb659fds-*')))
      expect(deny, `${b.name} lacks the hnb659fds Deny`).toBe(true)
    }
  })
})
