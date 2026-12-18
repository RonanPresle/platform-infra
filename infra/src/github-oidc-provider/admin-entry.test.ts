import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const bin = (name: string) => readFileSync(fileURLToPath(new URL(`../../bin/${name}`, import.meta.url)), 'utf8')

describe('github oidc provider entry point', () => {
  it('is not part of the CD app', () => {
    expect(bin('platform.ts')).not.toMatch(/github-oidc-provider/)
    expect(bin('platform.ts')).not.toMatch(/GithubOidcProviderStack/)
  })

  it('is synthesized by the admin app', () => {
    expect(bin('admin.ts')).toMatch(/new GithubOidcProviderStack/)
  })
})
