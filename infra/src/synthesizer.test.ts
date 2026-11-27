import { describe, expect, it } from 'vitest'
import { parseBootstrapFlag } from './synthesizer.ts'

describe('parseBootstrapFlag', () => {
  it('returns false when undefined', () => {
    expect(parseBootstrapFlag(undefined)).toBe(false)
  })

  it('returns true for true and "true"', () => {
    expect(parseBootstrapFlag(true)).toBe(true)
    expect(parseBootstrapFlag('true')).toBe(true)
  })
})
