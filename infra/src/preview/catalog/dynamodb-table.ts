import type { CatalogEntry } from './types.ts'

const TABLE_ACTIONS = [
  'dynamodb:CreateTable',
  'dynamodb:DeleteTable',
  'dynamodb:DescribeTable',
  'dynamodb:UpdateTable',
  'dynamodb:DescribeContinuousBackups',
  'dynamodb:UpdateContinuousBackups',
  'dynamodb:DescribeTimeToLive',
  'dynamodb:UpdateTimeToLive',
  'dynamodb:DescribeContributorInsights',
  'dynamodb:UpdateContributorInsights',
  'dynamodb:DescribeKinesisStreamingDestination',
  'dynamodb:ListTagsOfResource',
  'dynamodb:TagResource',
  'dynamodb:UntagResource',
]

const DATA_ACTIONS = [
  'dynamodb:GetItem',
  'dynamodb:BatchGetItem',
  'dynamodb:Query',
  'dynamodb:Scan',
  'dynamodb:PutItem',
  'dynamodb:UpdateItem',
  'dynamodb:DeleteItem',
  'dynamodb:BatchWriteItem',
  'dynamodb:ConditionCheckItem',
]

/** Table and index ARNs; the name patterns carry no partition, region or account. */
function tableArns(resource: string): string[] {
  const table = `arn:*:dynamodb:*:*:table/${resource}`
  return [table, `${table}/index/*`]
}

/**
 * Rejects what would leave a table behind after teardown: deletion protection and `Retain`.
 * Judges only the stack target, and passes on delete (no `Resources` at the root then).
 */
const TABLE_GUARD = `rule dynamodb_table_removable when HookContext.TargetName == "STACK" HookContext.InvocationPoint != /^DELETE/ Resources exists {
  let tables = Resources.*[ Type == "AWS::DynamoDB::Table" ]
  when %tables !empty {
    %tables.Properties.DeletionProtectionEnabled not exists or
    %tables.Properties.DeletionProtectionEnabled == false
    %tables.DeletionPolicy not exists or
    %tables.DeletionPolicy != "Retain"
  }
}`

/** `AWS::DynamoDB::Table`, scoped to `table/pr-*-<repo>-*` and its indexes. */
export const DYNAMODB_TABLE: CatalogEntry = {
  execRoleStatements: (p) => [{ Effect: 'Allow', Action: TABLE_ACTIONS, Resource: tableArns(p.resource) }],
  // ListTables has no resource-level scoping.
  readOnlyActions: ['dynamodb:ListTables'],
  runtimeStatements: (p) => [{ Effect: 'Allow', Action: DATA_ACTIONS, Resource: tableArns(p.resource) }],
  guardRules: [TABLE_GUARD],
}
