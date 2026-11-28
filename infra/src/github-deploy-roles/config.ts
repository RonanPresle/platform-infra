import { z } from 'zod'
import { accountSchema, regionSchema } from '../github-oidc-provider/config.ts'

const githubIdSchema = z.string().regex(/^\d+$/, 'expected a numeric GitHub id')

const repoFields = {
  owner: z.string(),
  ownerId: githubIdSchema,
  repo: z.string(),
  repoId: githubIdSchema,
  roleName: z.string(),
}

const deployRoleSchema = z.strictObject({
  trust: z.literal('deploy'),
  scope: z.literal('platform-infra').optional(),
  ...repoFields,
  environment: z.string(),
  ref: z.string(),
})

const diffRoleSchema = z.strictObject({
  trust: z.literal('diff'),
  ...repoFields,
})

const roleSchema = z.discriminatedUnion('trust', [deployRoleSchema, diffRoleSchema])

export const githubDeployRolesConfigSchema = z.strictObject({
  account: accountSchema,
  region: regionSchema,
  roles: z.array(roleSchema).superRefine((roles, ctx) => {
    const seen = new Set<string>()
    for (const [index, role] of roles.entries()) {
      if (seen.has(role.roleName)) {
        ctx.addIssue({
          code: 'custom',
          path: [index, 'roleName'],
          message: `duplicate roleName "${role.roleName}"`,
        })
      } else {
        seen.add(role.roleName)
      }
    }
  }),
})

export type GithubDeployRolesConfig = z.infer<typeof githubDeployRolesConfigSchema>
export type GithubDeployRole = z.infer<typeof roleSchema>
