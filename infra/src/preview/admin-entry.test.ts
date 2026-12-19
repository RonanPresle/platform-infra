import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const bin = (name: string) => readFileSync(fileURLToPath(new URL(`../../bin/${name}`, import.meta.url)), 'utf8')

describe('admin-only preview stack entry point', () => {
  it('is not part of the CD app', () => {
    expect(bin('platform.ts')).not.toMatch(/preview\/stack/)
    expect(bin('platform.ts')).not.toMatch(/PreviewStack/)
  })

  it('is synthesized by the admin app with the standard bootstrap', () => {
    const admin = bin('admin.ts')
    expect(admin).toMatch(/new PreviewStack/)
    expect(admin).toMatch(/synthesizer: adminSynthesizer\(\)/)
  })
})
