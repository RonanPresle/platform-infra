import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'vitest'

const infraDir = fileURLToPath(new URL('../..', import.meta.url))

// Unit tests on Template.fromStack skip the CloudFormation schema validation that `cdk synth` runs
// (e.g. F3018 on the Guard Hook TargetFilters), so run the real synth of each entry point.
describe.each(['admin', 'platform'])('real cdk synth of bin/%s.ts', (entry) => {
  it('succeeds', { timeout: 180_000 }, () => {
    const out = mkdtempSync(join(tmpdir(), `synth-${entry}-`))
    try {
      execFileSync('pnpm', ['cdk', 'synth', '-q', '-a', `node bin/${entry}.ts`, '-c', 'env=dev', '--output', out], {
        cwd: infraDir,
        stdio: 'pipe',
        env: { ...process.env, CDK_DEFAULT_ACCOUNT: process.env.CDK_DEFAULT_ACCOUNT ?? '123456789012', CDK_DEFAULT_REGION: process.env.CDK_DEFAULT_REGION ?? 'eu-west-3' },
      })
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
})
