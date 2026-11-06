import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.ts'
import { githubDeployRolesConfigSchema } from './config.ts'

const role = {
  trust: 'deploy',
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

const pullRequestRole = {
  trust: 'pull-request',
  owner: 'RonanPresle',
  ownerId: '4003829',
  repo: 'platform-infra',
  repoId: '1448450411',
  roleName: 'dev-platform-infra-github-diff',
}

function parseRole(candidate: Record<string, string>) {
  return githubDeployRolesConfigSchema.safeParse({
    account: '111111111111',
    region: 'ca-central-1',
    roles: [candidate],
  })
}

describe('githubDeployRolesConfigSchema', () => {
  it('accepts a pull-request role', () => {
    expect(parseRole(pullRequestRole).success).toBe(true)
  })

  it('rejects an owner id that is not digits', () => {
    expect(parse({ ownerId: 'RonanPresle' }).success).toBe(false)
  })

  it('rejects a repo id that is not digits', () => {
    expect(parse({ repoId: 'hikers' }).success).toBe(false)
  })
})

describe('github deploy roles config files', () => {
  it('loads the real dev config', () => {
    const dir = fileURLToPath(new URL('../../config/github-deploy-roles', import.meta.url))
    const config = loadConfig('dev', dir, githubDeployRolesConfigSchema)
    expect(config).toEqual({ account: '288497659558', region: 'ca-central-1', roles: [role], env: 'dev' })
  })
})
