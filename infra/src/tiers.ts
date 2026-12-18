/** The privilege tier an environment name belongs to (ADR 0001, naming from #75). */
export type EnvTier = 'cd' | 'sandbox' | 'preview'

export interface ParsedEnv {
  readonly tier: EnvTier
  readonly name: string
}

/** Names a CD environment may not take: they would read as another tier's chain or environment. */
export const RESERVED_ENV_NAMES = ['preview', 'sandbox'] as const
/** Prefixes of sandbox (`sb-<user>`) and preview (`pr-<n>`) environments. */
export const RESERVED_ENV_PREFIXES = ['pr-', 'sb-'] as const

export const CD_ENV_PATTERN = /^[a-z][a-z0-9]*$/
export const SANDBOX_ENV_PATTERN = /^sb-[a-z0-9]{1,8}$/
export const PREVIEW_ENV_PATTERN = /^pr-[0-9]+$/
/** A sandbox user: the part of `sb-<user>`. */
export const SANDBOX_USER_PATTERN = /^[a-z0-9]{1,8}$/

/** Why `name` cannot be a repo or CD environment name, or undefined when it is not reserved. */
export function reservedNameMessage(name: string): string | undefined {
  if ((RESERVED_ENV_NAMES as readonly string[]).includes(name)) return `"${name}" is reserved`
  const prefix = RESERVED_ENV_PREFIXES.find((p) => name.startsWith(p))
  if (prefix) return `"${name}" uses the reserved prefix "${prefix}"`
  return undefined
}

/** Returns the tier of an environment name; anything outside the three shapes throws. */
export function parseEnvName(name: string): ParsedEnv {
  if (SANDBOX_ENV_PATTERN.test(name)) return { tier: 'sandbox', name }
  if (PREVIEW_ENV_PATTERN.test(name)) return { tier: 'preview', name }
  if (CD_ENV_PATTERN.test(name)) {
    const reserved = reservedNameMessage(name)
    if (reserved) throw new Error(`Invalid environment name: ${reserved}`)
    return { tier: 'cd', name }
  }
  throw new Error(`Invalid environment name "${name}": expected a CD name (^[a-z][a-z0-9]*$), sb-<user> or pr-<n>`)
}
