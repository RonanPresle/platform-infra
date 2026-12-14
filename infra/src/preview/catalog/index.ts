import type { CatalogEntry } from './types.ts'

export type { CatalogEntry, NamePatterns, PolicyStatementJson } from './types.ts'

/** Keyed by CloudFormation resource type, e.g. `AWS::Lambda::Function`. */
export const PREVIEW_CATALOG: Readonly<Record<string, CatalogEntry>> = {}
