import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.ts'
import { authConfigSchema } from './config.ts'

describe('authConfigSchema', () => {
  it('rejects an account that is not a 12-digit id', () => {
    const result = authConfigSchema.safeParse({ account: '123', region: 'ca-central-1' })
    expect(result.success).toBe(false)
  })

  it('rejects a region that is not an AWS region code', () => {
    const result = authConfigSchema.safeParse({ account: '111111111111', region: 'Canada' })
    expect(result.success).toBe(false)
  })

  it('rejects unknown config fields', () => {
    const result = authConfigSchema.safeParse({ account: '111111111111', region: 'ca-central-1', extra: true })
    expect(result.success).toBe(false)
  })
})

describe('auth config files', () => {
  it('loads the real dev config', () => {
    const dir = fileURLToPath(new URL('../../config/auth', import.meta.url))
    const config = loadConfig('dev', dir, authConfigSchema)
    expect(config).toEqual({ account: '288497659558', region: 'ca-central-1', env: 'dev' })
  })
})
