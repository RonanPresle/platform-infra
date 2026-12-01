import { z } from 'zod'
import { accountSchema } from '../github-oidc-provider/config.ts'

export const authConfigSchema = z.object({
  account: accountSchema,
  region: z.string(),
})
