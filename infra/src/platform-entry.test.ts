import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const infraDir = fileURLToPath(new URL('..', import.meta.url))
const bin = readFileSync(join(infraDir, 'bin/platform.ts'), 'utf8')

describe('platform (CD) app entry point', () => {
  it('has no bootstrap mode and no roles or shared auth stack', () => {
    expect(bin).not.toMatch(/bootstrap/i)
    expect(bin).not.toMatch(/GithubDeployRolesStack|stackName\(/)
  })

  it('synthesizes only the three auth pool stacks, on the scoped chain', () => {
    const out = mkdtempSync(join(tmpdir(), 'platform-entry-'))
    try {
      execFileSync('pnpm', ['cdk', 'synth', '-q', '-c', 'env=dev', '--output', out], { cwd: infraDir, stdio: 'pipe' })
      const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'))
      const stacks = Object.entries<any>(manifest.artifacts).filter(([, a]) => a.type === 'aws:cloudformation:stack')
      expect(stacks.map(([id]) => id).sort()).toEqual(['dev-platform-infra-auth', 'dev-platform-infra-preview-auth', 'dev-platform-infra-sandbox-auth'])
      const props = stacks[0][1].properties
      expect(props.assumeRoleArn).toContain('role/dev-platform-infra-cdk-deploy')
      expect(props.cloudFormationExecutionRoleArn).toContain('role/dev-platform-infra-cfn-exec')
      expect(props.lookupRole).toBeUndefined()
      expect(props.stackTemplateAssetObjectUrl).toMatch(/^s3:\/\/dev-platform-infra-cd-assets-\d+-cac1\/platform-infra\//)
      const assets = readdirSync(out).find((f) => f.endsWith('.assets.json'))!
      expect(readFileSync(join(out, assets), 'utf8')).toContain('role/dev-platform-infra-file-publish')
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  }, 120_000)
})
