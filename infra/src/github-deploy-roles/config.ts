import { z } from 'zod'
import { accountSchema } from '../github-oidc-provider/config.ts'

const githubIdSchema = z.string().regex(/^\d+$/, 'expected a numeric GitHub id')

const roleSchema = z.strictObject({
  owner: z.string(),
  ownerId: githubIdSchema,
  repo: z.string(),
  repoId: githubIdSchema,
  environment: z.string(),
  ref: z.string(),
  roleName: z.string(),
})

export const githubDeployRolesConfigSchema = z.strictObject({
  account: accountSchema,
  region: z.string(),
  roles: z.array(roleSchema),
})

export type GithubDeployRolesConfig = z.infer<typeof githubDeployRolesConfigSchema>
export type GithubDeployRole = z.infer<typeof roleSchema>
