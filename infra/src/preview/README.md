# Preview stack (admin only)

`<env>-platform-infra-preview` holds the pieces shared by every preview environment. Only the admin (tier 0) deploys it. CD never does: it lives in its own CDK app, `infra/bin/admin.ts`, which `cdk deploy --all` on `bin/platform.ts` never synthesizes, and CD's deploy role lists its stacks by exact name.

## What it holds

- The asset bucket `<env>-platform-infra-preview-assets-<account>-<region short code>` (dev: `dev-platform-infra-preview-assets-288497659558-cac1`). One `<repo>/` prefix per repo in `infra/config/preview/`. SSE-S3, Block Public Access, `BucketOwnerEnforced`, TLS only, objects expire after 30 days, unfinished multipart uploads abort after 1 day, no versioning, kept (`RETAIN`) if the stack is deleted.
- The bucket policy: writes under `<repo>/*` are denied unless from `role/preview-<repo>-file-publish`, writes outside every repo prefix are denied, and reads under `<repo>/*` are denied unless from that repo's `cdk-deploy`, `cfn-exec` or `file-publish` role. The roles do not have to exist yet.
- The SSM String parameter `/<env>/platform-infra/preview/bootstrap-version`, set to `30`.
- The Guard Hook `Private::Guard::PreviewGuard` (`PreviewGuardHook` in `guard-hook.ts`): account-wide, `FAIL` mode, filtered on stack names `pr-*`, `STACK` and `RESOURCE` targets for create, update and delete. It holds the type allowlist and the property rules. For now its rules file is empty: the generic rules come with #96. Hook admin actions and Hook resource types are denied in every repo's exec role and boundary.
- The rules bucket `<env>-platform-infra-preview-rules-<account>-<region short code>`: versioned, SSE-S3, Block Public Access, TLS only, kept (`RETAIN`) on stack delete. A `BucketDeployment` writes `preview.guard`; the bucket policy denies every write except from that deployment's handler role. The Hook reads it through its own execution role (`hooks.cloudformation.amazonaws.com`, `aws:SourceAccount`). Rules must pass on delete invocations, or teardown gets stuck.

## Deploy

Use admin credentials (SSO), from `infra/`:

```sh
pnpm cdk:admin:diff     # cdk diff -a "node bin/admin.ts" -c env=dev
pnpm cdk:admin:deploy   # cdk deploy -a "node bin/admin.ts" -c env=dev --output cdk-admin.out
```

The stack uses the standard `cdk-hnb659fds-*` bootstrap of the account, so `dev` must be bootstrapped.

## Exec role and boundary (per repo)

Generated from the catalog (`infra/src/preview/catalog/`) and each repo's `preview.resourceTypes` in `infra/config/preview/`. With an empty list only the fixed parts remain.

```
GitHub OIDC role -> cdk-deploy role --PassRole--> preview-<repo>-cfn-exec (CloudFormation only, aws:SourceAccount)
                                                     |  creates roles with
                                                     v  permissions boundary
                                          preview-<repo>-boundary (caps Lambda and custom-resource roles)
```

- `preview-<repo>-cfn-exec`: trusted only by `cloudformation.amazonaws.com` with `aws:SourceAccount`. Permissions: the types' exec statements, their explicit read-only actions on `*`, `s3:GetObject` on `<repo>/*` in the asset bucket, and `ssm:GetParameters` on `/<env>/platform-infra/*` and `/<env>/shared/*` (the dual read stays until #73 renames). No Hook or Type permissions.
- `preview-<repo>-boundary` (managed policy): the types' runtime statements, then fixed Denies: `iam:*`, `sts:AssumeRole`, `organizations:*`, `cloudformation:*`, and tampering with the boundary policy itself.

## OIDC and deploy roles, consumer contract (per repo)

- `preview-<repo>-github`: trusts only the GitHub OIDC provider, `aud` `sts.amazonaws.com`, and this exact `sub` (`StringLike`):
  `repo:<owner>@<ownerId>/<repo>@<repoId>:environment:preview:ref:refs/pull/*/merge:job_workflow_ref:RonanPresle/rpsi-common/.github/workflows/preview-deploy.yml@refs/heads/main`.
  It may only assume `preview-<repo>-cdk-deploy` and `preview-<repo>-file-publish`.
