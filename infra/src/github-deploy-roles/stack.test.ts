import { App } from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import type { GithubDeployRole } from './config.ts'
import { GithubDeployRolesStack } from './stack.ts'

const hikers: GithubDeployRole = {
  trust: 'deploy',
  owner: 'RonanPresle',
  ownerId: '4003829',
  repo: 'hikers',
  repoId: '1418184511',
  environment: 'dev',
  ref: 'refs/heads/main',
  roleName: 'dev-hikers-github-deploy',
}

const platformInfraDiff: GithubDeployRole = {
  trust: 'diff',
  owner: 'RonanPresle',
  ownerId: '4003829',
  repo: 'platform-infra',
  repoId: '1448450411',
  roleName: 'dev-platform-infra-github-diff',
}

const platformInfraDeploy: GithubDeployRole = {
  ...platformInfraDiff, trust: 'deploy', scope: 'platform-infra',
  environment: 'dev', ref: 'refs/heads/main', roleName: 'dev-platform-infra-github-deploy',
}

const roleArn = (name: string) => `arn:aws:iam::111111111111:role/${name}`
const policyDoc = (Statement: unknown[]) => Match.objectEquals({ Version: '2012-10-17', Statement })
const inlinePolicy = (PolicyName: string, Statement: unknown[]) => [{ PolicyName, PolicyDocument: policyDoc(Statement) }]
const stmt = (Action: string | string[], Resource: string | string[], Condition?: Record<string, unknown>) =>
  ({ Action, Effect: 'Allow', Resource, ...(Condition ? { Condition } : {}) })

function synth(roles: GithubDeployRole[] = [hikers]): Template {
  const config = { account: '111111111111', region: 'ca-central-1', roles, env: 'dev' as const }
  return Template.fromStack(new GithubDeployRolesStack(new App(), 'test', { config }))
}

