import { describe, expect, it } from 'vitest'
import { authPoolFor, userPoolIdParameterFor } from './pools.ts'
import { tierProfile } from '../tier-profile.ts'

describe('authPoolFor', () => {
  it('maps dev to the dev pool, sb-<user> to the sandbox pool, pr-<n> to the preview pool', () => {
    expect(authPoolFor('dev')).toBe('auth')
    expect(authPoolFor('sb-rpe')).toBe('sandbox-auth')
    expect(authPoolFor('pr-12')).toBe('preview-auth')
  })

  it('maps each environment to the pool id parameter its pool publishes', () => {
    expect(userPoolIdParameterFor('dev', 'dev')).toBe('/dev/platform-infra/auth/user-pool-id')
    expect(userPoolIdParameterFor('dev', 'sb-rpe')).toBe('/dev/platform-infra/sandbox-auth/user-pool-id')
    expect(userPoolIdParameterFor('dev', 'pr-12')).toBe('/dev/platform-infra/preview-auth/user-pool-id')
  })

  it('rejects an invalid environment name', () => {
    expect(() => authPoolFor('sandbox')).toThrow()
  })

  it('feeds the tier profiles', () => {
    for (const [tier, env] of [['cd', 'dev'], ['sandbox', 'sb-rpe'], ['preview', 'pr-1']] as const) {
      expect(tierProfile(tier, 'hikers', 'dev').userPoolId).toBe(`{{resolve:ssm:${userPoolIdParameterFor('dev', env)}}}`)
    }
  })
})
