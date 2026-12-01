import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.ts'
import { authConfigSchema } from './config.ts'

const validConfig = {
  account: '111111111111',
  region: 'ca-central-1',
  domainPrefix: 'rpsi-dev-auth',
  groups: [] as string[],
}

describe('authConfigSchema', () => {
  it('rejects an account that is not a 12-digit id', () => {
    const result = authConfigSchema.safeParse({ ...validConfig, account: '123' })
    expect(result.success).toBe(false)
  })

  it('rejects a region that is not an AWS region code', () => {
    const result = authConfigSchema.safeParse({ ...validConfig, region: 'Canada' })
    expect(result.success).toBe(false)
  })

  it('rejects unknown config fields', () => {
    const result = authConfigSchema.safeParse({ ...validConfig, extra: true })
    expect(result.success).toBe(false)
  })

  it('rejects an empty domainPrefix', () => {
    const result = authConfigSchema.safeParse({ ...validConfig, domainPrefix: '' })
    expect(result.success).toBe(false)
  })

  it('rejects a domainPrefix longer than 63 characters', () => {
    const result = authConfigSchema.safeParse({ ...validConfig, domainPrefix: 'a'.repeat(64) })
    expect(result.success).toBe(false)
  })

  it.each(['Rpsi-dev', 'rpsi_dev'])('rejects a domainPrefix with invalid characters (%s)', (domainPrefix) => {
    const result = authConfigSchema.safeParse({ ...validConfig, domainPrefix })
    expect(result.success).toBe(false)
  })

  it.each(['-rpsi', 'rpsi-'])('rejects a domainPrefix starting or ending with a hyphen (%s)', (domainPrefix) => {
    const result = authConfigSchema.safeParse({ ...validConfig, domainPrefix })
    expect(result.success).toBe(false)
  })

  it.each(['my-aws-auth', 'my-amazon-auth', 'my-cognito-auth'])(
    'rejects a domainPrefix containing reserved Cognito substrings (%s)',
    (domainPrefix) => {
      const result = authConfigSchema.safeParse({ ...validConfig, domainPrefix })
      expect(result.success).toBe(false)
    },
  )

  it('rejects an empty group name', () => {
    const result = authConfigSchema.safeParse({ ...validConfig, groups: [''] })
    expect(result.success).toBe(false)
  })

  it('rejects a group name longer than 128 characters', () => {
    const result = authConfigSchema.safeParse({ ...validConfig, groups: ['a'.repeat(129)] })
    expect(result.success).toBe(false)
  })

  it.each(['hikers viewer', 'hikers\tviewer', ' hikers'])(
    'rejects a group name containing whitespace (%s)',
    (group) => {
      const result = authConfigSchema.safeParse({ ...validConfig, groups: [group] })
      expect(result.success).toBe(false)
      expect(result.error?.issues[0]?.message).toBe('must not contain whitespace')
    },
  )

  it('rejects duplicate group names with the duplicate index and message', () => {
    const result = authConfigSchema.safeParse({
      ...validConfig,
      groups: ['hikers-viewer', 'hikers-editor', 'hikers-viewer'],
    })
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.path).toEqual(['groups', 2])
    expect(result.error?.issues[0]?.message).toBe('duplicate group "hikers-viewer"')
  })
})

describe('auth config files', () => {
  it('loads the real dev config', () => {
    const dir = fileURLToPath(new URL('../../config/auth', import.meta.url))
    const config = loadConfig('dev', dir, authConfigSchema)
    expect(config).toEqual({
      account: '288497659558',
      region: 'ca-central-1',
      domainPrefix: 'rpsi-dev-auth',
      groups: ['hikers-viewer', 'hikers-editor'],
      env: 'dev',
    })
  })
})
