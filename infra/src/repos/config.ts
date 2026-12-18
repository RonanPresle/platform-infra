import { z } from 'zod'
import { accountSchema, regionSchema } from '../github-oidc-provider/config.ts'
import { PREVIEW_CATALOG } from '../preview/catalog/index.ts'
import { parseEnvName, reservedNameMessage, SANDBOX_USER_PATTERN } from '../tiers.ts'

const githubIdSchema = z.string().regex(/^\d+$/, 'expected a numeric GitHub id')

function nameSchemaFor(charset: RegExp, description: string) {
  return z
    .string()
    .regex(charset, `expected ${description}`)
    .superRefine((name, ctx) => {
      const message = reservedNameMessage(name)
      if (message) ctx.addIssue({ code: 'custom', message })
    })
}

/** Names land in IAM patterns and regexes: no wildcard, dot or other special character may get through. */
const repoNameSchema = nameSchemaFor(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'lowercase letters, digits and single dashes')
/** GitHub owner logins are case-insensitive alphanumerics and single dashes. */
const ownerNameSchema = nameSchemaFor(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/, 'letters, digits and single dashes')

/** Config of the platform environment (`config/platform/`): where it lives and who may have a sandbox. */
export const platformConfigSchema = z.strictObject({
  account: accountSchema,
  region: regionSchema,
  sandboxUsers: z.array(z.string().regex(SANDBOX_USER_PATTERN, 'expected 1 to 8 lowercase letters or digits')),
})
export type PlatformConfig = z.infer<typeof platformConfigSchema>

/**
 * Builds the schema of `config/repos/` against a catalog's keys and the platform environment;
 * the default export uses the real catalog.
 */
export function createReposConfigSchema(catalogKeys: readonly string[], platformEnv: string) {
  const tierEnvSchema = z.strictObject({
    environment: z.string().superRefine((environment, ctx) => {
      if (environment !== platformEnv) {
        ctx.addIssue({ code: 'custom', message: `environment "${environment}" is not the platform environment "${platformEnv}"` })
        return
      }
      try {
        if (parseEnvName(environment).tier !== 'cd') throw new Error(`"${environment}" is not a CD environment name`)
      } catch (error) {
        ctx.addIssue({ code: 'custom', message: (error as Error).message })
      }
    }),
  })

  const repoSchema = z.strictObject({
    owner: ownerNameSchema,
    ownerId: githubIdSchema,
    repo: repoNameSchema,
    repoId: githubIdSchema,
    resourceTypes: z.array(z.string().refine((t) => catalogKeys.includes(t), 'unknown resource type: not in the catalog')),
    cd: z.array(tierEnvSchema).optional(),
    diff: z.array(tierEnvSchema).optional(),
    sandbox: z.strictObject({}).optional(),
    preview: z.strictObject({}).optional(),
  })

  return z.strictObject({
    repos: z.array(repoSchema).superRefine((repos, ctx) => {
      for (const [i, a] of repos.entries()) {
        for (const [j, b] of repos.entries()) {
          if (i === j) continue
          if (j < i && a.repo === b.repo) {
            ctx.addIssue({ code: 'custom', path: [i, 'repo'], message: `duplicate repo "${a.repo}"` })
          } else if (a.repo !== b.repo && `-${a.repo}-`.includes(`-${b.repo}-`)) {
            ctx.addIssue({
              code: 'custom',
              path: [i, 'repo'],
              message: `repo "${a.repo}" collides with "${b.repo}": one name must not appear inside the other between dashes`,
            })
          }
        }
      }
    }),
  })
}

export const createRealReposConfigSchema = (platformEnv: string) => createReposConfigSchema(Object.keys(PREVIEW_CATALOG), platformEnv)
export type ReposConfig = z.infer<ReturnType<typeof createReposConfigSchema>>
export type RepoConfig = ReposConfig['repos'][number]
