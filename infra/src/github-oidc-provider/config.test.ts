import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.ts'
import { githubOidcProviderConfigSchema } from './config.ts'

describe('githubOidcProviderConfigSchema', () => {
  it('rejects an account that is not a 12-digit id', () => {
    const result = githubOidcProviderConfigSchema.safeParse({ account: '123', region: 'ca-central-1' })
    expect(result.success).toBe(false)
  })

  it('rejects a region that is not an AWS region code', () => {
    const result = githubOidcProviderConfigSchema.safeParse({ account: '111111111111', region: 'Canada' })
    expect(result.success).toBe(false)
  })
})

describe('github oidc provider config files', () => {
  it('loads the real dev config', () => {
    const dir = fileURLToPath(new URL('../../config/github-oidc-provider', import.meta.url))
    const config = loadConfig('dev', dir, githubOidcProviderConfigSchema)
    expect(config).toEqual({ account: '288497659558', region: 'ca-central-1', env: 'dev' })
  })
})
