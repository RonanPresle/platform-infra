import { describe, expect, it } from 'vitest'
import { PREVIEW_HOOK_STACK_FILTER } from './preview/naming.ts'
import { tierProfile } from './tier-profile.ts'

const globToRegex = (glob: string) => new RegExp(`^${glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*')}$`)

describe('tier profiles', () => {
  it('pins the Guard Hook flag of every tier', () => {
    expect(tierProfile('preview', 'hikers', 'dev').guardHook).toBe(true)
    expect(tierProfile('cd', 'hikers', 'dev').guardHook).toBe(false)
    expect(tierProfile('sandbox', 'hikers', 'dev').guardHook).toBe(false)
  })

  it('keeps the preview patterns', () => {
    expect(tierProfile('preview', 'hikers', 'dev')).toMatchObject({
      stack: 'pr-*-hikers',
      resource: 'pr-*-hikers-*',
      rolePath: 'role/preview/hikers/*',
      rolePathPrefix: '/preview/hikers/',
      boundaryName: 'preview-hikers-boundary',
      userPoolId: '{{resolve:ssm:/dev/platform-infra/preview-auth/user-pool-id}}',
    })
  })

  it('derives cd and sandbox patterns from the tier, repo and environment', () => {
    expect(tierProfile('cd', 'hikers', 'dev')).toMatchObject({
      stack: 'dev-hikers',
      resource: 'dev-hikers-*',
      rolePath: 'role/cd/hikers/dev/*',
      rolePathPrefix: '/cd/hikers/dev/',
      boundaryName: 'dev-hikers-boundary',
    })
    expect(tierProfile('sandbox', 'hikers', 'dev')).toMatchObject({ boundaryName: 'sandbox-hikers-boundary', chain: 'sandbox-hikers' })
    expect(tierProfile('sandbox', 'hikers', 'dev', 'rpe')).toMatchObject({
      stack: 'sb-rpe-hikers',
      resource: 'sb-rpe-hikers-*',
      rolePath: 'role/sandbox/hikers/sb-rpe/*',
      rolePathPrefix: '/sandbox/hikers/sb-rpe/',
      parameter: '/sandbox/hikers/sb-rpe/*',
      boundaryName: 'sandbox-hikers-boundary',
    })
  })

  it('reads the CD pool from the platform-infra auth parameter', () => {
    expect(tierProfile('cd', 'hikers', 'dev').userPoolId).toBe('{{resolve:ssm:/dev/platform-infra/auth/user-pool-id}}')
    expect(tierProfile('cd', 'platform-infra', 'dev').parameter).toBe('/dev/platform-infra/*')
  })

  it('never lets the Guard Hook stack filter match a CD or sandbox stack', () => {
    const filter = globToRegex(PREVIEW_HOOK_STACK_FILTER)
    expect(filter.test('pr-12-hikers')).toBe(true)
    for (const repo of ['hikers', 'platform-infra', 'pr-api']) {
      expect(filter.test(`dev-${repo}`)).toBe(false)
      expect(filter.test(`dev-${repo}-auth`)).toBe(false)
      expect(filter.test(`sb-rpe-${repo}`)).toBe(false)
    }
  })
})
