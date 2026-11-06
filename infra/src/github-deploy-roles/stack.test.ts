import { App } from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, it } from 'vitest'
import type { GithubDeployRole } from './config.ts'
import { GithubDeployRolesStack } from './stack.ts'

const hikers: GithubDeployRole = {
  owner: 'RonanPresle',
  ownerId: '4003829',
  repo: 'hikers',
  repoId: '1418184511',
  environment: 'dev',
  ref: 'refs/heads/main',
  roleName: 'dev-hikers-github-deploy',
}

function synth(roles: GithubDeployRole[] = [hikers]): Template {
  const config = { account: '111111111111', region: 'ca-central-1', roles, env: 'dev' as const }
  return Template.fromStack(new GithubDeployRolesStack(new App(), 'test', { config }))
}

describe('GithubDeployRolesStack', () => {
  it('trusts only the configured repo, environment and ref through github oidc', () => {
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
                  'repo:RonanPresle@4003829/hikers@1418184511:environment:dev:ref:refs/heads/main',
              },
            },
          },
        ],
      }),
    })
  })
})
