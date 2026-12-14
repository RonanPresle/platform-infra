import { z } from 'zod'
import { accountSchema, regionSchema } from '../github-oidc-provider/config.ts'
import { PREVIEW_CATALOG } from './catalog/index.ts'

const githubIdSchema = z.string().regex(/^\d+$/, 'expected a numeric GitHub id')

const RESERVED_NAMES = ['preview', 'sandbox']
const RESERVED_PREFIXES = ['pr-', 'sb-']

function reservedMessage(name: string): string | undefined {
  if (RESERVED_NAMES.includes(name)) return `"${name}" is reserved`
  const prefix = RESERVED_PREFIXES.find((p) => name.startsWith(p))
  if (prefix) return `"${name}" uses the reserved prefix "${prefix}"`
  return undefined
}

function nameSchemaFor(charset: RegExp, description: string) {
  return z
    .string()
    .regex(charset, `expected ${description}`)
    .superRefine((name, ctx) => {
      const message = reservedMessage(name)
      if (message) ctx.addIssue({ code: 'custom', message })
    })
}

/** Names land in IAM patterns and regexes: no wildcard, dot or other special character may get through. */
const repoNameSchema = nameSchemaFor(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'lowercase letters, digits and single dashes')
/** GitHub owner logins are case-insensitive alphanumerics and single dashes. */
const ownerNameSchema = nameSchemaFor(/^[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/, 'letters, digits and single dashes')

/** Builds the schema against a catalog's keys; the default export uses the real catalog. */
export function createPreviewConfigSchema(catalogKeys: readonly string[]) {
  const repoSchema = z.strictObject({
    owner: ownerNameSchema,
    ownerId: githubIdSchema,
    repo: repoNameSchema,
    repoId: githubIdSchema,
    preview: z.strictObject({
      resourceTypes: z.array(z.string().refine((t) => catalogKeys.includes(t), 'unknown resource type: not in the catalog')),
    }),
  })

  return z.strictObject({
    account: accountSchema,
    region: regionSchema,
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

export const previewConfigSchema = createPreviewConfigSchema(Object.keys(PREVIEW_CATALOG))
export type PreviewConfig = z.infer<typeof previewConfigSchema>
