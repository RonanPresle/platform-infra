import { App } from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, it } from 'vitest'
import { AuthStack } from './stack.ts'

function synth(groups: string[] = []): Template {
  const config = {
    account: '111111111111',
    region: 'ca-central-1',
    domainPrefix: 'rpsi-dev-auth',
    groups,
    env: 'dev' as const,
  }
  return Template.fromStack(new AuthStack(new App(), 'test', { config, pool: 'auth' }))
}

describe('AuthStack', () => {
  it('creates a user pool named <env>-platform-infra-auth', () => {
    synth().hasResourceProperties('AWS::Cognito::UserPool', {
      UserPoolName: 'dev-platform-infra-auth',
    })
  })

  it('auto-verifies email addresses', () => {
    synth().hasResourceProperties('AWS::Cognito::UserPool', {
      AutoVerifiedAttributes: ['email'],
    })
  })

  it('signs users in with email', () => {
    synth().hasResourceProperties('AWS::Cognito::UserPool', {
      UsernameAttributes: ['email'],
    })
  })

  it('enforces a strong password policy', () => {
    synth().hasResourceProperties('AWS::Cognito::UserPool', {
      Policies: {
        PasswordPolicy: {
          MinimumLength: 12,
          RequireLowercase: true,
          RequireUppercase: true,
          RequireNumbers: true,
          RequireSymbols: true,
        },
      },
    })
  })

  it('disables MFA on the user pool', () => {
    synth().hasResourceProperties('AWS::Cognito::UserPool', {
      MfaConfiguration: 'OFF',
    })
  })

  it('configures email-only account recovery', () => {
    synth().hasResourceProperties('AWS::Cognito::UserPool', {
      AccountRecoverySetting: {
        RecoveryMechanisms: [{ Name: 'verified_email', Priority: 1 }],
      },
    })
  })

  it('disables self sign-up so the user pool is invite-only', () => {
    synth().hasResourceProperties('AWS::Cognito::UserPool', {
      AdminCreateUserConfig: { AllowAdminCreateUserOnly: true },
    })
  })

  it('retains the user pool when the stack is deleted', () => {
    synth().hasResource('AWS::Cognito::UserPool', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
    })
  })

  it('creates a user pool domain with the configured prefix attached to the user pool', () => {
    const template = synth()
    const [userPoolLogicalId] = Object.keys(template.findResources('AWS::Cognito::UserPool'))
    template.hasResourceProperties('AWS::Cognito::UserPoolDomain', {
      Domain: 'rpsi-dev-auth',
      UserPoolId: { Ref: userPoolLogicalId },
    })
  })

  it('enables Managed Login v2 on the user pool domain', () => {
    synth().hasResourceProperties('AWS::Cognito::UserPoolDomain', {
      ManagedLoginVersion: 2,
    })
  })

  it('creates a user pool group for each configured group attached to the user pool', () => {
    const template = synth(['hikers-viewer', 'hikers-editor'])
    const [userPoolLogicalId] = Object.keys(template.findResources('AWS::Cognito::UserPool'))
    template.resourceCountIs('AWS::Cognito::UserPoolGroup', 2)
    template.hasResourceProperties('AWS::Cognito::UserPoolGroup', {
      GroupName: 'hikers-viewer',
      UserPoolId: { Ref: userPoolLogicalId },
    })
    template.hasResourceProperties('AWS::Cognito::UserPoolGroup', {
      GroupName: 'hikers-editor',
      UserPoolId: { Ref: userPoolLogicalId },
    })
  })

  it('publishes the user pool id to SSM Parameter Store', () => {
    const template = synth()
    const [userPoolLogicalId] = Object.keys(template.findResources('AWS::Cognito::UserPool'))
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/dev/platform-infra/auth/user-pool-id',
      Type: 'String',
      Value: { Ref: userPoolLogicalId },
    })
  })

  it('publishes the cognito domain host to SSM Parameter Store', () => {
    const template = synth()
    const [domainLogicalId] = Object.keys(template.findResources('AWS::Cognito::UserPoolDomain'))
    template.hasResourceProperties('AWS::SSM::Parameter', {
      Name: '/dev/platform-infra/auth/domain',
      Type: 'String',
      Value: {
        'Fn::Join': ['', [{ Ref: domainLogicalId }, '.auth.ca-central-1.amazoncognito.com']],
      },
    })
  })

  it('outputs the user pool id without a CloudFormation export', () => {
    const template = synth()
    const [userPoolLogicalId] = Object.keys(template.findResources('AWS::Cognito::UserPool'))
    template.hasOutput('UserPoolId', {
      Value: { Ref: userPoolLogicalId },
      Export: Match.absent(),
    })
  })

  it('outputs the cognito domain host without a CloudFormation export', () => {
    const template = synth()
    const [domainLogicalId] = Object.keys(template.findResources('AWS::Cognito::UserPoolDomain'))
    template.hasOutput('UserPoolDomain', {
      Value: {
        'Fn::Join': ['', [{ Ref: domainLogicalId }, '.auth.ca-central-1.amazoncognito.com']],
      },
      Export: Match.absent(),
    })
  })
})

describe('AuthStack as the preview pool', () => {
  const config = {
    account: '111111111111',
    region: 'ca-central-1',
    domainPrefix: 'rpsi-dev-preview',
    groups: ['hikers-viewer', 'hikers-editor'],
    env: 'dev' as const,
  }
  const template = () =>
    Template.fromStack(
      new AuthStack(new App(), 'test', {
        config,
        pool: 'preview-auth',
      }),
    )

  it('names the pool <env>-platform-infra-preview-auth', () => {
    template().hasResourceProperties('AWS::Cognito::UserPool', {
      UserPoolName: 'dev-platform-infra-preview-auth',
    })
  })

  it('uses its own domain prefix', () => {
    template().hasResourceProperties('AWS::Cognito::UserPoolDomain', { Domain: 'rpsi-dev-preview' })
  })

  it('publishes the pool id and domain under /<env>/platform-infra/preview-auth', () => {
    const t = template()
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: '/dev/platform-infra/preview-auth/user-pool-id' })
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: '/dev/platform-infra/preview-auth/domain' })
  })

  it('creates the same groups as the auth pool', () => {
    template().resourceCountIs('AWS::Cognito::UserPoolGroup', 2)
  })
})

describe('AuthStack as the sandbox pool', () => {
  const config = {
    account: '111111111111',
    region: 'ca-central-1',
    domainPrefix: 'rpsi-dev-sandbox-auth',
    groups: ['hikers-viewer', 'hikers-editor'],
    env: 'dev' as const,
  }
  const template = () => Template.fromStack(new AuthStack(new App(), 'test', { config, pool: 'sandbox-auth' }))

  it('names the pool <env>-platform-infra-sandbox-auth with its own domain', () => {
    const t = template()
    t.hasResourceProperties('AWS::Cognito::UserPool', { UserPoolName: 'dev-platform-infra-sandbox-auth' })
    t.hasResourceProperties('AWS::Cognito::UserPoolDomain', { Domain: 'rpsi-dev-sandbox-auth' })
  })

  it('publishes /dev/platform-infra/sandbox-auth/user-pool-id and creates the groups', () => {
    const t = template()
    t.hasResourceProperties('AWS::SSM::Parameter', { Name: '/dev/platform-infra/sandbox-auth/user-pool-id' })
    t.resourceCountIs('AWS::Cognito::UserPoolGroup', 2)
  })
})
