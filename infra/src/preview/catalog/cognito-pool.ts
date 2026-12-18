import type { CatalogEntry } from './types.ts'

const POOL_ARN = 'arn:*:cognito-idp:*:*:userpool/*'

const POOL_ACTIONS = [
  'cognito-idp:DeleteUserPool',
  'cognito-idp:DescribeUserPool',
  'cognito-idp:UpdateUserPool',
  'cognito-idp:GetUserPoolMfaConfig',
  'cognito-idp:SetUserPoolMfaConfig',
  'cognito-idp:TagResource',
  'cognito-idp:UntagResource',
  'cognito-idp:ListTagsForResource',
]

const DOMAIN_ACTIONS = ['cognito-idp:CreateUserPoolDomain', 'cognito-idp:DeleteUserPoolDomain', 'cognito-idp:UpdateUserPoolDomain']

const GROUP_ACTIONS = ['cognito-idp:CreateGroup', 'cognito-idp:DeleteGroup', 'cognito-idp:GetGroup', 'cognito-idp:UpdateGroup']

// Pool ids are random, so no name pattern can scope these: only repos that list the type get them (CD of the platform's own auth).
const poolStatements = (actions: string[]) => [{ Effect: 'Allow' as const, Action: actions, Resource: [POOL_ARN] }]

/** `AWS::Cognito::UserPool`. CreateUserPool takes no resource, so it sits on `*`. */
export const COGNITO_USER_POOL: CatalogEntry = {
  execRoleStatements: () => [
    { Effect: 'Allow', Action: ['cognito-idp:CreateUserPool'], Resource: ['*'] },
    ...poolStatements(POOL_ACTIONS),
  ],
  readOnlyActions: [],
  runtimeStatements: () => [],
  guardRules: [],
}

/** `AWS::Cognito::UserPoolDomain`. */
export const COGNITO_USER_POOL_DOMAIN: CatalogEntry = {
  execRoleStatements: () => [
    { Effect: 'Allow', Action: ['cognito-idp:DescribeUserPoolDomain'], Resource: ['*'] },
    ...poolStatements(DOMAIN_ACTIONS),
  ],
  readOnlyActions: [],
  runtimeStatements: () => [],
  guardRules: [],
}

/** `AWS::Cognito::UserPoolGroup`. */
export const COGNITO_USER_POOL_GROUP: CatalogEntry = {
  execRoleStatements: () => poolStatements([...GROUP_ACTIONS, 'cognito-idp:ListGroups']),
  readOnlyActions: [],
  runtimeStatements: () => [],
  guardRules: [],
}
