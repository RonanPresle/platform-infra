import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { loadConfig } from './config.ts'

const schema = z.strictObject({ account: z.string().regex(/^\d{12}$/), region: z.string() })
const base = "{ account: '111111111111', region: 'ca-central-1' }"

function configDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'platform-config-'))
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content)
  }
  return dir
}

describe('loadConfig', () => {
  it('lets the env file override the shared file', () => {
    const dir = configDir({
      'config.json5': base,
      'config.dev.json5': "{ region: 'us-east-1' }",
    })
    expect(loadConfig('dev', dir, schema).region).toBe('us-east-1')
  })

  it('throws when the env is missing', () => {
    const dir = configDir({ 'config.json5': base })
    expect(() => loadConfig(undefined, dir, schema)).toThrow('-c env=<env>')
  })

  it('throws when the env is not an allowed value', () => {
    const dir = configDir({ 'config.json5': base, 'config.prod.json5': '{}' })
    expect(() => loadConfig('prod', dir, schema)).toThrow('Invalid environment "prod"')
  })

  it('throws when the env has no config file', () => {
    const dir = configDir({ 'config.json5': base })
    expect(() => loadConfig('dev', dir, schema)).toThrow('Unknown environment "dev"')
  })

  it('throws when a field is invalid', () => {
    const dir = configDir({ 'config.json5': base, 'config.dev.json5': "{ account: '123' }" })
    expect(() => loadConfig('dev', dir, schema)).toThrow('Invalid config field "account"')
  })

  it('adds the env to the config', () => {
    const dir = configDir({ 'config.json5': base, 'config.dev.json5': '{}' })
    expect(loadConfig('dev', dir, schema).env).toBe('dev')
  })
})
