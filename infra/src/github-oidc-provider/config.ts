import { z } from 'zod'

export const accountSchema = z.string().regex(/^\d{12}$/, 'expected a 12-digit AWS account id')
export const regionSchema = z.string().regex(/^[a-z]{2}(-[a-z]+)+-\d$/)

export const githubOidcProviderConfigSchema = z.strictObject({
  account: accountSchema,
  region: regionSchema,
})

export type GithubOidcProviderConfig = z.infer<typeof githubOidcProviderConfigSchema>
