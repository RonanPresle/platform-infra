import { describe, expect, it } from 'vitest'
import { parseEnvName, reservedNameMessage } from './tiers.ts'

describe('parseEnvName', () => {
  it.each(['dev', 'prod', 'stage2', 'a'])('reads %s as a CD environment', (name) => {
    expect(parseEnvName(name)).toEqual({ tier: 'cd', name })
  })

  it.each(['sb-rpe', 'sb-a', 'sb-12345678'])('reads %s as a sandbox', (name) => {
    expect(parseEnvName(name)).toEqual({ tier: 'sandbox', name })
  })

  it.each(['pr-1', 'pr-123'])('reads %s as a preview', (name) => {
    expect(parseEnvName(name)).toEqual({ tier: 'preview', name })
  })

  it.each(['', 'Dev', '1dev', 'dev-x', 'dev_x', 'sb-', 'sb-123456789', 'sb-RPE', 'sb-a-b', 'pr-', 'pr-x', 'pr-1-2', 'pr--1', 'preview', 'sandbox'])(
    'throws on %j',
    (name) => {
      expect(() => parseEnvName(name)).toThrow()
    },
  )
})

describe('reservedNameMessage', () => {
  it.each(['preview', 'sandbox', 'pr-1', 'sb-rpe', 'pr-', 'sb-'])('reserves %s', (name) => {
    expect(reservedNameMessage(name)).toContain('reserved')
  })

  it.each(['dev', 'previews', 'sandboxes', 'prx', 'sbx', 'hikers'])('leaves %s alone', (name) => {
    expect(reservedNameMessage(name)).toBeUndefined()
  })
})
