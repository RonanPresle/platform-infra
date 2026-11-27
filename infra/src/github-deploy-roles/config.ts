import { z } from 'zod'
import { accountSchema } from '../github-oidc-provider/config.ts'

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
  region: z.string(),
  roles: z.array(roleSchema),
})

export type GithubDeployRolesConfig = z.infer<typeof githubDeployRolesConfigSchema>
export type GithubDeployRole = z.infer<typeof roleSchema>
