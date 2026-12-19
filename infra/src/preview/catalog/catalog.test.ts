import { tierProfile } from '../../tier-profile.ts'
import { previewProfile } from '../chain.ts'
import { describe, expect, it } from 'vitest'
import { PREVIEW_CATALOG, type CatalogEntry } from './index.ts'

const patterns = previewProfile('hikers', 'dev')

describe('preview catalog', () => {
  it('has complete entries', () => {
    for (const entry of Object.values(PREVIEW_CATALOG)) {
      expect(entry.execRoleStatements(patterns).length).toBeGreaterThan(0)
    }
  })

  describe.each(['preview', 'cd', 'sandbox'] as const)('against the %s profile', (tier) => {
    const profile = tierProfile(tier, 'hikers', 'dev')
    const foreign = (['preview', 'cd', 'sandbox'] as const).filter((t) => t !== tier).map((t) => tierProfile(t, 'hikers', 'dev'))

    it.each(Object.entries(PREVIEW_CATALOG))('%s scopes by the profile only', (_type, entry) => {
      const statements = [...entry.execRoleStatements(profile), ...entry.runtimeStatements(profile)]
      const text = JSON.stringify(statements)
      expect(entry.execRoleStatements(profile).length).toBeGreaterThan(0)
      // No other tier's patterns leak in (wildcard-only resources are fine).
      for (const other of foreign) {
        for (const pattern of [other.stack, other.resource, other.rolePath]) {
          if (pattern !== profile.stack && pattern !== profile.resource && pattern !== profile.rolePath) expect(text).not.toContain(pattern)
        }
      }
      // Role statements follow the profile's boundary.
      if (text.includes('iam:PermissionsBoundary')) expect(text).toContain(`policy/${profile.boundaryName}`)
    })
  })

  it('requires all four parts of an entry', () => {
    const complete: CatalogEntry = {
      execRoleStatements: (p) => [{ Effect: 'Allow', Action: ['logs:CreateLogGroup'], Resource: [p.resource] }],
      readOnlyActions: ['logs:DescribeLogGroups'],
      runtimeStatements: () => [],
      guardRules: [],
    }
    expect(complete.execRoleStatements(patterns)).toHaveLength(1)

    // @ts-expect-error guardRules is missing
    const noGuard: CatalogEntry = { execRoleStatements: () => [], readOnlyActions: [], runtimeStatements: () => [] }
    // @ts-expect-error runtimeStatements is missing
    const noRuntime: CatalogEntry = { execRoleStatements: () => [], readOnlyActions: [], guardRules: [] }
    // @ts-expect-error readOnlyActions is missing
    const noRead: CatalogEntry = { execRoleStatements: () => [], runtimeStatements: () => [], guardRules: [] }
    // @ts-expect-error execRoleStatements is missing
    const noExec: CatalogEntry = { readOnlyActions: [], runtimeStatements: () => [], guardRules: [] }
    expect([noGuard, noRuntime, noRead, noExec]).toHaveLength(4)
  })
})
