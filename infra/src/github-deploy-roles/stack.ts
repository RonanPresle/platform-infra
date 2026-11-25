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

function assumeRolePolicy(resource: string): PolicyDocument {
  return new PolicyDocument({
    statements: [new PolicyStatement({ actions: ['sts:AssumeRole'], resources: [resource] })],
  })
}

function inlinePolicies(
  role: GithubDeployRole,
  account: string,
  region: string,
): Record<string, PolicyDocument> {
  if (role.trust === 'diff') {
    const lookupRole = `arn:aws:iam::${account}:role/cdk-hnb659fds-lookup-role-${account}-${region}`
    return { AssumeCdkLookupRole: assumeRolePolicy(lookupRole) }
  }
  return {
    AssumeCdkBootstrapRoles: assumeRolePolicy(`arn:aws:iam::${account}:role/cdk-hnb659fds-*`),
  }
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
        assumedBy: new WebIdentityPrincipal(provider.oidcProviderArn, subjectConditions(role)),
        inlinePolicies: inlinePolicies(role, account, region),
      })
      new CfnOutput(this, `${role.roleName}-Arn`, { value: deployRole.roleArn })
    }
  }
}
