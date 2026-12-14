import { describe, expect, it } from 'vitest'
import { PREVIEW_CATALOG, type CatalogEntry } from './index.ts'

const patterns = { stack: 'pr-*-hikers', resource: 'pr-*-hikers-*', rolePath: 'role/preview/hikers/*', previewUserPoolId: 'POOL' }

describe('preview catalog', () => {
  it('has complete entries', () => {
    for (const entry of Object.values(PREVIEW_CATALOG)) {
      expect(entry.execRoleStatements(patterns).length).toBeGreaterThan(0)
    }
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
