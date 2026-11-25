# platform-infra

Infrastructure shared by several projects, deployed with AWS CDK.

## Stacks

| Stack | Content |
|---|---|
| `<env>-shared-github-oidc-provider` | GitHub OIDC provider (`https://token.actions.githubusercontent.com`, client id `sts.amazonaws.com`). Retained on stack deletion. Unique per account. |
| `<env>-shared-github-deploy-roles` | One IAM role per configured entry, assumable by GitHub Actions through OIDC, only from the `rpsi-common` workflows (see [Trust model](#trust-model)). `deploy` roles can only assume the CDK bootstrap roles (`cdk-hnb659fds-*`). `diff` roles can only assume the CDK lookup role (`cdk-hnb659fds-lookup-role-<account-id>-<region>`), enough for `cdk diff` but not `cdk deploy`. Dev includes `dev-platform-infra-github-diff` and `dev-hikers-github-diff`. |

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

Both stacks are deployed by hand, not from CI. Deploy the provider first; the
roles stack imports it by ARN.

```sh
pnpm install
pnpm test && pnpm lint && pnpm typecheck
cd infra
pnpm exec cdk diff -c env=dev dev-shared-github-oidc-provider
pnpm exec cdk deploy -c env=dev dev-shared-github-oidc-provider
pnpm exec cdk diff -c env=dev dev-shared-github-deploy-roles
pnpm exec cdk deploy -c env=dev dev-shared-github-deploy-roles
```

The role ARNs are printed as stack outputs. Use them as `role-to-assume` in
the project's GitHub workflow.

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
4. Run `cdk diff`, then `cdk deploy` of `<env>-shared-github-deploy-roles` as above.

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

## cdk diff on pull requests

`.github/workflows/cdk-diff.yml` is a reusable workflow. It runs `cdk diff` and
posts the result as one PR comment per env, updated on each push. A failing diff fails
the job. Fork and Dependabot PRs are skipped. It assumes the role
`arn:aws:iam::<aws-account-id>:role/<env>-<app>-github-diff`, so add a
`diff` role for the repo first (see above).

Call it from another repo, pinned by commit SHA:

```yaml
on:
  pull_request:

jobs:
  diff:
    permissions:
      contents: read
      id-token: write
      pull-requests: write
    uses: <owner>/platform-infra/.github/workflows/cdk-diff.yml@<sha>
    with:
      app: <app>
```

| Input | Default |
|---|---|
| `app` | required |
| `env` | `dev` |
| `aws-account-id` | `288497659558` |
| `aws-region` | `ca-central-1` |
| `working-directory` | `infra` (where `pnpm exec cdk` runs) |
| `cdk-args` | empty, appended to `-c env=<env>` |
| `title` | `cdk diff (<env>)` |

Install: by default the workflow runs pnpm setup, Node from `.nvmrc` and
`pnpm install --frozen-lockfile`. To replace it, add a composite action at
`.github/actions/cdk-setup/action.yml` in the calling repo.

Other repos can only call it if platform-infra allows it (manual, once):
Settings → Actions → General → Access → "Accessible from repositories owned
by the user".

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
