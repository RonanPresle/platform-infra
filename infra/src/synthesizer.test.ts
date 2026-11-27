import { describe, expect, it } from 'vitest'
import { parseBootstrapFlag } from './synthesizer.ts'

describe('parseBootstrapFlag', () => {
  it('returns false when undefined', () => {
    expect(parseBootstrapFlag(undefined)).toBe(false)
  })

  it('returns false for false and "false"', () => {
    expect(parseBootstrapFlag(false)).toBe(false)
    expect(parseBootstrapFlag('false')).toBe(false)
  })

  it('returns true for true and "true"', () => {
    expect(parseBootstrapFlag(true)).toBe(true)
    expect(parseBootstrapFlag('true')).toBe(true)
  })

  it('throws on invalid values', () => {
    expect(() => parseBootstrapFlag('yes')).toThrow('Invalid bootstrap flag "yes": expected true or false')
    expect(() => parseBootstrapFlag(1)).toThrow('Invalid bootstrap flag "1": expected true or false')
  })
})
