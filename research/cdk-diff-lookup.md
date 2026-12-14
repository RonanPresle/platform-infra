# What `cdk diff --app cdk.out` needs from AWS

Research for [#103](https://github.com/RonanPresle/platform-infra/issues/103), part of the map [#102](https://github.com/RonanPresle/platform-infra/issues/102).

Versions read: CDK CLI `aws-cdk@2.1149.0` (the version both repos install; source in
[aws/aws-cdk-cli at tag `aws-cdk@v2.1149.0`](https://github.com/aws/aws-cdk-cli/tree/aws-cdk%40v2.1149.0)),
`aws-cdk-lib@2.278.0`. The diff command is the one in rpsi-common's `cdk-diff.yml`:

```sh
cdk diff --method=template --app cdk.out -c env=<env>
```

Paths below starting with `toolkit-lib/` are under `packages/@aws-cdk/toolkit-lib/lib/api/` of that tag;
`cli/cdk-toolkit.ts` is `packages/aws-cdk/lib/cli/cdk-toolkit.ts`.

## Answer

- `cdk diff --method=template --app cdk.out` makes, per stack, `sts:GetCallerIdentity`, an optional
  `sts:AssumeRole` of the lookup role, an `ssm:GetParameter` of the bootstrap version (only when the
  lookup role was assumed), then `cloudformation:DescribeStacks` and, if the stack exists,
  `cloudformation:GetTemplate`. Nothing else for our two apps. It creates no change set, uploads no
  asset and runs no context lookup.
- The CloudFormation and SSM reads use the lookup role when the stack manifest names one and it can
  be assumed. Otherwise they use the caller's own credentials.
- A custom role works, and so does no lookup role. The cleanest choice is no lookup role:
  `useLookupRoleForStackOperations: false` on `DefaultStackSynthesizer`. The diff role then reads the
  stacks directly and needs no `sts:AssumeRole` at all.
- Smallest policy: `cloudformation:DescribeStacks` and `cloudformation:GetTemplate` on
  `arn:aws:cloudformation:<region>:<account>:stack/<stack-name>/*` for each stack the app contains.
  Undeployed stacks work as long as their name is in the policy.

## 1. Calls, in order, and whose credentials make them

`CdkToolkit.diff` (`cli/cdk-toolkit.ts`, lines 285-425):

1. Loads `cdk.out` as a directory app. There is no synth, so no context provider lookups run.
   `validateStacks` only checks local metadata.
2. For each stack, calls `deployments.readCurrentTemplateWithNestedStacks(stack)`
   (`toolkit-lib/deployments/deployments.ts:361`). This calls
   `EnvironmentAccess.accessStackForLookupBestEffort` (`toolkit-lib/environment/environment-access.ts:130`).
3. `resolveEnvironment`, `ResourceMigrator.tryGetResources` (reads a local `migrate.json`) and the
   formatter make no AWS call. `--method=template` skips `tryCreateDiffChangeSet`, which is the
   only path that would create a change set with the deploy role (`cli/cdk-toolkit.ts:378`).

Credential selection inside `accessStackForLookupBestEffort` → `accessStackForLookup` → `prepareSdk` →
`SdkProvider.forEnvironment` (`toolkit-lib/aws-auth/sdk-provider.ts:154`):

| # | Call | Credentials | Source |
|---|------|-------------|--------|
| 1 | `sts:GetCallerIdentity` (find the caller's account, partition for `${AWS::Partition}`, and validate creds) | caller | `sdk-provider.ts:273` `defaultAccount`, `sdk.ts:1297` `currentAccount`, `sdk.ts:1326` `validateCredentials`, `environment/placeholders.ts` |
| 2 | `sts:AssumeRole` on `stack.lookupRole.arn`, only if the manifest has a `lookupRole` | caller | `sdk-provider.ts:182` |
| 3 | `ssm:GetParameter /cdk-bootstrap/hnb659fds/version`, only if step 2 succeeded | lookup role | `environment-access.ts:103`, `environment-resources.ts:140` |
| 4 | `cloudformation:DescribeStacks` (`StackName` = stack name) | lookup role if assumed, else caller | `cloudformation/stack-helpers.ts:28` |
| 5 | `cloudformation:GetTemplate` (`TemplateStage: Original`), only if the stack exists | same as 4 | `stack-helpers.ts:76` |
| 6 | `cloudformation:ListStackResources`, only if the template has CDK nested stacks | same as 4 | `cloudformation/nested-stack-helpers.ts:63` |

Fallbacks, all in the source above:

- **AssumeRole fails** (for example, the diff role no longer has `sts:AssumeRole` on the lookup role):
  the caller's credentials are for the stack's account (`correctDefault`), so the CLI warns
  `... could not be used to assume '<arn>', but are for the right account. Proceeding anyway.` and
  `Lookup role <arn> was not assumed. Proceeding with default credentials.`, then does steps 4-5 with
  the caller's credentials (`sdk-provider.ts:198-211`, `environment-access.ts:109-112`). The version
  check (step 3) is skipped.
- **Version check fails** (the lookup role can't read the SSM parameter, or the version is under 8):
  the error is caught and the CLI retries with the stack's **deploy role** (`assumeRoleArn`)
  (`environment-access.ts:136-141`). If that AssumeRole also fails, it falls back to the caller as above.
- **Stack does not exist**: `DescribeStacks` returns `ValidationError: Stack with id <name> does not exist`.
  CDK treats that as an empty template, so the diff shows every resource as added
  (`stack-helpers.ts:37`, `template()` returns `{}`). Any other error, including `AccessDenied`,
  fails the diff. A denied `DescribeStacks` is not caught by the fallbacks above, which only cover
  getting credentials.
- **No `lookupRole` in the manifest**: `prepareSdk` is called with no role, so steps 4-5 run with the
  caller's credentials. There is no warning and no SSM read.

Both apps' manifests today, from a fresh synth (`platform-infra`, env `dev`) and Hikers' default synthesizer:
every stack has `lookupRole.arn = cdk-hnb659fds-lookup-role-288497659558-ca-central-1`,
`requiresBootstrapStackVersion: 8`, `bootstrapStackVersionSsmParameter: /cdk-bootstrap/hnb659fds/version`.
No template has a CDK nested stack (no `AWS::CloudFormation::Stack` with `aws:asset:path`), so step 6
never runs today.

## 2. Options for the role

### a. No lookup role (recommended)

`DefaultStackSynthesizer` emits `lookupRole` only when `useLookupRoleForStackOperations && lookupRoleArn`
(`aws-cdk-lib@2.278.0`, `core/lib/stack-synthesizers/default-synthesizer.js`). The prop's doc reads
"Use the lookup role when performing a `cdk diff`. If set to `false`, the `deploy role` credentials will
be used to perform a `cdk diff`" (`default-synthesizer.d.ts:76-86`).

**Flag:** that doc sentence does not match the CLI source. With no `lookupRole`, `accessStackForLookup`
succeeds with the **caller's** credentials and never reaches the deploy-role fallback
(`environment-access.ts:92-141`). The deploy role is only used by `--method=change-set|auto`.
The source governs, but confirm on the first run with `cdk diff -v`. The debug log shows which
credentials are used.

Effect:

- The diff role makes calls 1, 4 and 5 itself. It needs no `sts:AssumeRole` and no SSM read.
- Templates don't change, only `manifest.json`. The prop is used nowhere else in the synthesizer.
- `cdk deploy` also reads the current template through `accessStackForLookupBestEffort`, but only when
  `--require-approval` is not `never` (`cli/cdk-toolkit.ts:2517-2522`). It does the same to explore a
  failed deployment, best effort (`deployments.ts:455,553`). Both repos deploy with
  `--require-approval never` (`.github/actions/deploy/action.yml`), so CD is unaffected. With no lookup role,
  a failed-deploy diagnosis runs with the `*-github-deploy` role's own credentials, which may lack
  read access. You lose diagnostics, but nothing fails because of it.
- The synthesizer's `lookupRole` getter, which feeds context lookups at synth time, is separate and unchanged.
  Neither app uses `fromLookup`/`valueFromLookup`.

Changes: `platformSynthesizer` in `infra/src/synthesizer.ts` gets `useLookupRoleForStackOperations: false`
(the `bootstrap=true` branch can keep the default, since admins run it). Hikers passes an explicit
`new DefaultStackSynthesizer({ useLookupRoleForStackOperations: false })` to `HikersStack` (it uses the
default synthesizer today).

### b. Custom lookup role (`lookupRoleArn`)

This works, but adds a role and a hop without narrowing anything beyond option a. The custom role needs:

- a trust policy that lets `<env>-<app>-github-diff` assume it, and `sts:AssumeRole` on the diff role;
- `ssm:GetParameter` on `arn:aws:ssm:<region>:<account>:parameter/cdk-bootstrap/hnb659fds/version`.
  Without it, the version check throws and the CLI falls through to the deploy role and then to the caller,
  with warnings in the PR comment;
- the same CloudFormation reads as below.

It only pays off if one read-only role must be shared by several callers.

### c. Keep the manifest, drop the diff role's `sts:AssumeRole`

This works through the fallback. The diff role's own reads are used, but every stack prints two warnings,
which go into the PR comment because the workflow pipes `2>&1`. It also depends on a fallback the code
calls "a backwards compatibility mechanism" (`environment-access.ts` `TargetEnvironment.isFallbackCredentials`).
Not recommended.

Whatever the option, the change that matters for the security bar is removing
`sts:AssumeRole` on `cdk-hnb659fds-lookup-role-*` from the diff roles' identity policies
(`inlinePolicies`, `infra/src/github-deploy-roles/stack.ts`). The bootstrap lookup role trusts the whole
account (`Principal: AWS: <account>`) and carries `ReadOnlyAccess` with only a KMS decrypt deny
(bootstrap template, `packages/aws-cdk/lib/api/bootstrap/bootstrap-template.yaml`, `LookupRole`). So any
principal whose own policy allows the AssumeRole can read nearly the whole account. Removing the grant
from the diff roles closes that path for PR code.

PR code really does run with the diff role: the diff job runs `pnpm install` from the PR's lockfile and the
CDK CLI from the PR's `node_modules`, on a `cdk.out` synthesized by PR code. The diff role's policy is
therefore what PR code can do.

## 3. Smallest policy

IAM reference: `DescribeStacks` and `GetTemplate` accept the `stack` resource type,
`arn:${Partition}:cloudformation:${Region}:${Account}:stack/${StackName}/${Id}`
([Service Authorization Reference, CloudFormation](https://docs.aws.amazon.com/service-authorization/latest/reference/list_awscloudformation.html)).
`sts:GetCallerIdentity` needs no permission and can't be denied
([STS API reference](https://docs.aws.amazon.com/STS/latest/APIReference/API_GetCallerIdentity.html)).

With option a, the identity policy of each diff role becomes:

```jsonc
// dev-hikers-github-diff
{
  "Effect": "Allow",
  "Action": ["cloudformation:DescribeStacks", "cloudformation:GetTemplate"],
  "Resource": ["arn:aws:cloudformation:ca-central-1:288497659558:stack/dev-hikers/*"]
}

// dev-platform-infra-github-diff
{
  "Effect": "Allow",
  "Action": ["cloudformation:DescribeStacks", "cloudformation:GetTemplate"],
  "Resource": [
    "arn:aws:cloudformation:ca-central-1:288497659558:stack/dev-shared-github-oidc-provider/*",
    "arn:aws:cloudformation:ca-central-1:288497659558:stack/dev-shared-github-deploy-roles/*",
    "arn:aws:cloudformation:ca-central-1:288497659558:stack/dev-shared-auth/*",
    "arn:aws:cloudformation:ca-central-1:288497659558:stack/dev-platform-infra-preview-auth/*"
  ]
}
```

- The platform-infra list is exactly `platformInfraDeployableStacks(env)` in
  `infra/src/github-deploy-roles/stack.ts`, the stacks of `infra/bin/platform.ts` and of the CI `cdk.out`.
  The admin-only `dev-platform-infra-preview` (`infra/bin/admin.ts`) is not in that `cdk.out` and stays out.
- Hikers' app has one stack, `<env>-<app>` = `dev-hikers` (`infra/src/naming.ts`). If Hikers PRs later diff
  their preview stack, add `stack/pr-*-hikers/*`, the pattern the preview roles already use
  (`infra/src/preview/chain-statements.ts`).
- Add `cloudformation:ListStackResources` on the same ARNs only if an app gains a CDK nested stack.
- Do not scope with `aws:ResourceTag` conditions: a stack that doesn't exist has no tags, so those
  conditions would deny the `DescribeStacks` that must return "does not exist".
- No `ssm:`, `s3:`, `kms:` or `sts:AssumeRole` permission is needed.

## 4. Uncertain points

1. **Undeployed stacks.** It's inferred, not tested here, that a name-scoped `DescribeStacks` on a stack that doesn't exist returns
   `ValidationError ... does not exist` rather than `AccessDenied`. The ARN pattern `stack/<name>/*` matches
   whatever stack id the request is authorized against. Precedent in this repo: `dev-platform-infra-cdk-deploy`
   and the preview chain authorize CloudFormation by name pattern and create stacks that didn't exist.
   Verify once: `aws cloudformation describe-stacks --stack-name dev-hikers-does-not-exist` under the new
   policy for a covered name (adjust the resource), and expect `ValidationError`.
2. **`useLookupRoleForStackOperations` doc vs source** (see 2a). Confirm with `cdk diff -v` that no
   AssumeRole happens and no warning is printed.
3. **The service reference maps the `DescribeStacks` API to `cloudformation:DescribeStacks` and
   `cloudformation:ListStacks`.** The description says `ListStacks` is only needed to describe *all* stacks
   (no `StackName`). CDK always passes `StackName`, so `ListStacks` should not be needed. If the first run
   shows `AccessDenied` on `ListStacks`, add it (`Resource: "*"`, it is account-level and only lists summaries).
4. **CLI upgrades.** This reflects `aws-cdk@2.1149.0`. The fallback chain has changed before (bootstrap v6-v8).
   A new CLI could add calls to `diff`. The PR diff fails loudly with `AccessDenied` if it does, so it can't break silently.
