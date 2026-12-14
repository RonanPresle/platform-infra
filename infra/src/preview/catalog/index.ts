import { DYNAMODB_TABLE } from './dynamodb-table.ts'
import type { CatalogEntry } from './types.ts'

export type { CatalogEntry, NamePatterns, PolicyStatementJson } from './types.ts'

/** Keyed by CloudFormation resource type, e.g. `AWS::Lambda::Function`. */
export const PREVIEW_CATALOG: Readonly<Record<string, CatalogEntry>> = {
  'AWS::DynamoDB::Table': DYNAMODB_TABLE,
}
