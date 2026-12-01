import { RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib'
import { AccountRecovery, Mfa, UserPool } from 'aws-cdk-lib/aws-cognito'
import type { Construct } from 'constructs'
import type { Environment } from '../config.ts'
import type { AuthConfig } from './config.ts'

export interface AuthStackProps extends StackProps {
  readonly config: AuthConfig & { env: Environment }
}

export class AuthStack extends Stack {
  readonly userPool: UserPool

  constructor(scope: Construct, id: string, props: AuthStackProps) {
    const { account, region, env } = props.config
    super(scope, id, { ...props, env: { account, region } })
    this.userPool = new UserPool(this, 'UserPool', {
      userPoolName: `${env}-shared-auth`,
      signInAliases: { email: true },
      autoVerify: { email: true },
      selfSignUpEnabled: false,
      passwordPolicy: {
        minLength: 12,
        requireLowercase: true,
        requireUppercase: true,
        requireDigits: true,
        requireSymbols: true,
      },
      // Non-production exception: MFA is disabled for now.
      mfa: Mfa.OFF,
      accountRecovery: AccountRecovery.EMAIL_ONLY,
      removalPolicy: RemovalPolicy.RETAIN,
    })
  }
}
