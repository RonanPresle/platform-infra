# platform-infra

Infrastructure shared by several projects, deployed with AWS CDK.

## Stacks

| Stack | Content |
|---|---|
| `<env>-platform-infra-github-oidc-provider` | Admin-only stack (`infra/bin/admin.ts`, never deployed by CD) with the GitHub OIDC provider (`https://token.actions.githubusercontent.com`, client id `sts.amazonaws.com`). Retained on stack deletion. Unique per account. The deployed `<env>-shared-github-oidc-provider` is replaced by it, see [First deploy](#first-deploy-manual-sso-admin). |
| `<env>-shared-github-deploy-roles` | One IAM role per configured entry, assumable by GitHub Actions through OIDC, only from the `rpsi-common` workflows (see [Trust model](#trust-model)). Standard `deploy` roles can only assume the 4 CDK bootstrap roles of the configured region (`cdk-hnb659fds-deploy-role-<account-id>-<region>`, `cdk-hnb659fds-file-publishing-role-<account-id>-<region>`, `cdk-hnb659fds-image-publishing-role-<account-id>-<region>`, and `cdk-hnb659fds-lookup-role-<account-id>-<region>`); deploying in another region requires bootstrapping that region and updating the config. `diff` roles can only assume the CDK lookup role (`cdk-hnb659fds-lookup-role-<account-id>-<region>`), enough for `cdk diff` but not `cdk deploy`. Dev includes `dev-platform-infra-github-diff`, `dev-hikers-github-diff`, and `dev-platform-infra-github-deploy`, which is scoped to the CDK file-publishing and lookup roles plus `dev-platform-infra-cdk-deploy` (passing `dev-platform-infra-cfn-exec` to CloudFormation). `dev-platform-infra-cdk-deploy` lists its CloudFormation stacks by exact name (`<env>-shared-{github-oidc-provider,github-deploy-roles,auth}` and `<env>-platform-infra-preview-auth`); the admin-only `<env>-platform-infra-preview` is never listed. `dev-platform-infra-cfn-exec` can write SSM parameters under `/<env>/shared/auth/*` and `/<env>/platform-infra/preview-auth/*`. If CD can't update its own deploy role (for example after this list changes), the admin redeploys `<env>-shared-github-deploy-roles` with `-c bootstrap=true`. |
| `<env>-shared-auth` | Invite-only Amazon Cognito User Pool (email sign-in, 12+ character strong password policy, MFA off for now as a non-production exception, retained on stack deletion) with a Managed Login v2 prefix domain, config-driven per-app groups (`hikers-viewer`, `hikers-editor` in `dev`), and SSM Parameter Store exports (`/<env>/shared/auth/user-pool-id`, `/<env>/shared/auth/domain`). The `dev` pool is shared by `dev` and sandboxes for now. |
| `<env>-platform-infra-preview-auth` | Dedicated Cognito User Pool for preview environments, a second instance of the auth stack (same settings and groups as `<env>-shared-auth`, no custom attributes, own domain prefix, config in `infra/config/preview-auth/`). Publishes `/<env>/platform-infra/preview-auth/{user-pool-id,domain}`. Deployed by CD once the CD roles change is deployed. See the [preview README](infra/src/preview/README.md). |
| `<env>-platform-infra-preview` | Admin-only stack with the preview asset bucket and its bootstrap-version parameter, deployed by the admin from `infra/bin/admin.ts` (never by CD). See [infra/src/preview/README.md](infra/src/preview/README.md); accepted risks: [Residual risks](infra/src/preview/README.md#residual-risks). |

Each stack has its own config folder in `infra/config/<stack>/`:
`config.json5` holds shared defaults, deep-merged with `config.<env>.json5`.

## Prerequisites

- Node (see `.nvmrc`) and pnpm.
- An SSO profile with admin access to `<account-id>`, exported for every
  command below:

  ```sh
  export AWS_PROFILE=<aws-profile>
  aws sso login
  ```

- The account bootstrapped for CDK in `<region>`:
  `pnpm --filter infra exec cdk bootstrap aws://<account-id>/<region>`.

## First deploy (manual, SSO admin)

The roles stack imports the provider by ARN, so the provider must exist first.
It belongs to the admin app (`infra/bin/admin.ts`, standard bootstrap roles).
Pass `-c bootstrap=true` so CDK uses the default bootstrap roles before the scoped
`dev-platform-infra-cdk-deploy` and `dev-platform-infra-cfn-exec` roles exist
(any later manual change to `cfn-exec` or `cdk-deploy` also requires
`-c bootstrap=true`).

```sh
pnpm install
pnpm test && pnpm lint && pnpm typecheck
cd infra
# Fresh account: create the provider with the admin app.
pnpm exec cdk deploy -a "node bin/admin.ts" -c env=dev dev-platform-infra-github-oidc-provider
pnpm exec cdk diff -c env=dev -c bootstrap=true dev-shared-github-deploy-roles
pnpm exec cdk deploy -c env=dev -c bootstrap=true dev-shared-github-deploy-roles
```

### Import the existing OIDC provider (migration)

The provider already exists in the account, created by the old
`dev-shared-github-oidc-provider` stack. Keep it (same URL and client id) and
move it to the admin stack:

1. Delete the old stack. The provider has `RETAIN`, so it survives:
   `aws cloudformation delete-stack --stack-name dev-shared-github-oidc-provider`.
   Wait until the deletion completes and check that the provider still exists.
2. Import it into the admin stack, giving its ARN when asked for the
   resource's identifier (`cdk import` has no deploy step, run it before any
   `cdk deploy` of this stack):

   ```sh
   cd infra
   pnpm exec cdk import -a "node bin/admin.ts" -c env=dev dev-platform-infra-github-oidc-provider
   ```

The role ARNs are printed as stack outputs. Use them as `role-to-assume` in
the project's GitHub workflow.

Before CD can deploy `<env>-shared-auth` for the first time, deploy
`<env>-shared-github-deploy-roles` once manually with `-c bootstrap=true` so
`<env>-platform-infra-cfn-exec` receives its Cognito and
`/<env>/shared/auth/*` SSM permissions.

## Invite a user

User accounts are invite-only and shared across apps in `<env>`. With an SSO
admin profile active (see [Prerequisites](#prerequisites)):

```sh
USER_POOL_ID=$(aws ssm get-parameter \
  --region <region> \
  --name /<env>/shared/auth/user-pool-id \
  --query Parameter.Value \
  --output text)

aws cognito-idp admin-create-user \
  --region <region> \
  --user-pool-id "$USER_POOL_ID" \
  --username <email> \
  --user-attributes Name=email,Value=<email> Name=email_verified,Value=true \
  --desired-delivery-mediums EMAIL

aws cognito-idp admin-add-user-to-group \
  --region <region> \
  --user-pool-id "$USER_POOL_ID" \
  --username <email> \
  --group-name <group>
```

Available groups are configured in `infra/config/auth/config.<env>.json5`
(for example, `hikers-viewer` or `hikers-editor`). Repeat
`admin-add-user-to-group` to grant access to additional groups. Cognito emails
the user a temporary password to complete first-time sign-in.

## Add a repo

1. Get the immutable ids:
   `gh api repos/<owner>/<repo> --jq '{ownerId: .owner.id, repoId: .id}'`.
2. Add an entry to `roles` in `infra/config/github-deploy-roles/config.<env>.json5`:

   ```json5
   {
     trust: 'deploy',
     owner: '<owner>',
     ownerId: '<owner-id>',
     repo: '<repo>',
     repoId: '<repo-id>',
     environment: '<github-environment>',
     ref: 'refs/heads/main',
     roleName: '<env>-<repo>-github-deploy',
   }
   ```

3. Set the repo's OIDC subject template (see [Trust model](#trust-model)).
4. Merge to `main`: CD shows the diff and deploys to `dev` once approved (see
   [CD](#cd)).

`trust` is either `'deploy'` (above) or `'diff'`. A `diff` role has no
`environment` nor `ref`:

```json5
{
  trust: 'diff',
  owner: '<owner>',
  ownerId: '<owner-id>',
  repo: '<repo>',
  repoId: '<repo-id>',
  roleName: '<env>-<repo>-github-diff',
}
```

## Trust model

The privilege tiers that every role and deploy path follows are recorded in
[ADR 0001](docs/adr/0001-privilege-tiers-for-deploy-roles.md).

Roles only trust jobs that run in the `rpsi-common` reusable workflows
(`RonanPresle/rpsi-common/.github/workflows/*@refs/heads/main`). A workflow
of the client repo that calls AWS directly is rejected.

IAM cannot read the `job_workflow_ref` claim, only `sub`. So each client
repo puts `job_workflow_ref` in its `sub` (repo admin, once per repo):

```sh
gh api -X PUT repos/<owner>/<repo>/actions/oidc/customization/sub \
  --input - <<< '{"use_default": false, "include_claim_keys": ["repo", "context", "ref", "job_workflow_ref"]}'
```

The repo must also use immutable subject claims (`use_immutable_subject: true`
in `gh api repos/<owner>/<repo>/actions/oidc/customization/sub`). Accepted
subjects, with `W` = `RonanPresle/rpsi-common/.github/workflows`:

| Role | `sub` |
|---|---|
| `deploy` | `repo:<owner>@<owner-id>/<repo>@<repo-id>:environment:<env>:ref:<ref>:job_workflow_ref:W/cd.yml@refs/heads/main` |
| `diff` (PR) | `repo:<owner>@<owner-id>/<repo>@<repo-id>:pull_request:ref:refs/pull/*/merge:job_workflow_ref:W/cdk-diff.yml@refs/heads/main` |
| `diff` (CD) | `repo:<owner>@<owner-id>/<repo>@<repo-id>:ref:refs/heads/main:ref:refs/heads/main:job_workflow_ref:W/cdk-diff.yml@refs/heads/main` |

The template applies to every OIDC token of the repo, so any other workflow
of that repo assuming a role stops working. Cutover order for a repo:

1. Migrate its CI and CD to the `rpsi-common` workflows.
2. Deploy `<env>-shared-github-deploy-roles`.
3. Set the subject template above.
4. Check that a PR diff, a CD diff and a deploy succeed.

Moving `rpsi-common` callers off `@main` (e.g. `@v1`) requires updating
`COMMON_WORKFLOWS_REF` in `infra/src/github-deploy-roles/stack.ts` first.

## CI

`.github/workflows/ci.yml` runs on every pull request and calls two
`rpsi-common` reusable workflows:

- `ci`: installs dependencies, runs `.github/actions/ci` (`pnpm lint`,
  `pnpm typecheck`, `pnpm test`, and `pnpm --filter infra cdk:synth`), and
  uploads `infra/cdk.out`.
- `cdk-diff`: assumes `dev-platform-infra-github-diff` via OIDC and diffs the
  synthesized `infra/cdk.out`, posting the result as a sticky PR comment (fork
  and Dependabot PRs are skipped).

## CD

`.github/workflows/cd.yml` runs on every push to `main` and calls the
`rpsi-common` reusable CD workflow (`app: platform-infra`, `env: dev`). Runs
queue in trigger order (`concurrency: cd-dev`, `cancel-in-progress: false`):

1. `build`: installs dependencies, runs `.github/actions/ci` and
   `.github/actions/build` (`cdk synth -c env=dev`), and uploads
   `infra/cdk.out`.
2. `diff`: assumes `dev-platform-infra-github-diff` via OIDC and writes
   `cdk diff` of the synthesized `infra/cdk.out` to the workflow run summary.
3. Approval: pauses on the `dev` GitHub Environment until a required reviewer
   approves the deploy after inspecting the diff.
4. `deploy`: assumes `dev-platform-infra-github-deploy` via OIDC and runs
   `.github/actions/deploy` (`cdk deploy --all --app cdk.out`) against all
   stacks using the scoped synthesizer (`dev-platform-infra-cdk-deploy` and
   `dev-platform-infra-cfn-exec`).

The `dev` GitHub Environment is configured with a required reviewer and a
deployment branch policy restricted to `main`.

## Add a prod role

1. Add `'prod'` to `ENVIRONMENTS` in `infra/src/config.ts`.
2. Create `infra/config/github-oidc-provider/config.prod.json5` and
   `infra/config/github-deploy-roles/config.prod.json5`. Override `account`
   and `region` if prod lives in another account, and list the prod `roles`
   (e.g. `prod-<repo>-github-deploy`, environment `prod`).
3. If prod shares an account with an existing env, do not deploy a second
   provider: the provider is unique per account.
4. Deploy with `-c env=prod` (`prod-shared-github-oidc-provider` first, if
   needed, then `prod-shared-github-deploy-roles`).
