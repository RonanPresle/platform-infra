// Names derived from the environment, repo and tier, following #75. Config never sets a name.
import { regionShortCode } from './preview/naming.ts'
import type { EnvTier } from './tiers.ts'

export const PLATFORM_REPO = 'platform-infra'

/** Stack of a repo in an environment: `<env>-<repo>` or `<env>-<repo>-<purpose>`. */
export function repoStackName(env: string, repo: string, purpose?: string): string {
  return purpose ? `${env}-${repo}-${purpose}` : `${env}-${repo}`
}

/** Resource of a repo in an environment: `<env>-<repo>-<purpose>`. */
export function repoResourceName(env: string, repo: string, purpose: string): string {
  return `${env}-${repo}-${purpose}`
}

/** SSM parameter published by a stack: `/<env>/<repo>/<name>/<key>`. */
export function repoParameterName(env: string, repo: string, name: string, key: string): string {
  return `/${env}/${repo}/${name}/${key}`
}

export const CHAIN_ROLES = ['github', 'github-diff', 'github-teardown', 'cdk-deploy', 'cfn-exec', 'file-publish', 'boundary'] as const
export type ChainRole = (typeof CHAIN_ROLES)[number]

/** CD and diff have one chain per environment and repo, sandbox and preview one per repo. */
export function chainName(tier: EnvTier | 'diff', repo: string, env?: string): string {
  if (tier === 'cd' || tier === 'diff') {
    if (!env) throw new Error(`The ${tier} chain needs an environment`)
    return `${env}-${repo}`
  }
  return `${tier}-${repo}`
}

/** Chain roles sit at path `/`. */
export function chainRoleName(chain: string, role: ChainRole): string {
  return `${chain}-${role}`
}

/** Path of the roles a stack creates, with leading and trailing slash: `/<tier>/<repo>/<env>/`. */
export function stackRolePath(tier: EnvTier, repo: string, env: string): string {
  return `/${tier}/${repo}/${env}/`
}

/** IAM resource pattern (after `arn:*:iam::*:`) of every role the tier creates for a repo. */
export function stackRoleResourcePattern(tier: EnvTier, repo: string): string {
  return `role/${tier}/${repo}/*`
}

/** `<platform env>-platform-infra-<tier>-assets-<account>-<region short code>`. */
export function tierAssetBucketName(env: string, tier: EnvTier, account: string, region: string | undefined): string {
  return `${env}-${PLATFORM_REPO}-${tier}-assets-${account}-${regionShortCode(region)}`
}
