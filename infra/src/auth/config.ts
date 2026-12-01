import { z } from 'zod'
import { accountSchema, regionSchema } from '../github-oidc-provider/config.ts'

export const authConfigSchema = z.strictObject({
  account: accountSchema,
  region: regionSchema,
})

export type AuthConfig = z.infer<typeof authConfigSchema>
