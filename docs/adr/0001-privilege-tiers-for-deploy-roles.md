# Privilege tiers for deploy roles

Every repo, environment, sandbox and preview environment shares one AWS
account, and agents open PRs. So we sort every principal that can change the
account into tiers. **No principal can create or change a role of its own tier
or of a higher tier.** Only a human admin, by hand, holds `AdministratorAccess`
and deploys the roles of every other tier. Everything else uses scoped roles
that cannot reach admin.

```mermaid
%% ENV = environment (dev, prod), REPO = client repo
flowchart TB
  subgraph T0["Tier 0: human admin (SSO AdministratorAccess, manual only)"]
    admin([Admin SSO session])
    boot["CDKToolkit hnb659fds<br/>deploy + exec roles"]
    roles["ENV-shared-github-oidc-provider<br/>ENV-shared-github-deploy-roles<br/>(every tier 1-3 role, boundaries,<br/>preview asset bucket)"]
    hook["Preview Guard Hook"]
    admin -->|cdk deploy -c bootstrap=true| boot
    boot --> roles
    boot --> hook
  end
  subgraph T1a["Tier 1a: CD (main + GitHub Environment approval)"]
    cd["ENV-REPO-github-deploy"] --> cdDeploy["ENV-REPO-cdk-deploy"] --> cdExec["ENV-REPO-cfn-exec"]
  end
  subgraph T1b["Tier 1b: sandbox (admin SSO for now, developer SSO later)"]
    dev([Admin SSO session]) --> sbDeploy["sandbox-REPO-cdk-deploy"] --> sbExec["sandbox-REPO-cfn-exec"]
  end
  subgraph T2["Tier 2: preview (PR code, semi-trusted)"]
    pr["REPO-github-preview"] --> prDeploy["preview deploy role"] --> prExec["preview exec role"]
  end
  subgraph T3["Tier 3: diff (read-only)"]
    diff["ENV-REPO-github-diff<br/>(reads its own stacks, assumes nothing)"]
  end
  roles -.defines.-> T1a & T1b & T2 & T3
  hook -.guards.-> prExec
```

| Tier | Who starts it | Can deploy | Can never |
|---|---|---|---|
| 0 | The admin, by hand | The CDK bootstrap, the OIDC provider, every role of tiers 1-3 with their permission boundaries, the asset buckets, the Guard Hook. The tier 1a chains and the CD asset bucket live in `<env>-platform-infra-cd`, the tier 1b ones and the sandbox asset bucket in `<env>-platform-infra-sandbox`, the preview ones in `<env>-platform-infra-preview`. | - |
| 1a | CD on `main`, after approval | The repo's own `<env>` stacks. It creates IAM roles only under its own name prefix, always with a platform boundary. | Touch tier 0 stacks, or assume the `hnb659fds` deploy or exec roles |
| 1b | A developer, through a non-admin SSO identity (for now the admin SSO session, [#109](https://github.com/RonanPresle/platform-infra/issues/109)) | The listed users' own `sb-<user>-<repo>` stacks, under the same rules as 1a | Same as 1a |
| 2 | A PR run | Only `pr-*` stacks of allowlisted resource types, its own Cognito app client, and the preview asset bucket | Write to the `hnb659fds` bucket, or use a role that `dev` deploys use |
| 3 | A PR or `main` run | Nothing: `cdk diff` only. `<env>-<repo>-github-diff` in `<env>-platform-infra-cd` holds only `cloudformation:DescribeStacks` and `GetTemplate` on `<env>-<repo>` and `<env>-<repo>-*` stacks | Write anything, or assume any role |

Everything except the `CDKToolkit` stack is CDK code in this repo and goes
through review. Tier 0 stays out of CD on purpose: CD can deploy tier 1
stacks, but never the stacks that define its own permissions.

## Considered options

- **CD deploys its own roles** (the state when this ADR was written).
  `dev-platform-infra-cfn-exec` could create any `dev-*-github-*` role with
  any policy, so one merge could create a role that assumes the admin
  bootstrap deploy role. Rejected: the GitHub Environment approval was the
  only barrier.
- **App CD through the default bootstrap** (Hikers `dev` at the time). Its
  exec role is `AdministratorAccess`, so a merged app stack could change any
  role, including the ones that limit previews. Rejected for the same reason.
- **Sandboxes deployed with the admin SSO session.** Simpler, but it puts
  admin into daily work. Rejected.

## Consequences

- Moving to this model is a separate effort: Hikers needs its own tier 1a and
  tier 1b chains, `<env>-shared-github-deploy-roles` leaves CD, and the diff
  roles stop assuming the default lookup role: they read only their own
  stacks' templates
  ([#108](https://github.com/RonanPresle/platform-infra/issues/108)).
- Every role change needs an admin session. Role changes should be rare.
- The preview guarantees hold only after Hikers `dev` stops using the
  default bootstrap roles.
- The GitHub Environment approval of tier 1a is not enforced yet: the repos
  are private on the free plan, so `main` has no protection and `dev` no
  required reviewer. Until it is, anyone holding the owner's GitHub token,
  agents included, can deploy anything a tier 1a, 2 or 3 chain allows, but
  never reach tier 0
  ([#107](https://github.com/RonanPresle/platform-infra/issues/107)).
