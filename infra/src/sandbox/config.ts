import { fileURLToPath } from 'node:url'
import { loadConfig, type Environment } from '../config.ts'
import { createRealReposConfigSchema, platformConfigSchema, type RepoConfig } from '../repos/config.ts'

/** A repo with a `sandbox` block, as the admin sandbox stack reads it. */
export interface SandboxRepo {
  readonly owner: string
  readonly ownerId: string
  readonly repo: string
  readonly repoId: string
  readonly resourceTypes: readonly string[]
}

export interface SandboxConfig {
  readonly env: Environment
  readonly account: string
  readonly region: string
  readonly sandboxUsers: readonly string[]
  readonly repos: SandboxRepo[]
}

/** Loads `config/platform/` and `config/repos/`, and keeps the repos that enable the sandbox tier. */
export function loadSandboxConfig(env: string | undefined, configRoot = fileURLToPath(new URL('../../config', import.meta.url))): SandboxConfig {
  const platform = loadConfig(env, `${configRoot}/platform`, platformConfigSchema)
  const { repos } = loadConfig(env, `${configRoot}/repos`, createRealReposConfigSchema(platform.env))
  const sandboxRepos = repos
    .filter((r: RepoConfig) => r.sandbox !== undefined)
    .map(({ owner, ownerId, repo, repoId, resourceTypes }) => ({ owner, ownerId, repo, repoId, resourceTypes }))
  return { env: platform.env, account: platform.account, region: platform.region, sandboxUsers: platform.sandboxUsers, repos: sandboxRepos }
}
