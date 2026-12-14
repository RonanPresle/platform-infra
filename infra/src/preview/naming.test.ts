import { describe, expect, it } from 'vitest'
import { Token } from 'aws-cdk-lib'
import {
  PREVIEW_CHAIN_ROLES,
  previewAssetBucketName,
  previewBootstrapVersionParameter,
  previewChainRoleName,
  previewResourcePattern,
  previewRolePath,
  previewStackNameRegex,
  previewStackPattern,
  regionShortCode,
} from './naming.ts'

describe('regionShortCode', () => {
  it.each([
    ['us-east-1', 'use1'],
    ['ca-central-1', 'cac1'],
    ['ap-southeast-2', 'apse2'],
    ['eu-northeast-1', 'eune1'],
    ['eu-west-3', 'euw3'],
    ['sa-south-1', 'sas1'],
  ])('maps %s to %s', (region, code) => {
    expect(regionShortCode(region)).toBe(code)
  })

  it.each(['', 'global', 'us-gov-west-1', 'us-east', 'US-EAST-1', 'us-up-1', 'mars-east-1'])(
    'rejects unmapped region %j',
    (region) => {
      expect(() => regionShortCode(region)).toThrow(/Cannot map region/)
    },
  )

  it('rejects an undefined region', () => {
    expect(() => regionShortCode(undefined)).toThrow(/environment-agnostic/)
  })

  it('rejects an unresolved token region', () => {
    expect(() => regionShortCode(Token.asString({ Ref: 'AWS::Region' }))).toThrow(/environment-agnostic/)
  })
})

describe('preview names', () => {
  it('derives the asset bucket name', () => {
    const name = previewAssetBucketName('dev', '288497659558', 'ca-central-1')
    expect(name).toBe('dev-platform-infra-preview-assets-288497659558-cac1')
    expect(name).toHaveLength(51)
  })

  it('propagates region errors from the bucket name', () => {
    expect(() => previewAssetBucketName('dev', '288497659558', undefined)).toThrow()
  })

  it('derives the bootstrap version parameter', () => {
    expect(previewBootstrapVersionParameter('dev')).toBe('/dev/platform-infra/preview/bootstrap-version')
  })

  it('names every chain role', () => {
    expect(PREVIEW_CHAIN_ROLES.map((r) => previewChainRoleName('hikers', r))).toEqual([
      'preview-hikers-github',
      'preview-hikers-github-teardown',
      'preview-hikers-cdk-deploy',
      'preview-hikers-cfn-exec',
      'preview-hikers-file-publish',
      'preview-hikers-boundary',
    ])
  })

  it('builds stack, resource and role-path patterns', () => {
    expect(previewStackPattern('hikers')).toBe('pr-*-hikers')
    expect(previewResourcePattern('hikers')).toBe('pr-*-hikers-*')
    expect(previewRolePath('hikers', 123)).toBe('/preview/hikers/pr-123/')
  })
})

describe('previewStackNameRegex', () => {
  const re = new RegExp(previewStackNameRegex('hikers'))

  it('is exact', () => {
    expect(previewStackNameRegex('hikers')).toBe('^pr-[0-9]+-hikers$')
  })

  it('accepts only the repo stack of a numbered preview', () => {
    expect(re.test('pr-123-hikers')).toBe(true)
    expect(re.test('pr-123-hikers-admin')).toBe(false)
    expect(re.test('pr-1-2-hikers')).toBe(false)
    expect(re.test('pr--hikers')).toBe(false)
    expect(re.test('pr-12-foo-hikers')).toBe(false)
    expect(re.test('dev-hikers')).toBe(false)
  })

  it('escapes regex metacharacters in the repo name', () => {
    expect(previewStackNameRegex('a.b')).toBe('^pr-[0-9]+-a\\.b$')
  })
})
