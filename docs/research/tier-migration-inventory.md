# Tier migration inventory

Research for [#104](https://github.com/RonanPresle/platform-infra/issues/104), part of the wayfinder map [#102](https://github.com/RonanPresle/platform-infra/issues/102).

What the move to the tiers of [ADR 0001](../adr/0001-privilege-tiers-for-deploy-roles.md), the `rpesandbox` to `sb-<user>` rename and the naming convention of [#75](https://github.com/RonanPresle/platform-infra/issues/75) will touch, across Hikers, platform-infra and rpsi-common.

## Sources

Read on 2026-12-14.

- **Live account** `288497659558`, `ca-central-1`, read-only through the admin SSO profile: `cloudformation list-stacks / describe-stacks / list-stack-resources / get-template / describe-stack-events`, `iam list-roles / get-role / list-role-policies / get-role-policy / list-attached-role-policies / list-policies / list-open-id-connect-providers`, `cognito-idp list-user-pools / describe-user-pool / list-users / list-user-pool-clients`, `dynamodb list-tables / describe-table / describe-continuous-backups`, `ssm describe-parameters`, `s3api list-buckets`, `logs describe-log-groups`. No stack exists in `us-east-1`.
- **platform-infra** `main` at `aad8ede`: `infra/bin/{platform,admin}.ts`, `infra/src/{naming,synthesizer,github-oidc}.ts`, `infra/src/github-deploy-roles/`, `infra/src/auth/stack.ts`, `infra/src/preview/`, `infra/config/`, `.github/`.
- **Hikers** `main` at `b1767b7`: `infra/`, `.github/`, `README.md`, `e2e/`.
- **rpsi-common** `main` through `gh api repos/RonanPresle/rpsi-common/...`: `.github/workflows/{cd,cdk-diff,ci,lint}.yml`, branches, tags.
- GitHub environments of each repo (`gh api repos/<repo>/environments`), and the workflows of every other `RonanPresle` repo, to find rpsi-common callers.

## 1. Stacks

"Exec role" is the `RoleARN` CloudFormation holds for the stack, so the role of its last deploy.

| Stack | Repo / app | Deploy role (synthesizer) | Exec role (live `RoleARN`) | Who deploys | Last change | Target name (#75) |
|---|---|---|---|---|---|---|
| `CDKToolkit` | `cdk bootstrap` | - | none (caller's session) | Admin, by hand | 2026-11-03 | unchanged |
| `dev-shared-github-oidc-provider` | platform-infra `bin/platform.ts` | `dev-platform-infra-cdk-deploy` (default `hnb659fds` with `-c bootstrap=true`) | `dev-platform-infra-cfn-exec` | CD (`dev-platform-infra-github-deploy`) | 2026-12-11 | `dev-platform-infra-github-oidc-provider` |
| `dev-shared-github-deploy-roles` | platform-infra `bin/platform.ts` | same | `cdk-hnb659fds-cfn-exec-role-…` (admin) | In CD's list, but its last update went through the admin bootstrap path | 2026-12-14 | `dev-platform-infra-github-deploy-roles` |
| `dev-shared-auth` | platform-infra `bin/platform.ts` | same | `dev-platform-infra-cfn-exec` | CD | 2026-12-11 | `dev-platform-infra-auth` |
| `dev-platform-infra-preview-auth` | platform-infra `bin/platform.ts` | same | `dev-platform-infra-cfn-exec` | CD | 2026-12-14 | unchanged |
| `dev-platform-infra-preview` | platform-infra `bin/admin.ts` | default `hnb659fds` | `cdk-hnb659fds-cfn-exec-role-…` | Admin only (tier 0) | 2026-12-14 | unchanged |
| `dev-hikers` | Hikers `bin/hikers.ts` | default `hnb659fds` (no custom synthesizer) | `cdk-hnb659fds-cfn-exec-role-…` (`AdministratorAccess`) | CD (`dev-hikers-github-deploy`) | 2026-12-14 | unchanged |
| `rpesandbox-hikers` | Hikers `bin/hikers.ts` | default `hnb659fds` | `cdk-hnb659fds-cfn-exec-role-…` | Admin SSO, by hand | 2026-12-10 | `sb-rpe-hikers` |

Notes:

- `platformSynthesizer` (`infra/src/synthesizer.ts`) points every `bin/platform.ts` stack at `<env>-platform-infra-{cdk-deploy,cfn-exec}`; `-c bootstrap=true` falls back to the default synthesizer for the admin bootstrap deploy. File publishing and lookup still use the `hnb659fds` roles.
- `dev-platform-infra-cdk-deploy` may act only on the four stacks of `platformInfraDeployableStacks` (`infra/src/github-deploy-roles/stack.ts`), by exact name. Renaming these stacks means changing that list, and the policy, in the same admin deploy.
- `stackName(env, name)` in `infra/src/naming.ts` returns `<env>-shared-<name>`: it is the single place the `shared` token is built for stacks. The preview stacks build `<env>-platform-infra-*` inline.
- `dev-platform-infra-cfn-exec` can only manage roles named `dev-*-github-*`. It cannot update `dev-platform-infra-cdk-deploy` or `dev-platform-infra-cfn-exec`, which live in `dev-shared-github-deploy-roles`, so any change to those two roles already needs the admin path. That matches the ADR's "`github-deploy-roles` leaves CD".
- No stack has termination protection.

## 2. Deploy-path roles

All at path `/`. OIDC `sub` claims below drop the common prefix `repo:RonanPresle@4003829/<repo>@<repoId>`, and every `job_workflow_ref` is `RonanPresle/rpsi-common/.github/workflows/<file>@refs/heads/main`.

| Role | Stack | Trusted by | Can assume / does | Target name (#75) |
|---|---|---|---|---|
| `cdk-hnb659fds-deploy-role-…` | `CDKToolkit` | Account root (any principal allowed to) | `AWSCloudFormationReadOnlyAccess` + CDK inline; passes `cfn-exec` | unchanged |
| `cdk-hnb659fds-cfn-exec-role-…` | `CDKToolkit` | `cloudformation.amazonaws.com` | `AdministratorAccess` | unchanged |
| `cdk-hnb659fds-file-publishing-role-…` | `CDKToolkit` | Account root | Write to `cdk-hnb659fds-assets-…` | unchanged |
| `cdk-hnb659fds-lookup-role-…` | `CDKToolkit` | Account root | `ReadOnlyAccess` | unchanged |
| `cdk-hnb659fds-image-publishing-role-…` | `CDKToolkit` | Account root | ECR push | unchanged |
| `dev-hikers-github-deploy` | `dev-shared-github-deploy-roles` | OIDC, `StringEquals` `:environment:dev:ref:refs/heads/main:` + `cd.yml` | `hnb659fds` deploy, file-publishing, image-publishing, lookup: **reaches `AdministratorAccess`** | `dev-hikers-github` |
| `dev-hikers-github-diff` | same | OIDC, `StringLike` `:pull_request:ref:refs/pull/*/merge:` and `:ref:refs/heads/main:ref:refs/heads/main:` + `cdk-diff.yml` | `hnb659fds` lookup (`ReadOnlyAccess`) | unchanged |
| `dev-platform-infra-github-deploy` | same | OIDC, `StringEquals` `:environment:dev:ref:refs/heads/main:` + `cd.yml` | `hnb659fds` file-publishing and lookup, `dev-platform-infra-cdk-deploy` | `dev-platform-infra-github` |
| `dev-platform-infra-github-diff` | same | OIDC, same as `dev-hikers-github-diff` | `hnb659fds` lookup | unchanged |
| `dev-platform-infra-cdk-deploy` | same | Account root, **no principal condition** | CFN on the 4 listed stacks; `PassRole` on `dev-platform-infra-cfn-exec`; read `hnb659fds` assets | unchanged |
| `dev-platform-infra-cfn-exec` | same | `cloudformation.amazonaws.com`, `aws:SourceAccount` | IAM on `role/dev-*-github-*`; the GitHub OIDC provider; Cognito pools; SSM `/dev/shared/auth/*`, `/dev/platform-infra/preview-auth/*` | unchanged |
| `preview-hikers-github` | `dev-platform-infra-preview` | OIDC, `StringLike` `:environment:preview:ref:refs/pull/*/merge:` + `preview-deploy.yml` | `preview-hikers-cdk-deploy`, `preview-hikers-file-publish` | unchanged |
| `preview-hikers-github-teardown` | same | OIDC, `StringLike`: `:pull_request:ref:refs/pull/*/merge:` and `:pull_request:ref:refs/heads/main:` + `preview-destroy.yml`; `:ref:refs/heads/main:ref:refs/heads/main:` + `preview-sweep.yml` | Delete `pr-*-hikers` stacks through the exec role | unchanged |
| `preview-hikers-cdk-deploy` | same | Account root, `ArnEquals aws:PrincipalArn` = `preview-hikers-github` | CFN on `pr-*-hikers`; `PassRole` on `preview-hikers-cfn-exec` | unchanged |
| `preview-hikers-file-publish` | same | Same as `cdk-deploy` | Put `hikers/*` in the preview asset bucket | unchanged |
| `preview-hikers-cfn-exec` | same | `cloudformation.amazonaws.com`, `aws:SourceAccount` | Catalog types; roles under `/preview/hikers/*` with `preview-hikers-boundary` | unchanged |
| `preview-hikers-boundary` (managed policy) | same | - | Caps preview-made roles | unchanged |
| GuardHook execution and rules-deployment roles | same | Service principals | Read and write the rules bucket | unchanged |

Missing roles the ADR needs, none of which exist yet:

- Tier 1a for Hikers: `dev-hikers-cdk-deploy`, `dev-hikers-cfn-exec`, a boundary, and roles under `/cd/hikers/dev/`. Today Hikers CD reaches admin through the default bootstrap.
- Tier 1b: `sandbox-hikers-{cdk-deploy,cfn-exec,boundary}`, assumed by an SSO session. Today the sandbox uses the admin session and the default bootstrap.
- Tier 3: a lookup scoped below `hnb659fds-lookup` (`ReadOnlyAccess`) for both `*-github-diff` roles.

Stack-made roles (not chain roles), which today all sit at path `/`:

| Stack | Roles | Note |
|---|---|---|
| `dev-hikers` | 18 Lambda service roles `dev-hikers-<Fn>ServiceRole…` | CD path is `/cd/hikers/dev/` under #75: moving the path replaces each role (in-place, no data) |
| `rpesandbox-hikers` | 18 Lambda service roles `rpesandbox-hikers-…` | Go with the stack; `sb-rpe-hikers` creates them under `/sandbox/hikers/sb-rpe/` |
| `dev-platform-infra-preview` | 2 CDK-generated `dev-platform-infra-previe-GuardHook…` | Service roles, outside any tier chain |

The `cfn-exec` rule `role/dev-*-github-*` also matches any future `dev-<repo>-github-*`, including `dev-hikers-github` once it is renamed. Since `<repo>` can contain dashes, the glob crosses repos; #75's naming does not change that.

## 3. Retained resources

What a stack rename or deletion leaves behind, or destroys.

### Cognito user pools

| Pool | Id | Stack | Users | Deletion protection | `RemovalPolicy` | Clients | Consumers |
|---|---|---|---|---|---|---|---|
| `dev-shared-auth` | `ca-central-1_x3qTsYKFR` | `dev-shared-auth` | 2 | Inactive | `RETAIN` | `dev-hikers-web-client`, `rpesandbox-hikers-web-client` (each with a `ManagedLoginBranding`) | `dev-hikers`, `rpesandbox-hikers` via SSM `/dev/shared/auth/*` |
| `dev-platform-infra-preview-auth` | `ca-central-1_TU53eC7Ri` | `dev-platform-infra-preview-auth` | 2 | Inactive | `RETAIN` | none yet | `preview-hikers-cfn-exec` policy (pool id resolved from SSM when the preview stack deploys) |

- Renaming `dev-shared-auth` to `dev-platform-infra-auth` makes a new pool, and orphans the old one with its 2 users and both app clients, unless the old pool is deleted by hand. #75 already accepts "dropped and recreated with no backup, users recreated". The 2 users must be recreated. Hikers' `e2e-dev` job signs in with `E2E_USER_EMAIL` / `E2E_USER_PASSWORD`, so that user (assumed to be one of the 2) must exist in the new pool before the next CD run.
- Both Hikers clients must move to the new pool in the same change, and the domain prefix `rpsi-dev-auth` must be released before the new pool can claim it (or the new pool takes a new prefix).
- Replacing the preview pool requires redeploying `dev-platform-infra-preview` (`previewUserPoolIdReference`).

### DynamoDB tables

| Table | Stack | Items | Size | `DeletionPolicy` | PITR | Deletion protection |
|---|---|---|---|---|---|---|
| `dev-hikers-data` | `dev-hikers` | 51 | 11.5 KB | `Retain` | Disabled | Off |
| `rpesandbox-hikers-data` | `rpesandbox-hikers` | 55 | 12.2 KB | `Delete` (`env === 'rpesandbox'` in `hikers-stack.ts`) | Disabled | Off |

- Deleting `rpesandbox-hikers` drops its table and its 55 items. Recreating as `sb-rpe-hikers` starts empty unless the items are exported first.
- `dev-hikers` keeps its name under #75, so nothing moves. But if the Hikers CD tier 1a change makes CloudFormation replace the table (for example a new exec role cannot update it), it is retained and orphaned. There is no backup.

### Log groups

All `/aws/lambda/<fn>` groups created by the Hikers stacks are `DeletionPolicy: Retain`, with a 30-day retention.

| Prefix | Count | Stack | Effect |
|---|---|---|---|
| `/aws/lambda/dev-hikers-*` | 18 | `dev-hikers` | Untouched, the name is kept |
| `/aws/lambda/rpesandbox-hikers-*` | 18 | `rpesandbox-hikers` | **Orphaned** when the stack is deleted; delete them by hand |
| `/aws/lambda/dev-platform-infra-previe-CustomCDKBucketDeploymen-…` | 1 | `dev-platform-infra-preview` | Retained, 731-day retention; untouched |

### SSM parameters

| Parameter | Owner stack | Readers | Target (#75) |
|---|---|---|---|
| `/cdk-bootstrap/hnb659fds/version` | `CDKToolkit` | every `bin/platform.ts` and Hikers stack | unchanged |
| `/dev/shared/auth/user-pool-id`, `/dev/shared/auth/domain` | `dev-shared-auth` | `dev-hikers`, `rpesandbox-hikers` (template parameters with the path as default); `dev-platform-infra-cfn-exec` writes them; `preview-hikers-cfn-exec` may read `/dev/shared/*` | `/dev/platform-infra/auth/*` |
| `/dev/platform-infra/preview-auth/user-pool-id`, `/domain` | `dev-platform-infra-preview-auth` | `dev-platform-infra-preview` (dynamic reference) | unchanged |
| `/dev/platform-infra/preview/bootstrap-version` | `dev-platform-infra-preview` | `preview-hikers-cdk-deploy` | unchanged |

A Hikers stack holds the parameter path as the default of a CloudFormation parameter. If `dev-shared-auth` is deleted before the Hikers stacks have moved to `/dev/platform-infra/auth/*`, their next update fails to resolve the parameter.

### S3 buckets and ECR

| Bucket | Stack | `RemovalPolicy` | Effect |
|---|---|---|---|
| `cdk-hnb659fds-assets-288497659558-ca-central-1` | `CDKToolkit` | bootstrap default (retain) | Untouched; tier 1a and 1b Hikers deploys still publish here unless they get their own bucket |
| `dev-platform-infra-preview-assets-288497659558-cac1` | `dev-platform-infra-preview` | `RETAIN` | Untouched |
| `dev-platform-infra-preview-rules-288497659558-cac1` | `dev-platform-infra-preview` | `RETAIN` | Untouched |
| ECR `cdk-hnb659fds-container-assets-…` | `CDKToolkit` | - | Unused by every app today |

### OIDC provider

`token.actions.githubusercontent.com`, in `dev-shared-github-oidc-provider`, `RETAIN`. Renaming the stack deletes the old stack (the provider is retained but becomes unmanaged) and the new stack then fails to create the same ARN, so #75 plans "delete, then create again". Every GitHub deploy, diff and preview stops in between, and any role resolving the provider ARN keeps working because the ARN is the same.

### Not found

No CloudFront, no Secrets Manager use by these stacks, no KMS keys, no stacks in `us-east-1`, no `pr-*` stack yet.

## 4. rpsi-common workflows and actions

rpsi-common is private, actions access level `user` (callable by the owner's repos). Default branch `main`, **no tags, no protected branch** (branch protection and rulesets need GitHub Pro on a private repo). It holds no composite actions: every `uses: ./.github/actions/*` is a local action of the caller.

| Workflow | Inputs naming roles, envs or stacks | Role it assumes | GitHub Environment | Called by (ref) |
|---|---|---|---|---|
| `cd.yml` | `app` (required), `env` (default `dev`), `aws-account-id` (default `288497659558`), `aws-region` (default `ca-central-1`), `cdk-directory`, `cdk-args` | `<env>-<app>-github-deploy`, hard-coded in the deploy job | `environment: ${{ inputs.env }}` | Hikers `cd.yml` (`app: hikers, env: dev`) `@main`; platform-infra `cd.yml` (`app: platform-infra, env: dev`) `@main` |
| `cdk-diff.yml` | `app`, `env` (default `dev`), `aws-account-id`, `aws-region`, `cdk-directory`, `cdk-args`, `title`, `output`, `cdk-out-artifact` | `<env>-<app>-github-diff`, hard-coded | none | rpsi-common `cd.yml` `@main` (nested, `output: summary`); Hikers `ci.yml` and platform-infra `ci.yml` `@main` (`cdk-out-artifact: cdk-out-dev`) |
| `ci.yml` | `working-directory`, `cdk-out-artifact`, `cdk-directory` | none | none | Hikers, platform-infra, dm-display `ci.yml`, all `@main` |
| `lint.yml` | - (own PRs only) | none | none | not reusable |
| `preview-deploy.yml`, `preview-destroy.yml`, `preview-sweep.yml` | - | `preview-hikers-github` / `preview-hikers-github-teardown` | `preview` for deploy | **Do not exist yet**, though both preview role trust policies already pin them |

Caller-local composite actions they rely on:

| Repo | `./.github/actions/build` | `./.github/actions/deploy` |
|---|---|---|
| Hikers | `pnpm --filter web build`, then `cdk synth -c env=$CDK_ENV` | `cdk deploy --app cdk.out` (every stack in the assembly), uploads `deploy-outputs-<env>` |
| platform-infra | `cdk synth -c env=$CDK_ENV` | `cdk deploy --all --app cdk.out` |

Impact:

- Renaming `<env>-<repo>-github-deploy` to `<env>-<repo>-github` breaks `cd.yml` for every caller at once, since the suffix is hard-coded. The rename and the workflow change must land together, or the workflow must accept a role input.
- Every trust policy pins `job_workflow_ref …@refs/heads/main`. With no branch protection, anyone with push access to rpsi-common can change what runs under every repo's deploy roles. This is the "`@main` too weak an anchor" open question on the map.
- The nested call `cd.yml` to `cdk-diff.yml@main` yields `job_workflow_ref` = `cdk-diff.yml`, `sub` `…:ref:refs/heads/main` (no environment), which is why the diff roles carry the second `main` pattern.
- The account id and region defaults are hard-coded in two workflows.

GitHub environments: Hikers has `dev` (custom branch policy) and `preview` (no rules); platform-infra has `dev`; rpsi-common has none. A sandbox needs no GitHub environment (tier 1b is not GitHub-driven).

## 5. Hard-coded names in Hikers

### `rpesandbox`

| File | Line | What |
|---|---|---|
| `infra/src/types/config.ts` | 3 | `ENVIRONMENTS = ['dev', 'rpesandbox']` |
| `infra/config/config.rpesandbox.json5` | 1 (file name) | Sandbox config file |
| `infra/src/hikers-stack.ts` | 117 | `props.config.env === 'rpesandbox' ? DESTROY : RETAIN` for the table |
| `infra/src/hikers-stack.test.ts` | 252-261, 486-487 | `authEnv: 'rpesandbox'` SSM paths; table destroyed in `rpesandbox` |
| `infra/src/config.test.ts` | 44, 86-87, 161-162 | Unknown env message; `authEnv` override; real sandbox config |
| `README.md` | 189-190, 199, 207 | `cdk:diff` / `cdk:deploy -c env=rpesandbox`, E2E against `rpesandbox` |

### Fixed `ENVIRONMENTS` list and env-derived names

| File | Line | What |
|---|---|---|
| `infra/src/types/config.ts` | 3, 18, 23 | `ENVIRONMENTS`; `env: z.enum(ENVIRONMENTS)`; `authEnv: z.enum(ENVIRONMENTS).default('dev')` |
| `infra/src/config.ts` | 15-16 | Rejects any env not in the list (blocks `sb-<user>` and `pr-<n>`) |
| `infra/src/hikers-stack.ts` | 65-71 | SSM paths `/${authEnv}/shared/auth/{user-pool-id,domain}`: both the `shared` token and `authEnv` must change |
| `infra/src/naming.ts` | 5-10 | `<env>-<app>` stack, `<env>-<app>-<purpose>` resources: already #75-shaped |
| `README.md` | 179 | "add its name to `ENVIRONMENTS`" |
| `README.md` | 56, 69 | Role names `dev-hikers-github-diff`, `dev-hikers-github-deploy` |
| `.github/workflows/cd.yml` | 21, 46, 51 | `env: dev`, artifact `deploy-outputs-dev`, `."dev-hikers".AppUrl` |
| `.github/workflows/ci.yml` | 13, 25 | `cdk-out-artifact: cdk-out-dev` |
| `infra/package.json` | 10 | `cdk:synth` with `-c env=dev` |

`authEnv` is an enum of the same list, so a sandbox points at another env's pool by naming that env; the stack never creates IAM roles with a path, and `analyticsReporting` is not set to `false` (the preview Guard Hook refuses `AWS::CDK::Metadata`).

## Observations for the follow-up tickets

1. **Hikers `dev` CD reaches `AdministratorAccess`** through `dev-hikers-github-deploy` → `hnb659fds` deploy → `hnb659fds` cfn-exec. This is the main tier 1a gap, and the ADR says the preview guarantees hold only once it is closed.
2. **`dev-platform-infra-cdk-deploy` trusts the account root without a principal condition**, unlike `preview-hikers-cdk-deploy`. Any principal granted `sts:AssumeRole` on `*` could assume it. Worth an `aws:PrincipalArn` condition when the role is renamed.
3. **The `role/dev-*-github-*` glob of `dev-platform-infra-cfn-exec`** lets platform-infra CD create or change the Hikers CD role, which assumes admin bootstrap roles: tier 1a can change a role that reaches tier 0. It goes away only once `github-deploy-roles` leaves CD.
4. **rpsi-common has no branch protection, tags or preview workflows.** The preview roles are deployed, but nothing can assume them until `preview-*.yml` land on rpsi-common `main`.
5. **Order constraints**: Hikers must stop reading `/dev/shared/auth/*` before `dev-shared-auth` goes; `cd.yml` and the role rename go together; the OIDC provider recreation stops every GitHub deploy, so it should be the last step of a quiet window.
6. **Manual cleanup after `rpesandbox` goes**: its 18 log groups are retained and must be deleted by hand, while its table is destroyed with the stack (55 items, no backup).
