import type { CatalogEntry, NamePatterns } from './types.ts'

const userPoolArn = (p: NamePatterns) => `arn:*:cognito-idp:*:*:userpool/${p.previewUserPoolId}`

const NOT_DELETE = 'HookContext.InvocationPoint != /^DELETE/'

// Callback and logout URLs: the preview API's URL, or localhost. A `Fn::Sub` string is judged on its literal text.
const URL_PATTERN = '/^(https:\\/\\/[^\\/:]+\\.execute-api\\.[a-z0-9-]+\\.amazonaws\\.com(\\/.*)?|http:\\/\\/localhost(:[0-9]+)?(\\/.*)?)$/'

const DYNAMIC_REF = '/^\\{\\{resolve:ssm:\\/[a-z0-9-]+\\/platform-infra\\/preview-auth\\/user-pool-id\\}\\}$/'
const PARAM_DEFAULT = '/^\\/[a-z0-9-]+\\/platform-infra\\/preview-auth\\/user-pool-id$/'

/**
 * Client rules, from #70 decision 5. The STACK input holds unresolved intrinsics (#74), so the pool id is
 * checked as the SSM dynamic reference (or a Ref to a parameter that defaults to the preview pool's SSM name).
 * Optional properties are judged only when present: CloudFormation's defaults are all within the rules.
 */
const CLIENT_GUARD = `# Cognito app clients in the shared preview pool: preview-owned, public clients, code flow, no wider scopes.
rule cognito_client_properties when HookContext.TargetName == "STACK" ${NOT_DELETE} Resources exists {
  let clients = Resources.*[ Type == "AWS::Cognito::UserPoolClient" ]
  let params = Parameters
  when %clients !empty {
    %clients {
      let pool_ref = Properties.UserPoolId.Ref
      Properties.ClientName exists
      Properties.ClientName == /^pr-[0-9]+-/
      Properties.UserPoolId exists
      Properties.UserPoolId == ${DYNAMIC_REF} or
      %params.%pool_ref.Default == ${PARAM_DEFAULT}
      Properties.AnalyticsConfiguration not exists
      when Properties.GenerateSecret exists { Properties.GenerateSecret in [false, "false"] }
      when Properties.AllowedOAuthFlows exists { Properties.AllowedOAuthFlows[*] in ["code"] }
      when Properties.AllowedOAuthScopes exists { Properties.AllowedOAuthScopes[*] in ["openid", "email", "profile"] }
      when Properties.SupportedIdentityProviders exists { Properties.SupportedIdentityProviders[*] in ["COGNITO"] }
      when Properties.CallbackURLs exists { Properties.CallbackURLs[*] == ${URL_PATTERN} }
      when Properties.LogoutURLs exists { Properties.LogoutURLs[*] == ${URL_PATTERN} }
      when Properties.ExplicitAuthFlows exists { Properties.ExplicitAuthFlows[*] in ["ALLOW_USER_SRP_AUTH", "ALLOW_REFRESH_TOKEN_AUTH"] }
    }
  }
}`

/** Branding by reference (#70 decision 4): the `ClientId` is a `Ref` to a client of the same template. */
const BRANDING_GUARD = `# Managed login branding hangs off a client of the same template, by reference.
rule cognito_branding_client_owned when HookContext.TargetName == "STACK" ${NOT_DELETE} Resources exists {
  let branding = Resources.*[ Type == "AWS::Cognito::ManagedLoginBranding" ]
  when %branding !empty {
    %branding.Properties.ClientId.Ref exists
    let refs = %branding.Properties.ClientId.Ref
    Resources.%refs.Type == "AWS::Cognito::UserPoolClient"
  }
}`

/**
 * `AWS::Cognito::UserPoolClient` and `AWS::Cognito::ManagedLoginBranding` share this entry.
 * IAM only knows `userpool/<id>` (no client condition keys, #66), so the exec role gets the client and
 * branding actions on the exact preview pool and CloudFormation ownership keeps a stack to its own client
 * (imports are denied and custom resources are off the allowlist, #70). No IAM or Secrets Manager actions,
 * because `GenerateSecret: false` is enforced.
 */
export const COGNITO_CLIENT: CatalogEntry = {
  execRoleStatements: (p) => [
    {
      Effect: 'Allow',
      Action: [
        'cognito-idp:CreateUserPoolClient',
        'cognito-idp:UpdateUserPoolClient',
        'cognito-idp:DeleteUserPoolClient',
        'cognito-idp:DescribeUserPoolClient',
        'cognito-idp:CreateManagedLoginBranding',
        'cognito-idp:UpdateManagedLoginBranding',
        'cognito-idp:DeleteManagedLoginBranding',
        'cognito-idp:DescribeManagedLoginBranding',
        'cognito-idp:DescribeManagedLoginBrandingByClient',
      ],
      Resource: [userPoolArn(p)],
    },
  ],
  readOnlyActions: [],
  // Previews call Cognito through its public endpoints: no IAM action at runtime.
  runtimeStatements: () => [],
  guardRules: [CLIENT_GUARD, BRANDING_GUARD],
}

export const COGNITO_CLIENT_TYPES = ['AWS::Cognito::UserPoolClient', 'AWS::Cognito::ManagedLoginBranding'] as const
