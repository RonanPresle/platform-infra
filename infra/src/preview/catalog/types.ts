export interface PolicyStatementJson {
  Effect: 'Allow' | 'Deny'
  Action: string[]
  Resource: string[]
  Condition?: Record<string, Record<string, string | string[]>>
}

/** Name patterns derived from a repo (see ../naming.ts). */
export interface NamePatterns {
  /** Stack name pattern, e.g. `pr-*-hikers`. */
  stack: string
  /** Resource name pattern, e.g. `pr-*-hikers-*`. */
  resource: string
  /** IAM role resource pattern, e.g. `role/preview/hikers/*`. */
  rolePath: string
  /** Id of the shared preview Cognito pool: a deploy-time SSM dynamic reference (see ../naming.ts). */
  previewUserPoolId: string
}

/** What one CloudFormation resource type contributes to a repo's preview chain. */
export interface CatalogEntry {
  /** Exec-role statements, scoped by the name patterns. */
  execRoleStatements: (patterns: NamePatterns) => PolicyStatementJson[]
  /** Explicit read-only actions granted on `*`; never `Describe*` wildcards. */
  readOnlyActions: string[]
  /** Statements the permissions boundary allows at runtime (e.g. data-plane actions). */
  runtimeStatements: (patterns: NamePatterns) => PolicyStatementJson[]
  /** CloudFormation Guard rules for the hook. */
  guardRules: string[]
}

/** Entries by CloudFormation resource type. */
export type Catalog = Readonly<Record<string, CatalogEntry>>

/** Guard condition that skips delete invocations of the Hook. */
export const NOT_DELETE = 'HookContext.InvocationPoint != /^DELETE/'
