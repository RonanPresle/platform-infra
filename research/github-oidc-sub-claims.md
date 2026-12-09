# GitHub OIDC `sub` claims for PR, schedule and fork runs

Research for [#67](https://github.com/RonanPresle/platform-infra/issues/67) (map [#64](https://github.com/RonanPresle/platform-infra/issues/64)). Checked 2026-12-09.

## Actual customization on Hikers

`gh api repos/RonanPresle/hikers/actions/oidc/customization/sub` returns:

```json
{"use_default":false,"use_immutable_subject":true,
 "include_claim_keys":["repo","context","ref","job_workflow_ref"],
 "sub_claim_prefix":"repo:RonanPresle@4003829/hikers@1418184511"}
```

platform-infra uses the same template. rpsi-common uses the default template with the immutable subject turned on. RonanPresle is a personal account, so customization is set per repository: the REST API has endpoints for repositories, organizations and enterprises, but none for personal accounts ([REST: OIDC](https://docs.github.com/en/rest/actions/oidc)).

## How the template builds `sub`

- A custom template replaces the whole `sub`. Each listed key is written as `key:value`, in the order given in `include_claim_keys` ([OIDC reference](https://docs.github.com/en/actions/reference/security/oidc), "Customizing the subject claims").
- **`repo`**: with the immutable subject, this segment always carries IDs: `repo:OWNER@OWNER-ID/REPO@REPO-ID`. A template cannot drop them (OIDC reference, "Immutable subject claims").
- **`context`** is "the part that follows the repository in the default `sub` format" (OIDC reference). Its value depends on the run:
  - `environment:<name>` if the job references an environment;
  - otherwise `pull_request` for `pull_request`-family events;
  - otherwise `ref:<ref>` for branch and tag runs.
- **`ref`**: the git ref that triggered the run. It is the same value as `GITHUB_REF` ([events reference](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows)).
- **`job_workflow_ref`** is the ref of the reusable workflow, for example `RonanPresle/rpsi-common/.github/workflows/cd.yml@refs/heads/main`.
- Any `:` inside a value is encoded as `%3A` (OIDC reference).

The live trust policies built by `subjectConditions` in `infra/src/github-deploy-roles/stack.ts` show these rules hold in practice. Both shapes work today: `…:pull_request:ref:refs/pull/*/merge:job_workflow_ref:…` for diffs, and `…:environment:<env>:ref:refs/heads/main:job_workflow_ref:…` for deploys.

## Expected `sub` per case (Hikers)

Abbreviations used below:

- `R` = `repo:RonanPresle@4003829/hikers@1418184511`
- `W(x)` = `job_workflow_ref:RonanPresle/rpsi-common/.github/workflows/x@refs/heads/main`

If the job does not call a reusable workflow, the `job_workflow_ref` segment is absent.

| Case | `GITHUB_REF` (source) | Expected `sub` |
|---|---|---|
| `pull_request` `opened` / `synchronize` / `reopened`, no environment | `refs/pull/N/merge` | `R:pull_request:ref:refs/pull/N/merge:W(x)` |
| `pull_request` `closed`, **not merged** | `refs/pull/N/merge` | `R:pull_request:ref:refs/pull/N/merge:W(x)` |
| `pull_request` `closed`, **merged** | base branch, e.g. `refs/heads/main` | `R:pull_request:ref:refs/heads/main:W(x)` |
| `pull_request` with a merge conflict | none: the run does not start | none |
| `schedule` (always runs on the default branch) | `refs/heads/main` | `R:ref:refs/heads/main:ref:refs/heads/main:W(x)` |
| `workflow_dispatch` on `main` | `refs/heads/main` | `R:ref:refs/heads/main:ref:refs/heads/main:W(x)` |
| `push` to `main` (for comparison) | `refs/heads/main` | `R:ref:refs/heads/main:ref:refs/heads/main:W(x)` |
| PR job that declares `environment: pr-N` | `refs/pull/N/merge` | `R:environment:pr-N:ref:refs/pull/N/merge:W(x)` |
| `schedule` / dispatch job that declares `environment: E` | `refs/heads/main` | `R:environment:E:ref:refs/heads/main:W(x)` |
| `pull_request_target` (any activity type, including forks) | default branch | `R:pull_request:ref:refs/heads/main:W(x)` |

Sources for the `GITHUB_REF` column, all from the events reference:

- `pull_request` uses `refs/pull/N/merge`.
- For `closed`: "If a pull request was closed as a result of being merged, it will be the fully qualified `ref` of the branch it was merged into". If it was closed without merging, the ref stays `refs/pull/N/merge`.
- "Workflows will not run on `pull_request` activity if the pull request has a merge conflict."
- For `schedule` and `pull_request_target`, the ref is the default branch.
- For `workflow_dispatch`, the ref is "Branch or tag that received dispatch".

Consequences:

1. **Declaring an environment changes the context.** `environment:` replaces `pull_request` in the context, so a PR job that declares an environment no longer has `pull_request` in its `sub`. The trust policy must match `environment:pr-*:ref:refs/pull/*/merge`.
2. **The `sub` does not show which event ran.** `schedule`, `workflow_dispatch` on main and `push` to main produce the same `sub`. AWS also exposes no `event_name` condition key (see below). A role can therefore tell "the sweeper" apart from "a push to main" only by the reusable workflow in `job_workflow_ref`, or by a dedicated environment name.
3. **A merged-PR teardown looks like `pull_request_target`.** A `closed` run after a merge carries `…:pull_request:ref:refs/heads/main:…`, which is the same `sub` as `pull_request_target`. `pull_request_target` runs with base-repo privileges even for fork PRs. Allowing `pull_request:ref:refs/heads/main` would also admit `pull_request_target`, which fork PRs can trigger in public repos. The safer design:
   - keep the preview role on `ref:refs/pull/*/merge`;
   - handle cleanup of merged PRs with the scheduled sweeper (`ref:refs/heads/main` under its own `job_workflow_ref`);
   - if merged-PR teardown must run from `pull_request`, pin it to a dedicated teardown reusable workflow.

## Fork pull requests

**Token.** A fork PR can normally not obtain an OIDC token.

- For a fork PR, "the permissions are adjusted to change any write permissions to read only", unless an admin enabled **Send write tokens to workflows from pull requests** ([workflow syntax, `permissions`](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#permissions); [GITHUB_TOKEN reference](https://docs.github.com/en/actions/reference/github_token-reference)).
- `id-token` only accepts `write` or `none`, and fetching a token "requires `id-token: write`". After the downgrade, the token request environment is missing.
- Not stated by GitHub for `id-token` specifically: GitHub documents the downgrade rule generally but has no `id-token` row for forks. The [pypa/gh-action-pypi-publish#202](https://github.com/pypa/gh-action-pypi-publish/issues/202) report shows the result in practice: no token is issued.
- The exception is `pull_request_target`. It always runs in the base repo with a read/write token, even from public forks (workflow syntax). This is why it must never be trusted for previews.

**Hikers today.** Hikers is a private repository. Its fork policy is read with `gh api repos/RonanPresle/hikers/actions/permissions/fork-pr-workflows-private-repos`:

```json
{"run_workflows_from_fork_pull_requests":false,"send_write_tokens_to_workflows":false,
 "send_secrets_and_variables":false,"require_approval_for_fork_pr_workflows":false}
```

Fork PR workflows **do not run at all**. Even if `run_workflows_from_fork_pull_requests` were enabled, write tokens stay off, so no OIDC token would be issued ([managing Actions settings](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/enabling-features-for-your-repository/managing-github-actions-settings-for-a-repository)). These settings are "Available to private repositories only".

**Claims, if a fork run did get a token.** A fork PR runs in the base repository ("No pull request events occur on the forked repository", events reference). Its claims would be:

- `repo` / `repository` / `repository_id` / `repository_owner_id` are those of **Hikers**, not of the fork;
- `ref` = `refs/pull/N/merge`;
- `head_ref` = the fork's branch name, without an owner prefix;
- `sub` = `R:pull_request:ref:refs/pull/N/merge:W(x)`, identical to a same-repo PR.

No standard claim names the head repository ([OIDC claim list](https://docs.github.com/en/actions/reference/security/oidc)). This is an inference from the claim list.

## How a trust policy can reject forks

AWS STS exposes these GitHub keys:

- in the default mapping: `aud`, `sub`, `amr`;
- in the GitHub mapping: `actor`, `actor_id`, `job_workflow_ref`, `repository`, `repository_id`, `repository_owner_id`, `workflow`, `ref`, `environment`, `enterprise_id`.

`head_ref`, `base_ref` and `event_name` are **not** available ([AWS IAM condition keys](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_iam-condition-keys.html)). For Hikers:

- **`repository_owner_id` and `head_ref` cannot detect a fork.** A fork PR carries the base repository's owner and repository IDs, which the immutable `repo` segment already pins. `head_ref` carries no owner and is not an AWS condition key anyway.
- **Primary control: GitHub withholds the token.** Keep these fork policies off: "run workflows from fork pull requests" and "send write tokens". Record this as a platform invariant; a drift check can read the endpoint above.
- **Reject `pull_request_target`.** Pin the context and ref to `pull_request:ref:refs/pull/*/merge`, or `environment:pr-*:ref:refs/pull/*/merge`. Never accept `pull_request:ref:refs/heads/*`.
- **Pin the reusable workflow** with `job_workflow_ref`, so only reviewed rpsi-common code at `main` runs with the role.
- **Optional extra:** a `StringEquals` on `token.actions.githubusercontent.com:actor_id` limits the role to known people or bots. AWS recommends immutable IDs ("Use immutable identifiers, not names"). This also limits who can trigger previews, which fits "agents open PRs". It also blocks collaborators who are not on the list, including anyone who pushes from a fork.
- **Optional extra:** a GitHub Environment with a deployment branch policy or required reviewers. This adds a human or ref gate, but changes the `sub` context to `environment:…`.
