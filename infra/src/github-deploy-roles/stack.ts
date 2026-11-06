import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib'
import {
  OidcProviderNative,
  PolicyDocument,
  PolicyStatement,
  Role,
  WebIdentityPrincipal,
} from 'aws-cdk-lib/aws-iam'
import type { Construct } from 'constructs'
import type { Environment } from '../config.ts'
import type { GithubDeployRolesConfig, GithubDeployTrustRole } from './config.ts'

const GITHUB_OIDC_HOST = 'token.actions.githubusercontent.com'

export interface GithubDeployRolesStackProps extends StackProps {
  readonly config: GithubDeployRolesConfig & { env: Environment }
}

function subject(role: GithubDeployTrustRole): string {
  const { owner, ownerId, repo, repoId, environment, ref } = role
  return `repo:${owner}@${ownerId}/${repo}@${repoId}:environment:${environment}:ref:${ref}`
}

export class GithubDeployRolesStack extends Stack {
  constructor(scope: Construct, id: string, props: GithubDeployRolesStackProps) {
    const { account, region, roles } = props.config
    super(scope, id, { ...props, env: { account, region } })
    const provider = OidcProviderNative.fromOidcProviderArn(
      this,
      'GithubOidcProvider',
      `arn:aws:iam::${account}:oidc-provider/${GITHUB_OIDC_HOST}`,
    )
    for (const role of roles) {
      const deployRole = new Role(this, role.roleName, {
        roleName: role.roleName,
        assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, {
          StringEquals: {
            [`${GITHUB_OIDC_HOST}:aud`]: 'sts.amazonaws.com',
            [`${GITHUB_OIDC_HOST}:sub`]: role.trust === 'deploy' ? subject(role) : '',
          },
        }),
        inlinePolicies: {
          AssumeCdkBootstrapRoles: new PolicyDocument({
            statements: [
              new PolicyStatement({
                actions: ['sts:AssumeRole'],
                resources: [`arn:aws:iam::${account}:role/cdk-hnb659fds-*`],
              }),
            ],
          }),
        },
      })
      new CfnOutput(this, `${role.roleName}-Arn`, { value: deployRole.roleArn })
    }
  }
}
