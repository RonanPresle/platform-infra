import { z } from 'zod'
import { accountSchema, regionSchema } from '../github-oidc-provider/config.ts'

export const authConfigSchema = z.object({
  account: accountSchema,
  region: regionSchema,
})
