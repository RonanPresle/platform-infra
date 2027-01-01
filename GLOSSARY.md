# Platform infrastructure

The AWS account's shared resources and the deploy roles through which every
repo, environment, sandbox and preview changes it.

## Language

### Where things deploy

**Environment**:
A named deploy target of a repo: a **CD environment**, a **Sandbox** or a
**Preview environment**.
_Avoid_: Stage, env (in prose)

**CD environment**:
An **Environment** deployed from `main` after approval, such as `dev` or `prod`.

**Sandbox**:
One developer's **Environment** of a repo, deployed from their own machine.
_Avoid_: Personal environment, rpesandbox (the former name of a sandbox, now `sb-<user>-<repo>`)

**Preview environment**:
An **Environment** that lives as long as its pull request.
_Avoid_: PR environment, ephemeral environment

**Platform environment**:
The environment of platform-infra's own stacks. It hosts the **CD environment**
of the same name, and every **Sandbox** and **Preview environment** in its
account.
_Avoid_: Shared environment

### Where accounts sit

**Management account**:
The **Account** that owns the AWS Organization, its SSO and its billing.
Service control policies never apply to it.
_Avoid_: Root account, payer account

**Account**:
An AWS account of the organization, named `rpsi-<tier>[-<user>]`: `rpsi-dev`,
`rpsi-preview`, or one `rpsi-sandbox-<user>` per developer.
_Avoid_: Member, AWS env

**Organizational unit**:
A group of **Accounts** that share guardrails: `Preview`, `Sandbox`,
`NonProduction`, and later `Production`. Each sits directly under the root.
_Avoid_: OU (in prose), folder

### Who may deploy

**Tier**:
A privilege level of the principals that can change an **Account**. **Accounts**
keep **Tiers** apart from each other. Inside an **Account**, no principal can
create or change a role of its own **Tier** or of a higher one.
_Avoid_: Privilege level, trust level

**Role chain**:
The roles one **Tier** of one repo goes through to deploy: an entry role, a
deploy role, an execution role and a permissions boundary.
_Avoid_: Role set

**Admin stack**:
A stack that only the human admin deploys, by hand, never CD. Every stack that
grants or defines access to the account is an **Admin stack**: the four of
`infra/bin/admin.ts`, `<env>-platform-infra-github-oidc-provider`,
`<env>-platform-infra-cd` (the CD asset bucket, every repo's tier 1a chain and tier 3 diff role),
`<env>-platform-infra-sandbox` (the sandbox asset bucket and every repo's tier 1b chain) and
`<env>-platform-infra-preview` (the preview buckets, the Guard Hook and every repo's tier 2 chain).
_Avoid_: Tier 0 stack, bootstrap stack

**Resource type allowlist**:
The CloudFormation resource types a repo may create, the same list in its
**CD environments** and its **Preview environments**.
Only a reviewed platform-infra change widens it.
_Avoid_: Type allowlist, whitelist
