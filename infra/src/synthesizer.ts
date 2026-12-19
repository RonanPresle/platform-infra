import { DefaultStackSynthesizer } from 'aws-cdk-lib'
import type { Environment } from './config.ts'
import { cdRoleName } from './cd/chain.ts'
import { PLATFORM_REPO, tierAssetBucketName, type ChainRole } from './tier-naming.ts'

export interface PlatformSynthesizerTarget {
  readonly env: Environment
  readonly account: string
  readonly region: string
}

/**
 * Synthesizer of the platform (CD) app: platform-infra's own tier 1a chain, its prefix of the CD asset bucket,
 * and no lookup role. Never the hnb659fds bootstrap roles.
 */
export function platformSynthesizer({ env, account, region }: PlatformSynthesizerTarget): DefaultStackSynthesizer {
  const role = (name: ChainRole) => `arn:\${AWS::Partition}:iam::\${AWS::AccountId}:role/${cdRoleName(env, PLATFORM_REPO, name)}`
  return new DefaultStackSynthesizer({
    deployRoleArn: role('cdk-deploy'),
    cloudFormationExecutionRole: role('cfn-exec'),
    fileAssetPublishingRoleArn: role('file-publish'),
    fileAssetsBucketName: tierAssetBucketName(env, 'cd', account, region),
    bucketPrefix: `${PLATFORM_REPO}/`,
    useLookupRoleForStackOperations: false,
    // The chain roles cannot read the hnb659fds version parameter.
    generateBootstrapVersionRule: false,
  })
}

/** Synthesizer of the admin (tier 0) app: always the standard bootstrap, and no lookup role for stack operations. */
export function adminSynthesizer(): DefaultStackSynthesizer {
  return new DefaultStackSynthesizer({ useLookupRoleForStackOperations: false })
}
