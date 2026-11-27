import { App, Stack } from 'aws-cdk-lib'
import { describe, expect, it } from 'vitest'
import { parseBootstrapFlag, platformSynthesizer } from './synthesizer.ts'

describe('parseBootstrapFlag', () => {
  it('returns false when undefined', () => {
    expect(parseBootstrapFlag(undefined)).toBe(false)
  })

  it('returns false for false and "false"', () => {
    expect(parseBootstrapFlag(false)).toBe(false)
    expect(parseBootstrapFlag('false')).toBe(false)
  })

  it('returns true for true and "true"', () => {
    expect(parseBootstrapFlag(true)).toBe(true)
    expect(parseBootstrapFlag('true')).toBe(true)
  })

  it('throws on invalid values', () => {
    expect(() => parseBootstrapFlag('yes')).toThrow('Invalid bootstrap flag "yes": expected true or false')
    expect(() => parseBootstrapFlag(1)).toThrow('Invalid bootstrap flag "1": expected true or false')
  })
})

function synthArtifact(bootstrap?: boolean) {
  const app = new App()
  const stack = new Stack(app, 'test', {
    env: { account: '111111111111', region: 'ca-central-1' },
    synthesizer: platformSynthesizer('dev', bootstrap),
  })
  return app.synth().getStackArtifact(stack.artifactId)
}

describe('platformSynthesizer', () => {
  it('uses the scoped cdk deploy role by default', () => {
    expect(synthArtifact().assumeRoleArn).toBe(
      'arn:${AWS::Partition}:iam::111111111111:role/dev-platform-infra-cdk-deploy',
    )
  })

  it('uses the scoped cfn execution role by default', () => {
    expect(synthArtifact().cloudFormationExecutionRoleArn).toBe(
      'arn:${AWS::Partition}:iam::111111111111:role/dev-platform-infra-cfn-exec',
    )
  })

  it('keeps the default cdk lookup role', () => {
    expect(synthArtifact().lookupRole?.arn).toBe(
      'arn:${AWS::Partition}:iam::111111111111:role/cdk-hnb659fds-lookup-role-111111111111-ca-central-1',
    )
  })

  it('uses the default cdk bootstrap roles when bootstrap is true', () => {
    const artifact = synthArtifact(true)
    expect(artifact.assumeRoleArn).toBe(
      'arn:${AWS::Partition}:iam::111111111111:role/cdk-hnb659fds-deploy-role-111111111111-ca-central-1',
    )
    expect(artifact.cloudFormationExecutionRoleArn).toBe(
      'arn:${AWS::Partition}:iam::111111111111:role/cdk-hnb659fds-cfn-exec-role-111111111111-ca-central-1',
    )
  })
})
