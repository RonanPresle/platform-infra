import { Token } from 'aws-cdk-lib'

const DIRECTIONS: Record<string, string> = {
  northeast: 'ne',
  southeast: 'se',
  northwest: 'nw',
  southwest: 'sw',
  north: 'n',
  south: 's',
  east: 'e',
  west: 'w',
  central: 'c',
}

const REGION_PATTERN = /^([a-z]{2})-(northeast|southeast|northwest|southwest|north|south|east|west|central)-([0-9]+)$/

/** `us-east-1` -> `use1`. Throws on an unresolved or unmapped region. */
export function regionShortCode(region: string | undefined): string {
  if (region === undefined || Token.isUnresolved(region)) {
    throw new Error('Preview naming needs a concrete region, but the stack is environment-agnostic')
  }
  const match = REGION_PATTERN.exec(region)
  if (!match) throw new Error(`Cannot map region "${region}" to a short code`)
  const [, country, direction, number] = match
  return `${country}${DIRECTIONS[direction!]}${number}`
}

export function previewAssetBucketName(env: string, account: string, region: string | undefined): string {
  return `${env}-platform-infra-preview-assets-${account}-${regionShortCode(region)}`
}

export function previewRulesBucketName(env: string, account: string, region: string | undefined): string {
  return `${env}-platform-infra-preview-rules-${account}-${regionShortCode(region)}`
}

export const PREVIEW_HOOK_ALIAS = 'Private::Guard::PreviewGuard'
export const PREVIEW_RULES_KEY = 'preview.guard'

export function previewBootstrapVersionParameter(env: string): string {
  return `/${env}/platform-infra/preview/bootstrap-version`
}

/** SSM parameter that holds the id of the shared preview Cognito pool (published by `<env>-platform-infra-preview-auth`). */
export function previewUserPoolIdParameter(env: string): string {
  return `/${env}/platform-infra/preview-auth/user-pool-id`
}

/** CloudFormation resolves it when the roles stack deploys, so replacing the pool means redeploying the roles. */
export function previewUserPoolIdReference(env: string): string {
  return `{{resolve:ssm:${previewUserPoolIdParameter(env)}}}`
}

export const PREVIEW_CHAIN_ROLES = ['github', 'github-teardown', 'cdk-deploy', 'cfn-exec', 'file-publish', 'boundary'] as const
export type PreviewChainRole = (typeof PREVIEW_CHAIN_ROLES)[number]

export function previewChainRoleName(repo: string, role: PreviewChainRole): string {
  return `preview-${repo}-${role}`
}

/** CloudFormation stack name pattern for IAM/Guard wildcards. */
export function previewStackPattern(repo: string): string {
  return `pr-*-${repo}`
}

export function previewResourcePattern(repo: string): string {
  return `pr-*-${repo}-*`
}

/** Path of roles a preview stack creates, with leading and trailing slash. */
export function previewRolePath(repo: string, prNumber: number | string): string {
  return `/preview/${repo}/pr-${prNumber}/`
}

/** Exact stack-name check; IAM `*` also matches dashes, so wildcards alone are not enough. */
export function previewStackNameRegex(repo: string): string {
  return `^pr-[0-9]+-${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`
}
