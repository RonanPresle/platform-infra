import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib'
import {
  AccountPrincipal,
  OidcProviderNative,
  PolicyDocument,
  PolicyStatement,
  Role,
  ServicePrincipal,
  WebIdentityPrincipal,
  type IPrincipal,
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

export const platformInfraCfnExecRoleName = (env: Environment): string => `${env}-platform-infra-cfn-exec`
export const platformInfraCdkDeployRoleName = (env: Environment): string => `${env}-platform-infra-cdk-deploy`

const roleArn = (account: string, name: string) => `arn:aws:iam::${account}:role/${name}`
const allow = (actions: string[], resources: string[], conditions?: Record<string, unknown>) =>
  new PolicyStatement({ actions, resources, conditions })

function cfnExecPolicy(account: string, env: Environment): PolicyDocument {
  return new PolicyDocument({
    statements: [
      allow([
        'iam:CreateRole', 'iam:DeleteRole', 'iam:GetRole', 'iam:UpdateRole', 'iam:UpdateRoleDescription',
        'iam:UpdateAssumeRolePolicy', 'iam:PutRolePolicy', 'iam:DeleteRolePolicy', 'iam:GetRolePolicy',
        'iam:ListRolePolicies', 'iam:ListAttachedRolePolicies', 'iam:TagRole', 'iam:UntagRole',
      ], [roleArn(account, `${env}-*-github-*`)]),
      allow([
        'iam:CreateOpenIDConnectProvider', 'iam:DeleteOpenIDConnectProvider', 'iam:GetOpenIDConnectProvider',
        'iam:UpdateOpenIDConnectProviderThumbprint', 'iam:AddClientIDToOpenIDConnectProvider',
        'iam:RemoveClientIDFromOpenIDConnectProvider', 'iam:TagOpenIDConnectProvider', 'iam:UntagOpenIDConnectProvider',
      ], [`arn:aws:iam::${account}:oidc-provider/${GITHUB_OIDC_HOST}`]),
      allow(
        ['iam:GetRole', 'iam:GetRolePolicy', 'iam:ListRolePolicies', 'iam:ListAttachedRolePolicies'],
        [roleArn(account, platformInfraCfnExecRoleName(env)), roleArn(account, platformInfraCdkDeployRoleName(env))],
      ),
    ],
  })
}

function cdkDeployPolicy(account: string, region: string, env: Environment): PolicyDocument {
  const assets = `arn:aws:s3:::cdk-hnb659fds-assets-${account}-${region}`
  return new PolicyDocument({
    statements: [
      allow([
        'cloudformation:CreateChangeSet', 'cloudformation:DeleteChangeSet', 'cloudformation:DeleteStack',
        'cloudformation:DescribeChangeSet', 'cloudformation:DescribeStackEvents', 'cloudformation:DescribeStackResources',
        'cloudformation:DescribeStacks', 'cloudformation:ExecuteChangeSet', 'cloudformation:GetTemplate',
        'cloudformation:ListStackResources',
      ], [`arn:aws:cloudformation:${region}:${account}:stack/${env}-shared-*/*`]),
      allow(['iam:PassRole'], [roleArn(account, platformInfraCfnExecRoleName(env))], {
        StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' },
      }),
      allow(['ssm:GetParameter'], [`arn:aws:ssm:${region}:${account}:parameter/cdk-bootstrap/hnb659fds/version`]),
      allow(['s3:GetObject*', 's3:GetBucket*', 's3:List*'], [assets, `${assets}/*`]),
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
  if (role.trust === 'diff') {
    const lookupRole = `arn:aws:iam::${account}:role/cdk-hnb659fds-lookup-role-${account}-${region}`
    return { AssumeCdkLookupRole: assumeRolePolicy(lookupRole) }
  }
  if (role.scope === 'platform-infra') {
    return {
      AssumeScopedCdkRoles: assumeRolePolicy(
        roleArn(account, `cdk-hnb659fds-file-publishing-role-${account}-${region}`),
        roleArn(account, `cdk-hnb659fds-lookup-role-${account}-${region}`),
        roleArn(account, platformInfraCdkDeployRoleName(env)),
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
    const addRole = (roleName: string, assumedBy: IPrincipal, policies: Record<string, PolicyDocument>) => {
      const created = new Role(this, roleName, { roleName, assumedBy, inlinePolicies: policies })
      new CfnOutput(this, `${roleName}-Arn`, { value: created.roleArn })
    }
    for (const role of roles) {
      const deployRole = new Role(this, role.roleName, {
        roleName: role.roleName,
        assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, subjectConditions(role)),
        inlinePolicies: inlinePolicies(role, account, region, env),
      })
      new CfnOutput(this, `${role.roleName}-Arn`, { value: deployRole.roleArn })
    }
    if (roles.some((r) => r.trust === 'deploy' && r.scope === 'platform-infra')) {
      const cfnPrincipal = new ServicePrincipal('cloudformation.amazonaws.com', {
        conditions: { StringEquals: { 'aws:SourceAccount': account } },
      })
      addRole(platformInfraCfnExecRoleName(env), cfnPrincipal, {
        ManagePlatformInfraIam: cfnExecPolicy(account, env),
      })
      addRole(platformInfraCdkDeployRoleName(env), new AccountPrincipal(account), {
        DeployPlatformInfraStacks: cdkDeployPolicy(account, region, env),
      })
    }
  }
}
