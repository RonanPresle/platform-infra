import { z } from 'zod'

export const accountSchema = z.string().regex(/^\d{12}$/, 'expected a 12-digit AWS account id')

export const githubOidcProviderConfigSchema = z.strictObject({
  account: accountSchema,
  region: z.string(),
})

export type GithubOidcProviderConfig = z.infer<typeof githubOidcProviderConfigSchema>
