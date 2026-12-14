import type { CatalogEntry, NamePatterns } from './types.ts'

const functionArn = (p: NamePatterns) => `arn:*:lambda:*:*:function:${p.resource}`
const logGroupArn = (p: NamePatterns) => `arn:*:logs:*:*:log-group:/aws/lambda/${p.resource}`

const NOT_DELETE = 'HookContext.InvocationPoint != /^DELETE/'

/** `AWS::Lambda::Function`: scoped to `function:pr-*-<repo>-*`, with PassRole limited to the repo's preview role path. */
export const LAMBDA_FUNCTION: CatalogEntry = {
  execRoleStatements: (p) => [
    {
      Effect: 'Allow',
      Action: [
        'lambda:CreateFunction',
        'lambda:GetFunction',
        'lambda:UpdateFunctionCode',
        'lambda:UpdateFunctionConfiguration',
        'lambda:DeleteFunction',
        'lambda:TagResource',
        'lambda:UntagResource',
        'lambda:ListTags',
        'lambda:GetFunctionCodeSigningConfig',
        'lambda:GetRuntimeManagementConfig',
        'lambda:GetFunctionRecursionConfig',
      ],
      Resource: [functionArn(p)],
    },
    {
      Effect: 'Allow',
      Action: ['iam:PassRole'],
      Resource: [`arn:*:iam::*:${p.rolePath}`],
      Condition: { StringEquals: { 'iam:PassedToService': 'lambda.amazonaws.com' } },
    },
  ],
  readOnlyActions: [],
  // What a preview function's own role may do at runtime: write its logs, nothing else by default.
  runtimeStatements: (p) => [
    {
      Effect: 'Allow',
      Action: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'],
      Resource: [logGroupArn(p), `${logGroupArn(p)}:*`],
    },
  ],
  guardRules: [
    `# Lambda functions carry an explicit pr-<n>- name: the exec role is scoped by name.
rule lambda_function_named when HookContext.TargetName == "STACK" ${NOT_DELETE} Resources exists {
  Resources.*[ Type == "AWS::Lambda::Function" ] {
    Properties.FunctionName exists
    Properties.FunctionName == /^pr-[0-9]+-/
  }
}`,
  ],
}

/** `AWS::Lambda::Permission`: invoke permissions for API Gateway only. */
export const LAMBDA_PERMISSION: CatalogEntry = {
  execRoleStatements: (p) => [
    {
      Effect: 'Allow',
      Action: ['lambda:AddPermission', 'lambda:RemovePermission'],
      Resource: [functionArn(p)],
      Condition: { StringEquals: { 'lambda:Principal': 'apigateway.amazonaws.com' } },
    },
  ],
  readOnlyActions: [],
  runtimeStatements: () => [],
  guardRules: [
    `# Lambda permissions grant invoke to API Gateway only (the exec role's condition, with a clearer error).
rule lambda_permission_principal when HookContext.TargetName == "STACK" ${NOT_DELETE} Resources exists {
  Resources.*[ Type == "AWS::Lambda::Permission" ] {
    Properties.Principal == "apigateway.amazonaws.com"
  }
}`,
  ],
}

/** `AWS::Logs::LogGroup`: scoped to `log-group:/aws/lambda/pr-*-<repo>-*`; `DescribeLogGroups` has no resource type. */
export const LOG_GROUP: CatalogEntry = {
  execRoleStatements: (p) => [
    {
      Effect: 'Allow',
      Action: [
        'logs:CreateLogGroup',
        'logs:PutRetentionPolicy',
        'logs:DeleteRetentionPolicy',
        'logs:TagResource',
        'logs:UntagResource',
        'logs:ListTagsForResource',
        'logs:DeleteLogGroup',
      ],
      Resource: [logGroupArn(p)],
    },
  ],
  readOnlyActions: ['logs:DescribeLogGroups'],
  runtimeStatements: () => [],
  guardRules: [
    `# Log groups carry an explicit /aws/lambda/pr-<n>- name: the exec role is scoped by name.
rule log_group_named when HookContext.TargetName == "STACK" ${NOT_DELETE} Resources exists {
  Resources.*[ Type == "AWS::Logs::LogGroup" ] {
    Properties.LogGroupName exists
    Properties.LogGroupName == /^\\/aws\\/lambda\\/pr-[0-9]+-/
  }
}`,
  ],
}
