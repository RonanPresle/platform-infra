# Mechanisms for a resource-type allowlist and own-stack-only scoping in CDK deploys

Research for [#65](https://github.com/RonanPresle/platform-infra/issues/65), part of map [#64](https://github.com/RonanPresle/platform-infra/issues/64).
Researched 2026-12-09 against AWS primary sources, the Service Authorization Reference (SAR) JSON, and the source of `aws-cdk` 2.1148.0 and `aws-cdk-lib` 2.275.0 as installed in this repo.

## Question

For a CDK deploy driven by a GitHub OIDC role, which AWS mechanisms can enforce that:

1. only CloudFormation stacks named `pr-*-hikers-*` are created, updated or deleted;
2. those stacks contain only resource types from an explicit allowlist;
3. every resource they create or change is one the stack owns?

**Threat model used here.** PR code is semi-trusted. During `cdk synth` it runs in the job that holds the OIDC credentials, so assume an attacker can call any AWS API directly with those credentials and every role they chain into. Controls that rely on the CDK CLI behaving well don't count. Only IAM, CloudFormation-side checks and account-level controls count.

## Summary

| Mechanism | Stack-name scoping (1) | Type allowlist (2) | Own-resources-only (3) | Available without an Organization |
|---|---|---|---|---|
| Deploy-role policy on `stack/pr-*-hikers-*/*` plus a `cloudformation:RoleArn` condition | **Yes** | No | No (indirectly: forces the exec role) | Yes |
| `cloudformation:ResourceTypes` condition | No | Partly, and impractical with the CDK CLI | No | Yes |
| Exec role scoped per service with name-prefix ARNs | No | Implicitly (unlisted services fail) | **Yes, for name-addressable services** | Yes |
| `aws:RequestTag` / `aws:ResourceTag` | No | No | Partly (uneven support) | Yes |
| Permissions boundary enforced via `iam:PermissionsBoundary` | No | No | **Required** to stop escalation through roles the stack creates | Yes |
| CloudFormation Guard Hook (account-level) | Can filter by name or role | **Yes, enforced server-side** | Partly (checks resolved properties) | Yes |
| SCPs and RCPs | Yes | Yes | Yes | **No**: they need AWS Organizations with all features enabled |

**Recommended combination** (input for the decision tickets):

1. **The OIDC role can only assume a dedicated preview deploy role.** It gets no direct resource permissions, following the platform-infra `*-cdk-deploy` precedent.
2. **The preview deploy role** gets CloudFormation actions on `arn:aws:cloudformation:<r>:<a>:stack/pr-*-hikers-*/*` only. `CreateChangeSet`, `CreateStack`, `UpdateStack` and `DeleteStack` require `cloudformation:RoleArn` to equal the preview exec role, with a `Null: false` guard. It gets `iam:PassRole` on that exec role only, with `iam:PassedToService = cloudformation.amazonaws.com`, plus read access to its own asset bucket.
3. **The preview exec role** is trusted by `cloudformation.amazonaws.com` only (with `aws:SourceAccount`). It is scoped per service to `pr-*`-prefixed physical names, or to API-specific name conditions where ARNs are ID-based. It has no `cloudformation:*Type*` or Hook permissions.
4. **IAM in the exec role:** it may create or modify roles only under `role/pr-*-hikers-*`, and only with `iam:PermissionsBoundary` equal to a platform-owned preview boundary. It is denied `DeleteRolePermissionsBoundary` and any change to the boundary policy. `iam:PassRole` is limited to `role/pr-*-hikers-*` and the allowed services. The boundary itself limits runtime roles to `pr-*` resources.
5. **An account-level Guard Hook**, owned by platform-infra, runs in `FAIL` mode, targets `STACK` and `RESOURCE`, and has stack filters matching `pr-*` names or the preview exec role. The `STACK` rule enforces the type allowlist. The `RESOURCE` rules check resolved physical names and properties, such as which user pool a client belongs to and that boundaries are present. The rules live in a bucket the preview roles can't write.
6. **Don't rely on `cloudformation:ResourceTypes`.** The Hook does that job server-side, whatever request parameters the attacker sends.

## Mechanism details

### 1. Deploy-role resource scoping and `cloudformation:RoleArn`

**What it enforces.** Most stack-mutating CloudFormation actions take the `stack` resource type, whose ARN embeds the stack name: `arn:${Partition}:cloudformation:${Region}:${Account}:stack/${StackName}/${Id}`. A policy on `stack/pr-*-hikers-*/*` matches both the stack name and the full stack ID [CFN-IAM]. The SAR lists these condition keys:

- `CreateChangeSet`: `cloudformation:RoleArn`, `ResourceTypes`, `ImportResourceTypes`, `TemplateUrl`, `ChangeSetName`, `DisableValidation`, `aws:RequestTag`, `aws:TagKeys`.
- `CreateStack` and `UpdateStack`: the same, minus `ChangeSetName` and `ImportResourceTypes`.
- `DeleteStack`: `cloudformation:RoleArn`.
- `ExecuteChangeSet`: `cloudformation:ChangeSetName` only [SAR-CFN].

**The `RoleArn` gate matters.** If no role is given, "CloudFormation uses the role that was previously associated with the stack. If no role is available, CloudFormation uses a temporary session that's generated from your user credentials" [API-CreateStack]. Requiring `cloudformation:RoleArn` to equal the exec role (with `Null` false) stops the deploy role from creating a stack under its own credentials or under some other role. "When you specify a service role, CloudFormation always uses that role for all operations that are performed on that stack. It is not possible to remove a service role attached to a stack after the stack is created" [CFN-ServiceRole].

**Gotchas.**
- `pr-*-hikers-*` is a glob: `*` crosses hyphens. Any stack whose name happens to match is in scope. That's fine as long as no non-preview stack is ever named `pr-…`. The naming contract belongs in platform-infra docs.
- "Other users that have permissions to perform operations on this stack are able to use this role, regardless of whether those users have the `iam:PassRole` permission" [CFN-ServiceRole]. Anyone else with `UpdateStack` on `pr-*` stacks inherits the exec role's power.
- `ExecuteChangeSet` carries no `RoleArn`. The role is fixed when `CreateChangeSet` runs, so the gate must sit on `CreateChangeSet`.
- The CDK CLI always creates change sets with `IncludeNestedStacks: true` [CDK-CLI]. Nested stacks are created by the exec role, which then needs `cloudformation:CreateStack` and related actions on `stack/pr-*-hikers-*/*`. CloudFormation-generated nested stack names start with the parent stack name. This is the usual behaviour, but this research didn't verify it in a primary source.
- The sweeper needs `DeleteStack` on the same ARN pattern, with the same `RoleArn` condition. Deletion runs as the exec role, so the exec role needs delete permissions for every allowlisted type.

### 2. `cloudformation:ResourceTypes`

**What it enforces.** This multivalued key (`ArrayOfString`) is available on `CreateStack`, `UpdateStack` and `CreateChangeSet` [SAR-CFN]. "This condition is checked against the resource types that users declare in the `ResourceTypes` parameter … When using this parameter, users must specify all the resource types that are in their template" [CFN-IAM]. The API reference adds: "If the list of resource types doesn't include a resource that you're creating, the stack creation fails. By default, CloudFormation grants permissions to all resource types" [API-CreateStack]. Values support `AWS::*`, `AWS::<service>::*`, `Custom::*` and `Custom::<name>` [CFN-IAM].

The enforcement therefore has two steps. IAM checks that the declared list is a subset of the allowlist. CloudFormation then checks that the template's types are a subset of the declared list.

**Gotchas (serious).**
- **A missing key matches.** `ForAllValues` "returns `true` if there are no context keys in the request", so the policy must add `"Null": {"cloudformation:ResourceTypes": "false"}` [IAM-MultiValued]. Without that guard, a caller that omits the parameter bypasses the allowlist.
- **The CDK CLI never sends `ResourceTypes`.** `commonPrepareOptions()` sends `Capabilities: [CAPABILITY_IAM, CAPABILITY_NAMED_IAM, CAPABILITY_AUTO_EXPAND]`, `RoleARN`, `TemplateURL`/`TemplateBody`, `Tags`, `Parameters`, notification ARNs and rollback configuration, and nothing else [CDK-CLI]. Enforcing this key means replacing `cdk deploy` with a custom deploy step.
- **Capabilities may be mutually exclusive with `ResourceTypes`.** Both the `CreateStack` and `CreateChangeSet` API references state: "Only one of the `Capabilities` and `ResourceType` parameters can be specified" [API-CreateStack] [API-CreateChangeSet]. Any CDK stack with a Lambda has IAM roles and needs `CAPABILITY_IAM`. If that statement holds, the key is unusable for these stacks. **Not verified empirically; a prototype is needed before relying on it either way.**
- It is a request-time check only. This research found no documentation of how it applies to nested stack templates, or to resources a macro or transform expands into.
- It says nothing about *which* resource of an allowed type is touched. For example, `AWS::Cognito::UserPoolClient` on another app's pool passes.

**Verdict.** Weak. A Guard Hook gives the same guarantee server-side without depending on request parameters.

### 3. Execution role scoped per service with name-prefix ARNs

**What it enforces.** CloudFormation makes every provisioning call with the service role's credentials [CFN-ServiceRole]. If the exec role only allows actions on `pr-*`-named resources, CloudFormation can't create, update or delete anything else. That is the backbone of the "own resources only" requirement, and it also defeats import-based adoption of foreign resources (see the gotchas). Services the exec role doesn't list fail outright, which acts as a coarse type allowlist.

**Name-addressable services** (ARN embeds a caller-chosen name) [SAR JSON]:

| Service | ARN pattern |
|---|---|
| Lambda | `function:${FunctionName}` |
| CloudWatch Logs | `log-group:${LogGroupName}` |
| DynamoDB | `table/${TableName}` |
| S3 | `bucket` = `arn:aws:s3:::${BucketName}` |
| SSM | `parameter/${Name}` |
| IAM | `role/${RoleName}` |
| CloudFormation | `stack/${StackName}/${Id}` |

SQS, SNS and EventBridge rules are also name-based.

**ID-based or coarse ARNs** (prefix scoping impossible) [SAR JSON]:
- **API Gateway (v1 and v2)**: `arn:aws:apigateway:${Region}::/apis/${ApiId}` and `/restapis/${RestApiId}`, with HTTP-verb actions (`POST`, `PATCH`, `PUT`, `DELETE`). Creation is `POST` on the collection (`/apis`). Mitigation: the `Api` and `RestApi` resources support `apigateway:Request/ApiName` and `apigateway:Resource/ApiName`, so create and mutate can be conditioned on the name `pr-*`. Child resources such as `Route`, `Stage` and `Integration` don't list the `ApiName` key, only `aws:ResourceTag`, so scoping them needs tags or the Hook.
- **Cognito user pool clients**: `CreateUserPoolClient`, `UpdateUserPoolClient` and `DeleteUserPoolClient` authorize only against `userpool/${UserPoolId}` and take no condition keys. **IAM cannot limit a role to "its own app client"**: any role allowed to create a client on the shared pool can also update or delete *every* client in that pool. The Cognito ticket needs another control, such as a Hook rule, a platform-owned custom resource, or a separate pool.
- **CloudFront distributions** and **Lambda event source mappings** are ID-based.

**Gotchas.**
- CloudFormation-generated physical names usually start with the stack name, for example `pr-12-hikers-api-FnServiceRole…`. Truncation rules vary by type, such as IAM's 64-character role names and S3 lower-casing. **Verify per allowlisted type**, or force explicit `pr-*` names in CDK.
- **CDK custom resources bypass the exec role.** `LogRetention` synthesizes a `Custom::LogRetention` resource backed by an `AWS::Lambda::Function`. That function's own IAM role, created *in the stack*, gets `logs:PutRetentionPolicy` and `logs:DeleteRetentionPolicy` on `Resource: "*"` [CDK-LogRetention]. CloudFormation only invokes the function. The work happens with the function's role, not the exec role. The same holds for `AwsCustomResource`, `BucketDeployment`, `autoDeleteObjects` and any `Provider` framework. Two consequences follow:
  1. the exec role needs `lambda:InvokeFunction` on `pr-*` functions to drive custom resources. This is common knowledge, but no primary source stating it was found;
  2. whatever permissions the template grants that Lambda role are effectively unrestricted unless a permissions boundary caps them (§5). Prefer CDK options that avoid custom resources, such as setting `logGroup` explicitly instead of `logRetention`.
- **Import adoption.** `CreateChangeSet` accepts `ResourcesToImport` (covered by the `cloudformation:ImportResourceTypes` key) and `ImportExistingResources` (no condition key in the SAR) [API-CreateChangeSet] [SAR-CFN]. A stack could adopt an existing resource by name, then change or delete it. Only exec-role name scoping stops that, because later updates or deletes on a non-`pr-*` resource are denied. Also deny imports at the deploy role by requiring `cloudformation:ImportResourceTypes` to be null on `CreateChangeSet`, a defence-in-depth step.

### 4. `aws:RequestTag` and `aws:ResourceTag` with stack tags

**What it enforces.** "CloudFormation also propagates these tags to the resources created in the stack" [API-CreateStack]. It also auto-adds `aws:cloudformation:stack-name`, `aws:cloudformation:stack-id` and `aws:cloudformation:logical-id`. The `aws:` prefix "is reserved for AWS use", so tenants cannot forge it [CFN-Tags]. Conditioning mutate actions on `aws:ResourceTag/...` could therefore tie actions to resources from `pr-*` stacks.

**Gotchas.**
- "The propagation of stack-level tags to resources, including tags with the `aws:` prefix, varies by resource type" [CFN-Tags]. Coverage is uneven.
- Support for `aws:ResourceTag` is per action. For example, Lambda `UpdateFunctionCode` and `DeleteFunction` get it only through the resource-level key on `function`. `cognito-idp` client actions have none that help, because the pool's tags are the dev pool's tags [SAR JSON].
- User-chosen tags are attacker-controlled at create time. Only the `aws:`-prefixed tags are unforgeable. Whether IAM evaluates `aws:RequestTag/aws:cloudformation:stack-name` at create time is **not documented**; prototype it before relying on it.
- On the deploy role, `aws:RequestTag` on `CreateChangeSet` can force a stack tag such as `preview-repo=hikers`. That only labels the stack. It doesn't constrain contents.

**Verdict.** Use it as a supplement for ID-based ARNs, such as API Gateway children. Don't make it the primary control.

### 5. Permissions boundaries via `iam:PermissionsBoundary`

**What it enforces.** "An entity's permissions boundary allows it to perform only the actions that are allowed by both its identity-based policies and its permissions boundaries" [IAM-Boundaries]. The key `iam:PermissionsBoundary` is available on `CreateRole`, `PutRolePolicy`, `AttachRolePolicy`, `PutRolePermissionsBoundary` and `DeleteRolePermissionsBoundary` [SAR-IAM].

The canonical delegation pattern [IAM-Boundaries] has three parts:
- allow create and modify only when the boundary equals the platform boundary;
- deny `CreatePolicyVersion`, `DeletePolicy`, `DeletePolicyVersion` and `SetDefaultPolicyVersion` on the boundary policy;
- deny `Delete*PermissionsBoundary`.

CDK supports it natively. `PermissionsBoundary.of(scope)` and the `@aws-cdk/core:permissionsBoundary` context apply a boundary to every role and user in scope, including custom-resource roles [CDK-PB]. The bootstrap template can create an example boundary, `cdk-${Qualifier}-permissions-boundary-${Account}-${Region}`, with the deny statements above [CDK-Bootstrap].

**Gotchas.**
- **CDK's example boundary starts with `Allow * on *`.** It only stops IAM escalation. It doesn't confine runtime roles to `pr-*` resources. The preview boundary must be a custom, name-scoped policy.
- The boundary caps identity policies, but "implicit denies in permissions boundaries do not limit resource-based policies" for some cases. Same-account resource policies that grant a *role session* ARN directly bypass it [IAM-Boundaries]. Name scoping on who may write resource policies (S3 bucket policies, Lambda permissions) still matters.
- Without a boundary condition, the exec role's `iam:CreateRole` plus `PutRolePolicy` plus `PassRole` to Lambda equals account admin. This is the single most important control after exec-role scoping.

### 6. CloudFormation Hooks (Guard Hooks)

**What it enforces.** "A Hook contains code that is invoked immediately before CloudFormation creates, updates, or deletes stacks or specific resources … If a Hook identifies any configurations that don't comply … you may choose to either `WARN` users or `FAIL`, preventing CloudFormation from provisioning the resource" [Hooks-Concepts]. A Hook is activated per account and Region, so it applies to every stack operation regardless of caller [Hooks-Guard]. You declare it with `AWS::CloudFormation::GuardHook`:
- `TargetOperations` takes `STACK`, `RESOURCE`, `CHANGE_SET` or `CLOUD_CONTROL`;
- `FailureMode` is `FAIL` or `WARN`;
- the rules come from an S3 `RuleLocation`, read through an `ExecutionRole` trusted by `hooks.cloudformation.amazonaws.com` [CFN-GuardHook].

Inputs differ by target [Hooks-GuardRules]:
- **`STACK`**: "the whole CloudFormation template", plus the previous template. A rule such as `Resources.*.Type in [allowlist]` enforces the **type allowlist server-side**, whatever request parameters the caller sends.
- **`RESOURCE`**: the resource's properties, where "any functions, parameters, and transforms will be fully resolved". Use these for physical-name prefixes, `PermissionsBoundary` presence, the `UserPoolId` of a client, and similar checks.
- **`CHANGE_SET`**: the template plus a `Changes` list. "For `CHANGE_SET` targets, only the `CREATE` action is applicable" [Hooks-Concepts].

Stack filters [Hooks-StackFilters]:
- `StackNames` and `StackRoles` take `Include` and `Exclude` lists of up to 50 entries each.
- Wildcards `*` and `?` are supported: "The Hook is only invoked if the stack names begins with `stack-test-`" for `stack-test-*` [Hooks-Wildcards].
- `StackRoles` match the stack's IAM role ARN.
- `FilteringCriteria` is `ALL` or `ANY`.

**Gotchas.**
- The Hook definition is account-wide. If the preview exec role could run `ActivateType`, `SetTypeConfiguration`, `DeactivateType` or `SetTypeDefaultVersion`, or create `AWS::CloudFormation::GuardHook`/`LambdaHook`/`HookTypeConfig` resources, it could disable the Hook. Keep all of these out of the exec role and out of the allowlist. These actions take no resource ARN (`Resources: []` in the SAR), so they can only be allowed or denied account-wide [SAR-CFN].
- The rule bucket and the Hook's execution role must not be writable by preview roles. A Hook that can't load its rules fails.
- Stack-level rules see the template as submitted, with intrinsics unresolved. Only the `RESOURCE` target gets resolved properties [Hooks-GuardRules].
- "If you create a Hook that targets Cloud Control API operations, all stack level filters will be ignored" [Hooks-StackFilters].
- "Stack operations that result in the status of `UpdateCleanup` do not invoke a Hook": deletes after removing a resource or after replacement skip `preDelete` [Hooks-Concepts].
- Hooks only see CloudFormation-driven operations. Calls made by a custom-resource Lambda at runtime are invisible to them, which is another reason for §5.
- Each invocation has a 30-second timeout and 3 retries [Hooks-Concepts].
- Hooks change behaviour for **every** stack matching the filters in the account. Filter tightly on `pr-*` names, or on the preview exec role, so that `dev` and platform stacks are unaffected.
- Start in `WARN` mode, then switch to `FAIL` [Hooks-Concepts].

### 7. SCPs and RCPs

"SCPs are available only in an organization that has all features enabled", they "don't affect users or roles in the management account", and they "do not affect any service-linked role" [Orgs-SCP]. RCPs are likewise organization policies. Map #64 assumes no AWS Organization, so **both are unavailable**. Revisit them if previews move to their own account (out of scope for #64).

## Open points to prototype

1. Whether `ResourceTypes` and `Capabilities` are really mutually exclusive on `CreateChangeSet`. This only matters if the key is still wanted.
2. Whether IAM evaluates `aws:RequestTag/aws:cloudformation:stack-name` and `aws:ResourceTag/aws:cloudformation:stack-name` on create and mutate calls made by the exec role.
3. The exact generated physical-name prefixes for each allowlisted type, including truncation.
4. Whether the exec role needs `lambda:InvokeFunction` for custom resources. No primary source found.
5. Whether a Guard `STACK` rule fires separately for each nested stack template.

## Sources

- [CFN-IAM] Control CloudFormation access with IAM. https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/control-access-with-iam.html
- [SAR-CFN] SAR, AWS CloudFormation, page and JSON. https://docs.aws.amazon.com/service-authorization/latest/reference/list_awscloudformation.html and https://servicereference.us-east-1.amazonaws.com/v1/cloudformation/cloudformation.json
- [SAR JSON] SAR programmatic reference for `apigateway`, `lambda`, `logs`, `s3`, `dynamodb`, `cognito-idp`, `ssm`, `iam`: `https://servicereference.us-east-1.amazonaws.com/v1/<service>/<service>.json`
- [SAR-IAM] SAR, IAM JSON. https://servicereference.us-east-1.amazonaws.com/v1/iam/iam.json
- [API-CreateStack] https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_CreateStack.html
- [API-CreateChangeSet] https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_CreateChangeSet.html
- [CFN-ServiceRole] CloudFormation service role. https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/using-iam-servicerole.html
- [CFN-Tags] CloudFormation resource tagging. https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-properties-resource-tags.html
- [IAM-MultiValued] Single-valued vs. multivalued context keys. https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-single-vs-multi-valued-context-keys.html
- [IAM-Boundaries] Permissions boundaries for IAM entities. https://docs.aws.amazon.com/IAM/latest/UserGuide/access_policies_boundaries.html
- [Hooks-Concepts] https://docs.aws.amazon.com/cloudformation-cli/latest/hooks-userguide/hooks-concepts.html
- [Hooks-Guard] https://docs.aws.amazon.com/cloudformation-cli/latest/hooks-userguide/guard-hooks.html
- [Hooks-GuardRules] https://docs.aws.amazon.com/cloudformation-cli/latest/hooks-userguide/guard-hooks-write-rules.html
- [Hooks-StackFilters] https://docs.aws.amazon.com/cloudformation-cli/latest/hooks-userguide/hooks-stack-level-filtering.html
- [Hooks-Wildcards] https://docs.aws.amazon.com/cloudformation-cli/latest/hooks-userguide/wildcard-hook-targets.html
- [CFN-GuardHook] https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-cloudformation-guardhook.html
- [Orgs-SCP] https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps.html
- [CDK-Bootstrap] Customize CDK bootstrapping, https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-customizing.html, plus the bootstrap template shipped with `aws-cdk` 2.1148.0 (`lib/api/bootstrap/bootstrap-template.yaml`, version 33, resource `CdkBoostrapPermissionsBoundaryPolicy`)
- [CDK-CLI] `aws-cdk` 2.1148.0, `lib/index.js`: `createChangeSet()` and `commonPrepareOptions()`
- [CDK-LogRetention] `aws-cdk-lib` 2.275.0, `aws-logs/lib/log-retention.js`
- [CDK-PB] `aws-cdk-lib` 2.275.0, `core/lib/permissions-boundary.d.ts` (`PERMISSIONS_BOUNDARY_CONTEXT_KEY = "@aws-cdk/core:permissionsBoundary"`)
