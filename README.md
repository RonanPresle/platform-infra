# platform-infra

Infrastructure shared by several projects, deployed with AWS CDK.

## Stacks

| Stack | Content |
|---|---|
| `<env>-shared-github-oidc-provider` | GitHub OIDC provider (`https://token.actions.githubusercontent.com`, client id `sts.amazonaws.com`). Retained on stack deletion. Unique per account. |
| `<env>-shared-github-deploy-roles` | One IAM role per configured repo, assumable by GitHub Actions through OIDC. Each role can only assume the CDK bootstrap roles (`cdk-hnb659fds-*`). |

Each stack has its own config folder in `infra/config/<stack>/`:
`config.json5` holds shared defaults, deep-merged with `config.<env>.json5`.

## Prerequisites

- Node (see `.nvmrc`) and pnpm.
- An SSO profile with admin access to `<account-id>`: `aws sso login --profile <sso-profile>`.
- The account bootstrapped for CDK in `<region>`:
  `pnpm --filter infra exec cdk bootstrap aws://<account-id>/<region> --profile <sso-profile>`.

## First deploy (manual, SSO admin)

Both stacks are deployed by hand, not from CI. Deploy the provider first; the
roles stack imports it by ARN.

```sh
pnpm install
pnpm test && pnpm lint && pnpm typecheck
cd infra
pnpm exec cdk diff -c env=dev dev-shared-github-oidc-provider --profile <sso-profile>
pnpm exec cdk deploy -c env=dev dev-shared-github-oidc-provider --profile <sso-profile>
pnpm exec cdk diff -c env=dev dev-shared-github-deploy-roles --profile <sso-profile>
pnpm exec cdk deploy -c env=dev dev-shared-github-deploy-roles --profile <sso-profile>
```

The role ARNs are printed as stack outputs. Use them as `role-to-assume` in
the project's GitHub workflow.

## Add a repo

1. Get the immutable ids:
   `gh api repos/<owner>/<repo> --jq '{ownerId: .owner.id, repoId: .id}'`.
2. Add an entry to `roles` in `infra/config/github-deploy-roles/config.<env>.json5`:

   ```json5
   {
     owner: '<owner>',
     ownerId: '<owner-id>',
     repo: '<repo>',
     repoId: '<repo-id>',
     environment: '<github-environment>',
     ref: 'refs/heads/main',
     roleName: '<env>-<repo>-github-deploy',
   }
   ```

3. The trust policy only accepts the immutable subject
   `repo:<owner>@<owner-id>/<repo>@<repo-id>:environment:<github-environment>:ref:<ref>`.
   The repo must customize its OIDC subject claim to include `repo`,
   `context` and `ref`, with immutable ids.
4. Run `cdk diff`, then `cdk deploy` of `<env>-shared-github-deploy-roles` as above.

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
