import { describe, expect, it } from 'vitest'
import { createPreviewConfigSchema } from './config.ts'

const schema = createPreviewConfigSchema(['AWS::Lambda::Function', 'AWS::DynamoDB::Table'])

const repo = {
  owner: 'RonanPresle',
  ownerId: '4003829',
  repo: 'hikers',
  repoId: '1418184511',
  preview: { resourceTypes: ['AWS::Lambda::Function'] },
}

function parse(repos: unknown[]) {
  return schema.safeParse({ account: '111111111111', region: 'ca-central-1', repos })
}

function messages(repos: unknown[]) {
  const result = parse(repos)
  return result.success ? [] : result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`)
}

describe('preview config', () => {
  it('accepts an empty repo list', () => {
    expect(parse([]).success).toBe(true)
  })

  it('accepts a repo with catalog resource types', () => {
    expect(parse([repo]).success).toBe(true)
  })

  it('rejects resource types missing from the catalog', () => {
    const msgs = messages([{ ...repo, preview: { resourceTypes: ['AWS::S3::Bucket'] } }])
    expect(msgs).toEqual([expect.stringContaining('repos.0.preview.resourceTypes.0')])
  })

  it('rejects tiers other than preview', () => {
    expect(parse([{ ...repo, cd: [{ environment: 'dev', ref: 'refs/heads/main' }] }]).success).toBe(false)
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

describe('preview config files', () => {
  it('loads the dev config', async () => {
    const { loadConfig } = await import('../config.ts')
    const { previewConfigSchema } = await import('./config.ts')
    const dir = new URL('../../config/preview', import.meta.url).pathname
    const repos = loadConfig('dev', dir, previewConfigSchema).repos
    expect(repos.map((r) => r.repo)).toEqual(['hikers'])
    expect(repos[0]?.preview.resourceTypes).toHaveLength(13)
  })
})
