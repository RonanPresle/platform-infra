import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib'
import {
  AccountPrincipal,
  OidcProviderNative,
  PolicyDocument,
  PolicyStatement,
  Role,
  ServicePrincipal,
  WebIdentityPrincipal,
} from 'aws-cdk-lib/aws-iam'
import type { Construct } from 'constructs'
import type { Environment } from '../config.ts'
import type { GithubDeployRole, GithubDeployRolesConfig } from './config.ts'

const GITHUB_OIDC_HOST = 'token.actions.githubusercontent.com'
const COMMON_WORKFLOWS_PATH = 'RonanPresle/rpsi-common/.github/workflows'
const COMMON_WORKFLOWS_REF = 'refs/heads/main'

function commonWorkflowRef(workflow: string): string {
  return `job_workflow_ref:${COMMON_WORKFLOWS_PATH}/${workflow}@${COMMON_WORKFLOWS_REF}`
}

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

export function platformInfraCfnExecRoleName(env: Environment): string {
  return `${env}-platform-infra-cfn-exec`
}

export function platformInfraCdkDeployRoleName(env: Environment): string {
  return `${env}-platform-infra-cdk-deploy`
}

function cfnExecPolicy(account: string, env: Environment): PolicyDocument {
  return new PolicyDocument({
    statements: [
      new PolicyStatement({
        actions: [
          'iam:CreateRole', 'iam:DeleteRole', 'iam:GetRole', 'iam:UpdateRole',
          'iam:UpdateRoleDescription', 'iam:UpdateAssumeRolePolicy', 'iam:PutRolePolicy',
          'iam:DeleteRolePolicy', 'iam:GetRolePolicy', 'iam:ListRolePolicies',
          'iam:ListAttachedRolePolicies', 'iam:TagRole', 'iam:UntagRole',
        ],
        resources: [`arn:aws:iam::${account}:role/${env}-*-github-*`],
      }),
      new PolicyStatement({
        actions: [
          'iam:CreateOpenIDConnectProvider', 'iam:DeleteOpenIDConnectProvider',
          'iam:GetOpenIDConnectProvider', 'iam:UpdateOpenIDConnectProviderThumbprint',
          'iam:AddClientIDToOpenIDConnectProvider', 'iam:RemoveClientIDFromOpenIDConnectProvider',
          'iam:TagOpenIDConnectProvider', 'iam:UntagOpenIDConnectProvider',
        ],
        resources: [`arn:aws:iam::${account}:oidc-provider/${GITHUB_OIDC_HOST}`],
      }),
      new PolicyStatement({
        actions: ['iam:GetRole', 'iam:GetRolePolicy', 'iam:ListRolePolicies', 'iam:ListAttachedRolePolicies'],
        resources: [
          `arn:aws:iam::${account}:role/${platformInfraCfnExecRoleName(env)}`,
          `arn:aws:iam::${account}:role/${platformInfraCdkDeployRoleName(env)}`,
        ],
      }),
    ],
  })
}

function cdkDeployPolicy(account: string, region: string, env: Environment): PolicyDocument {
  const assetsBucket = `arn:aws:s3:::cdk-hnb659fds-assets-${account}-${region}`
  return new PolicyDocument({
    statements: [
      new PolicyStatement({
        actions: [
          'cloudformation:CreateChangeSet', 'cloudformation:DeleteChangeSet', 'cloudformation:DeleteStack',
          'cloudformation:DescribeChangeSet', 'cloudformation:DescribeStackEvents', 'cloudformation:DescribeStackResources',
          'cloudformation:DescribeStacks', 'cloudformation:ExecuteChangeSet', 'cloudformation:GetTemplate',
          'cloudformation:ListStackResources',
        ],
        resources: [`arn:aws:cloudformation:${region}:${account}:stack/${env}-shared-*/*`],
      }),
      new PolicyStatement({
        actions: ['iam:PassRole'],
        resources: [`arn:aws:iam::${account}:role/${platformInfraCfnExecRoleName(env)}`],
        conditions: { StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' } },
      }),
      new PolicyStatement({
        actions: ['ssm:GetParameter'],
        resources: [`arn:aws:ssm:${region}:${account}:parameter/cdk-bootstrap/hnb659fds/version`],
      }),
      new PolicyStatement({
        actions: ['s3:GetObject*', 's3:GetBucket*', 's3:List*'],
        resources: [assetsBucket, `${assetsBucket}/*`],
      }),
    ],
  })
}

function assumeRolePolicy(...resources: string[]): PolicyDocument {
  return new PolicyDocument({
    statements: [new PolicyStatement({ actions: ['sts:AssumeRole'], resources })],
  })
}

function inlinePolicies(
  role: GithubDeployRole,
  account: string,
  region: string,
  env: Environment,
): Record<string, PolicyDocument> {
  const lookupRole = `arn:aws:iam::${account}:role/cdk-hnb659fds-lookup-role-${account}-${region}`
  if (role.trust === 'diff') {
    return { AssumeCdkLookupRole: assumeRolePolicy(lookupRole) }
  }
  if (role.scope === 'platform-infra') {
    return {
      AssumeScopedCdkRoles: assumeRolePolicy(
        `arn:aws:iam::${account}:role/cdk-hnb659fds-file-publishing-role-${account}-${region}`,
        lookupRole,
        `arn:aws:iam::${account}:role/${platformInfraCdkDeployRoleName(env)}`,
      ),
    }
  }
  return {
    AssumeCdkBootstrapRoles: assumeRolePolicy(`arn:aws:iam::${account}:role/cdk-hnb659fds-*`),
  }
}

export class GithubDeployRolesStack extends Stack {
  constructor(scope: Construct, id: string, props: GithubDeployRolesStackProps) {
    const { account, region, roles, env } = props.config
    super(scope, id, { ...props, env: { account, region } })
    const provider = OidcProviderNative.fromOidcProviderArn(
      this,
      'GithubOidcProvider',
      `arn:aws:iam::${account}:oidc-provider/${GITHUB_OIDC_HOST}`,
    )
    for (const role of roles) {
      const deployRole = new Role(this, role.roleName, {
        roleName: role.roleName,
        assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, subjectConditions(role)),
        inlinePolicies: inlinePolicies(role, account, region, env),
      })
      new CfnOutput(this, `${role.roleName}-Arn`, { value: deployRole.roleArn })
    }
    if (roles.some((r) => r.trust === 'deploy' && r.scope === 'platform-infra')) {
      const cfnExecRoleName = platformInfraCfnExecRoleName(env)
      const cfnExecRole = new Role(this, cfnExecRoleName, {
        roleName: cfnExecRoleName,
        assumedBy: new ServicePrincipal('cloudformation.amazonaws.com'),
        inlinePolicies: { ManagePlatformInfraIam: cfnExecPolicy(account, env) },
      })
      new CfnOutput(this, `${cfnExecRoleName}-Arn`, { value: cfnExecRole.roleArn })
      const cdkDeployRoleName = platformInfraCdkDeployRoleName(env)
      const cdkDeployRole = new Role(this, cdkDeployRoleName, {
        roleName: cdkDeployRoleName,
        assumedBy: new AccountPrincipal(account),
        inlinePolicies: { DeployPlatformInfraStacks: cdkDeployPolicy(account, region, env) },
      })
      new CfnOutput(this, `${cdkDeployRoleName}-Arn`, { value: cdkDeployRole.roleArn })
    }
  }
}