describe('GithubDeployRolesStack', () => {
  it('trusts only the common cd workflow for the configured repo, environment and ref', () => {
    synth().hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'dev-hikers-github-deploy',
      AssumeRolePolicyDocument: Match.objectEquals({
        Version: '2012-10-17',
        Statement: [
          {
            Action: 'sts:AssumeRoleWithWebIdentity',
            Effect: 'Allow',
            Principal: {
              Federated:
                'arn:aws:iam::111111111111:oidc-provider/token.actions.githubusercontent.com',
            },
            Condition: {
              StringEquals: {
                'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
                'token.actions.githubusercontent.com:sub':
                  'repo:RonanPresle@4003829/hikers@1418184511:environment:dev:ref:refs/heads/main:job_workflow_ref:RonanPresle/rpsi-common/.github/workflows/cd.yml@refs/heads/main',
              },
            },
          },
        ],
      }),
    })
  })

  it('only allows assuming the region-scoped cdk bootstrap roles', () => {
    synth().hasResourceProperties('AWS::IAM::Role', {
      ManagedPolicyArns: Match.absent(),
      Policies: [
        {
          PolicyName: 'AssumeCdkBootstrapRoles',
          PolicyDocument: Match.objectEquals({
            Version: '2012-10-17',
            Statement: [
              {
                Sid: 'AssumeCdkBootstrapRoles',
                Action: 'sts:AssumeRole',
                Effect: 'Allow',
                Resource: [
                  roleArn('cdk-hnb659fds-deploy-role-111111111111-ca-central-1'),
                  roleArn('cdk-hnb659fds-file-publishing-role-111111111111-ca-central-1'),
                  roleArn('cdk-hnb659fds-image-publishing-role-111111111111-ca-central-1'),
                  roleArn('cdk-hnb659fds-lookup-role-111111111111-ca-central-1'),
                ],
              },
            ],
          }),
        },
      ],
    })
  })

  it('outputs the role arn', () => {
    synth().hasOutput('devhikersgithubdeployArn', {
      Value: { 'Fn::GetAtt': [Match.stringLikeRegexp('^devhikersgithubdeploy'), 'Arn'] },
    })
  })

  it('creates one role per config entry', () => {
    synth([hikers, { ...hikers, roleName: 'dev-other-github-deploy' }]).resourceCountIs(
      'AWS::IAM::Role',
      2,
    )
  })

  it('trusts only the common cdk diff workflow on pull requests and main of the configured repo', () => {
    synth([platformInfraDiff]).hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'dev-platform-infra-github-diff',
      AssumeRolePolicyDocument: Match.objectEquals({
        Version: '2012-10-17',
        Statement: [
          {
            Action: 'sts:AssumeRoleWithWebIdentity',
            Effect: 'Allow',
            Principal: {
              Federated:
                'arn:aws:iam::111111111111:oidc-provider/token.actions.githubusercontent.com',
            },
            Condition: {
              StringEquals: {
                'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
              },
              StringLike: {
                'token.actions.githubusercontent.com:sub': [
                  'repo:RonanPresle@4003829/platform-infra@1448450411:pull_request:ref:refs/pull/*/merge:job_workflow_ref:RonanPresle/rpsi-common/.github/workflows/cdk-diff.yml@refs/heads/main',
                  'repo:RonanPresle@4003829/platform-infra@1448450411:ref:refs/heads/main:ref:refs/heads/main:job_workflow_ref:RonanPresle/rpsi-common/.github/workflows/cdk-diff.yml@refs/heads/main',
                ],
              },
            },
          },
        ],
      }),
    })
  })

  it('only allows diff roles to assume the cdk lookup role', () => {
    synth([platformInfraDiff]).hasResourceProperties('AWS::IAM::Role', {
      ManagedPolicyArns: Match.absent(),
      Policies: [
        {
          PolicyName: 'AssumeCdkLookupRole',
          PolicyDocument: Match.objectEquals({
            Version: '2012-10-17',
            Statement: [
              {
                Sid: 'AssumeCdkLookupRole',
                Action: 'sts:AssumeRole',
                Effect: 'Allow',
                Resource:
                  'arn:aws:iam::111111111111:role/cdk-hnb659fds-lookup-role-111111111111-ca-central-1',
              },
            ],
          }),
        },
      ],
    })
  })

  it('outputs the diff role arn', () => {
    synth([platformInfraDiff]).hasOutput('devplatforminfragithubdiffArn', {
      Value: { 'Fn::GetAtt': [Match.stringLikeRegexp('^devplatforminfragithubdiff'), 'Arn'] },
    })
  })

  it('restricts platform-infra deploy role to file publishing, lookup, and scoped cdk deploy roles', () => {
    synth([platformInfraDeploy]).hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'dev-platform-infra-github-deploy',
      ManagedPolicyArns: Match.absent(),
      Policies: inlinePolicy('AssumeScopedCdkRoles', [
        {
          Sid: 'AssumeScopedCdkRoles',
          ...stmt('sts:AssumeRole', [
            roleArn('cdk-hnb659fds-file-publishing-role-111111111111-ca-central-1'),
            roleArn('cdk-hnb659fds-lookup-role-111111111111-ca-central-1'),
            roleArn('dev-platform-infra-cdk-deploy'),
          ]),
        },
      ]),
    })
  })

  it('creates a scoped cloudformation execution role for platform-infra', () => {
    synth([platformInfraDeploy]).hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'dev-platform-infra-cfn-exec',
      ManagedPolicyArns: Match.absent(),
      AssumeRolePolicyDocument: policyDoc([{
        Action: 'sts:AssumeRole', Effect: 'Allow', Principal: { Service: 'cloudformation.amazonaws.com' },
        Condition: { StringEquals: { 'aws:SourceAccount': '111111111111' } },
      }]),
      Policies: inlinePolicy('ManagePlatformInfraIam', [
        stmt([
          'iam:CreateRole', 'iam:DeleteRole', 'iam:GetRole', 'iam:UpdateRole', 'iam:UpdateRoleDescription',
          'iam:UpdateAssumeRolePolicy', 'iam:PutRolePolicy', 'iam:DeleteRolePolicy', 'iam:GetRolePolicy',
          'iam:ListRolePolicies', 'iam:ListAttachedRolePolicies', 'iam:TagRole', 'iam:UntagRole',
        ], roleArn('dev-*-github-*')),
        stmt([
          'iam:CreateOpenIDConnectProvider', 'iam:DeleteOpenIDConnectProvider', 'iam:GetOpenIDConnectProvider',
          'iam:UpdateOpenIDConnectProviderThumbprint', 'iam:AddClientIDToOpenIDConnectProvider',
          'iam:RemoveClientIDFromOpenIDConnectProvider', 'iam:TagOpenIDConnectProvider', 'iam:UntagOpenIDConnectProvider',
        ], 'arn:aws:iam::111111111111:oidc-provider/token.actions.githubusercontent.com'),
        stmt(
          ['iam:GetRole', 'iam:GetRolePolicy', 'iam:ListRolePolicies', 'iam:ListAttachedRolePolicies'],
          [roleArn('dev-platform-infra-cfn-exec'), roleArn('dev-platform-infra-cdk-deploy')],
        ),
        stmt('ssm:GetParameters', 'arn:aws:ssm:ca-central-1:111111111111:parameter/cdk-bootstrap/hnb659fds/version'),
        stmt(['cognito-idp:CreateUserPool', 'cognito-idp:DescribeUserPoolDomain'], '*'),
        stmt([
          'cognito-idp:DeleteUserPool', 'cognito-idp:DescribeUserPool', 'cognito-idp:UpdateUserPool',
          'cognito-idp:GetUserPoolMfaConfig', 'cognito-idp:SetUserPoolMfaConfig',
          'cognito-idp:TagResource', 'cognito-idp:UntagResource', 'cognito-idp:ListTagsForResource',
          'cognito-idp:CreateUserPoolDomain', 'cognito-idp:DeleteUserPoolDomain', 'cognito-idp:UpdateUserPoolDomain',
          'cognito-idp:CreateGroup', 'cognito-idp:DeleteGroup', 'cognito-idp:GetGroup', 'cognito-idp:UpdateGroup', 'cognito-idp:ListGroups',
        ], 'arn:aws:cognito-idp:ca-central-1:111111111111:userpool/*'),
        stmt([
          'ssm:PutParameter', 'ssm:DeleteParameter', 'ssm:GetParameters',
          'ssm:AddTagsToResource', 'ssm:RemoveTagsFromResource', 'ssm:ListTagsForResource',
        ], [
          'arn:aws:ssm:ca-central-1:111111111111:parameter/dev/shared/auth/*',
          'arn:aws:ssm:ca-central-1:111111111111:parameter/dev/platform-infra/preview-auth/*',
        ]),
      ]),
    })
  })

  it('outputs the cfn execution role arn', () => {
    synth([platformInfraDeploy]).hasOutput('devplatforminfracfnexecArn', {
      Value: { 'Fn::GetAtt': [Match.stringLikeRegexp('^devplatforminfracfnexec'), 'Arn'] },
    })
  })

  it('creates a scoped cdk deploy role for platform-infra', () => {
    synth([platformInfraDeploy]).hasResourceProperties('AWS::IAM::Role', {
      RoleName: 'dev-platform-infra-cdk-deploy',
      ManagedPolicyArns: Match.absent(),
      AssumeRolePolicyDocument: policyDoc([{
        Action: 'sts:AssumeRole', Effect: 'Allow',
        Principal: { AWS: { 'Fn::Join': ['', ['arn:', { Ref: 'AWS::Partition' }, ':iam::111111111111:root']] } },
      }]),
      Policies: inlinePolicy('DeployPlatformInfraStacks', [
        stmt([
          'cloudformation:CreateChangeSet', 'cloudformation:DeleteChangeSet', 'cloudformation:DeleteStack',
          'cloudformation:DescribeChangeSet', 'cloudformation:DescribeStackEvents', 'cloudformation:DescribeStackResources',
          'cloudformation:DescribeStacks', 'cloudformation:ExecuteChangeSet', 'cloudformation:GetTemplate',
          'cloudformation:ListStackResources',
        ], [
          'dev-shared-github-oidc-provider',
          'dev-shared-github-deploy-roles',
          'dev-shared-auth',
          'dev-platform-infra-preview-auth',
        ].map((name) => `arn:aws:cloudformation:ca-central-1:111111111111:stack/${name}/*`)),
        stmt('iam:PassRole', roleArn('dev-platform-infra-cfn-exec'), {
          StringEquals: { 'iam:PassedToService': 'cloudformation.amazonaws.com' },
        }),
        stmt('ssm:GetParameter', 'arn:aws:ssm:ca-central-1:111111111111:parameter/cdk-bootstrap/hnb659fds/version'),
        stmt(['s3:GetObject*', 's3:GetBucket*', 's3:List*'], [
          'arn:aws:s3:::cdk-hnb659fds-assets-111111111111-ca-central-1',
          'arn:aws:s3:::cdk-hnb659fds-assets-111111111111-ca-central-1/*',
        ]),
      ]),
    })
  })

  it('never reaches the admin-only preview stack', () => {
    const roles = synth([platformInfraDeploy]).findResources('AWS::IAM::Role', { Properties: { RoleName: 'dev-platform-infra-cdk-deploy' } })
    const arns = JSON.stringify(roles)
    expect(arns).not.toMatch(/stack\/dev-platform-infra-preview\//)
    expect(arns).not.toMatch(/stack\/dev-\*|stack\/\*|platform-infra-\*/)
  })

  it('outputs the cdk deploy role arn', () => {
    synth([platformInfraDeploy]).hasOutput('devplatforminfracdkdeployArn', {
      Value: { 'Fn::GetAtt': [Match.stringLikeRegexp('^devplatforminfracdkdeploy'), 'Arn'] },
    })
  })
})
