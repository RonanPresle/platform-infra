import { z } from 'zod'
import { accountSchema, regionSchema } from '../github-oidc-provider/config.ts'

export const authConfigSchema = z.strictObject({
  account: accountSchema,
  region: regionSchema,
  domainPrefix: z.string().min(1).max(63),
})

export type AuthConfig = z.infer<typeof authConfigSchema>
