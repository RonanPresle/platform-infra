import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { App, FileAssetPackaging, Stack } from 'aws-cdk-lib'
import { describe, expect, it } from 'vitest'
import { platformSynthesizer } from './synthesizer.ts'

function synthArtifact() {
  const app = new App()
  const stack = new Stack(app, 'test', {
    env: { account: '111111111111', region: 'ca-central-1' },
    synthesizer: platformSynthesizer({ env: 'dev', account: '111111111111', region: 'ca-central-1' }),
  })
  return app.synth().getStackArtifact(stack.artifactId)
}

const role = (name: string) => `arn:\${AWS::Partition}:iam::111111111111:role/dev-platform-infra-${name}`

describe('platformSynthesizer', () => {
  it('uses platform-infra\'s own chain roles', () => {
    const artifact = synthArtifact()
    expect(artifact.assumeRoleArn).toBe(role('cdk-deploy'))
    expect(artifact.cloudFormationExecutionRoleArn).toBe(role('cfn-exec'))
  })

  it('publishes assets with the file-publish role to the CD bucket under platform-infra/', () => {
    const app = new App()
    const stack = new Stack(app, 'test', {
      env: { account: '111111111111', region: 'ca-central-1' },
      synthesizer: platformSynthesizer({ env: 'dev', account: '111111111111', region: 'ca-central-1' }),
    })
    const location = stack.synthesizer.addFileAsset({ fileName: 'asset.txt', packaging: FileAssetPackaging.FILE, sourceHash: 'abc123' })
    expect(location.bucketName).toBe('dev-platform-infra-cd-assets-111111111111-cac1')
    expect(location.objectKey).toBe('platform-infra/abc123.txt')
    const assembly = app.synth()
    const assets = readFileSync(join(assembly.directory, `${stack.artifactId}.assets.json`), 'utf8')
    expect(assets).toContain(role('file-publish'))
  })

  it('has no lookup role and never names an hnb659fds role', () => {
    const artifact = synthArtifact()
    expect(artifact.lookupRole).toBeUndefined()
    expect(JSON.stringify(artifact.assembly.manifest)).not.toContain('hnb659fds-')
  })
})
