import type { CatalogEntry } from './types.ts'

// TagResource and UntagResource are named in the denials CloudFormation reports for stage and API tagging (hikers CD, #118).
const API_ACTIONS = ['apigateway:GET', 'apigateway:POST', 'apigateway:PUT', 'apigateway:PATCH', 'apigateway:DELETE', 'apigateway:TagResource', 'apigateway:UntagResource']

// Ids are generated, so the narrowest forms are the API collection, an API with its stages, and the tag ARNs of those.
const API_RESOURCES = ['arn:*:apigateway:*::/apis', 'arn:*:apigateway:*::/apis/*', 'arn:*:apigateway:*::/apis/*/stages', 'arn:*:apigateway:*::/apis/*/stages/*', 'arn:*:apigateway:*::/tags/*']

/**
 * The child types (`Integration`, `Route`, `Authorizer`, `Stage`) must hang off an `Api` of the same
 * template through a `Ref`. The STACK input still holds the unresolved `Ref` (#74); resource inputs hold
 * the resolved id, so this cannot be a RESOURCE rule. Passes on delete.
 */
const API_OWNERSHIP_GUARD = `rule apigwv2_api_owned when HookContext.TargetName == "STACK" HookContext.InvocationPoint != /^DELETE/ Resources exists {
  let children = Resources.*[ Type in ["AWS::ApiGatewayV2::Integration", "AWS::ApiGatewayV2::Route", "AWS::ApiGatewayV2::Authorizer", "AWS::ApiGatewayV2::Stage"] ]
  when %children !empty {
    %children.Properties.ApiId.Ref exists
    let refs = %children.Properties.ApiId.Ref
    Resources.%refs.Type == "AWS::ApiGatewayV2::Api"
  }
}`

/**
 * The five `AWS::ApiGatewayV2` types (Api, Integration, Route, Authorizer, Stage) share this entry.
 * IAM cannot tell a preview API from another one (random ApiId, no tag inheritance for HTTP APIs, #66),
 * so the exec role gets API Gateway V2 on /apis/* and the Guard rule enforces ownership by reference.
 */
export const APIGATEWAY_V2: CatalogEntry = {
  execRoleStatements: () => [{ Effect: 'Allow', Action: API_ACTIONS, Resource: API_RESOURCES }],
  readOnlyActions: [],
  // API Gateway is called through its public URL: no IAM action at runtime.
  runtimeStatements: () => [],
  guardRules: [API_OWNERSHIP_GUARD],
}

export const APIGATEWAY_V2_TYPES = [
  'AWS::ApiGatewayV2::Api',
  'AWS::ApiGatewayV2::Integration',
  'AWS::ApiGatewayV2::Route',
  'AWS::ApiGatewayV2::Authorizer',
  'AWS::ApiGatewayV2::Stage',
] as const
