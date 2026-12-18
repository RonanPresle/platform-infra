import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib'
import {
  OidcProviderNative,
  PolicyDocument,
  PolicyStatement,
  Role,
  WebIdentityPrincipal,
  type IPrincipal,
} from 'aws-cdk-lib/aws-iam'
import type { Construct } from 'constructs'
import type { Environment } from '../config.ts'
import { commonWorkflowRef, GITHUB_OIDC_HOST } from '../github-oidc.ts'
import type { GithubDeployRole, GithubDeployRolesConfig } from './config.ts'

// Default qualifier used by AWS CDK bootstrap stacks when none is customized.
const CDK_BOOTSTRAP_QUALIFIER = 'hnb659fds'

export interface GithubDeployRolesStackProps extends StackProps {
  readonly config: GithubDeployRolesConfig & { env: Environment }
}

function repoClaim(role: GithubDeployRole): string {
  return `repo:${role.owner}@${role.ownerId}/${role.repo}@${role.repoId}`
}

function subjectConditions(role: GithubDeployRole): Record<string, Record<string, unknown>> {
  const aud = { [`${GITHUB_OIDC_HOST}:aud`]: 'sts.amazonaws.com' }
  const sub = `${GITHUB_OIDC_HOST}:sub`
  const repo = repoClaim(role)
  if (role.trust === 'diff') {
    const workflow = commonWorkflowRef('cdk-diff.yml')
    return {
      StringEquals: aud,
      StringLike: {
        [sub]: [
          `${repo}:pull_request:ref:refs/pull/*/merge:${workflow}`,
          `${repo}:ref:refs/heads/main:ref:refs/heads/main:${workflow}`,
        ],
      },
    }
  }
  const workflow = commonWorkflowRef('cd.yml')
  return {
    StringEquals: {
      ...aud,
      [sub]: `${repo}:environment:${role.environment}:ref:${role.ref}:${workflow}`,
    },
  }
}

const roleArn = (account: string, name: string) => `arn:aws:iam::${account}:role/${name}`
const bootstrapRoleArn = (account: string, region: string, role: string) =>
  roleArn(account, `cdk-${CDK_BOOTSTRAP_QUALIFIER}-${role}-role-${account}-${region}`)

function assumeRolePolicy(sid: string, ...resources: string[]): Record<string, PolicyDocument> {
  return {
    [sid]: new PolicyDocument({
      statements: [new PolicyStatement({ sid, actions: ['sts:AssumeRole'], resources })],
    }),
  }
}

function inlinePolicies(
  role: GithubDeployRole,
  account: string,
  region: string,
): Record<string, PolicyDocument> {
  if (role.trust === 'diff') {
    return assumeRolePolicy('AssumeCdkLookupRole', bootstrapRoleArn(account, region, 'lookup'))
  }
  return assumeRolePolicy(
    'AssumeCdkBootstrapRoles',
    bootstrapRoleArn(account, region, 'deploy'),
    bootstrapRoleArn(account, region, 'file-publishing'),
    bootstrapRoleArn(account, region, 'image-publishing'),
    bootstrapRoleArn(account, region, 'lookup'),
  )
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
    const addRole = (roleName: string, assumedBy: IPrincipal, policies: Record<string, PolicyDocument>) => {
      const created = new Role(this, roleName, { roleName, assumedBy, inlinePolicies: policies })
      new CfnOutput(this, `${roleName}-Arn`, { value: created.roleArn })
    }
    for (const role of roles) {
      addRole(role.roleName, new WebIdentityPrincipal(provider.oidcProviderArn, subjectConditions(role)), inlinePolicies(role, account, region))
    }
  }
}
