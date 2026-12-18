import { CfnOutput, RemovalPolicy, Stack, type StackProps } from 'aws-cdk-lib'
import { OidcProviderNative } from 'aws-cdk-lib/aws-iam'
import type { Construct } from 'constructs'
import type { Environment } from '../config.ts'
import type { GithubOidcProviderConfig } from './config.ts'

export const githubOidcProviderStackId = (env: Environment): string => `${env}-platform-infra-github-oidc-provider`

export interface GithubOidcProviderStackProps extends StackProps {
  readonly config: GithubOidcProviderConfig & { env: Environment }
}

export class GithubOidcProviderStack extends Stack {
  constructor(scope: Construct, id: string, props: GithubOidcProviderStackProps) {
    const { account, region } = props.config
    super(scope, id, { ...props, env: { account, region } })
    const provider = new OidcProviderNative(this, 'GithubOidcProvider', {
      url: 'https://token.actions.githubusercontent.com',
      clientIds: ['sts.amazonaws.com'],
    })
    provider.applyRemovalPolicy(RemovalPolicy.RETAIN)
    new CfnOutput(this, 'GithubOidcProviderArn', { value: provider.oidcProviderArn })
  }
}
