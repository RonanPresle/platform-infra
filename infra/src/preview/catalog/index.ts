import { APIGATEWAY_V2, APIGATEWAY_V2_TYPES } from './apigatewayv2.ts'
import { COGNITO_USER_POOL, COGNITO_USER_POOL_DOMAIN, COGNITO_USER_POOL_GROUP } from './cognito-pool.ts'
import { COGNITO_CLIENT, COGNITO_CLIENT_TYPES } from './cognito-client.ts'
import { DYNAMODB_TABLE } from './dynamodb-table.ts'
import { IAM_POLICY, IAM_ROLE } from './iam.ts'
import { LAMBDA_FUNCTION, LAMBDA_PERMISSION, LOG_GROUP } from './lambda-logs.ts'
import { SSM_PARAMETER } from './ssm-parameter.ts'
import type { CatalogEntry } from './types.ts'

export type { Catalog, CatalogEntry, TierProfile, PolicyStatementJson } from './types.ts'
export { NOT_DELETE } from './types.ts'

/** Keyed by CloudFormation resource type, e.g. `AWS::Lambda::Function`. */
export const PREVIEW_CATALOG: Readonly<Record<string, CatalogEntry>> = {
  ...Object.fromEntries(APIGATEWAY_V2_TYPES.map((t) => [t, APIGATEWAY_V2])),
  ...Object.fromEntries(COGNITO_CLIENT_TYPES.map((t) => [t, COGNITO_CLIENT])),
  'AWS::Cognito::UserPool': COGNITO_USER_POOL,
  'AWS::Cognito::UserPoolDomain': COGNITO_USER_POOL_DOMAIN,
  'AWS::Cognito::UserPoolGroup': COGNITO_USER_POOL_GROUP,
  'AWS::SSM::Parameter': SSM_PARAMETER,
  'AWS::DynamoDB::Table': DYNAMODB_TABLE,
  'AWS::IAM::Policy': IAM_POLICY,
  'AWS::IAM::Role': IAM_ROLE,
  'AWS::Lambda::Function': LAMBDA_FUNCTION,
  'AWS::Lambda::Permission': LAMBDA_PERMISSION,
  'AWS::Logs::LogGroup': LOG_GROUP,
}
