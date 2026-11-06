import { describe, expect, it } from 'vitest'
import { deepMerge } from './deep-merge.ts'

describe('deepMerge', () => {
  it('merges nested objects recursively', () => {
    const merged = deepMerge({ tags: { a: '1', b: '2' } }, { tags: { b: '3' } })
    expect(merged.tags).toEqual({ a: '1', b: '3' })
  })
})
