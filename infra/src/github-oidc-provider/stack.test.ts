import { App } from 'aws-cdk-lib'
import { Match, Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { GithubOidcProviderStack, githubOidcProviderStackId } from './stack.ts'

function synth(): Template {
  const config = { account: '111111111111', region: 'ca-central-1', env: 'dev' as const }
  return Template.fromStack(new GithubOidcProviderStack(new App(), 'test', { config }))
}

describe('GithubOidcProviderStack', () => {
  it('is named as an admin stack of platform-infra', () => {
    expect(githubOidcProviderStackId('dev')).toBe('dev-platform-infra-github-oidc-provider')
  })

  it('creates the github oidc provider for sts', () => {
    synth().hasResourceProperties('AWS::IAM::OIDCProvider', {
      Url: 'https://token.actions.githubusercontent.com',
      ClientIdList: ['sts.amazonaws.com'],
    })
  })

  it('retains the provider when the stack is deleted', () => {
    synth().hasResource('AWS::IAM::OIDCProvider', {
      DeletionPolicy: 'Retain',
      UpdateReplacePolicy: 'Retain',
    })
  })

  it('outputs the provider arn', () => {
    synth().hasOutput('GithubOidcProviderArn', {
      Value: { Ref: Match.stringLikeRegexp('^GithubOidcProvider') },
    })
  })
})
