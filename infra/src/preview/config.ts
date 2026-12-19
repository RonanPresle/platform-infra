import { fileURLToPath } from 'node:url'
import { loadConfig, type Environment } from '../config.ts'
import { createRealReposConfigSchema, platformConfigSchema, type RepoConfig } from '../repos/config.ts'

/** A repo that opted in to previews, as the admin preview stack reads it. */
export interface PreviewRepo {
  readonly owner: string
  readonly ownerId: string
  readonly repo: string
  readonly repoId: string
  readonly resourceTypes: readonly string[]
}

export interface PreviewConfig {
  readonly env: Environment
  readonly account: string
  readonly region: string
  readonly repos: PreviewRepo[]
}

/** Loads `config/platform/` and `config/repos/`, and keeps the repos with a `preview` block. */
export function loadPreviewConfig(env: string | undefined, configRoot = fileURLToPath(new URL('../../config', import.meta.url))): PreviewConfig {
  const platform = loadConfig(env, `${configRoot}/platform`, platformConfigSchema)
  const { repos } = loadConfig(env, `${configRoot}/repos`, createRealReposConfigSchema(platform.env))
  const previewRepos = repos
    .filter((r: RepoConfig) => r.preview !== undefined)
    .map(({ owner, ownerId, repo, repoId, resourceTypes }) => ({ owner, ownerId, repo, repoId, resourceTypes }))
  return { env: platform.env, account: platform.account, region: platform.region, repos: previewRepos }
}
