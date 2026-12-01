import { describe, expect, it } from 'vitest'
import { authConfigSchema } from './config.ts'

describe('authConfigSchema', () => {
  it('rejects an account that is not a 12-digit id', () => {
    const result = authConfigSchema.safeParse({ account: '123', region: 'ca-central-1' })
    expect(result.success).toBe(false)
  })
})
