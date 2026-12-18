import { DefaultStackSynthesizer } from 'aws-cdk-lib'
import type { Environment } from './config.ts'
import { platformInfraCdkDeployRoleName, platformInfraCfnExecRoleName } from './github-deploy-roles/stack.ts'

export function parseBootstrapFlag(value: unknown): boolean {
  if (value === undefined || value === false || value === 'false') return false
  if (value === true || value === 'true') return true
  throw new Error(`Invalid bootstrap flag "${String(value)}": expected true or false`)
}

export function platformSynthesizer(env: Environment, bootstrap = false): DefaultStackSynthesizer {
  if (bootstrap) return new DefaultStackSynthesizer()
  return new DefaultStackSynthesizer({
    deployRoleArn: `arn:\${AWS::Partition}:iam::\${AWS::AccountId}:role/${platformInfraCdkDeployRoleName(env)}`,
    cloudFormationExecutionRole: `arn:\${AWS::Partition}:iam::\${AWS::AccountId}:role/${platformInfraCfnExecRoleName(env)}`,
  })
}

/** Synthesizer of the admin (tier 0) app: always the standard bootstrap, and no lookup role for stack operations. */
export function adminSynthesizer(): DefaultStackSynthesizer {
  return new DefaultStackSynthesizer({ useLookupRoleForStackOperations: false })
}
