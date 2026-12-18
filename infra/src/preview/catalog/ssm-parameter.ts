import type { CatalogEntry } from './types.ts'

/** `AWS::SSM::Parameter`, scoped to the tier's parameter namespace for the repo. */
export const SSM_PARAMETER: CatalogEntry = {
  execRoleStatements: (p) => [
    {
      Effect: 'Allow',
      Action: [
        'ssm:PutParameter',
        'ssm:DeleteParameter',
        'ssm:GetParameter',
        'ssm:GetParameters',
        'ssm:AddTagsToResource',
        'ssm:RemoveTagsFromResource',
        'ssm:ListTagsForResource',
      ],
      Resource: [`arn:*:ssm:*:*:parameter${p.parameter}`],
    },
  ],
  // DescribeParameters has no resource-level scoping.
  readOnlyActions: ['ssm:DescribeParameters'],
  runtimeStatements: () => [],
  guardRules: [],
}
