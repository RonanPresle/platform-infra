import { z } from 'zod'
import { accountSchema, regionSchema } from '../github-oidc-provider/config.ts'

const domainPrefixSchema = z
  .string()
  .regex(
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
    'must be 1-63 lowercase alphanumeric characters or hyphens, without leading or trailing hyphens',
  )
  .refine(
    (value) => !/(?:aws|amazon|cognito)/.test(value),
    'must not contain reserved substrings: aws, amazon, or cognito',
  )

const groupNameSchema = z.string().min(1).max(128).regex(/^\S+$/, 'must not contain whitespace')

export const authConfigSchema = z.strictObject({
  account: accountSchema,
  region: regionSchema,
  domainPrefix: domainPrefixSchema,
  groups: z.array(groupNameSchema),
})

export type AuthConfig = z.infer<typeof authConfigSchema>
