import { describe, expect, it } from 'vitest'
import { stackName } from './naming.ts'

describe('stackName', () => {
  it('prefixes the shared stack name with the env', () => {
    expect(stackName('dev', 'github-oidc-provider')).toBe('dev-shared-github-oidc-provider')
  })
})
