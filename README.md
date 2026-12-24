# platform-infra

Infrastructure shared by several projects, deployed with AWS CDK.

## Stacks

Four admin stacks (deployed by hand from `infra/bin/admin.ts`, never by CD) define who can deploy what. The platform app (`infra/bin/platform.ts`, deployed by CD) holds the three auth pools. The tiers are those of [ADR 0001](docs/adr/0001-privilege-tiers-for-deploy-roles.md).

| Stack | Content |
|---|---|
| `<env>-platform-infra-github-oidc-provider` | Admin stack with the GitHub OIDC provider (`https://token.actions.githubusercontent.com`, client id `sts.amazonaws.com`). Retained on stack deletion. Unique per account. |
| `<env>-platform-infra-cd` | Admin stack, tier 1a (CD) and tier 3 (diff): the CD asset bucket `<env>-platform-infra-cd-assets-<account>-<rc>` (one `<repo>/` prefix per repo) and, for each repo with a `cd` block in `infra/config/repos/`, the chain `<env>-<repo>-{github,cdk-deploy,file-publish,cfn-exec}` plus its permissions boundary; for each `diff` block, `<env>-<repo>-github-diff`. platform-infra deploys itself through the same chain. |
| `<env>-platform-infra-sandbox` | Admin stack, tier 1b: the sandbox asset bucket `<env>-platform-infra-sandbox-assets-<account>-<rc>` (objects expire after 30 days) and, for each repo with a `sandbox` block and each user of `sandboxUsers`, the chain `sandbox-<repo>-{cdk-deploy,file-publish,cfn-exec}` with its boundary, for stacks `sb-<user>-<repo>`. |
| `<env>-platform-infra-preview` | Admin stack, tier 2: the preview asset and rules buckets, the bootstrap-version parameter, the Guard Hook and, for each repo with a `preview` block, the chain `preview-<repo>-*`. See [infra/src/preview/README.md](infra/src/preview/README.md); accepted risks: [Residual risks](infra/src/preview/README.md#residual-risks). |
| `<env>-platform-infra-auth`, `<env>-platform-infra-sandbox-auth`, `<env>-platform-infra-preview-auth` | One invite-only Amazon Cognito User Pool per tier, three instances of the auth stack (email sign-in, 12+ character strong password policy, MFA off for now as a non-production exception, retained on stack deletion, Managed Login v2 prefix domain, groups `hikers-viewer` and `hikers-editor` in `dev`). Config in `infra/config/{auth,sandbox-auth,preview-auth}/`; `rpsi-dev-auth` is the domain of the CD pool. Each publishes `/<env>/platform-infra/<pool>/{user-pool-id,domain}`. `dev` environments use `auth`, `sb-<user>` the sandbox pool, `pr-<n>` the preview pool (`authPoolFor` in `infra/src/auth/pools.ts`). Deployed by CD. |

Each stack has its own config folder in `infra/config/<stack>/`, and the repos are listed once in `infra/config/repos/`:
`config.json5` holds shared defaults, deep-merged with `config.<env>.json5`.

The account was migrated to this layout with a one-off script, see the git history around PR #132 to #141.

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
(`infra/bin/admin.ts`, standard bootstrap roles). The platform app always uses the scoped
synthesizer.

```sh
pnpm install
pnpm test && pnpm lint && pnpm typecheck
cd infra
# Fresh account: the provider, then the three tier stacks, with the admin app.
pnpm exec cdk deploy -a "node bin/admin.ts" -c env=dev \
  dev-platform-infra-github-oidc-provider dev-platform-infra-cd \
  dev-platform-infra-sandbox dev-platform-infra-preview
```

After a change to the admin app (a repo's `resourceTypes`, a new repo, the catalog),
diff and deploy the affected stacks the same way, for example
`cdk -a "node bin/admin.ts" -c env=dev diff dev-platform-infra-cd`. The `diff-admin` CI
job shows the same diff on the PR.

The role ARNs are printed as stack outputs. Use them as `role-to-assume` in
the project's GitHub workflow.

## Invite a user

User accounts are invite-only and shared across apps in `<env>`. Each tier has its
own pool: `auth` for `dev`, `sandbox-auth` for sandboxes, `preview-auth` for
previews. The example uses the `dev` pool; replace `auth` in the parameter name
for the others. With an SSO admin profile active (see [Prerequisites](#prerequisites)):

```sh
USER_POOL_ID=$(aws ssm get-parameter \
  --region <region> \
  --name /<env>/platform-infra/auth/user-pool-id \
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
2. Add an entry to `repos` in `infra/config/repos/config.<env>.json5`:

   ```json5
   {
     owner: '<owner>',
     ownerId: '<owner-id>',
     repo: '<repo>',
     repoId: '<repo-id>',
     // The resource type allowlist, shared by every tier of the repo.
     resourceTypes: ['AWS::Lambda::Function', 'AWS::Logs::LogGroup'],
     cd: [{ environment: 'dev' }],   // tier 1a chain
     diff: [{ environment: 'dev' }], // tier 3 read-only diff role
     sandbox: {},                    // tier 1b chain for every user of sandboxUsers
     preview: {},                    // tier 2 chain
   }
   ```

   Every tier block is opt-in. No name is configured: they are derived from the
   environment, repo and tier.
3. Set the repo's OIDC subject template (see [Trust model](#trust-model)).
4. The admin deploys the affected stacks (`-cd`, `-sandbox`, `-preview`, see
   [First deploy](#first-deploy-manual-sso-admin)).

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
| `<env>-<repo>-github` (CD) | `repo:<owner>@<owner-id>/<repo>@<repo-id>:environment:<env>:ref:<ref>:job_workflow_ref:W/cd.yml@refs/heads/main` |
| `<env>-<repo>-github-diff` (PR) | `repo:<owner>@<owner-id>/<repo>@<repo-id>:pull_request:ref:refs/pull/*/merge:job_workflow_ref:W/cdk-diff.yml@refs/heads/main` |
| `<env>-<repo>-github-diff` (CD) | `repo:<owner>@<owner-id>/<repo>@<repo-id>:ref:refs/heads/main:ref:refs/heads/main:job_workflow_ref:W/cdk-diff.yml@refs/heads/main` |

The template applies to every OIDC token of the repo, so any other workflow
of that repo assuming a role stops working. Rollout order for a repo:

1. Migrate its CI and CD to the `rpsi-common` workflows.
2. Add the repo to `infra/config/repos/` and have the admin deploy `<env>-platform-infra-cd`.
3. Set the subject template above.
4. Check that a PR diff, a CD diff and a deploy succeed.

Moving `rpsi-common` callers off `@main` (e.g. `@v1`) requires updating
`COMMON_WORKFLOWS_REF` in `infra/src/github-oidc.ts` first.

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
   role. The platform app holds the three auth pools. Admin
   stacks (`-cd`, `-preview`, `-sandbox`, the OIDC provider) are deployed by the
   admin from `infra/bin/admin.ts`.

The `dev` GitHub Environment is configured with a required reviewer and a
deployment branch policy restricted to `main`.

## Add a prod environment

1. Add `'prod'` to `ENVIRONMENTS` in `infra/src/config.ts`.
2. Create `config.prod.json5` in `infra/config/{github-oidc-provider,platform,repos,auth,sandbox-auth,preview-auth}/`. Override `account`
   and `region` if prod lives in another account, and list the prod repos
   (each with a `cd: [{ environment: 'prod' }]` block).
3. If prod shares an account with an existing env, do not deploy a second
   provider: the provider is unique per account.
4. The admin deploys with `-c env=prod` (`prod-platform-infra-github-oidc-provider` first, if
   needed, then `-cd`, `-sandbox` and `-preview`).
