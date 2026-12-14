# Preview stack (admin only)

`<env>-platform-infra-preview` holds the pieces shared by every preview environment. Only the admin (tier 0) deploys it. CD never does: it lives in its own CDK app, `infra/bin/admin.ts`, which `cdk deploy --all` on `bin/platform.ts` never synthesizes, and CD's deploy role lists its stacks by exact name.

## What it holds

- The asset bucket `<env>-platform-infra-preview-assets-<account>-<region short code>` (dev: `dev-platform-infra-preview-assets-288497659558-cac1`). One `<repo>/` prefix per repo in `infra/config/preview/`. SSE-S3, Block Public Access, `BucketOwnerEnforced`, TLS only, objects expire after 30 days, unfinished multipart uploads abort after 1 day, no versioning, kept (`RETAIN`) if the stack is deleted.
- The bucket policy: writes under `<repo>/*` are denied unless from `role/preview-<repo>-file-publish`, writes outside every repo prefix are denied, and reads under `<repo>/*` are denied unless from that repo's `cdk-deploy`, `cfn-exec` or `file-publish` role. The roles do not have to exist yet.
- The SSM String parameter `/<env>/platform-infra/preview/bootstrap-version`, set to `30`.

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
