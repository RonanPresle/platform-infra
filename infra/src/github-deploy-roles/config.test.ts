import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

const diffRole = {
  trust: 'diff',
  owner: 'RonanPresle',
  ownerId: '4003829',
  repo: 'platform-infra',
  repoId: '1448450411',
  roleName: 'dev-platform-infra-github-diff',
}

const hikersDiffRole = {
  ...diffRole,
  repo: 'hikers',
  repoId: '1418184511',
  roleName: 'dev-hikers-github-diff',
}

const platformInfraDeployRole = {
  ...diffRole, trust: 'deploy', scope: 'platform-infra',
  environment: 'dev', ref: 'refs/heads/main', roleName: 'dev-platform-infra-github-deploy',
}

function parseRole(candidate: Record<string, string>) {
  return githubDeployRolesConfigSchema.safeParse({
    account: '111111111111',
    region: 'ca-central-1',
    roles: [candidate],
  })
}

describe('githubDeployRolesConfigSchema', () => {
  it('accepts a diff role', () => {
    expect(parseRole(diffRole).success).toBe(true)
  })

  it('rejects a diff role with an environment', () => {
    expect(parseRole({ ...diffRole, environment: 'dev' }).success).toBe(false)
  })

  it('rejects a diff role with a ref', () => {
    expect(parseRole({ ...diffRole, ref: 'refs/heads/main' }).success).toBe(false)
  })

  it('rejects the former pull-request trust', () => {
    expect(parseRole({ ...diffRole, trust: 'pull-request' }).success).toBe(false)
  })

  it('rejects a role without trust', () => {
    const { trust: _trust, ...withoutTrust } = role
    expect(parseRole(withoutTrust).success).toBe(false)
  })

  it('rejects an unknown trust', () => {
    expect(parseRole({ ...role, trust: 'push' }).success).toBe(false)
  })

  it('accepts a deploy role with platform-infra scope', () => {
    expect(parseRole({ ...role, scope: 'platform-infra' }).success).toBe(true)
  })

  it('rejects an unknown scope on a deploy role', () => {
    expect(parseRole({ ...role, scope: 'other' }).success).toBe(false)
  })

  it('rejects a deploy role without ref', () => {
    const { ref: _ref, ...withoutRef } = role
    expect(parseRole(withoutRef).success).toBe(false)
  })

  it('rejects an owner id that is not digits', () => {
    expect(parse({ ownerId: 'RonanPresle' }).success).toBe(false)
  })

  it('rejects a repo id that is not digits', () => {
    expect(parse({ repoId: 'hikers' }).success).toBe(false)
  })

  it('rejects a region that is not an AWS region code', () => {
    const result = githubDeployRolesConfigSchema.safeParse({
      account: '111111111111',
      region: 'Canada',
      roles: [role],
    })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe('must be an AWS region code, e.g. ca-central-1')
  })

  it('rejects duplicate roleName entries of the same trust', () => {
    const result = githubDeployRolesConfigSchema.safeParse({
      account: '111111111111',
      region: 'ca-central-1',
      roles: [role, { ...role, repo: 'other', repoId: '9999999' }],
    })
    expect(result.success).toBe(false)
  })

  it('rejects duplicate roleName across deploy and diff with the duplicate name', () => {
    const result = githubDeployRolesConfigSchema.safeParse({
      account: '111111111111',
      region: 'ca-central-1',
      roles: [role, { ...diffRole, roleName: role.roleName }],
    })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe('duplicate roleName "dev-hikers-github-deploy"')
  })
})

describe('github deploy roles config files', () => {
  it('loads the real dev config', () => {
    const dir = fileURLToPath(new URL('../../config/github-deploy-roles', import.meta.url))
    const config = loadConfig('dev', dir, githubDeployRolesConfigSchema)
    expect(config).toEqual({ account: '288497659558', region: 'ca-central-1', roles: [role, platformInfraDeployRole, diffRole, hikersDiffRole], env: 'dev' })
  })

  it('fails config loading with the duplicate roleName error message', () => {
    const dir = mkdtempSync(join(tmpdir(), 'platform-deploy-roles-config-'))
    try {
      const config = {
        account: '111111111111',
        region: 'ca-central-1',
        roles: [role, { ...diffRole, roleName: role.roleName }],
      }
      writeFileSync(join(dir, 'config.json5'), JSON.stringify(config))
      writeFileSync(join(dir, 'config.dev.json5'), '{}')
      expect(() => loadConfig('dev', dir, githubDeployRolesConfigSchema)).toThrow(
        'Invalid config field "roles.1.roleName": duplicate roleName "dev-hikers-github-deploy"',
      )
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
