import { tierProfile, type TierProfile } from '../tier-profile.ts'
import type { EnvTier } from '../tiers.ts'
import type { Catalog, CatalogEntry, PolicyStatementJson } from './catalog/index.ts'
import { PREVIEW_CATALOG } from './catalog/index.ts'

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
  /** Tier profile the statements are scoped by. */
  profile: TierProfile
  /** Profiles to scope the catalog statements by instead of `profile`, e.g. one per sandbox user. May be empty. */
  scopes?: readonly TierProfile[]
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
  const { profile, scopes = [profile], env, partition, region, account, bucketArn, resourceTypes, catalog = PREVIEW_CATALOG } = input
  const selected = entries(catalog, resourceTypes)
  const reads = [...new Set(selected.flatMap((e) => e.readOnlyActions))]
  const ssm = (path: string) => `arn:${partition}:ssm:${region}:${account}:parameter/${env}/${path}/*`
  return [
    ...scopes.flatMap((scope) => selected.flatMap((e) => e.execRoleStatements(scope))),
    ...(reads.length > 0 ? [{ Effect: 'Allow' as const, Action: reads, Resource: ['*'] }] : []),
    { Effect: 'Allow', Action: ['s3:GetObject'], Resource: [`${bucketArn}/${profile.repo}/*`] },
    // Deploy-time SSM resolution. The transitional `/shared/` read stays until #73 renames, for cd and preview only.
    { Effect: 'Allow', Action: ['ssm:GetParameters'], Resource: profile.tier === 'sandbox' ? [ssm('platform-infra')] : [ssm('platform-infra'), ssm('shared')] },
    ...hookDenyStatements(partition),
  ]
}

export interface BoundaryInput {
  profile: TierProfile
  /** Profiles to scope the runtime statements and role Denies by instead of `profile`, e.g. one per sandbox user. May be empty. */
  scopes?: readonly TierProfile[]
  env: string
  partition: string
  account: string
  resourceTypes: readonly string[]
  catalog?: Catalog
}

/** Boundary statements: union of runtime statements, then fixed Denies. */
export function boundaryStatements(input: BoundaryInput): PolicyStatementJson[] {
  const { profile, scopes = [profile], partition, account, resourceTypes, catalog = PREVIEW_CATALOG } = input
  const boundaryArn = `arn:${partition}:iam::${account}:policy/${profile.boundaryName}`
  return [
    ...scopes.flatMap((scope) => entries(catalog, resourceTypes).flatMap((e) => e.runtimeStatements(scope))),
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
    // The standard CDK bootstrap roles (hnb659fds) belong to tier 0: no chain assumes them, whatever else allows it.
    { Effect: 'Deny', Action: ['sts:AssumeRole'], Resource: [`arn:${partition}:iam::*:role/cdk-hnb659fds-*`] },
    // These two act on roles, not on the policy: deny them on every role the chain owns.
    {
      Effect: 'Deny',
      Action: ['iam:DeleteRolePermissionsBoundary', 'iam:PutRolePermissionsBoundary'],
      Resource: [...scopes.map((scope) => `arn:${partition}:iam::${account}:role${scope.rolePathPrefix}*`), `arn:${partition}:iam::${account}:role/${profile.chain}-*`],
    },
    ...hookDenyStatements(partition),
  ]
}

/** Profile of the preview tier, the only one used so far. */
export const previewProfile = (repo: string, env: string): TierProfile => tierProfile('preview' satisfies EnvTier, repo, env)
