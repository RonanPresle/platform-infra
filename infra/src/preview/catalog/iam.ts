import { previewChainRoleName } from '../naming.ts'
import type { CatalogEntry, NamePatterns, PolicyStatementJson } from './types.ts'

/** `role/preview/<repo>/*` -> `<repo>`. */
function repoOf(p: NamePatterns): string {
  return p.rolePath.split('/')[2]!
}

const rolesArn = (p: NamePatterns) => `arn:*:iam::*:${p.rolePath}`

/** Every mutation of a role's trust, policies or boundary needs the repo's boundary on the role. */
function withBoundary(p: NamePatterns, actions: string[]): PolicyStatementJson {
  return {
    Effect: 'Allow',
    Action: actions,
    Resource: [rolesArn(p)],
    Condition: { StringEquals: { 'iam:PermissionsBoundary': `arn:*:iam::*:policy/${previewChainRoleName(repoOf(p), 'boundary')}` } },
  }
}

/** Roles under `role/preview/<repo>/*`: created with the boundary, passable only from that path. */
export const IAM_ROLE: CatalogEntry = {
  execRoleStatements: (p) => [
    withBoundary(p, ['iam:CreateRole', 'iam:AttachRolePolicy', 'iam:UpdateAssumeRolePolicy']),
    {
      Effect: 'Allow',
      Action: ['iam:DeleteRole', 'iam:DetachRolePolicy', 'iam:GetRole', 'iam:ListAttachedRolePolicies', 'iam:ListRolePolicies', 'iam:TagRole', 'iam:UntagRole', 'iam:UpdateRole'],
      Resource: [rolesArn(p)],
    },
    // Lambda is the only catalog service that takes a preview role; the Lambda entry carries the same condition.
    {
      Effect: 'Allow',
      Action: ['iam:PassRole'],
      Resource: [rolesArn(p)],
      Condition: { StringEquals: { 'iam:PassedToService': 'lambda.amazonaws.com' } },
    },
  ],
  readOnlyActions: [],
  // The boundary denies iam:*: preview code never touches IAM at runtime.
  runtimeStatements: () => [],
  guardRules: [
    `# A role the stack makes carries the repo's permissions boundary, with the repo read from the stack name.
rule iam_role_boundary when HookContext.TargetType == "AWS::IAM::Role" HookContext.InvocationPoint != /^DELETE/ Resources exists {
  let expected = regex_replace(HookContext.StackId, "^arn:[^/]+/pr-[0-9]+-([^/]+)/.*$", "preview-\${1}-boundary")
  let actual = regex_replace(Resources.*.Properties.PermissionsBoundary, "^arn:[^:]+:iam::[0-9]+:policy/", "")
  %actual == %expected
}`,
  ],
}

/** Inline role policies. Policy attachments are scoped by the same role path and boundary condition. */
export const IAM_POLICY: CatalogEntry = {
  execRoleStatements: (p) => [withBoundary(p, ['iam:PutRolePolicy', 'iam:DeleteRolePolicy']), { Effect: 'Allow', Action: ['iam:GetRolePolicy'], Resource: [rolesArn(p)] }],
  readOnlyActions: [],
  runtimeStatements: () => [],
  guardRules: [],
}
