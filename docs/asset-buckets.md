# Asset buckets and the roles that use them

Target layout after the tier migration
([#102](https://github.com/RonanPresle/platform-infra/issues/102)), decided in
[#105](https://github.com/RonanPresle/platform-infra/issues/105), [#106](https://github.com/RonanPresle/platform-infra/issues/106) and
[#109](https://github.com/RonanPresle/platform-infra/issues/109). The tiers
are those of [ADR 0001](adr/0001-privilege-tiers-for-deploy-roles.md).

Rule: **each tier publishes its assets to its own bucket, and each repo writes
only under its own `REPO/` prefix.** No tier 1-3 role may assume an
`hnb659fds` role. Assets are named by content hash, and CDK skips the upload
when the name already exists. So anyone who can write to a bucket can plant
code that a later deploy from that bucket will run.

```mermaid
%% ENV = environment (dev, prod), REPO = client repo
flowchart LR
  subgraph T2["Tier 2: preview"]
    prGh["preview-REPO-github"]
    prPub["preview-REPO-file-publish"]
    prDeploy["preview-REPO-cdk-deploy"]
    prExec["preview-REPO-cfn-exec"]
  end

  subgraph T1a["Tier 1a: CD"]
    cdGh["ENV-REPO-github"]
    cdPub["ENV-REPO-file-publish"]
    cdDeploy["ENV-REPO-cdk-deploy"]
    cdExec["ENV-REPO-cfn-exec"]
  end

  subgraph T1b["Tier 1b: sandbox"]
    sbAdmin([Admin SSO session])
    sbPub["sandbox-REPO-file-publish"]
    sbDeploy["sandbox-REPO-cdk-deploy"]
    sbExec["sandbox-REPO-cfn-exec"]
  end

  subgraph T0["Tier 0: admin, by hand"]
    admin([Admin SSO session])
    bootPub["cdk-hnb659fds-file-publishing-role"]
    bootExec["cdk-hnb659fds-cfn-exec-role<br/>(AdministratorAccess)"]
    rulesHandler["BucketDeployment handler role<br/>(ENV-platform-infra-preview stack)"]
    hookExec["Guard Hook execution role"]
  end

  bootBucket[("cdk-hnb659fds-assets-ACCOUNT-REGION<br/>tier 0 assets only")]
  cdBucket[("ENV-platform-infra-cd-assets-ACCOUNT-RC<br/>one REPO/ prefix per repo")]
  sbBucket[("ENV-platform-infra-sandbox-assets-ACCOUNT-RC<br/>one REPO/ prefix per repo")]
  prBucket[("ENV-platform-infra-preview-assets-ACCOUNT-RC<br/>one REPO/ prefix per repo")]
  rulesBucket[("ENV-platform-infra-preview-rules-ACCOUNT-RC<br/>preview.guard")]

  admin --> bootPub
  bootPub -- write --> bootBucket
  bootBucket -- read --> bootExec

  cdGh --> cdPub
  cdGh --> cdDeploy
  cdPub -- "write REPO/*" --> cdBucket
  cdBucket -- "read REPO/*" --> cdDeploy
  cdBucket -- "read REPO/*" --> cdExec

  sbAdmin --> sbPub
  sbAdmin --> sbDeploy
  sbPub -- "write REPO/*" --> sbBucket
  sbBucket -- "read REPO/*" --> sbDeploy
  sbBucket -- "read REPO/*" --> sbExec

  prGh --> prPub
  prGh --> prDeploy
  prPub -- "write REPO/*" --> prBucket
  prBucket -- "read REPO/*" --> prDeploy
  prBucket -- "read REPO/*" --> prExec

  rulesHandler -- write --> rulesBucket
  rulesBucket -- read --> hookExec
```

## Buckets

| Bucket | Deployed by | Write | Read | Why it is separate |
|---|---|---|---|---|
| `cdk-hnb659fds-assets-<account>-<region>` | Admin (`CDKToolkit`) | Only the `hnb659fds` file-publishing role, used only by the admin | The `hnb659fds` deploy and exec roles | Tier 0 deploys run as `AdministratorAccess`. A file planted here would run with admin power. |
| `<env>-platform-infra-cd-assets-<account>-<rc>` | Admin (`<env>-platform-infra-cd`, built from each repo's `cd` block in `infra/config/repos/`) | `<env>-<repo>-file-publish`, under `<repo>/*` only | `<env>-<repo>-cdk-deploy`, `-cfn-exec` and `-file-publish`, under `<repo>/*` only | A repo's CD can't plant assets for another repo's CD or for tier 0. A preview can't read CD assets. |
| `<env>-platform-infra-sandbox-assets-<account>-<rc>` | Admin (`<env>-platform-infra-sandbox`) | `sandbox-<repo>-file-publish`, under `<repo>/*` only | `sandbox-<repo>-cdk-deploy`, `-cfn-exec` and `-file-publish`, under `<repo>/*` only | Sandbox code is unreviewed local code. It must never write where CD or tier 0 reads. Objects expire after 30 days. |
| `<env>-platform-infra-preview-assets-<account>-<rc>` (exists) | Admin (`<env>-platform-infra-preview`) | `preview-<repo>-file-publish`, under `<repo>/*` only | `preview-<repo>-cdk-deploy`, `-cfn-exec` and `-file-publish`, under `<repo>/*` only | PR code is semi-trusted. It must never write where CD or tier 0 reads. |
| `<env>-platform-infra-preview-rules-<account>-<rc>` (exists) | Admin (`<env>-platform-infra-preview`) | Only the `BucketDeployment` handler role of the admin stack | The Guard Hook execution role | The rules that guard previews can only change through an admin deploy. |

`<rc>` is the region short code (`cac1` for `ca-central-1`).

Every bucket policy is written the same way: deny writes under `<repo>/*`
except from that repo's file-publish role, deny writes outside every repo
prefix, and deny reads under `<repo>/*` except from that repo's deploy, exec
and file-publish roles. Every bucket uses SSE-S3, Block Public Access,
`BucketOwnerEnforced` and TLS only, and is kept (`RETAIN`) when its stack is
deleted. The CD bucket never expires objects (a rollback may need an old asset); it only aborts unfinished multipart uploads after 1 day.

Tier 3 (diff) reads no bucket: `cdk diff --method=template` needs no assets.
