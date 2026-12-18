import { fileURLToPath } from 'node:url'
import { loadConfig, type Environment } from '../config.ts'
import { createRealReposConfigSchema, platformConfigSchema, type RepoConfig } from '../repos/config.ts'

/** A repo with a `cd` block for the platform environment, as the admin CD stack reads it. */
export interface CdRepo {
  readonly owner: string
  readonly ownerId: string
  readonly repo: string
  readonly repoId: string
  readonly resourceTypes: readonly string[]
}

export interface CdConfig {
  readonly env: Environment
  readonly account: string
  readonly region: string
  readonly repos: CdRepo[]
}

/** Loads `config/platform/` and `config/repos/`, and keeps the repos whose `cd` block lists the platform environment. */
export function loadCdConfig(env: string | undefined, configRoot = fileURLToPath(new URL('../../config', import.meta.url))): CdConfig {
  const platform = loadConfig(env, `${configRoot}/platform`, platformConfigSchema)
  const { repos } = loadConfig(env, `${configRoot}/repos`, createRealReposConfigSchema(platform.env))
  const cdRepos = repos
    .filter((r: RepoConfig) => r.cd?.some((e) => e.environment === platform.env))
    .map(({ owner, ownerId, repo, repoId, resourceTypes }) => ({ owner, ownerId, repo, repoId, resourceTypes }))
  return { env: platform.env, account: platform.account, region: platform.region, repos: cdRepos }
}
