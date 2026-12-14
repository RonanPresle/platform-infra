import type { NamePatterns, PolicyStatementJson } from './catalog/index.ts'
import { PREVIEW_CATALOG, type CatalogEntry } from './catalog/index.ts'
import { previewChainRoleName, previewResourcePattern, previewStackPattern, previewUserPoolIdReference } from './naming.ts'

export type Catalog = Readonly<Record<string, CatalogEntry>>

export function namePatterns(repo: string, env: string): NamePatterns {
  return {
    stack: previewStackPattern(repo),
    resource: previewResourcePattern(repo),
    rolePath: `role/preview/${repo}/*`,
    previewUserPoolId: previewUserPoolIdReference(env),
  }
}

function entries(catalog: Catalog, resourceTypes: readonly string[]): CatalogEntry[] {
  const found = resourceTypes.map((type) => {
    const entry = catalog[type]
    if (!entry) throw new Error(`Resource type "${type}" is not in the preview catalog`)
    return entry
  })
  // Types may share one entry (e.g. the five ApiGatewayV2 types): count it once.
  return [...new Set(found)]
}

/** Hook admin actions (Hooks are CloudFormation types) and every type ARN: tier 1 to 3 roles never manage Hooks. */
export const HOOK_ADMIN_ACTIONS = [
  'cloudformation:ActivateType',
  'cloudformation:DeactivateType',
  'cloudformation:RegisterType',
  'cloudformation:DeregisterType',
  'cloudformation:SetTypeConfiguration',
  'cloudformation:SetTypeDefaultVersion',
  'cloudformation:PublishType',
  'cloudformation:TestType',
  'cloudformation:BatchDescribeTypeConfigurations',
]

/** Resource types that create or alter a Hook; denied through `cloudformation:ResourceTypes` where IAM can see it. */
export const HOOK_RESOURCE_TYPES = ['AWS::CloudFormation::GuardHook', 'AWS::CloudFormation::LambdaHook', 'AWS::CloudFormation::HookVersion', 'AWS::CloudFormation::HookDefaultVersion', 'AWS::CloudFormation::HookTypeConfig', 'AWS::CloudFormation::TypeActivation']

function hookDenyStatements(partition: string): PolicyStatementJson[] {
  return [
    { Effect: 'Deny', Action: HOOK_ADMIN_ACTIONS, Resource: ['*'] },
    // Hook and type ARNs: no use, no tampering, whatever the action.
    { Effect: 'Deny', Action: ['cloudformation:*'], Resource: [`arn:${partition}:cloudformation:*:*:type/*`] },
    {
      Effect: 'Deny',
      Action: ['cloudformation:CreateStack', 'cloudformation:UpdateStack', 'cloudformation:CreateChangeSet'],
      Resource: ['*'],
      Condition: { 'ForAnyValue:StringLike': { 'cloudformation:ResourceTypes': HOOK_RESOURCE_TYPES } },
    },
  ]
}

export interface ExecPolicyInput {
  repo: string
  env: string
  partition: string
  region: string
  account: string
  bucketArn: string
  resourceTypes: readonly string[]
  catalog?: Catalog
}

/** Exec-role statements: catalog statements, unscoped reads, asset read and deploy-time SSM read. No Hook or Type actions. */
export function execRoleStatements(input: ExecPolicyInput): PolicyStatementJson[] {
  const { repo, env, partition, region, account, bucketArn, resourceTypes, catalog = PREVIEW_CATALOG } = input
  const selected = entries(catalog, resourceTypes)
  const patterns = namePatterns(repo, env)
  const reads = [...new Set(selected.flatMap((e) => e.readOnlyActions))]
  const ssm = (path: string) => `arn:${partition}:ssm:${region}:${account}:parameter/${env}/${path}/*`
  return [
    ...selected.flatMap((e) => e.execRoleStatements(patterns)),
    ...(reads.length > 0 ? [{ Effect: 'Allow' as const, Action: reads, Resource: ['*'] }] : []),
    { Effect: 'Allow', Action: ['s3:GetObject'], Resource: [`${bucketArn}/${repo}/*`] },
    // Deploy-time SSM resolution; the dual read stays until #73 renames.
    { Effect: 'Allow', Action: ['ssm:GetParameters'], Resource: [ssm('platform-infra'), ssm('shared')] },
    ...hookDenyStatements(partition),
  ]
}

export interface BoundaryInput {
  repo: string
  env: string
  partition: string
  account: string
  resourceTypes: readonly string[]
  catalog?: Catalog
}

/** Boundary statements: union of runtime statements, then fixed Denies. */
export function boundaryStatements(input: BoundaryInput): PolicyStatementJson[] {
  const { repo, env, partition, account, resourceTypes, catalog = PREVIEW_CATALOG } = input
  const patterns = namePatterns(repo, env)
  const boundaryArn = `arn:${partition}:iam::${account}:policy/${previewChainRoleName(repo, 'boundary')}`
  return [
    ...entries(catalog, resourceTypes).flatMap((e) => e.runtimeStatements(patterns)),
    { Effect: 'Deny', Action: ['iam:*', 'sts:AssumeRole', 'organizations:*', 'cloudformation:*'], Resource: ['*'] },
    {
      Effect: 'Deny',
      Action: [
        'iam:CreatePolicyVersion',
        'iam:DeletePolicy',
        'iam:DeletePolicyVersion',
        'iam:SetDefaultPolicyVersion',
      ],
      Resource: [boundaryArn],
    },
    // These two act on roles, not on the policy: deny them on every role the chain owns.
    {
      Effect: 'Deny',
      Action: ['iam:DeleteRolePermissionsBoundary', 'iam:PutRolePermissionsBoundary'],
      Resource: [`arn:${partition}:iam::${account}:role/preview/${repo}/*`, `arn:${partition}:iam::${account}:role/preview-${repo}-*`],
    },
    ...hookDenyStatements(partition),
  ]
}
