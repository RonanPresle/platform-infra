# What assumes one shared AWS account

Research for [#150](https://github.com/RonanPresle/platform-infra/issues/150) (map [#148](https://github.com/RonanPresle/platform-infra/issues/148)).

## Method and sources

- **Code read at:** platform-infra `16ad85e`, hikers `8db43f4`, rpsi-common `31eaf9c` (all `main`, 2026-12-24), plus the open draft [hikers#241](https://github.com/RonanPresle/hikers/pull/241) at `ce83b87`. The deleted cutover script was read from `54db747^:scripts/cutover.sh` (removed in #142).
- **Live GitHub settings:** `gh api repos/RonanPresle/<repo>/environments`, `gh secret list --env`, `gh variable list --env` (names only).
- **Labels.** **Fact:** read in code or settings, with a `file:line`. **Inference:** follows from the code plus AWS behaviour that this ticket did not verify against AWS docs; each one says so. AWS-behaviour claims to confirm in a later research ticket are collected in [Open AWS questions](#open-aws-questions).
- Paths are repo-relative: `pi/` = platform-infra, `hk/` = hikers, `rc/` = rpsi-common.

## Summary

Everything runs in `288497659558` today, and the code is written for that. The account id is a single config value per stack folder (all six equal), each GitHub workflow input defaults to it, and Hikers uses one `account` for all three of its tiers. Three couplings matter more than the literal ids:

1. **A tier's user pool must sit in the tier's account** (inference, high confidence). Each Hikers stack creates a `UserPoolClient` and `ManagedLoginBranding` in its tier's pool. It finds the pool id through an SSM parameter that CloudFormation resolves in the stack's own account. The exec roles of every tier also bake that pool id into their policy, through a `{{resolve:ssm:...}}` reference resolved in the admin stack's account.
2. **platform-infra CD deploys all three pools through one tier 1a chain in one account** (fact). `bin/platform.ts` puts the `auth`, `sandbox-auth` and `preview-auth` stacks behind the same `dev-platform-infra-*` roles. Its exec role may manage any `userpool/*` and write any `/dev/platform-infra/*` parameter. Once the pools sit in three accounts, that one chain can't reach them.
3. **Every admin stack reads the one `config/platform/` account** (fact). `-cd`, `-sandbox` and `-preview` take `account` from `config/platform/`, and the OIDC provider takes it from `config/github-oidc-provider/`. `-preview` and `-cd` import the provider by an ARN built from that account. One `cdk deploy -c env=dev` of the admin app targets one account.

## 1. Hard-coded account ids and workflow defaults

| Where | What | Why it assumes one account |
|---|---|---|
| `pi/infra/config/platform/config.json5:3` | `account: '288497659558'` | **Fact.** Read by `loadCdConfig`, `loadSandboxConfig` and `loadPreviewConfig` (`pi/infra/src/{cd,sandbox,preview}/config.ts`). One value for the CD, sandbox and preview admin stacks. The schema has a single `account` (`pi/infra/src/repos/config.ts:25`). |
| `pi/infra/config/github-oidc-provider/config.json5:3` | same id | **Fact.** The provider stack. |
| `pi/infra/config/{auth,sandbox-auth,preview-auth}/config.json5:3` | same id, three times | **Fact.** Each pool already has its own `account` field (`pi/infra/src/auth/config.ts:18`), so the config shape allows three accounts. The deploy path does not (see 2.4). |
| `pi/infra/src/config.ts:7` | `ENVIRONMENTS = ['dev']` | **Fact.** Each config folder has one `config.dev.json5`: the platform environment, not the tier, picks the account. A tier has no config file of its own in `config/platform/`. |
| `hk/infra/config/config.json5:4` | `account: '288497659558'` | **Fact.** One shared file. `config.sandbox.json5` and `config.preview.json5` (one per tier, `hk/infra/src/config.ts:30`) don't override it, so `dev`, `sb-*` and `pr-*` share it. It goes into the stack `env` (`hk/infra/src/hikers-stack.ts:62`) and into the asset bucket name (`hk/infra/src/tier.ts:69`). |
| `hk/infra/src/tier.ts:9` | `PLATFORM_ENV = 'dev'` | **Fact.** Names the sandbox and preview asset buckets (`:105`, `:119`) and every pool's SSM prefix (`:81`). In PR #241 it also names the preview bootstrap-version parameter. Not an account id, but it ties sandbox and preview names to the `dev` platform environment. |
| `rc/.github/workflows/cd.yml:33-35` | `aws-account-id` default `288497659558` | **Fact.** Builds `role/<env>-<app>-github` (`:126`) and passes the id to `cdk-diff.yml` (`:95`). |
| `rc/.github/workflows/cdk-diff.yml:21-23` | same default | **Fact.** `role/<env>-<app>-github-diff` (`:77`). |
| `rc/.github/workflows/preview-deploy.yml:42-44` | same default | **Fact.** `role/preview-<app>-github` (`:156`). |
| `rc/.github/workflows/preview-destroy.yml:22-24`, `preview-sweep.yml:23-25` | same default | **Fact.** The teardown role (`:55`, `:49`) and `EXEC_ROLE_ARN` (`:61`, `:57`), both built from the same input. |
| `rc/README.md:48,52` | "in the dev account", default `288497659558` | **Fact.** Docs. |
| Callers | `hk/.github/workflows/{cd,ci}.yml`, `pi/.github/workflows/{cd,ci}.yml`, PR #241 `preview*.yml` | **Fact.** No caller passes `aws-account-id`: each relies on the default. |
| Tests | `pi/infra/src/{tier-naming,preview/naming,auth/config,github-oidc-provider/config}.test.ts`, `boundary-condition.test-support.ts` | **Fact.** Fixtures with the literal id. They break only when the config value changes. |
| Docs | `hk/README.md:111-114` ("All environments ... share a single AWS account"), `:174`; `pi/README.md:11,20,25-34,207`; `pi/infra/src/preview/README.md:16,118` ("Previews run in the `dev` account, so these risks are accepted") | **Fact.** The residual-risk list is justified by the shared account. |
| Stale | Hikers Environment `dev` variables `AWS_DEPLOY_ROLE_ARN` (an old `dev-hikers-github-deploy` ARN) and `AWS_REGION` | **Fact.** No workflow reads `vars.*` in any of the three repos. Left over from #11/#33. Delete them rather than migrate them. |

**Fact:** the account id never reaches a CloudFormation template as a literal in the role ARNs of the synthesizers: both `pi/infra/src/synthesizer.ts:17` and `hk/infra/src/tier.ts:64` use `${AWS::AccountId}`. The **asset bucket names** do carry the configured account: `pi/infra/src/synthesizer.ts:22`, `hk/infra/src/tier.ts:69`, `pi/infra/src/tier-naming.ts:35` and `pi/infra/src/preview/naming.ts:28`.

## 2. Per-account resources

### 2.1 GitHub OIDC provider

- **Fact.** One stack, `dev-platform-infra-github-oidc-provider` (`pi/infra/src/github-oidc-provider/stack.ts`), retained on deletion. The README says it is "unique per account" (`pi/README.md:11`, `:207`).
- **Fact.** `-cd` and `-preview` import it by an ARN built from the configured account: `pi/infra/src/cd/stack.ts:37-41` and `pi/infra/src/preview/stack.ts:44-48`. `-sandbox` has no GitHub role, so it doesn't use the provider (`pi/infra/src/sandbox/chain.ts:18`).
- **Inference** (IAM behaviour, not verified here): a role's web-identity trust names a provider in its own account. So each account with a GitHub-assumed role (dev CD, preview) needs its own provider. A sandbox account needs none while sandboxes stay SSO-only.

### 2.2 Guard Hook

- **Fact.** `PreviewGuardHook` (`pi/infra/src/preview/guard-hook.ts`) is account-wide: one `Private::Guard::PreviewGuard` alias, filtered on `pr-*` stack names (`pi/infra/src/preview/naming.ts:35-37`). Its rules bucket name carries the account (`naming.ts:33`), and its execution role trusts `hooks.cloudformation.amazonaws.com` with `aws:SourceAccount` set to the configured account (`guard-hook.ts:64`).
- **Fact.** It is built inside `-preview` (`pi/infra/src/preview/stack.ts:105`), so it lands wherever `-preview` lands.
- **Inference.** The `pr-*` filter exists only because other tiers share the account. In a preview-only account the filter could widen to every stack, or stay as is. That is a decision, not a blocker.

### 2.3 CDK bootstrap

- **Fact.** The admin app always uses the standard bootstrap (`adminSynthesizer`, `pi/infra/src/synthesizer.ts:31-33`), so every account that hosts an admin stack must be `cdk bootstrap`ped (`pi/README.md:33-34`, `pi/infra/src/preview/README.md:39`). The Guard rules zip transits the bootstrap bucket (`preview/README.md:135`).
- **Fact.** The CD and sandbox deploy roles read `/cdk-bootstrap/hnb659fds/version` in their own account (`pi/infra/src/deploy-statements.ts:39`). Preview deploy roles read `/<env>/platform-infra/preview/bootstrap-version` instead, a parameter `-preview` creates (`pi/infra/src/preview/stack.ts:110-113`). PR #241 makes the Hikers preview synthesizer point at it.
- **Fact.** Phase 7 of the cutover audited by hand who could assume `cdk-hnb659fds-*` roles in `288497659558` (`54db747^:scripts/cutover.sh`, `phase7`). **Inference.** Each new account brings new bootstrap roles that trust that account, so the same audit (or an SCP) applies per account.

### 2.4 Asset buckets

- **Fact.** One bucket per tier, named `<env>-platform-infra-<tier>-assets-<account>-<rc>`: CD (`pi/infra/src/cd/stack.ts:31`), sandbox (`sandbox/stack.ts:30`), preview (`preview/stack.ts:37`). The rules bucket follows the same pattern. Bucket policies name chain roles by `arn:...:iam::<account>:role/...` (`cd/stack.ts:32-33`, `sandbox/stack.ts:31-32`, `preview/stack.ts:39-40`).
- **Fact.** Consumers compute the bucket name from **their own** config account and the `dev` platform env (`hk/infra/src/tier.ts:69,91,105,119`). The preview consumer contract does this through `${AWS::AccountId}` (`pi/infra/src/preview/README.md:103`).
- **Inference.** Bucket names already carry the account, so moving a tier only changes the account segment. Two places must agree on it: platform-infra config, and the consumer's config or `${AWS::AccountId}`. Hikers' single `account` breaks this as soon as two tiers differ.

## 3. Reads that cross tiers

### 3.1 SSM parameters

| Parameter | Written by | Read by | Resolved in |
|---|---|---|---|
| `/dev/platform-infra/{auth,sandbox-auth,preview-auth}/user-pool-id` and `/domain` | `AuthStack` (`pi/infra/src/auth/stack.ts:59-66`), via platform-infra CD | Hikers stack, as `AWS::SSM::Parameter::Value<String>` template parameters (`hk/infra/src/hikers-stack.ts:91-98`, prefix from `hk/infra/src/tier.ts:81`) | the Hikers stack's account (**fact:** CFN parameter types; **inference:** same-account only) |
| `/dev/platform-infra/<pool>/user-pool-id` | same | the exec role policies of **every** tier: `userPoolIdReferenceForTier` (`pi/infra/src/auth/pools.ts:36-37`), used by `tierProfile` (`pi/infra/src/tier-profile.ts:47,58,71`) and the Cognito client catalog (`pi/infra/src/preview/catalog/cognito-client.ts:91`) | the **admin** stack's account, at admin deploy time (`{{resolve:ssm:...}}`) |
| `/dev/platform-infra/*` (`ssm:GetParameters`) | n/a | every exec role (`pi/infra/src/preview/chain.ts:65,71`), for deploy-time resolution | the exec role's account |
| `/dev/platform-infra/preview/bootstrap-version` | `-preview` | preview deploy role (`pi/infra/src/preview/deploy-roles.ts:82-83`); the Hikers preview synthesizer (PR #241) | preview account |
| Guard rule `DYNAMIC_REF` / `PARAM_DEFAULT` | n/a | `pi/infra/src/preview/catalog/cognito-client.ts:96-97`: a preview client must point at `/<x>/platform-infra/preview-auth/user-pool-id` | name check only, no account |

**Fact (ordering trap).** An exec role can't deploy until the pool parameter it resolves exists. The cutover had to plant a placeholder `/dev/platform-infra/auth/user-pool-id` before deploying `-cd`, then delete it before the pool stack could create it (`54db747^:scripts/cutover.sh`, `CD_POOL_PARAM` and `phase3_cd_stack` / `phase3_clear_placeholder`). **Inference.** The same trap appears in each new account. An admin stack whose exec roles reference the tier's pool can't deploy before that pool's parameter exists in the same account, and the pool can't deploy before its deploying chain exists.

### 3.2 Stack outputs

- **Fact.** No `Fn::ImportValue`, `exportName` or context lookup in either CDK app (grep of `pi/infra/{bin,src}` and `hk/infra/{bin,src}`). Outputs go only to the `cdk-outputs.json` artifacts.

### 3.3 Cognito pool ids and domains

- **Fact.** The Hikers stack imports the pool by id and adds a client and branding to it (`hk/infra/src/hikers-stack.ts:99-122`). It sets the issuer `https://cognito-idp.<region>.amazonaws.com/<poolId>` (`:128-130`), and its Lambda reads `COGNITO_DOMAIN` from the domain parameter (`:126`).
- **Fact.** Each catalog statement scopes Cognito client actions to `arn:*:cognito-idp:*:*:userpool/<id>`, with any account (`cognito-client.ts:91`). The id comes from the SSM reference above.
- **Inference.** CloudFormation creates resources in its own account, and Cognito user pools offer no cross-account client creation. So a tier's pool must sit in the account where that tier's app stacks deploy. A shared "identity account" for non-production pools would mean moving client creation out of the app stacks. That contradicts the current design, where the stack owns its client.
- **Fact.** Domain prefixes are global per region: `rpsi-dev-auth`, `rpsi-dev-sandbox-auth`, `rpsi-dev-preview-auth` (`pi/infra/config/*/config.dev.json5:3`). The cutover had to delete the old domain before the new pool could take its prefix (`cutover.sh`, `phase3_domain`). **Inference.** Recreating a pool in another account keeps its prefix only after the old domain is deleted, and sign-in is down in between, unless a new prefix is used.

### 3.4 Deploy-output artifacts

- **Fact.** `deploy-outputs-<env>` (`rc/.github/workflows/cd.yml:131-136`) and `deploy-outputs-pr-<n>` (`rc/.github/workflows/preview-deploy.yml:167-172`) are GitHub artifacts. Hikers e2e reads `AppUrl` from them (`hk/.github/workflows/cd.yml:44-52`; PR #241 `.github/actions/e2e/action.yml`). They hold no account-bound data, so nothing to change.

## 4. Secrets and GitHub Environments

| Repo / Environment | Contents (names) | Account-specific because |
|---|---|---|
| hikers / `dev` | secrets `E2E_USER_EMAIL`, `E2E_USER_PASSWORD`; stale vars `AWS_DEPLOY_ROLE_ARN`, `AWS_REGION` | **Fact.** The e2e user lives in the `auth` pool. **Inference.** Moving that pool means a new user and new values. Branch policy only, no required reviewer (live settings; matches risk 6 / #107). |
| hikers / `preview` | secrets `E2E_USER_EMAIL`, `E2E_USER_PASSWORD` | **Fact.** User of the `preview-auth` pool (`pi/infra/src/preview/README.md:96`, PR #241 README). Recreated with the pool. |
| sandbox e2e | `e2e/.env.local` on the developer machine, not GitHub | **Fact.** `cutover.sh` `E2E_TARGET[sandbox-auth]=file`. |
| platform-infra / `dev` | no secrets or vars | **Fact.** Needed only for the `environment:dev` OIDC `sub` (`pi/infra/src/cd/chain.ts:19`). |
| rpsi-common | none | **Fact.** |

**Fact.** No secret or variable holds a role ARN that a workflow reads. Role ARNs are built in rpsi-common from `aws-account-id` and naming rules. **Inference.** A per-tier account is therefore a **workflow input** question (or a variable that callers pass), not a secrets migration.

## 5. The cutover script and other multi-tier writers

- **Fact.** `scripts/cutover.sh` was deleted in #142, and `pi/README.md:20` points at its history. It ran under one admin SSO session and refused any other account (`require_admin_sso`: `account == $ACCOUNT`, default `288497659558`). In that one session it wrote to all three pools: owner user, groups, e2e users (`phase4_owner`, `phase4_e2e_user`). It also wrote the Hikers `dev` and `preview` Environments plus the sandbox `.env.local`, and deployed admin stacks, Hikers sandbox and seed data (`phase5`).
- **Inference.** A multi-account move cannot reuse it as is: it would need one session per account, or a role chain from the management account. Its idempotent phase structure and its traps (pool-id placeholder, domain prefix, e2e user groups `hikers-editor`/`hikers-viewer`, #140) are the reusable part.
- **Fact.** Other writers that touch more than one tier: platform-infra CD (all three pools, 6.1), the admin app (all four admin stacks in one `cdk deploy`, `pi/README.md:48-50`), and the "Invite a user" procedure (`pi/README.md:61-92`, one SSO profile for any pool).

## 6. Stacks that grant cross-tier access

### 6.1 platform-infra CD deploys the sandbox and preview pools

- **Fact.** `pi/infra/bin/platform.ts:14-16` makes all three `AuthStack`s with `platformSynthesizer(config)`, so all three deploy through `dev-platform-infra-{cdk-deploy,cfn-exec,file-publish}`. Role ARNs use `${AWS::AccountId}`; the bucket uses each pool's `account` (`pi/infra/src/synthesizer.ts:17-22`).
- **Fact.** That chain's exec role holds `CreateUserPool` on `*`, plus pool, domain and group actions on `arn:*:cognito-idp:*:*:userpool/*` (`pi/infra/src/preview/catalog/cognito-pool.ts:3,21-27`). It may write SSM parameters under `/dev/platform-infra/*` (`pi/infra/src/tier-profile.ts:57`), which covers all three pools' parameters. So tier 1a CD controls the identity of tiers 1b and 2 today.
- **Inference.** With per-tier accounts, a pool set to another account would make CD assume `dev-platform-infra-cdk-deploy` in that account, and nothing creates the role there. The options: (a) a platform-infra chain in each tier account, made by that account's admin stacks; (b) the pool moves into the tier's own admin stack, deployed by hand; (c) cross-account trust from the dev chain. Each changes who controls a tier's identity, which belongs to the grilling tickets.

### 6.2 Other cross-tier grants

- **Fact.** `-cd` denies `cloudformation:*` on all four admin stack names, `-preview` and `-sandbox` included (`pi/infra/src/cd/chain.ts:39,55`). These denies matter only while they share an account.
- **Fact.** `dev-platform-infra-github-diff` reads `dev-platform-infra` and `dev-platform-infra-*` stacks (`pi/infra/src/cd/chain.ts` `diffStatements`), which is how the `diff-admin` CI job (`pi/.github/workflows/ci.yml:76-86`) diffs all admin stacks. **Inference.** Admin stacks in several accounts need a diff role per account, plus one `cdk-diff.yml` call per account with its own `aws-account-id`.
- **Fact.** Sandbox chain roles trust the account principal limited to `AWSReservedSSO_AdministratorAccess_*` in that account (`pi/infra/src/sandbox/chain.ts:15-21`). **Inference.** In a sandbox account this needs an Identity Center assignment of an `AdministratorAccess` permission set there. Otherwise the pattern must change, for example to a narrower per-developer permission set.
- **Fact.** Every chain role, bucket policy and `aws:SourceAccount` condition takes the single `account` of its admin stack (`cd/stack.ts:33,73`, `sandbox/stack.ts:40,57`, `preview/stack.ts:39,60,78,88`, `guard-hook.ts:64`). None names another account. Nothing is cross-account yet.

## What this means for the decisions (inference)

- **User pool placement.** Each tier's pool belongs in the tier's account (3.3). The open question is who deploys it (6.1), not where it lives.
- **Config shape.** `config/platform/` needs an account per tier (CD, sandbox, preview) instead of one `account`, and the admin app must make one stack set per account. Hikers needs an account per tier file (`config.sandbox.json5`, `config.preview.json5`), or should read `${AWS::AccountId}` for bucket names as the preview contract already does. The pool folders already carry `account`.
- **Workflow inputs.** The five rpsi-common workflows already take `aws-account-id`. Changing the default, or making it required, is the switch. CD/diff need the dev account, the preview workflows the preview account. platform-infra `diff-admin` needs a call per account.
- **Migration order.** Per account: bootstrap, then the OIDC provider (if GitHub-assumed), then the admin stack, with the pool-id placeholder trap (3.1). Then the pool. Then the e2e users and Environment secrets (4). Then the consumer's `aws-account-id`. Preview is the most self-contained move (own workflows, own Environment, disposable stacks). Sandbox has no GitHub path. `dev` is the last, because CD, diff, the platform-infra chain and the `auth` pool all move together.

## Open AWS questions

To verify against AWS docs before a decision relies on them:

1. Whether an IAM role can trust an OIDC provider in another account (assumed no, 2.1).
2. Whether `{{resolve:ssm:...}}` and `AWS::SSM::Parameter::Value` can read a parameter shared from another account (by ARN, advanced tier, AWS RAM) (assumed no, 3.1).
3. Whether a `UserPoolClient` can be created in a pool owned by another account (assumed no, 3.3).
4. Whether a Guard Hook activated in a member account is affected by organization-level Hooks or SCPs (2.2).
