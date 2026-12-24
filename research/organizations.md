# Research: Organizations, Identity Center, Budgets and SCPs for member accounts managed with CloudFormation

Ticket: [#149](https://github.com/RonanPresle/platform-infra/issues/149), part of the map [#148](https://github.com/RonanPresle/platform-infra/issues/148).
Researched 2026-12-24 against AWS documentation, the CloudFormation resource reference, the AWS CDK API reference and the CloudFormation resource provider source on GitHub.

Each claim cites its source. **Inferred** marks a conclusion drawn from the sources but not stated in them. Check those before relying on them.

## Summary: facts most likely to shape decisions

1. **Deleting an `AWS::Organizations::Account` from a stack closes the account.** The default `DeletionPolicy` is `Retain`. With `Delete`, the resource handler calls `CloseAccount`. ([CFN Account][cfn-account], [provider DeleteHandler][prov-delete])
2. **`AccountName`, `Email` and `RoleName` can't be changed through CloudFormation.** Both the update and its rollback fail. Moving between OUs (`ParentIds`) and changing tags work in place. Outside CloudFormation, the management account can rename a member account (`account:PutAccountName`) and change its root email (`StartPrimaryEmailUpdate`, which needs a one-time code sent to the new address). ([CFN Account][cfn-account], [account name][acct-name], [root email][acct-email])
3. **Default quota: 10 accounts per organization, and new organizations can get fewer.** Closed accounts count against it until permanent closure, 90 days later. ([Org quotas][org-quotas], [closing][acct-close])
4. **Closure is cheap in count, expensive in time.** Up to 250 closures per rolling 30 days (20% of accounts above 1,250), 3 at a time, only after the account is 4 days old. The account then sits in `SUSPENDED` for 90 days, its resources are deleted, and its email address and account ID can never be reused. ([Org quotas][org-quotas], [CloseAccount API][api-close], [closing][acct-close])
5. **SCPs never apply to the management account** or to service-linked roles. They apply to everything else in a member account, root user included. A deny SCP blocks deletes as well as creates, unless a condition exempts a principal. ([SCPs][scps])
6. **SCP limits:** 10 SCPs attached per root, OU or account, at least 1 always attached, 10,240 characters per policy, 5 OU levels. Allows must exist at every level; a deny at any level wins. ([Org quotas][org-quotas], [SCP evaluation][scp-eval])
7. **A budget action can attach an SCP only from the management account.** It needs a role in the same account that trusts `budgets.amazonaws.com` and can call `organizations:AttachPolicy`/`DetachPolicy`. Budget data refreshes up to three times a day, 8 to 12 hours apart, so enforcement lags spend. AWS says SCP actions reset at the start of the next budget period, which detaches the SCP. ([budget actions][bud-controls], [role][bud-role], [policy examples][bud-policies], [Budgets][bud-manage], [AWS blog][blog-overruns])
8. **The Identity Center instance always lives in the management account.** `AWS::SSO::Assignment` assigns a permission set to a new account by ID, and the assignment is what provisions the `AWSReservedSSO_*` role in that account. ([delegated admin][sso-deleg], [CFN Assignment][cfn-sso-assign], [permission set][sso-ps])

## 1. `AWS::Organizations::Account` and `AWS::Organizations::OrganizationalUnit`

### Account: create

- CloudFormation calls `CreateAccount`, which is asynchronous. It can report success before the account is usable: "You might need to wait a few minutes before you can successfully access the account." ([CFN Account][cfn-account])
- Only the management account can call it. ([CFN Account][cfn-account])
- **Several accounts in one template must be chained with `DependsOn`.** "If you create multiple accounts at the same time, Organizations returns an error and the stack operation fails." ([CFN Account][cfn-account]) The API itself allows 5 creations in progress at once. ([Org quotas][org-quotas])
- If creation times out (`DescribeCreateAccountStatus returns IN_PROGRESS state before time out`) but the account ends up `SUCCEEDED`, the fix is a CloudFormation resource import. ([CFN Account][cfn-account])
- Organizations creates a role in the new account (`OrganizationAccountAccessRole` by default) that "grants users in the management account administrator permissions" and that principals in the management account can assume. ([CFN Account][cfn-account], [CreateAccount API][api-create])
- `IamUserAccessToBilling` can't be set through CloudFormation. It stays at `ALLOW`. ([CFN Account][cfn-account])
- Accounts created this way have no payment method and no signed EULA. They can leave the organization only after that information is added. ([CFN Account][cfn-account])
- AWS advises against `CreateAccount` "to create multiple temporary accounts". ([CFN Account][cfn-account])
- CDK has only L1 constructs: `CfnAccount`, `CfnOrganizationalUnit`, `CfnPolicy`, `CfnOrganization`, `CfnResourcePolicy`. ([CDK aws_organizations][cdk-orgs])
- The handler's permissions are: create needs `organizations:CreateAccount`, `DescribeCreateAccountStatus`, `MoveAccount`, `ListAccounts`, `ListParents`, `TagResource`; delete needs `organizations:CloseAccount`. ([provider schema][prov-schema])

### Account: email

- "This email address must not already be associated with another AWS account." It must be 6 to 64 characters of 7-bit ASCII, with exactly one `@` and a domain containing at least one dot. ([CreateAccount API][api-create])
- "You can't access the root user of the account or remove an account that was created with an invalid email address." ([CreateAccount API][api-create])
- An address used by a closed account can't be reused as another account's primary email. AWS recommends changing it before closure. ([closing][acct-close])
- **Inferred:** plus-addressing (`name+tag@domain`) gives one unique address per account from a single inbox. AWS doesn't document it on these pages; it relies on the mail provider supporting it.

### Account: update

| Property | CloudFormation update | Source |
| --- | --- | --- |
| `AccountName` | Not supported | [CFN Account][cfn-account] |
| `Email` | Not supported | [CFN Account][cfn-account] |
| `RoleName` | Not supported | [CFN Account][cfn-account] |
| `ParentIds` | No interruption: the handler calls `MoveAccount` | [CFN Account][cfn-account], [provider UpdateHandler][prov-update] |
| `Tags` | No interruption | [CFN Account][cfn-account] |

- For `AccountName`, `Email` and `RoleName`: "CloudFormation will attempt the update, but you will receive an error message ... Both the update and the update roll-back will fail, so you must skip the account resource update." ([CFN Account][cfn-account])
- The handler's error message tells the user to change name or email as the root user in the console. ([provider UpdateHandler][prov-update]) The Account Management docs offer another way: with trusted access for AWS Account Management enabled, the management account can rename a member account with `aws account put-account-name --account-id ...` and change its root email with `StartPrimaryEmailUpdate` then `AcceptPrimaryEmailUpdate`. The second step needs the one-time code sent to the new address. ([account name][acct-name], [root email][acct-email])
- **Inferred:** after an out-of-band rename, the template still holds the old value. Editing the template to match would trigger the failing update. The template value becomes a creation-time input only.
- `ParentIds` takes exactly one value. Leaving it out means the root. ([CFN Account][cfn-account])

### Account: delete or retain

- The default `DeletionPolicy` is `Retain`. ([CFN Account][cfn-account])
- With `DeletionPolicy: Delete`, the delete handler calls `CloseAccount`. ([provider DeleteHandler][prov-delete]) The reference page doesn't say this in words. It points to `CloseAccount` and the closure guide. ([CFN Account][cfn-account])
- **Inferred:** with `Retain`, removing the resource from the stack leaves the account active in the organization and in its OU. It is no longer managed by the stack, and it can be imported back.

### Organizational unit

- `Name`: update with no interruption, so renaming an OU is safe. ([CFN OU][cfn-ou])
- `ParentId`: update requires replacement. "To update the `ParentId` parameter value, you must first remove all accounts attached to the organizational unit (OU). OUs can't be moved within the organization with accounts still attached." ([CFN OU][cfn-ou])
- Deleting an OU requires removing all its accounts and child OUs first (`OrganizationalUnitNotEmptyException`). ([DeleteOrganizationalUnit API][api-del-ou])
- Up to 2,000 OUs, nested at most 5 levels under the root. ([Org quotas][org-quotas])
- Only the management account can create OUs. ([CFN OU][cfn-ou])

### Organization quotas

| Quota | Value | Source |
| --- | --- | --- |
| Accounts per organization | 10 (adjustable, requested from the management account; "Newly created accounts and organizations might experience a quota below the default of 10") | [Org quotas][org-quotas] |
| Closed accounts | Count against the quota until permanently closed | [Org quotas][org-quotas] |
| Concurrent account creations | 5 | [Org quotas][org-quotas] |
| Minimum age before a created account can be removed from the organization | 4 days | [Org quotas][org-quotas] |
| Tags per root, OU or account | 50 | [Org quotas][org-quotas] |
| Accounts Identity Center can configure | 7,000 | [Org quotas][org-quotas], [SSO quotas][sso-quotas] |

The Service Quotas entries for Organizations live in `us-east-1`, because Organizations is a global service hosted there. ([Org quotas][org-quotas])

## 2. Closing a member account

### Limits

- **Rolling 30 days:** up to 250 accounts, or 20% of member accounts between 1,250 and 5,000, with a maximum of 1,000. Not adjustable. The window starts at the first closure, not on a calendar month. ([Org quotas][org-quotas], [closing][acct-close])
- **Concurrency:** 3 closures in progress at once. ([Org quotas][org-quotas])
- **Age:** `WAIT_PERIOD_ACTIVE`: "After you create an AWS account, you must wait until at least four days after the account was created." ([CloseAccount API][api-close])
- The organization must have all features enabled. The management account can't be closed with this API. ([CloseAccount API][api-close])
- `CloseAccount` is asynchronous. Status goes `PENDING_CLOSURE`, then `SUSPENDED`. ([CloseAccount API][api-close])

### The 90-day post-closure period

- The account can be reopened for 90 days. After that AWS closes it permanently and "will also delete content and resources in your account (except for CloudTrail trails)". "After an account has been permanently closed, its AWS account ID can never be reused." ([closing][acct-close])
- During those 90 days, a closed member account stays in the organization and still counts against the account quota. To avoid that, remove it from the organization before closing it. ([closing][acct-close]) Removal needs the payment and EULA information that created accounts lack, and the 4-day minimum age. ([CFN Account][cfn-account], [Org quotas][org-quotas])
- After permanent termination, Organizations logs `AccountDepartedOrganization` with `departureMethod:CLEANED` in the management account. ([CloseAccount API][api-close])

### What happens to resources

- Resources don't need to be deleted before closing. Access to services stops at closure. ([closing][acct-close])
- Resources are deleted automatically after 90 days. A bill can still arrive after closure. ([CloseAccount API][api-close], [closing][acct-close])
- "Charges for the services that remained in your account will restart if you reopen it." ([closing][acct-close])
- CloudTrail trails survive closure and keep delivering events unless deleted first. ([closing][acct-close])
- Account aliases can't be reused unless deleted before closure. ([closing][acct-close])
- If the root email uses a Route 53 domain registered in the same account, closing suspends the domain and breaks recovery. ([closing][acct-close])
- Access granted to other accounts fails after closure. ([closing][acct-close])

## 3. Centralized root access for member accounts

### What it gives

Two capabilities, enabled separately. ([enable root access][iam-root-enable])

- **Root credentials management:** the management account (or the IAM delegated administrator) can delete a member account's root password, access keys and signing certificates, and deactivate its MFA. "New accounts you create in AWS Organizations have no root user credentials by default. Member accounts can't sign in to their root user or perform password recovery for their root user." ([enable root access][iam-root-enable])
- **Privileged root actions:** short root sessions through `sts:AssumeRoot`, each scoped by one AWS managed task policy: `IAMAuditRootUserCredentials`, `IAMCreateRootUserPassword`, `IAMDeleteRootUserCredentials`, `S3UnlockBucketPolicy`, `SQSUnlockQueuePolicy`. ([privileged task][iam-root-task]) This covers deleting a bucket or queue policy that locks everyone out, and "Allow password recovery" when a root login is really needed. ([root user][iam-root])

### What it needs

- Organizations with all features, and trusted access for IAM (`organizations:EnableAwsServiceAccess`). ([enable root access][iam-root-enable])
- Then `iam:EnableOrganizationsRootCredentialsManagement` and `iam:EnableOrganizationsRootSessions`. A delegated administrator for `iam.amazonaws.com` is optional. ([enable root access][iam-root-enable])
- Privileged sessions need `sts:AssumeRoot`, explicitly granted to an IAM user or role in the management or delegated admin account. Root credentials can't call it. The STS global endpoint is not supported: calls must go to a regional endpoint. ([privileged task][iam-root-task])
- **Inferred:** these are one-time, organization-wide CLI or API calls. None of the CloudFormation resources read for this ticket enable them, so they would be a manual or custom-resource step.

### Related: tasks that no longer need member root

With all features, IAM principals in the management account can close member accounts and update their root emails, names, contacts and Regions. ([root user][iam-root]) Reopening a closed account still needs the root user. ([root user][iam-root]) The CloseAccount API page says to contact AWS Support. ([CloseAccount API][api-close])

## 4. SCPs

### Limits

| Limit | Value | Source |
| --- | --- | --- |
| Policy size | 10,240 characters. White space is stripped when saved through the console but counted when saved through the SDK or CLI | [Org quotas][org-quotas] |
| SCPs in the organization | 10,000 | [Org quotas][org-quotas] |
| SCPs attached directly | 10 per root, 10 per OU, 10 per account (hard limits; inherited policies don't count) | [Org quotas][org-quotas] |
| Minimum attached | 1. "You can't remove the last SCP from an entity." | [Org quotas][org-quotas] |
| Targets per policy | Unlimited (CloudFormation `TargetIds`: at most 100) | [Org quotas][org-quotas], [CFN Policy][cfn-policy] |

**Conflict:** the `AWS::Organizations::Policy` reference still lists 5,120 characters for SCPs. ([CFN Policy][cfn-policy]) The Organizations quota page says 10,240. **Inferred:** the CloudFormation page is stale. Staying under 5,120 avoids the question.

The CloudFormation reference also recommends `Content` as a JSON object rather than a string, because drift detection can't compare a string. ([CFN Policy][cfn-policy])

### Inheritance and evaluation

- **Allow:** "there must be an explicit `Allow` statement at every level from the root through each OU in the direct path to the account (including the target account itself)". That is why `FullAWSAccess` is attached everywhere by default. ([SCP evaluation][scp-eval])
- **Deny:** "any SCP from the root through each OU in the direct path to the account ... can deny that permission". ([SCP evaluation][scp-eval])
- SCPs grant nothing. Effective permissions are the intersection of SCPs, RCPs and identity or resource policies. ([SCPs][scps])
- **Not restricted by SCPs:** "Any action performed by the management account" and "Any action performed using permissions that are attached to a service-linked role", plus a few root-only tasks. ([SCPs][scps]) SCPs do apply to delegated administrator accounts. ([SCPs][scps])
- Disabling the SCP policy type detaches every SCP, and the attachments can't be recovered. ([SCPs][scps])
- AWS recommends testing in a dedicated OU before attaching at the root. ([SCPs][scps])

### Global services a region-deny must exempt

`aws:RequestedRegion` checks the endpoint called. "Some global services, such as IAM, have a single endpoint ... IAM calls are always made to the us-east-1 Region." Denying everything outside one Region therefore breaks IAM unless a `NotAction` list exempts it. ([IAM condition keys][iam-cond])

AWS's reference list is the SCP behind the Control Tower Region deny control. ([CT Region deny][ct-region-deny]) In summary, its `NotAction` exempts:

- **Identity and organization:** `iam:*`, `organizations:*`, `account:*`, `sts:*`, `sso:*`, `access-analyzer:*`
- **Billing:** `aws-portal:*`, `billing:*`, `billingconductor:*`, `budgets:*`, `ce:*`, `cur:*`, `consolidatedbilling:*`, `freetier:*`, `invoicing:*`, `payments:*`, `pricing:*`, `savingsplans:*`, `tax:*`
- **Edge and DNS:** `cloudfront:*`, `route53:*`, `route53domains:*`, `route53-recovery-*:*`, `globalaccelerator:*`, `waf:*`, `waf-regional:*`, `wafv2:*`, `shield:*`, `acm:*`
- **Security and operations:** `kms:*`, `config:*`, `health:*`, `support:*`, `supportapp:*`, `supportplans:*`, `trustedadvisor:*`, `compute-optimizer:*`, `resource-explorer-2:*`, `notifications:*`, `notifications-contacts:*`, `chatbot:*`, `fms:*`
- **Selected read actions:** `cloudtrail:LookupEvents`, `ec2:DescribeRegions`, `ec2:DescribeTransitGateways`, `ec2:DescribeVpnGateways`, `tag:GetResources`, `lightsail:Get*`, and the S3 account-level and Multi-Region Access Point actions (`s3:ListAllMyBuckets`, `s3:GetBucketLocation`, `s3:GetAccountPublicAccessBlock`, `s3:PutAccountPublicAccessBlock`, ...)
- Others in the list: `a4b:*`, `activate:*`, `artifact:*`, `aws-marketplace:*`, `aws-marketplace-management:*`, `chime:*`, `consoleapp:*`, `datapipeline:GetAccountLimits`, `devicefarm:*`, `directconnect:*`, `ecr-public:*`, `importexport:*`, `iq:*`, `license-manager:ListReceivedLicenses`, `mobileanalytics:*`, `networkmanager:*`, `quicksight:DescribeAccountSubscription`, `sustainability:*`, `vendor-insights:ListEntitledSecurityProfiles`

The Control Tower SCP also exempts its own execution role with `ArnNotLike aws:PrincipalARN`. ([CT Region deny][ct-region-deny]) That is the documented pattern for exempting a deploy or break-glass role.

**Inferred** points for this repo:

- CDK stacks that create CloudFront distributions with ACM certificates in `us-east-1` need `us-east-1` allowed for those actions, or the services exempted as above.
- `kms:*` being exempt globally is broader than needed for a single-Region setup.
- `aws:RequestedRegion` controls the endpoint, not the effect: S3 replication, for example, has cross-Region impact. ([IAM condition keys][iam-cond])

### Does a deny SCP block deletes?

Yes. An SCP limits every action of every IAM user and role in the member account, root user included, except service-linked roles. ([SCPs][scps]) There is no carve-out for `Delete*`.

**Inferred** consequences:

- A deny-all or deny-most SCP, from a budget action for example, also blocks `cdk destroy` and CloudFormation stack deletion inside that account.
- The CDK `CloudFormationExecutionRole` is an ordinary IAM role, not a service-linked role. ([CDK bootstrapping][cdk-boot]) So the SCP applies to the calls CloudFormation makes with it.
- `OrganizationAccountAccessRole` is also a role inside the member account, so it is restricted too, even when management-account principals assume it.
- To keep a teardown path, the SCP needs a `Condition` exempting a specific role ARN (the Control Tower pattern). A deny limited to `Create*`/`Run*`-style actions would be another option.

## 5. Budgets actions that attach an SCP

### What it needs

- **Management account only.** "Only a management account can apply SCPs." From the management account an SCP can target another account, but EC2 and RDS actions can't. ([configure action][bud-configure], [budget actions][bud-controls])
- **Execution role** in the same account as the action: "Roles and actions must be in the same account." ([CFN BudgetsAction][cfn-bud-action])
  - Trust policy: `budgets.amazonaws.com` with `sts:AssumeRole`. The example adds `aws:SourceAccount` and `aws:SourceArn` (`arn:aws:budgets::<account>:budget/*`) to prevent confused-deputy use. ([policy examples][bud-policies])
  - Permissions for IAM and SCP actions: `organizations:AttachPolicy`, `organizations:DetachPolicy`, and the IAM attach/detach actions. ([policy examples][bud-policies])
  - AWS also offers a managed policy and recommends it, so new features keep working. ([role][bud-role], [best practices][bud-best])
- **The caller** needs to pass the role to Budgets. AWS provides a managed policy for that too. ([best practices][bud-best])
- **CloudFormation:** `AWS::Budgets::BudgetsAction` with `ActionType: APPLY_SCP_POLICY` (replacement on change), `ApprovalModel: AUTOMATIC | MANUAL`, `NotificationType: ACTUAL | FORECASTED`, `ActionThreshold`, `ExecutionRoleArn`, and 1 to 11 `Subscribers`. ([CFN BudgetsAction][cfn-bud-action])
  - The SCP definition is `PolicyId` (`p-...`) plus `TargetIds`: 1 to 100 account IDs or OU IDs. ([ScpActionDefinition][api-scp-def])
- **Inferred:** if the same SCP is also managed by an `AWS::Organizations::Policy` with `TargetIds`, the budget action's attachment changes the policy's targets outside CloudFormation. That causes drift, or a detach on the next deploy. A dedicated policy with no `TargetIds` avoids it.
- **Inferred:** an attachment made by a budget action counts against the 10-SCPs-per-target limit like any other.

### How often the data refreshes

- "AWS Budgets information is updated up to three times a day. Updates typically occur 8–12 hours after the previous update." ([Budgets][bud-manage])
- The best-practices page says billing data is "updated at least once per day". ([best practices][bud-best])
- There is also a lag between usage and billing, so "You might incur additional costs or usage that exceed your budget notification threshold before AWS Budgets can notify you". ([Budgets][bud-manage])
- Actual-cost alerts fire once per budget per period. Forecast alerts can fire more than once, and need about 5 weeks of usage data before they work at all. ([best practices][bud-best])
- **Inferred:** a forecast threshold is unusable for the first weeks of a brand-new member account.

### Can it be undone automatically?

- **Manual reversal:** in the console or with `ExecuteBudgetAction`, whose types are `APPROVE_BUDGET_ACTION`, `RETRY_BUDGET_ACTION`, `REVERSE_BUDGET_ACTION` and `RESET_BUDGET_ACTION`. ([review action][bud-review], [ExecuteBudgetAction API][api-exec])
  - After a reversal, Budgets stops evaluating the action for the rest of the period. "Reset" re-arms it within the same period. ([review action][bud-review])
- **At the start of the next period:** AWS blogs, not the user guide, say policy actions reset at the beginning of each budget period: "Budget actions that are focused on applying policies (IAM or SCP) will be reset at the beginning of each budget period". ([AWS blog: Budgets Actions launch][blog-launch]) Another AWS blog says: "if no remediation action is taken, the restrictive SCPs will be automatically detached at the start of the next budget period". ([AWS blog: cost overruns part 1][blog-overruns])
  - EC2 and RDS actions don't reset. ([AWS blog: Budgets Actions launch][blog-launch])
  - **Flag:** the user guide and API reference read for this ticket don't state the automatic detach. The API status list includes `RESET_IN_PROGRESS` and `RESET_FAILURE`, which fits but doesn't prove it. ([Action API][api-action])
- **Inferred:** with a monthly budget, a monthly SCP lockout lifts on the 1st without intervention. An earlier lift needs a manual reverse.

## 6. Identity Center

### Assigning a permission set to an account with CloudFormation

- `AWS::SSO::Assignment` takes `InstanceArn`, `PermissionSetArn`, `PrincipalId` (an Identity Store user or group GUID), `PrincipalType` (`USER | GROUP`), `TargetId` (a 12-digit account ID) and `TargetType: AWS_ACCOUNT`. Every property requires replacement. ([CFN Assignment][cfn-sso-assign])
- **Inferred:** `TargetId` can be `!GetAtt Account.AccountId` from an `AWS::Organizations::Account` in the same stack, since `Ref` returns the account ID. ([CFN Account][cfn-account])
- Creating a permission set doesn't provision it anywhere. Assigning a user or group to an account with it does. ([permission set][sso-ps])
- **Inferred:** the provisioned IAM role is named `AWSReservedSSO_<name>_<suffix>` in the target account. The pages read here don't spell out the name.
- Quotas:
  - 500 provisioned permission sets per account, 3,500 per instance.
  - 100 groups per permission set per account.
  - `CreateAccountAssignment` allows 15 outstanding asynchronous calls.
  - Up to 10 managed policies per permission set, plus 1 inline policy of up to 32,768 bytes. The IAM role quota of 20 managed policies per role applies.

  ([SSO quotas][sso-quotas], [permission set][sso-ps])
- Permission sets need an organization instance of Identity Center, not an account instance. ([permission set][sso-ps])

### Where it runs

- "your IAM Identity Center instance must always reside in the management account". Administration can be delegated to one member account. ([delegated admin][sso-deleg])
- A delegated administrator can't change permission sets provisioned in the management account. AWS recommends dedicated permission sets for the management account, assigned to users rather than groups. ([delegated admin][sso-deleg])
- **Inferred:** `AWS::SSO::*` resources must be deployed in the instance's home Region from the management account (or the delegated admin). This repo already uses Identity Center for admin sessions ([ADR 0001](../docs/adr/0001-privilege-tiers-for-deploy-roles.md)), so the existing instance's Region decides where the org stack's SSO resources go.

### How a new account gets bootstrapped and reached

The documented ways in:

1. **`OrganizationAccountAccessRole`**, created by Organizations in every account it creates. It trusts the management account and has administrator permissions. ([CreateAccount API][api-create])
2. **An Identity Center assignment**, once the account exists. ([CFN Assignment][cfn-sso-assign])
3. **CDK bootstrap**, which has to run once per account and Region. ([CDK bootstrapping][cdk-boot]) Either:
   - `cdk bootstrap aws://<account>/<region>` with credentials for the target account (for example, through one of the two roles above), or
   - the bootstrap template (`cdk bootstrap --show-template`) deployed by any CloudFormation tool, StackSets included.

   AWS links a blog on bootstrapping many accounts with StackSets. ([CDK bootstrapping][cdk-boot])
4. **Service-managed StackSets with automatic deployment.** CloudFormation deploys stacks to accounts added to a target OU and deletes them, or retains them, when the account leaves the OU. ([StackSets auto-deployment][ss-auto])
   - **Inferred:** a StackSet targeting the workload OUs with the CDK bootstrap template bootstraps every new account without a manual step.
   - **Inferred:** service-managed StackSets don't deploy to the management account itself. The page read here doesn't say so; check the StackSets docs.

Bootstrap protection: AWS recommends `--termination-protection` and warns that deleting a bootstrap stack has "no general solution for recovery". ([CDK bootstrapping][cdk-boot])

## Open questions this research didn't settle

- **Region of the CloudFormation stack.** Can `AWS::Organizations::*` resources be deployed from a stack in `ca-central-1`, or must the org stack live in `us-east-1`? Organizations is hosted in `us-east-1` ([Org quotas][org-quotas]), but the resource pages don't restrict the stack Region.
- **OU of a closed account.** Does a closed member account stay in its OU during the 90 days? The pages say it stays "in the organization" but not where.
- **Automatic SCP detach.** Is the detach at the next budget period documented outside AWS blogs?

## Sources

[cfn-account]: https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-organizations-account.html
[cfn-ou]: https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-organizations-organizationalunit.html
[cfn-policy]: https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-organizations-policy.html
[cfn-bud-action]: https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-budgets-budgetsaction.html
[cfn-sso-assign]: https://docs.aws.amazon.com/AWSCloudFormation/latest/TemplateReference/aws-resource-sso-assignment.html
[prov-delete]: https://github.com/aws-cloudformation/aws-cloudformation-resource-providers-organizations/blob/main/aws-organizations-account/src/main/java/software/amazon/organizations/account/DeleteHandler.java
[prov-update]: https://github.com/aws-cloudformation/aws-cloudformation-resource-providers-organizations/blob/main/aws-organizations-account/src/main/java/software/amazon/organizations/account/UpdateHandler.java
[prov-schema]: https://github.com/aws-cloudformation/aws-cloudformation-resource-providers-organizations/blob/main/aws-organizations-account/aws-organizations-account.json
[cdk-orgs]: https://docs.aws.amazon.com/cdk/api/v2/docs/aws-cdk-lib.aws_organizations-readme.html
[cdk-boot]: https://docs.aws.amazon.com/cdk/v2/guide/bootstrapping-env.html
[org-quotas]: https://docs.aws.amazon.com/organizations/latest/userguide/orgs_reference_limits.html
[api-create]: https://docs.aws.amazon.com/organizations/latest/APIReference/API_CreateAccount.html
[api-close]: https://docs.aws.amazon.com/organizations/latest/APIReference/API_CloseAccount.html
[api-del-ou]: https://docs.aws.amazon.com/organizations/latest/APIReference/API_DeleteOrganizationalUnit.html
[acct-close]: https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-closing.html
[acct-name]: https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-update-acct-name.html
[acct-email]: https://docs.aws.amazon.com/accounts/latest/reference/manage-acct-update-root-user-email.html
[iam-root]: https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user.html
[iam-root-enable]: https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-enable-root-access.html
[iam-root-task]: https://docs.aws.amazon.com/IAM/latest/UserGuide/id_root-user-privileged-task.html
[iam-cond]: https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_condition-keys.html#condition-keys-requestedregion
[scps]: https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps.html
[scp-eval]: https://docs.aws.amazon.com/organizations/latest/userguide/orgs_manage_policies_scps_evaluation.html
[ct-region-deny]: https://docs.aws.amazon.com/controltower/latest/controlreference/primary-region-deny-policy.html
[bud-manage]: https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html
[bud-best]: https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-best-practices.html
[bud-controls]: https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-controls.html
[bud-configure]: https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-action-configure.html
[bud-review]: https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-action-review.html
[bud-role]: https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-action-role.html
[bud-policies]: https://docs.aws.amazon.com/cost-management/latest/userguide/billing-example-policies.html
[api-action]: https://docs.aws.amazon.com/aws-cost-management/latest/APIReference/API_budgets_Action.html
[api-scp-def]: https://docs.aws.amazon.com/aws-cost-management/latest/APIReference/API_budgets_ScpActionDefinition.html
[api-exec]: https://docs.aws.amazon.com/aws-cost-management/latest/APIReference/API_budgets_ExecuteBudgetAction.html
[blog-launch]: https://aws.amazon.com/blogs/aws-cloud-financial-management/get-started-with-aws-budgets-actions/
[blog-overruns]: https://aws.amazon.com/blogs/mt/manage-cost-overruns-part-1/
[sso-deleg]: https://docs.aws.amazon.com/singlesignon/latest/userguide/delegated-admin.html
[sso-ps]: https://docs.aws.amazon.com/singlesignon/latest/userguide/howtocreatepermissionset.html
[sso-quotas]: https://docs.aws.amazon.com/singlesignon/latest/userguide/limits.html
[ss-auto]: https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/stacksets-orgs-manage-auto-deployment.html

- [CloudFormation: AWS::Organizations::Account][cfn-account]
- [CloudFormation: AWS::Organizations::OrganizationalUnit][cfn-ou]
- [CloudFormation: AWS::Organizations::Policy][cfn-policy]
- [CloudFormation: AWS::Budgets::BudgetsAction][cfn-bud-action]
- [CloudFormation: AWS::SSO::Assignment][cfn-sso-assign]
- [Resource provider: Account DeleteHandler][prov-delete], [UpdateHandler][prov-update], [schema][prov-schema]
- [CDK: aws-organizations module][cdk-orgs], [CDK: bootstrapping][cdk-boot]
- [Organizations quotas][org-quotas], [CreateAccount][api-create], [CloseAccount][api-close], [DeleteOrganizationalUnit][api-del-ou]
- [Account Management: closing][acct-close], [account name][acct-name], [root email][acct-email]
- [IAM: root user][iam-root], [centralize root access][iam-root-enable], [privileged task][iam-root-task], [condition keys][iam-cond]
- [SCPs][scps], [SCP evaluation][scp-eval], [Control Tower Region deny][ct-region-deny]
- [Budgets overview][bud-manage], [best practices][bud-best], [actions][bud-controls], [configure][bud-configure], [review][bud-review], [role][bud-role], [policy examples][bud-policies], [Action API][api-action], [ScpActionDefinition][api-scp-def], [ExecuteBudgetAction][api-exec]
- [AWS blog: Budgets Actions launch][blog-launch], [AWS blog: managing cost overruns, part 1][blog-overruns]
- [Identity Center: delegated admin][sso-deleg], [permission sets][sso-ps], [quotas][sso-quotas]
- [StackSets automatic deployment][ss-auto]
