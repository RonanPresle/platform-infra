import { describe, expect, it } from 'vitest'
import { githubDeployRolesConfigSchema } from './config.ts'

const role = {
  owner: 'RonanPresle',
  ownerId: '4003829',
  repo: 'hikers',
  repoId: '1418184511',
  environment: 'dev',
  ref: 'refs/heads/main',
  roleName: 'dev-hikers-github-deploy',
}

function parse(override: Record<string, string>) {
  return githubDeployRolesConfigSchema.safeParse({
    account: '111111111111',
    region: 'ca-central-1',
    roles: [{ ...role, ...override }],
  })
}

describe('githubDeployRolesConfigSchema', () => {
  it('rejects an owner id that is not digits', () => {
    expect(parse({ ownerId: 'RonanPresle' }).success).toBe(false)
  })

  it('rejects a repo id that is not digits', () => {
    expect(parse({ repoId: 'hikers' }).success).toBe(false)
  })
})
