import { fileURLToPath } from 'node:url'
import { App } from 'aws-cdk-lib'
import { Template } from 'aws-cdk-lib/assertions'
import { describe, expect, it } from 'vitest'
import { loadConfig } from '../config.ts'
import { previewConfigSchema } from './config.ts'
import { generatePreviewRules } from './guard-rules.ts'
import { PreviewStack } from './stack.ts'

const dir = fileURLToPath(new URL('../../config/preview', import.meta.url))
const config = loadConfig('dev', dir, previewConfigSchema)
const template = Template.fromStack(new PreviewStack(new App(), 'dev-platform-infra-preview', { config }))

const names = (type: string) =>
  Object.values(template.findResources(type)).map((r) => JSON.stringify(r.Properties.RoleName ?? r.Properties.ManagedPolicyName ?? ''))

describe('dev preview config synth (hikers)', () => {
  it('produces the hikers chain roles and the boundary', () => {
    const roles = names('AWS::IAM::Role').join()
    for (const part of ['hikers']) expect(roles).toContain(part)
    expect(Object.keys(template.findResources('AWS::IAM::ManagedPolicy')).length).toBeGreaterThan(0)
    expect(names('AWS::IAM::ManagedPolicy').join()).toContain('hikers')
  })

  it('deploys the Guard Hook', () => {
    template.resourceCountIs('AWS::CloudFormation::GuardHook', 1)
  })

  it('generates the hikers rules', () => {
    const rules = generatePreviewRules(config.repos.map((r) => ({ repo: r.repo, resourceTypes: r.preview.resourceTypes })))
    expect(rules).toContain('hikers')
    for (const rule of ['apigwv2_api_owned', 'cognito_client_properties', 'cognito_branding_client_owned']) {
      expect(rules).toContain(rule)
    }
  })
})
