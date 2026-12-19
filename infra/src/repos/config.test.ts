import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.ts'
import { loadPreviewConfig } from '../preview/config.ts'
import { createReposConfigSchema, createRealReposConfigSchema, platformConfigSchema } from './config.ts'

const schema = createReposConfigSchema(['AWS::Lambda::Function', 'AWS::DynamoDB::Table'], 'dev')

const repo = {
  owner: 'RonanPresle',
  ownerId: '4003829',
  repo: 'hikers',
  repoId: '1418184511',
  resourceTypes: ['AWS::Lambda::Function'],
  preview: {},
}

const parse = (repos: unknown[]) => schema.safeParse({ repos })

function messages(repos: unknown[]) {
  const result = parse(repos)
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
}

describe('repos config', () => {
  it('accepts an empty repo list', () => {
    expect(parse([]).success).toBe(true)
  })

  it('accepts a repo with every tier block', () => {
    expect(parse([{ ...repo, cd: [{ environment: 'dev' }], diff: [{ environment: 'dev' }], sandbox: {}, preview: {} }]).success).toBe(true)
  })

  it('accepts a repo with no tier block', () => {
    const { preview: _preview, ...bare } = repo
    expect(parse([bare]).success).toBe(true)
  })

  it('rejects resource types missing from the catalog', () => {
    const msgs = messages([{ ...repo, resourceTypes: ['AWS::S3::Bucket'] }])
    expect(msgs).toEqual([expect.stringContaining('repos.0.resourceTypes.0')])
  })

  it('rejects resource types under a tier block', () => {
    expect(parse([{ ...repo, preview: { resourceTypes: [] } }]).success).toBe(false)
  })

  it('rejects settings a tier block does not know', () => {
    expect(parse([{ ...repo, cd: [{ environment: 'dev', ref: 'refs/heads/main' }] }]).success).toBe(false)
    expect(parse([{ ...repo, sandbox: { users: ['rpe'] } }]).success).toBe(false)
  })

  it.each(['cd', 'diff'] as const)('rejects a %s block naming another environment', (tier) => {
    const msgs = messages([{ ...repo, [tier]: [{ environment: 'prod' }] }])
    expect(msgs.join()).toContain('not the platform environment "dev"')
  })

  it('rejects an environment that is not a CD name', () => {
    expect(messages([{ ...repo, cd: [{ environment: 'sb-rpe' }] }]).join()).toContain('not the platform environment')
    const other = createReposConfigSchema([], 'sb-rpe').safeParse({ repos: [{ ...repo, resourceTypes: [], cd: [{ environment: 'sb-rpe' }] }] })
    expect(other.success).toBe(false)
  })

  it('rejects non-numeric GitHub ids', () => {
    expect(parse([{ ...repo, repoId: 'abc' }]).success).toBe(false)
  })

  it('rejects duplicate repos', () => {
    expect(messages([repo, repo])).toEqual([expect.stringContaining('duplicate repo "hikers"')])
  })

  it('rejects a repo name that is another one plus a dash suffix', () => {
    const msgs = messages([repo, { ...repo, repo: 'hikers-admin', repoId: '2' }])
    expect(msgs.join()).toContain('"hikers-admin" collides with "hikers"')
  })

  it('rejects a repo name that is another one plus a dash prefix', () => {
    const msgs = messages([repo, { ...repo, repo: 'foo-hikers', repoId: '2' }])
    expect(msgs.join()).toContain('"foo-hikers" collides with "hikers"')
  })

  it('rejects an infix collision', () => {
    const msgs = messages([{ ...repo, repo: 'a' }, { ...repo, repo: 'b-a-c', repoId: '2' }])
    expect(msgs.join()).toContain('"b-a-c" collides with "a"')
  })

  it.each(['*', 'a.b', 'A', 'a_b', '-a', 'a-', 'a--b', ''])('rejects repo name %j', (name) => {
    expect(parse([{ ...repo, repo: name }]).success).toBe(false)
  })

  it.each(['*', 'a.b', 'a b', '-a', 'a--b'])('rejects owner name %j', (name) => {
    expect(parse([{ ...repo, owner: name }]).success).toBe(false)
  })

  it('accepts repo names that merely share letters', () => {
    expect(parse([repo, { ...repo, repo: 'hikersx', repoId: '2' }]).success).toBe(true)
  })

  it.each(['preview', 'sandbox', 'pr-1', 'sb-rpe', 'pr-', 'sb-'])('rejects reserved repo name %s', (name) => {
    expect(messages([{ ...repo, repo: name }]).join()).toContain('reserved')
  })

  it('rejects owner names using reserved prefixes', () => {
    expect(parse([{ ...repo, owner: 'pr-x' }]).success).toBe(false)
  })
})

describe('platform config', () => {
  const base = { account: '111111111111', region: 'ca-central-1' }

  it('accepts sandbox users of 1 to 8 lowercase letters or digits', () => {
    expect(platformConfigSchema.safeParse({ ...base, sandboxUsers: ['rpe', 'a', 'abcd1234'] }).success).toBe(true)
  })

  it.each(['', 'abcdefghi', 'RPE', 'a-b', 'a_b', 'a.b', '*', 'sb-rpe'])('rejects sandbox user %j', (user) => {
    expect(platformConfigSchema.safeParse({ ...base, sandboxUsers: [user] }).success).toBe(false)
  })

  it('requires sandboxUsers', () => {
    expect(platformConfigSchema.safeParse(base).success).toBe(false)
  })
})

describe('config files', () => {
  const root = new URL('../../config', import.meta.url).pathname

  it('loads the dev platform and repos config', () => {
    const platform = loadConfig('dev', `${root}/platform`, platformConfigSchema)
    expect(platform.sandboxUsers).toEqual(['rpe'])
    const { repos } = loadConfig('dev', `${root}/repos`, createRealReposConfigSchema(platform.env))
    expect(repos.map((r) => r.repo)).toEqual(['hikers', 'platform-infra'])
    expect(repos[0]?.resourceTypes).toHaveLength(13)
  })

  it('hands the preview repos to the admin stack', () => {
    const config = loadPreviewConfig('dev')
    expect(config.repos.map((r) => r.repo)).toEqual(['hikers'])
    expect(config.repos[0]?.resourceTypes).toHaveLength(13)
    expect(config.account).toBe('288497659558')
  })
})
