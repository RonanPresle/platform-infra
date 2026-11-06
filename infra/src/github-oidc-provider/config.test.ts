import { describe, expect, it } from 'vitest'
import { githubOidcProviderConfigSchema } from './config.ts'

describe('githubOidcProviderConfigSchema', () => {
  it('rejects an account that is not a 12-digit id', () => {
    const result = githubOidcProviderConfigSchema.safeParse({ account: '123', region: 'ca-central-1' })
    expect(result.success).toBe(false)
  })
})
