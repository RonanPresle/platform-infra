// One profile per privilege tier: what the catalog, exec role and boundary builders scope their statements by.
import { previewResourcePattern, previewRoleResourcePattern, previewStackPattern, previewUserPoolIdReference } from './preview/naming.ts'
import { chainName, chainRoleName, stackRolePath, stackRoleResourcePattern } from './tier-naming.ts'
import type { EnvTier } from './tiers.ts'

export interface TierProfile {
  readonly tier: EnvTier
  readonly repo: string
  /** Stack name pattern for IAM and Guard wildcards, e.g. `pr-*-hikers`. */
  readonly stack: string
  /** Resource name pattern, e.g. `pr-*-hikers-*`. */
  readonly resource: string
  /** IAM resource pattern (after `arn:*:iam::*:`) of every role the tier creates for the repo, e.g. `role/preview/hikers/*`. */
  readonly rolePath: string
  /** Role path of the roles a stack creates, `/<tier>/<repo>/<env>/` (preview: the per-repo prefix, PR paths sit below it). */
  readonly rolePathPrefix: string
  /** Name of the chain, e.g. `preview-hikers`; chain roles and the boundary derive from it. */
  readonly chain: string
  /** Name of the permissions boundary policy. */
  readonly boundaryName: string
  /** Id of the tier's Cognito pool: a deploy-time SSM dynamic reference. */
  readonly userPoolId: string
  /** SSM parameter name pattern the tier may write (after `parameter`), e.g. `/dev/platform-infra/*`. */
  readonly parameter: string
  /** Whether the account-wide Guard Hook covers the tier's stacks. */
  readonly guardHook: boolean
}

const userPoolIdReference = (env: string, name: string) => `{{resolve:ssm:/${env}/platform-infra/${name}/user-pool-id}}`
// Transition: until the phase 4 rename (#73, #75), the CD pool is still published under the `shared` prefix.
const CD_USER_POOL_ID = (env: string) => `{{resolve:ssm:/${env}/shared/auth/user-pool-id}}`

/** Profile of `tier` for a repo; `env` is the platform environment (the CD environment for `cd`). */
export function tierProfile(tier: EnvTier, repo: string, env: string): TierProfile {
  const chain = chainName(tier, repo, env)
  const base = { tier, repo, chain, boundaryName: chainRoleName(chain, 'boundary') }
  switch (tier) {
    case 'preview':
      return {
        ...base,
        stack: previewStackPattern(repo),
        resource: previewResourcePattern(repo),
        rolePath: previewRoleResourcePattern(repo),
        rolePathPrefix: `/preview/${repo}/`,
        parameter: `/preview/${repo}/*`,
        userPoolId: previewUserPoolIdReference(env),
        guardHook: true,
      }
    case 'cd':
      return {
        ...base,
        stack: `${env}-${repo}`,
        resource: `${env}-${repo}-*`,
        rolePath: `role${stackRolePath('cd', repo, env)}*`,
        rolePathPrefix: stackRolePath('cd', repo, env),
        parameter: `/${env}/${repo}/*`,
        userPoolId: CD_USER_POOL_ID(env),
        guardHook: false,
      }
    case 'sandbox':
      return {
        ...base,
        stack: `sb-*-${repo}`,
        resource: `sb-*-${repo}-*`,
        rolePath: stackRoleResourcePattern('sandbox', repo),
        rolePathPrefix: `/sandbox/${repo}/`,
        parameter: `/sandbox/${repo}/*`,
        userPoolId: userPoolIdReference(env, 'sandbox-auth'),
        guardHook: false,
      }
  }
}
