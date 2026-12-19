import { CfnOutput, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib'
import {
  AccountRecovery,
  CfnUserPoolGroup,
  ManagedLoginVersion,
  Mfa,
  UserPool,
  type UserPoolDomain,
} from 'aws-cdk-lib/aws-cognito'
import { StringParameter } from 'aws-cdk-lib/aws-ssm'
import type { Construct } from 'constructs'
import type { Environment } from '../config.ts'
import { type AuthPool, authPoolName, authPoolSsmPrefix } from './pools.ts'
import type { AuthConfig } from './config.ts'

export interface AuthStackProps extends StackProps {
  readonly config: AuthConfig & { env: Environment }
  /** Which pool this stack is: sets the pool name and the SSM prefix. */
  readonly pool: AuthPool
}

export class AuthStack extends Stack {
  readonly userPool: UserPool
  readonly userPoolDomain: UserPoolDomain

  constructor(scope: Construct, id: string, props: AuthStackProps) {
    const { account, region, domainPrefix, groups, env } = props.config
    super(scope, id, { ...props, env: { account, region } })
    const poolName = authPoolName(env, props.pool)
    const ssmPrefix = authPoolSsmPrefix(env, props.pool)
    this.userPool = new UserPool(this, 'UserPool', {
      userPoolName: poolName,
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
    this.userPoolDomain = this.userPool.addDomain('Domain', {
      cognitoDomain: { domainPrefix },
      managedLoginVersion: ManagedLoginVersion.NEWER_MANAGED_LOGIN,
    })
    for (const group of groups) {
      new CfnUserPoolGroup(this.userPool, `Group-${group}`, {
        userPoolId: this.userPool.userPoolId,
        groupName: group,
      })
    }
    const domainHost = `${this.userPoolDomain.domainName}.auth.${region}.amazoncognito.com`
    new StringParameter(this, 'UserPoolIdParameter', {
      parameterName: `${ssmPrefix}/user-pool-id`,
      stringValue: this.userPool.userPoolId,
    })
    new StringParameter(this, 'UserPoolDomainParameter', {
      parameterName: `${ssmPrefix}/domain`,
      stringValue: domainHost,
    })
    new CfnOutput(this, 'UserPoolId', { value: this.userPool.userPoolId })
    new CfnOutput(this, 'UserPoolDomain', { value: domainHost })
  }
}
