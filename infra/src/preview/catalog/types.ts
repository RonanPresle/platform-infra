import type { TierProfile } from '../../tier-profile.ts'

export type { TierProfile }

export interface PolicyStatementJson {
  Effect: 'Allow' | 'Deny'
  Action: string[]
  Resource: string[]
  Condition?: Record<string, Record<string, string | string[]>>
}

/** What one CloudFormation resource type contributes to a repo's chain in a tier. */
export interface CatalogEntry {
  /** Exec-role statements, scoped by the tier profile. */
  execRoleStatements: (profile: TierProfile) => PolicyStatementJson[]
  /** Explicit read-only actions granted on `*`; never `Describe*` wildcards. */
  readOnlyActions: string[]
  /** Statements the permissions boundary allows at runtime (e.g. data-plane actions). */
  runtimeStatements: (profile: TierProfile) => PolicyStatementJson[]
  /** CloudFormation Guard rules for the hook. */
  guardRules: string[]
}

/** Entries by CloudFormation resource type. */
export type Catalog = Readonly<Record<string, CatalogEntry>>

/** Guard condition that skips delete invocations of the Hook. */
export const NOT_DELETE = 'HookContext.InvocationPoint != /^DELETE/'
