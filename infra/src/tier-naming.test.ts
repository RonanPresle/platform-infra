import { describe, expect, it } from 'vitest'
import {
  CHAIN_ROLES,
  chainName,
  chainRoleName,
  repoParameterName,
  repoResourceName,
  repoStackName,
  stackRolePath,
  stackRoleResourcePattern,
  tierAssetBucketName,
} from './tier-naming.ts'

describe('tier naming', () => {
  it('names stacks and resources', () => {
    expect(repoStackName('dev', 'hikers')).toBe('dev-hikers')
    expect(repoStackName('sb-rpe', 'hikers', 'api')).toBe('sb-rpe-hikers-api')
    expect(repoStackName('pr-12', 'hikers')).toBe('pr-12-hikers')
    expect(repoStackName('dev', 'platform-infra', 'auth')).toBe('dev-platform-infra-auth')
    expect(repoResourceName('dev', 'hikers', 'table')).toBe('dev-hikers-table')
  })

  it('names published parameters', () => {
    expect(repoParameterName('dev', 'platform-infra', 'auth', 'user-pool-id')).toBe('/dev/platform-infra/auth/user-pool-id')
  })

  it('keys CD and diff chains by environment and the others by tier', () => {
    expect(chainName('cd', 'hikers', 'dev')).toBe('dev-hikers')
    expect(chainName('diff', 'hikers', 'dev')).toBe('dev-hikers')
    expect(chainName('sandbox', 'hikers')).toBe('sandbox-hikers')
    expect(chainName('preview', 'hikers')).toBe('preview-hikers')
    expect(() => chainName('cd', 'hikers')).toThrow('needs an environment')
    expect(() => chainName('diff', 'hikers')).toThrow('needs an environment')
  })

  it.each([
    ['github', 'dev-hikers-github'],
    ['github-diff', 'dev-hikers-github-diff'],
    ['github-teardown', 'dev-hikers-github-teardown'],
    ['cdk-deploy', 'dev-hikers-cdk-deploy'],
    ['cfn-exec', 'dev-hikers-cfn-exec'],
    ['file-publish', 'dev-hikers-file-publish'],
    ['boundary', 'dev-hikers-boundary'],
  ] as const)('names the %s chain role', (role, expected) => {
    expect(chainRoleName('dev-hikers', role)).toBe(expected)
  })

  it('lists every chain role', () => {
    expect(CHAIN_ROLES).toHaveLength(7)
  })

  it('matches the preview role names', () => {
    expect(chainRoleName(chainName('preview', 'hikers'), 'github-teardown')).toBe('preview-hikers-github-teardown')
  })

  it('derives role paths and patterns', () => {
    expect(stackRolePath('cd', 'hikers', 'dev')).toBe('/cd/hikers/dev/')
    expect(stackRolePath('sandbox', 'hikers', 'sb-rpe')).toBe('/sandbox/hikers/sb-rpe/')
    expect(stackRolePath('preview', 'hikers', 'pr-123')).toBe('/preview/hikers/pr-123/')
    expect(stackRoleResourcePattern('preview', 'hikers')).toBe('role/preview/hikers/*')
  })

  it('names the per-tier asset buckets', () => {
    expect(tierAssetBucketName('dev', 'cd', '288497659558', 'ca-central-1')).toBe('dev-platform-infra-cd-assets-288497659558-cac1')
    expect(tierAssetBucketName('dev', 'sandbox', '288497659558', 'ca-central-1')).toBe('dev-platform-infra-sandbox-assets-288497659558-cac1')
    expect(tierAssetBucketName('dev', 'preview', '288497659558', 'ca-central-1')).toBe('dev-platform-infra-preview-assets-288497659558-cac1')
    expect(() => tierAssetBucketName('dev', 'cd', '1', undefined)).toThrow()
  })
})