- `preview-<repo>-cdk-deploy`: assumable only by the repo's `github` role. CloudFormation actions only on `stack/pr-*-<repo>/*`; `CreateChangeSet`, `CreateStack`, `UpdateStack` and `DeleteStack` are denied unless `cloudformation:RoleArn` is `preview-<repo>-cfn-exec` (a `Null` guard also denies a missing key); `CreateChangeSet` with `ImportResourceTypes` is denied; `iam:PassRole` only on the exec role with `iam:PassedToService` `cloudformation.amazonaws.com`; `ssm:GetParameter` on the bootstrap-version parameter only; `s3:GetObject` on `<repo>/*` in the asset bucket.
- `preview-<repo>-file-publish`: assumable only by the repo's `github` role. `s3:GetBucketLocation`, `s3:ListBucket` limited to prefix `<repo>/*`, and `s3:PutObject` on `<repo>/*` in the asset bucket.
- `preview-<repo>-github-teardown`: trusts the GitHub OIDC provider and exactly three `sub` values (`StringLike`): `R:pull_request:ref:refs/pull/*/merge` and `R:pull_request:ref:refs/heads/main`, both pinned to `preview-destroy.yml`, and `R:ref:refs/heads/main:ref:refs/heads/main` pinned to `preview-sweep.yml`. It never accepts `pull_request:ref:refs/heads/*` (it would admit `pull_request_target`). `cloudformation:ListStacks`; `DescribeStacks` and `DeleteStack` only on `stack/pr-*-<repo>/*`; `DeleteStack` denied unless `cloudformation:RoleArn` is the exec role (plus a `Null` guard); `iam:PassRole` only on the exec role. No S3 access.

```
deploy:   GitHub OIDC role (preview-<repo>-github) --> cdk-deploy --PassRole--> cfn-exec
                                                  \--> file-publish --PutObject--> <repo>/* in the asset bucket
teardown: GitHub OIDC role (preview-<repo>-github-teardown) --DeleteStack + PassRole--> cfn-exec
```

What the consumer repo must do:

1. Create a GitHub Environment named `preview`, with no branch restriction (PR merge refs must be able to use it). It holds the end-to-end secrets `E2E_USER_EMAIL` and `E2E_USER_PASSWORD` of a preview-only test user.
2. Call rpsi-common `preview-deploy.yml` from `main`, on `pull_request` `opened`, `synchronize` and `reopened`. Workflow rules (claims cannot show the event): the build job has no `id-token` and runs the PR's install and synth; the deploy job declares `environment: preview`, takes the OIDC token and runs only rpsi-common steps (`cdk deploy --app cdk.out`). The stack name is built from `github.event.pull_request.number`: `pr-<n>-<repo>`.
3. Keep `run_workflows_from_fork_pull_requests` and `send_write_tokens_to_workflows` off.
4. Synthesize with this block (`generateBootstrapVersionRule: false` drops the bootstrap-version rule):

```ts
new DefaultStackSynthesizer({
  fileAssetsBucketName: '<env>-platform-infra-preview-assets-${AWS::AccountId}-<short region>',
  bucketPrefix: '<repo>/',
  fileAssetPublishingRoleArn: 'arn:${AWS::Partition}:iam::${AWS::AccountId}:role/preview-<repo>-file-publish',
  deployRoleArn: 'arn:${AWS::Partition}:iam::${AWS::AccountId}:role/preview-<repo>-cdk-deploy',
  cloudFormationExecutionRole: 'arn:${AWS::Partition}:iam::${AWS::AccountId}:role/preview-<repo>-cfn-exec',
  bootstrapStackVersionSsmParameter: '/<env>/platform-infra/preview/bootstrap-version',
  generateBootstrapVersionRule: false,
  useLookupRoleForStackOperations: false,
})
```

Also turn version reporting off (context `aws:cdk:version-reporting: false`), so no `CDKMetadata` resource or bootstrap version rule is added.
