# platform-infra

Infrastructure shared by several projects, deployed with AWS CDK.

## Stacks

| Stack | Content |
|---|---|
| `<env>-platform-infra-github-oidc-provider` | Admin-only stack (`infra/bin/admin.ts`, never deployed by CD) with the GitHub OIDC provider (`https://token.actions.githubusercontent.com`, client id `sts.amazonaws.com`). Retained on stack deletion. Unique per account. The deployed `<env>-shared-github-oidc-provider` is replaced by it, see [First deploy](#first-deploy-manual-sso-admin). |
| `<env>-shared-github-deploy-roles` | One IAM role per configured entry, assumable by GitHub Actions through OIDC, only from the `rpsi-common` workflows (see [Trust model](#trust-model)). Standard `deploy` roles can only assume the 4 CDK bootstrap roles of the configured region (`cdk-hnb659fds-deploy-role-<account-id>-<region>`, `cdk-hnb659fds-file-publishing-role-<account-id>-<region>`, `cdk-hnb659fds-image-publishing-role-<account-id>-<region>`, and `cdk-hnb659fds-lookup-role-<account-id>-<region>`); deploying in another region requires bootstrapping that region and updating the config. `diff` roles can only assume the CDK lookup role (`cdk-hnb659fds-lookup-role-<account-id>-<region>`), enough for `cdk diff` but not `cdk deploy`. Legacy: no longer part of the CD app (platform-infra's CD runs on its own chain, see [CD](#cd)); it stays deployed until the cleanup. Do not deploy it from the platform app any more. |
| `<env>-shared-auth` | Legacy Cognito pool (invite-only, retained), replaced by `<env>-platform-infra-auth`. No longer part of the CD app; it stays deployed until the cleanup, once the `rpsi-<env>-auth` domain has been deleted from it. |
| `<env>-platform-infra-auth`, `<env>-platform-infra-sandbox-auth`, `<env>-platform-infra-preview-auth` | One invite-only Amazon Cognito User Pool per tier, three instances of the auth stack (email sign-in, 12+ character strong password policy, MFA off for now as a non-production exception, retained on stack deletion, Managed Login v2 prefix domain, groups `hikers-viewer` and `hikers-editor` in `dev`). Config in `infra/config/{auth,sandbox-auth,preview-auth}/`; `rpsi-dev-auth` is the domain of the CD pool. Each publishes `/<env>/platform-infra/<pool>/{user-pool-id,domain}`. `dev` environments use `auth`, `sb-<user>` the sandbox pool, `pr-<n>` the preview pool (`authPoolFor` in `infra/src/auth/pools.ts`). Deployed by CD. See the [preview README](infra/src/preview/README.md). |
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

The OIDC provider and every chain role (tiers 0 to 3, including platform-infra's own
`dev-platform-infra-{github,cdk-deploy,cfn-exec,file-publish}`) belong to the admin app
(`infra/bin/admin.ts`, standard bootstrap roles). There is no bootstrap mode in the
platform app: it always uses the scoped synthesizer.

```sh
pnpm install
pnpm test && pnpm lint && pnpm typecheck
cd infra
# Fresh account: create the provider and the CD admin stack with the admin app.
pnpm exec cdk deploy -a "node bin/admin.ts" -c env=dev dev-platform-infra-github-oidc-provider dev-platform-infra-cd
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


## Cutover script

`scripts/cutover.sh` runs the privilege tiers cutover ([#118](https://github.com/RonanPresle/platform-infra/issues/118)) under the admin SSO session. It covers phases 1 to 7.

```sh
export AWS_PROFILE=<admin-profile>
aws sso login
scripts/cutover.sh --common-pr <n> --hikers-pr <n> --hikers-pools-pr <n> --seed-pr <n>
```

platform-infra itself was merged as one PR ([#132](https://github.com/RonanPresle/platform-infra/pull/132)), so there is no platform-infra PR to pass: phase 3 reruns the failed CD run on `main`.

- It refuses to run unless the session is an admin SSO session of account `288497659558`. The PR numbers are required inputs per phase: `--common-pr` (`rpsi-common`, phase 3), `--hikers-pr` (Hikers phase 3 tier deploy) and `--hikers-pools-pr` (Hikers phase 4 pool params, stacked on the first; retargeted to `main` if needed), both phase 4, and `--seed-pr` (the Hikers seed command, phase 5; merged by the script if still open). Phases 4 and 5 need a clean Hikers clone on `main` at `../hikers` (`CUTOVER_HIKERS_DIR`) and the owner's address (`CUTOVER_OWNER_EMAIL`, asked otherwise).
- Phase 1 deletes `dev-shared-github-oidc-provider` (the provider is retained) and runs `cdk import` into `dev-platform-infra-github-oidc-provider`; give the provider ARN it prints when `cdk import` asks.
- Phase 2 is empty (`-sandbox` moved to phase 4); it keeps the numbering of the plan in #111.
- Phase 3 (quiet window) works against the merged `main`, whose CD run failed: the legacy `dev-platform-infra-github-diff` role cannot describe the new stacks, and `dev-platform-infra-auth` reuses the `rpsi-dev-auth` Cognito domain, so the legacy pool must lose it first. Steps: remove the four reused roles from `dev-shared-github-deploy-roles` (`dev-platform-infra-cdk-deploy`, `-cfn-exec`, `dev-hikers-github-diff`, `dev-platform-infra-github-diff`); deploy `dev-platform-infra-cd` from the admin app (redeployed even when it already exists, so the rerun gets the latest `cdk-deploy` roles, e.g. the `ssm:GetParameter` on the CDK bootstrap version); merge `rpsi-common#<n>` and check its CD run; delete the `rpsi-dev-auth` domain from the legacy pool; rerun the latest failed `CD` run on `main` of platform-infra (`gh run rerun`) and wait for it, approving the `dev` environment by hand. That run deploys the three auth pools. The `-cd` exec roles resolve `/dev/platform-infra/auth/user-pool-id` at deploy time, but only that CD run creates the parameter, so the script plants a placeholder value for the `-cd` deploy and deletes it before the rerun (the CD run then creates the real parameter; phase 4 redeploys `-cd` to pick it up).
- Quiet window of phases 3 and 4: CD and PR diffs are broken for every repo from the roles shrink until `-cd` is deployed (minutes); platform-infra CD has been red since the merge until the rerun is green; dev sign-in is down from the domain deletion until the Hikers pools PR is deployed, so the domain is deleted as late as possible.
- Phase 4 creates the owner in the three new pools (groups copied from the legacy pool, temporary password e-mailed by Cognito, never shown or stored) and one e2e user per pool (`+e2e-dev`, `+e2e-sandbox`, `+e2e-preview` on the owner's address). Each e2e password is generated, printed once, and stored only as the `E2E_USER_EMAIL` and `E2E_USER_PASSWORD` secrets of the Hikers `dev` and `preview` Environments (created if missing) or in the git-ignored `e2e/.env.local` for the sandbox pair (the script refuses to write it if it is not ignored). Every e2e user is put in `hikers-editor` and `hikers-viewer` (names checked against `list-groups` of the pool), on every run, including when the user already exists; without a group Hikers answers "no access" and every e2e sign-in fails. A user whose credentials are already stored keeps them, and the script does not verify that they still work; if the user exists but the credentials are missing, the password is reset and stored again. When stored credentials are stale (for example secrets that point at the legacy pool user), rerun with `--reset-e2e` (`scripts/cutover.sh --phase 4 --reset-e2e ...`): it resets the password of the three e2e users and stores the new ones again. It then redeploys `dev-platform-infra-cd`, deploys `dev-platform-infra-sandbox`, merges the Hikers phase 3 PR and then the pools PR back to back (retargeting the pools PR to `main` first if it is stacked), and checks only the CD run of the last merge commit (the pools PR). The CD run of the phase 3 PR cannot go green: the `-cd` exec role already reads the new pool while that PR still reads the legacy one, so an old red run of it is ignored. If GitHub reports the pools PR as conflicting after the squash merge of the first one, the script stops before merging it and prints the rebase commands. Reruns work whether none, one or both PRs are merged.
- Phase 5 first merges the seed PR if it is open, then destroys `rpesandbox-hikers`, deploys `sb-rpe-hikers` with Hikers' own CDK app (so the tier 1b chain), and seeds the `sb-rpe-hikers` table and `dev-hikers-data` with `pnpm seed <table>` run in the Hikers clone (`CUTOVER_SEED_CMD` overrides it; the seed command upserts by key, so reruns are safe). Previews are not seeded.
- Phase 6 deletes `dev-shared-github-deploy-roles`, `dev-shared-auth` and its retained pool, and the retained `rpesandbox` log groups (18 expected; the script lists them and asks first).
- Phase 7 is a manual audit: it lists the roles whose policies name a `cdk-hnb659fds-*` role and asks, role by role, whether each was audited, then asks for a final sign-off. It changes nothing.
- Each phase prints its plan and waits for confirmation (answer `n` to stop).
- To resume, rerun the same command. Each phase detects its result in the live account (stack states, merged PRs, green CD runs) and skips itself. `--phase 1` to `--phase 7` runs one phase only, `--dry-run` prints the mutating commands without running them.
- Tests: `scripts/cutover.test.sh` runs the script against stubbed `aws`, `gh` and `pnpm` (no live calls). Lint: `shellcheck scripts/*.sh`.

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

Pull requests also synthesize the admin app (`pnpm --filter infra cdk:admin:synth`),
upload it as artifact `cdk-out-admin-dev`, and diff it with the same `cdk-diff`
workflow (result in the job summary).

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
4. `deploy`: assumes `dev-platform-infra-github` via OIDC and runs
   `.github/actions/deploy` (`cdk deploy --all --app cdk.out`). The platform app
   always uses platform-infra's own tier 1a chain: it deploys through
   `dev-platform-infra-cdk-deploy` and `dev-platform-infra-cfn-exec`, and publishes
   assets with `dev-platform-infra-file-publish` to the CD asset bucket under the
   `platform-infra/` prefix. The manifest names no lookup role and no `hnb659fds`
   role. The former `-c bootstrap=true` mode and its flag parser are removed. The
   platform app holds only `dev-platform-infra-preview-auth` for now; the roles
   stack and `dev-shared-auth` left it and stay deployed until the cleanup. Admin
   stacks (`-cd`, `-preview`, `-sandbox`, the OIDC provider) are deployed by the
   admin from `infra/bin/admin.ts`.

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
