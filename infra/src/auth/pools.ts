import { type EnvTier, parseEnvName } from '../tiers.ts'

export type AuthPool = 'auth' | 'sandbox-auth' | 'preview-auth'

/** The pool of a tier: CD environments use `auth`, sandboxes `sandbox-auth`, previews `preview-auth`. */
export function authPoolForTier(tier: EnvTier): AuthPool {
  switch (tier) {
    case 'cd':
      return 'auth'
    case 'sandbox':
      return 'sandbox-auth'
    case 'preview':
      return 'preview-auth'
  }
}

/** The one function mapping an environment (`dev`, `sb-<user>`, `pr-<n>`) to its pool. */
export const authPoolFor = (envName: string): AuthPool => authPoolForTier(parseEnvName(envName).tier)

/** Stack and pool name of a pool: `<platform env>-platform-infra-<pool>`. */
export function authPoolName(platformEnv: string, pool: AuthPool): string {
  return `${platformEnv}-platform-infra-${pool}`
}

/** SSM prefix a pool publishes under: `/<platform env>/platform-infra/<pool>`. */
export function authPoolSsmPrefix(platformEnv: string, pool: AuthPool): string {
  return `/${platformEnv}/platform-infra/${pool}`
}

/** SSM parameter holding the user pool id of the pool `envName` maps to. */
export function userPoolIdParameterFor(platformEnv: string, envName: string): string {
  return `${authPoolSsmPrefix(platformEnv, authPoolFor(envName))}/user-pool-id`
}

/** Deploy-time SSM dynamic reference to the user pool id of a tier's pool. */
export function userPoolIdReferenceForTier(platformEnv: string, tier: EnvTier): string {
  return `{{resolve:ssm:${authPoolSsmPrefix(platformEnv, authPoolForTier(tier))}/user-pool-id}}`
}
