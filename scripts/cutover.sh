#!/usr/bin/env bash
# Privilege tiers cutover (spec #118), phases 1 to 7. Run under the admin SSO session.
#
# Every phase prints its plan, waits for confirmation and is idempotent: it
# detects its own result in the live account and skips itself when done, so the
# script can stop and resume. See README.md, "Cutover script".
#
#   scripts/cutover.sh [--dry-run] [--reset-e2e] [--phase 1|2|3|4|5|6|7] \
#     --common-pr <n> --hikers-pr <n> --hikers-pools-pr <n> --seed-pr <n>
#
# platform-infra itself is already merged (one PR, #132): phase 3 reruns its failed CD
# run on main instead of merging PRs. Phase 3 needs --common-pr, phase 4 --hikers-pr and
# --hikers-pools-pr, phase 5 --seed-pr. --reset-e2e (phase 4) resets the e2e passwords and
# stores them again even when credentials already exist (use it when they are stale).
#
# Environment overrides: CUTOVER_ENV (dev), CUTOVER_ACCOUNT (288497659558),
# CUTOVER_REGION (ca-central-1), CUTOVER_OWNER (RonanPresle), CUTOVER_YES=1
# (skip confirmations, for tests only), CUTOVER_POLL_SECONDS (15),
# CUTOVER_HIKERS_DIR (../hikers), CUTOVER_OWNER_EMAIL (asked if unset),
# CUTOVER_OWNER_GROUPS (fallback when the old pool is gone),
# CUTOVER_SEED_CMD (pnpm seed; the table name is appended).
set -euo pipefail

ENV_NAME="${CUTOVER_ENV:-dev}"
ACCOUNT="${CUTOVER_ACCOUNT:-288497659558}"
REGION="${CUTOVER_REGION:-ca-central-1}"
OWNER="${CUTOVER_OWNER:-RonanPresle}"
POLL="${CUTOVER_POLL_SECONDS:-15}"
export AWS_REGION="$REGION" AWS_DEFAULT_REGION="$REGION"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OLD_OIDC_STACK="${ENV_NAME}-shared-github-oidc-provider"
NEW_OIDC_STACK="${ENV_NAME}-platform-infra-github-oidc-provider"
OLD_ROLES_STACK="${ENV_NAME}-shared-github-deploy-roles"
CD_STACK="${ENV_NAME}-platform-infra-cd"
SANDBOX_STACK="${ENV_NAME}-platform-infra-sandbox"
OLD_AUTH_STACK="${ENV_NAME}-shared-auth"
OLD_DOMAIN="rpsi-${ENV_NAME}-auth"
PLATFORM_REPO_NAME="platform-infra"
# The -cd exec roles resolve this parameter at deploy time; the pool stack that owns it
# only deploys later (platform CD), so phase 3 plants a placeholder for the -cd deploy.
CD_POOL_PARAM="/${ENV_NAME}/platform-infra/auth/user-pool-id"
POOL_PLACEHOLDER="cutover-placeholder"
HIKERS_DIR="${CUTOVER_HIKERS_DIR:-$ROOT/../hikers}"
SEED_CMD="${CUTOVER_SEED_CMD:-pnpm seed}"
OLD_SANDBOX_STACK="rpesandbox-hikers"
NEW_SANDBOX_ENV="sb-rpe"
OIDC_HOST="token.actions.githubusercontent.com"
# Role names the CD stack reuses: they must leave the old roles stack first.
REUSED_ROLES=(
  "${ENV_NAME}-platform-infra-cdk-deploy"
  "${ENV_NAME}-platform-infra-cfn-exec"
  "${ENV_NAME}-hikers-github-diff"
  "${ENV_NAME}-platform-infra-github-diff"
)

DRY_RUN=0
ONLY_PHASE=""
COMMON_PR=""
HIKERS_PR=""
HIKERS_POOLS_PR=""
SEED_PR=""
RESET_E2E=0

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }

usage() {
  sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

# Run a mutating command, or only print it in dry-run mode.
run() {
  if ((DRY_RUN)); then
    say "[dry-run] $*"
    return 0
  fi
  "$@"
}

confirm() {
  local prompt="$1" answer
  if [[ "${CUTOVER_YES:-0}" == 1 ]]; then
    say "$prompt [y/N] y (CUTOVER_YES)"
    return 0
  fi
  # Print the prompt ourselves: read -p stays silent when stdin is not a terminal.
  printf '%s [y/N] ' "$prompt" >&2
  if ! read -r answer; then
    printf '\n' >&2
    say "no answer on stdin; run in a terminal or set CUTOVER_YES=1 to skip confirmations"
    return 1
  fi
  [[ "$answer" == [yY] || "$answer" == [yY][eE][sS] ]]
}

# Print a plan, then ask. Declining stops the script (resume by rerunning).
plan() {
  local title="$1"
  shift
  say
  say "=== $title ==="
  say "Plan:"
  printf '  - %s\n' "$@"
  confirm "Proceed?" || die "stopped by the admin; rerun the script to resume"
}

parse_args() {
  while (($#)); do
    case "$1" in
      --dry-run) DRY_RUN=1 ;;
      --reset-e2e) RESET_E2E=1 ;;
      --phase) ONLY_PHASE="${2:?--phase needs a value}"; shift ;;
      --common-pr) COMMON_PR="${2:?--common-pr needs a value}"; shift ;;
      --hikers-pr) HIKERS_PR="${2:?--hikers-pr needs a value}"; shift ;;
      --hikers-pools-pr) HIKERS_POOLS_PR="${2:?--hikers-pools-pr needs a value}"; shift ;;
      --seed-pr) SEED_PR="${2:?--seed-pr needs a value}"; shift ;;
      -h | --help) usage; exit 0 ;;
      *) usage >&2; die "unknown argument: $1" ;;
    esac
    shift
  done
  case "$ONLY_PHASE" in "" | 1 | 2 | 3 | 4 | 5 | 6 | 7) ;; *) die "--phase must be between 1 and 7" ;; esac
}

# --- Guards -----------------------------------------------------------------

require_tools() {
  local tool
  for tool in aws gh jq pnpm; do
    command -v "$tool" >/dev/null || die "missing tool: $tool"
  done
}

# Refuses to run unless the caller is an SSO session of the target account.
require_admin_sso() {
  local identity account arn
  identity="$(aws sts get-caller-identity --output json 2>/dev/null)" ||
    die "no AWS session; run 'aws sso login' with the admin profile"
  account="$(jq -r '.Account' <<<"$identity")"
  arn="$(jq -r '.Arn' <<<"$identity")"
  [[ "$account" == "$ACCOUNT" ]] || die "session is for account $account, expected $ACCOUNT"
  [[ "$arn" == *":assumed-role/AWSReservedSSO_"* ]] || die "not an SSO session: $arn"
  [[ "$arn" == *"AWSReservedSSO_AdministratorAccess"* || "${CUTOVER_ANY_SSO_ROLE:-0}" == 1 ]] ||
    die "not an admin SSO role: $arn (set CUTOVER_ANY_SSO_ROLE=1 to accept another permission set)"
  say "Session: $arn"
}

# Checks the PR numbers named in the arguments (variable names, e.g. COMMON_PR).
require_pr_inputs() {
  local name value
  for name in "$@"; do
    value="${!name}"
    [[ "$value" =~ ^[0-9]+$ ]] || die "missing or invalid PR number: --$(tr 'A-Z_' 'a-z-' <<<"$name")"
  done
}

# --- Live state helpers -------------------------------------------------------

# Prints the stack status, or "ABSENT".
stack_status() {
  local out
  if out="$(aws cloudformation describe-stacks --stack-name "$1" \
    --query 'Stacks[0].StackStatus' --output text 2>&1)"; then
    printf '%s\n' "$out"
  elif [[ "$out" == *"does not exist"* ]]; then
    printf 'ABSENT\n'
  else
    die "cannot describe stack $1: $out"
  fi
}

stack_is_healthy() {
  [[ "$1" == CREATE_COMPLETE || "$1" == UPDATE_COMPLETE || "$1" == IMPORT_COMPLETE ]]
}

oidc_provider_arn() {
  aws iam list-open-id-connect-providers \
    --query "OpenIDConnectProviderList[?ends_with(Arn, '/${OIDC_HOST}')].Arn | [0]" --output text |
    sed 's/^None$//'
}

cdk_admin() {
  (cd "$ROOT/infra" && pnpm exec cdk "$@" -a "node bin/admin.ts" -c "env=${ENV_NAME}")
}

# --- Phase 1: OIDC provider ---------------------------------------------------

phase1() {
  local old new provider
  old="$(stack_status "$OLD_OIDC_STACK")"
  new="$(stack_status "$NEW_OIDC_STACK")"
  if [[ "$old" == ABSENT ]] && stack_is_healthy "$new"; then
    say "Phase 1: already done ($NEW_OIDC_STACK is $new, $OLD_OIDC_STACK is gone). Skipping."
    return 0
  fi

  plan "Phase 1: OIDC provider" \
    "Delete $OLD_OIDC_STACK (current: $old). The provider has RETAIN and survives." \
    "Check the provider $OIDC_HOST still exists." \
    "cdk import it into $NEW_OIDC_STACK (current: $new); give its ARN when asked."

  if [[ "$old" != ABSENT ]]; then
    run aws cloudformation delete-stack --stack-name "$OLD_OIDC_STACK"
    run aws cloudformation wait stack-delete-complete --stack-name "$OLD_OIDC_STACK"
  fi

  provider="$(oidc_provider_arn)"
  if ((DRY_RUN)); then
    say "[dry-run] provider ARN lookup: ${provider:-<none>}"
  else
    [[ -n "$provider" ]] || die "the OIDC provider $OIDC_HOST no longer exists; do not import, create it with a cdk deploy instead"
  fi
  say "Provider ARN to give to cdk import: $provider"

  if [[ "$new" == ABSENT ]]; then
    run cdk_admin import "$NEW_OIDC_STACK"
  else
    die "$NEW_OIDC_STACK exists in status $new; fix or delete it before the import"
  fi
}

# --- Phase 2: empty -------------------------------------------------------------

phase2() {
  say
  say "Phase 2: nothing to do (-sandbox moved to phase 4). Kept so the numbering matches the plan in #111."
}

# --- Phase 3: quiet window ----------------------------------------------------

# Prints the roles stack template with the reused roles removed, or nothing if
# none of them is in it. Outputs and resources pointing at a removed role go too.
shrunk_roles_template() {
  local template names
  template="$(aws cloudformation get-template --stack-name "$OLD_ROLES_STACK" \
    --query TemplateBody --output json)"
  names="$(printf '%s\n' "${REUSED_ROLES[@]}" | jq -R . | jq -s .)"
  jq --argjson names "$names" '
    (.Resources // {}) as $res
    | ($res | to_entries
        | map(select(.value.Type == "AWS::IAM::Role"
                     and ((.value.Properties.RoleName // "") as $n | $names | index($n))))
        | map(.key)) as $drop
    | if ($drop | length) == 0 then empty
      else
        .Resources |= with_entries(select(.key as $k | $drop | index($k) | not))
        | .Outputs |= (if . == null then null
            else with_entries(select((.value | tojson) as $v
                  | $drop | map(. as $d | $v | contains("\"" + $d + "\"")) | any | not))
            end)
        | if .Outputs == {} or .Outputs == null then del(.Outputs) else . end
      end' <<<"$template"
}

phase3_shrink() {
  local status template file
  status="$(stack_status "$OLD_ROLES_STACK")"
  if [[ "$status" == ABSENT ]]; then
    say "Roles stack $OLD_ROLES_STACK is absent; nothing to shrink."
    return 0
  fi
  stack_is_healthy "$status" || die "$OLD_ROLES_STACK is in status $status; fix it first"
  template="$(shrunk_roles_template)"
  if [[ -z "$template" ]]; then
    say "Roles stack already shrunk (none of the four reused roles is in it). Skipping."
    return 0
  fi
  file="$(mktemp)"
  printf '%s\n' "$template" >"$file"
  say "Resulting template written to $file"
  say "Roles removed: ${REUSED_ROLES[*]}"
  confirm "Update $OLD_ROLES_STACK with this template?" || die "stopped by the admin"
  run aws cloudformation update-stack --stack-name "$OLD_ROLES_STACK" \
    --template-body "file://$file" --capabilities CAPABILITY_NAMED_IAM
  run aws cloudformation wait stack-update-complete --stack-name "$OLD_ROLES_STACK"
}

phase3_cd_stack() {
  local status
  status="$(stack_status "$CD_STACK")"
  if stack_is_healthy "$status"; then
    # Redeploy even so: the platform CD rerun needs the latest -cd roles (cdk no-ops when unchanged).
    say "$CD_STACK is already deployed ($status). Redeploying it so the rerun gets the latest roles."
  else
    [[ "$status" == ABSENT ]] || die "$CD_STACK is in status $status; fix it first"
  fi
  # A dynamic SSM reference to a missing parameter fails the deploy, redeploys included
  # (the placeholder of the first deploy is cleared right after it): plant one.
  if [[ -z "$(pool_id auth)" ]]; then
    say "$CD_POOL_PARAM does not exist yet; planting the placeholder $POOL_PLACEHOLDER for this deploy."
    run aws ssm put-parameter --name "$CD_POOL_PARAM" --type String --value "$POOL_PLACEHOLDER"
  fi
  run cdk_admin deploy "$CD_STACK"
}

# The pool stack creates the real parameter: a leftover placeholder would make it fail.
phase3_clear_placeholder() {
  if [[ "$(pool_id auth)" == "$POOL_PLACEHOLDER" ]]; then
    run aws ssm delete-parameter --name "$CD_POOL_PARAM"
  else
    say "No placeholder to clear."
  fi
}

# Waits for the CD run of a merge commit. Returns 0 when it succeeded.
wait_for_cd_run() {
  local repo="$1" sha="$2" runs id status conclusion tries=0
  while :; do
    runs="$(gh run list --repo "$repo" --workflow cd.yml --commit "$sha" \
      --json databaseId,status,conclusion --limit 1)"
    id="$(jq -r '.[0].databaseId // empty' <<<"$runs")"
    if [[ -n "$id" ]]; then
      status="$(jq -r '.[0].status' <<<"$runs")"
      conclusion="$(jq -r '.[0].conclusion // ""' <<<"$runs")"
      if [[ "$status" == completed ]]; then
        [[ "$conclusion" == success ]] && return 0
        say "CD run $id of $repo ended with: $conclusion"
        return 1
      fi
      if ((tries % 4 == 0)); then
        say "Waiting for CD run $id of $repo ($status). Approve the '$ENV_NAME' environment if it waits: https://github.com/$repo/actions/runs/$id"
      fi
    elif ((tries >= 8)); then
      confirm "No cd.yml run found for $sha in $repo. Continue without one?" && return 0
      return 1
    fi
    tries=$((tries + 1))
    ((DRY_RUN)) && return 0
    sleep "$POLL"
  done
}

# Waits for attempt > $3 of a run to complete. Returns 0 when it succeeded.
wait_for_run() {
  local repo="$1" id="$2" min_attempt="$3" info status conclusion attempt tries=0
  while :; do
    info="$(gh run view "$id" --repo "$repo" --json status,conclusion,attempt)"
    status="$(jq -r '.status' <<<"$info")"
    conclusion="$(jq -r '.conclusion // ""' <<<"$info")"
    attempt="$(jq -r '.attempt // 1' <<<"$info")"
    if ((attempt > min_attempt)) && [[ "$status" == completed ]]; then
      [[ "$conclusion" == success ]] && return 0
      say "CD run $id of $repo ended with: $conclusion"
      return 1
    fi
    if ((tries % 4 == 0)); then
      say "Waiting for CD run $id of $repo ($status). Approve the '$ENV_NAME' environment if it waits: https://github.com/$repo/actions/runs/$id"
    fi
    tries=$((tries + 1))
    sleep "$POLL"
  done
}

# Reruns the latest CD run on main of a repo unless it already succeeded.
rerun_cd_on_main() {
  local repo="$1" runs id status conclusion attempt
  runs="$(gh run list --repo "$repo" --workflow cd.yml --branch main \
    --json databaseId,status,conclusion --limit 1)"
  id="$(jq -r '.[0].databaseId // empty' <<<"$runs")"
  [[ -n "$id" ]] || die "no cd.yml run on main in $repo"
  status="$(jq -r '.[0].status' <<<"$runs")"
  conclusion="$(jq -r '.[0].conclusion // ""' <<<"$runs")"
  attempt="$(gh run view "$id" --repo "$repo" --json attempt --jq '.attempt')"
  if [[ "$status" == completed && "$conclusion" == success ]]; then
    say "Latest CD run $id on main of $repo already succeeded. Skipping."
    return 0
  fi
  if [[ "$status" == completed ]]; then
    run gh run rerun "$id" --repo "$repo"
    ((DRY_RUN)) && return 0
  else
    attempt=$((attempt - 1))
  fi
  wait_for_run "$repo" "$id" "$attempt" || die "CD of $repo (run $id) failed; fix it, then rerun the script"
  say "CD run $id of $repo is green."
}

# Points a PR at main when it is stacked on another branch.
retarget_to_main() {
  local repo="$1" pr="$2" base
  base="$(gh pr view "$pr" --repo "$repo" --json baseRefName --jq '.baseRefName')"
  if [[ "$base" == main ]]; then return 0; fi
  say "$repo#$pr targets $base; retargeting it to main."
  run gh pr edit "$pr" --repo "$repo" --base main
}

# Squash-merges a PR unless it is already merged. Does not look at any CD run.
merge_pr_only() {
  local repo="$1" pr="$2" state
  state="$(gh pr view "$pr" --repo "$repo" --json state --jq '.state')"
  case "$state" in
    MERGED) say "$repo#$pr is already merged." ;;
    OPEN)
      confirm "Merge $repo#$pr now?" || die "stopped by the admin"
      run gh pr merge "$pr" --repo "$repo" --squash
      ;;
    *) die "$repo#$pr is $state, expected OPEN or MERGED" ;;
  esac
}

# Waits for the CD run of the merge commit of a merged PR (green or fail).
check_pr_cd() {
  local repo="$1" pr="$2" info sha
  ((DRY_RUN)) && { say "[dry-run] would check the CD run of $repo#$pr"; return 0; }
  info="$(gh pr view "$pr" --repo "$repo" --json mergeCommit)"
  sha="$(jq -r '.mergeCommit.oid // empty' <<<"$info")"
  [[ -n "$sha" ]] || die "$repo#$pr has no merge commit yet"
  wait_for_cd_run "$repo" "$sha" || die "CD of $repo#$pr failed; fix it, then rerun the script"
  say "$repo#$pr merged and CD green."
}

merge_pr() {
  merge_pr_only "$1" "$2"
  check_pr_cd "$1" "$2"
}

# Stops when a PR cannot be merged to main as is (GitHub computes this lazily: UNKNOWN is retried).
require_mergeable() {
  local repo="$1" pr="$2" base_pr="$3" state tries=0
  ((DRY_RUN)) && return 0
  while :; do
    state="$(gh pr view "$pr" --repo "$repo" --json mergeable --jq '.mergeable')"
    [[ "$state" == MERGEABLE ]] && return 0
    if [[ "$state" != UNKNOWN ]] || ((tries >= 8)); then break; fi
    tries=$((tries + 1))
    sleep "$POLL"
  done
  die "$repo#$pr is $state against main after the squash merge of #$base_pr. Rebase it onto main by hand, then rerun the script:
  git fetch origin
  git switch <branch of #$pr>
  git rebase --onto origin/main <last commit of #$base_pr's old branch> <branch of #$pr>
  git push --force-with-lease
(or, if the #$base_pr commits are already identical on main, a plain 'git rebase origin/main'). I changed nothing."
}

# Merges two stacked PRs (second is stacked on first) back to back. Only the CD run of the
# last merge commit is checked: the first one can never go green when the first PR still
# deploys with the legacy configuration that the second one replaces.
merge_stacked_prs() {
  local repo="$1" first="$2" second="$3" state
  state="$(gh pr view "$second" --repo "$repo" --json state --jq '.state')"
  [[ "$state" == OPEN || "$state" == MERGED ]] || die "$repo#$second is $state, expected OPEN or MERGED"
  merge_pr_only "$repo" "$first"
  if [[ "$state" == OPEN ]]; then
    retarget_to_main "$repo" "$second"
    require_mergeable "$repo" "$second" "$first"
    merge_pr_only "$repo" "$second"
  fi
  check_pr_cd "$repo" "$second"
}

# Deletes the legacy pool domain: the new pool stack reuses its prefix.
phase3_domain() {
  local old holder
  old="$(old_pool_id)"
  if [[ -z "$old" ]]; then
    say "Legacy pool ${OLD_AUTH_STACK} is gone; no domain to delete."
    return 0
  fi
  holder="$(aws cognito-idp describe-user-pool-domain --domain "$OLD_DOMAIN" \
    --query DomainDescription.UserPoolId --output text | sed 's/^None$//')"
  if [[ "$holder" != "$old" ]]; then
    say "Domain $OLD_DOMAIN is not on the legacy pool (holder: ${holder:-none}). Skipping."
    return 0
  fi
  run aws cognito-idp delete-user-pool-domain --domain "$OLD_DOMAIN" --user-pool-id "$old"
}

phase3() {
  require_pr_inputs COMMON_PR
  local platform="$OWNER/$PLATFORM_REPO_NAME"
  plan "Phase 3: roles, CD and the pool domain" \
    "Quiet window: CD and PR diffs are broken for every repo from the roles shrink until $CD_STACK is deployed (minutes). platform-infra CD has been red since the #132 merge and stays red until the rerun below is green." \
    "Dev sign-in goes down when the $OLD_DOMAIN domain is deleted and only comes back when the Hikers pools PR is deployed (phase 4). The domain is deleted as late as possible, right before the rerun." \
    "Shrink $OLD_ROLES_STACK by: ${REUSED_ROLES[*]}." \
    "Deploy $CD_STACK with the admin app (a placeholder is planted at $CD_POOL_PARAM for the deploy and cleared right after: the real pool does not exist yet)." \
    "Merge $OWNER/rpsi-common#$COMMON_PR and check its CD run." \
    "Delete the $OLD_DOMAIN domain from the legacy pool (the new auth pool reuses it)." \
    "Rerun the latest failed CD run on main of $platform and wait for it (approve '$ENV_NAME' by hand); it deploys the three auth pools."
  phase3_shrink
  phase3_cd_stack
  phase3_clear_placeholder
  merge_pr "$OWNER/rpsi-common" "$COMMON_PR"
  phase3_domain
  rerun_cd_on_main "$platform"
}

# --- Cognito and GitHub helpers (phase 4) ---------------------------------------

POOLS=(auth sandbox-auth preview-auth)
# Pool -> Hikers GitHub Environment holding its e2e credentials; the sandbox pool uses e2e/.env.local.
declare -A E2E_TARGET=([auth]=dev [sandbox-auth]=file [preview-auth]=preview)
declare -A E2E_SUFFIX=([auth]=e2e-dev [sandbox-auth]=e2e-sandbox [preview-auth]=e2e-preview)
ENV_FILE_REL="e2e/.env.local"

# Prints the user pool id published by a new pool, or nothing.
pool_id() {
  local out
  if out="$(aws ssm get-parameter --name "/${ENV_NAME}/platform-infra/$1/user-pool-id" \
    --query Parameter.Value --output text 2>&1)"; then
    printf '%s\n' "$out"
  elif [[ "$out" == *ParameterNotFound* ]]; then
    return 0
  else
    die "cannot read the pool id of $1: $out"
  fi
}

# Prints the id of the legacy pool (found by name), or nothing.
old_pool_id() {
  aws cognito-idp list-user-pools --max-results 60 \
    --query "UserPools[?Name=='${OLD_AUTH_STACK}'].Id | [0]" --output text | sed 's/^None$//'
}

# Returns 0 when the user exists in the pool.
user_exists() {
  local out
  if out="$(aws cognito-idp admin-get-user --user-pool-id "$1" --username "$2" 2>&1)"; then
    return 0
  elif [[ "$out" == *UserNotFoundException* ]]; then
    return 1
  fi
  die "cannot read user $2 in $1: $out"
}

# Sets a permanent password. aws v2 cannot read cli-input-json from a pipe or
# /dev/fd, so the JSON goes through a private temp file removed on return. The
# value reaches jq through its environment only, never an argument list.
cognito_set_password() {
  local pool="$1" user="$2" password="$3" tmp rc=0
  tmp="$(umask 077 && mktemp)"
  # shellcheck disable=SC2064  # expand the path now: tmp is local and gone at RETURN
  trap "rm -f '$tmp'; trap - RETURN" RETURN
  PW="$password" jq -n --arg p "$pool" --arg u "$user" \
    '{UserPoolId: $p, Username: $u, Password: env.PW, Permanent: true}' >"$tmp"
  aws cognito-idp admin-set-user-password --cli-input-json "file://$tmp" >/dev/null || rc=$?
  rm -f "$tmp"
  return "$rc"
}

# 24 random characters plus one of each class the pool policy asks for.
generate_password() {
  local raw
  raw="$(openssl rand -base64 64 | tr -dc 'A-Za-z0-9' | cut -c1-24)"
  [[ ${#raw} -eq 24 ]] || die "could not generate a password"
  printf '%sAa1!\n' "$raw"
}

gh_env_exists() {
  local out
  if out="$(gh api "repos/$1/environments/$2" --silent 2>&1)"; then
    return 0
  elif [[ "$out" == *"Not Found"* || "$out" == *404* ]]; then
    return 1
  fi
  die "cannot read environment $2 of $1: $out"
}

# Returns 0 when both e2e secrets exist in the environment.
gh_has_e2e_secrets() {
  local names
  names="$(gh secret list --repo "$1" --env "$2" --json name --jq '.[].name')"
  grep -qx E2E_USER_EMAIL <<<"$names" && grep -qx E2E_USER_PASSWORD <<<"$names"
}

env_file() { printf '%s/%s\n' "$HIKERS_DIR" "$ENV_FILE_REL"; }

env_file_has_e2e() {
  local f
  f="$(env_file)"
  [[ -f "$f" ]] && grep -q '^E2E_USER_EMAIL=' "$f" && grep -q '^E2E_USER_PASSWORD=' "$f"
}

require_hikers_dir() {
  [[ -d "$HIKERS_DIR/.git" || -f "$HIKERS_DIR/.git" ]] ||
    die "Hikers clone not found at $HIKERS_DIR (set CUTOVER_HIKERS_DIR)"
}

# The sandbox credentials file must be git-ignored before a password goes in it.
require_env_file_ignored() {
  git -C "$HIKERS_DIR" check-ignore -q "$ENV_FILE_REL" ||
    die "$ENV_FILE_REL is not git-ignored in $HIKERS_DIR; refusing to write a password there"
}

write_env_file() {
  local email="$1" password="$2" f tmp
  f="$(env_file)"
  tmp="$(umask 077 && mktemp "$f.XXXXXX")"
  { [[ -f "$f" ]] && grep -v -e '^E2E_USER_EMAIL=' -e '^E2E_USER_PASSWORD=' "$f" || true; } >"$tmp"
  printf 'E2E_USER_EMAIL=%s\nE2E_USER_PASSWORD=%s\n' "$email" "$password" >>"$tmp"
  chmod 600 "$tmp"
  mv "$tmp" "$f"
}

# --- Phase 4: pools and Hikers -----------------------------------------------------------

owner_email() {
  if [[ -z "${OWNER_EMAIL:-}" ]]; then
    OWNER_EMAIL="${CUTOVER_OWNER_EMAIL:-}"
  fi
  if [[ -z "$OWNER_EMAIL" ]]; then
    [[ -t 0 ]] || die "set CUTOVER_OWNER_EMAIL (the owner's address)"
    read -r -p "Owner e-mail address (the Cognito user to recreate): " OWNER_EMAIL
  fi
  [[ "$OWNER_EMAIL" =~ ^[^@+[:space:]]+@[^@[:space:]]+$ ]] || die "invalid owner address (plus addresses are not accepted): $OWNER_EMAIL"
}

# Groups the owner has in the legacy pool (space separated), or the override.
owner_groups() {
  local old groups=""
  old="$(old_pool_id)"
  if [[ -n "$old" ]] && user_exists "$old" "$OWNER_EMAIL"; then
    groups="$(aws cognito-idp admin-list-groups-for-user --user-pool-id "$old" \
      --username "$OWNER_EMAIL" --query 'Groups[].GroupName' --output text)"
  fi
  printf '%s\n' "${groups:-${CUTOVER_OWNER_GROUPS:-}}"
}

phase4_owner() {
  local pool id groups group
  groups="$(owner_groups)"
  [[ -n "$groups" ]] || say "warning: no groups found for the owner; none will be assigned."
  for pool in "${POOLS[@]}"; do
    id="$(pool_id "$pool")"
    if [[ -z "$id" ]]; then
      ((DRY_RUN)) && { say "[dry-run] pool $pool is not deployed yet; owner user skipped."; continue; }
      die "pool $pool has no published id; did the platform CD run of phase 3 deploy the pools?"
    fi
    if user_exists "$id" "$OWNER_EMAIL"; then
      say "Owner already exists in $pool. Skipping creation."
    else
      # No password argument: Cognito generates a temporary one and e-mails it.
      run aws cognito-idp admin-create-user --user-pool-id "$id" --username "$OWNER_EMAIL" \
        --user-attributes "Name=email,Value=$OWNER_EMAIL" Name=email_verified,Value=true \
        --desired-delivery-mediums EMAIL >/dev/null
    fi
    for group in $groups; do
      run aws cognito-idp admin-add-user-to-group --user-pool-id "$id" \
        --username "$OWNER_EMAIL" --group-name "$group"
    done
  done
}

# Adds the e2e user to the Hikers groups (names read from the pool, so a renamed or
# missing group is noticed). admin-add-user-to-group is idempotent: runs on every rerun.
E2E_GROUPS=(hikers-editor hikers-viewer)
e2e_ensure_groups() {
  local id="$1" email="$2" pool_groups group
  pool_groups="$(aws cognito-idp list-groups --user-pool-id "$id" --query 'Groups[].GroupName' --output text)"
  for group in "${E2E_GROUPS[@]}"; do
    if grep -qw -e "$group" <<<"$pool_groups"; then
      run aws cognito-idp admin-add-user-to-group --user-pool-id "$id" \
        --username "$email" --group-name "$group"
    else
      say "warning: pool $id has no group $group; $email not added to it."
    fi
  done
}

# Creates (or resets) the e2e user of a pool and stores its credentials.
phase4_e2e_user() {
  local pool="$1" id target email password hikers_repo="$OWNER/hikers"
  id="$(pool_id "$pool")"
  target="${E2E_TARGET[$pool]}"
  email="${OWNER_EMAIL%@*}+${E2E_SUFFIX[$pool]}@${OWNER_EMAIL#*@}"
  if [[ -z "$id" ]]; then
    ((DRY_RUN)) && { say "[dry-run] pool $pool is not deployed yet; e2e user $email skipped."; return 0; }
    die "pool $pool has no published id"
  fi

  local stored=0 exists=0
  user_exists "$id" "$email" && exists=1
  if [[ "$target" == file ]]; then
    env_file_has_e2e && stored=1
  else
    gh_env_exists "$hikers_repo" "$target" && gh_has_e2e_secrets "$hikers_repo" "$target" && stored=1
  fi
  if ((exists && stored && !RESET_E2E)); then
    say "e2e user $email exists and its credentials are stored ($target). Keeping them; they are not verified, so pass --reset-e2e if they are stale."
    e2e_ensure_groups "$id" "$email"
    return 0
  fi

  if ((DRY_RUN)); then
    say "[dry-run] would create or reset e2e user $email in $pool and store its credentials in $target"
    e2e_ensure_groups "$id" "$email"
    return 0
  fi
  password="$(generate_password)"
  if ((!exists)); then
    run aws cognito-idp admin-create-user --user-pool-id "$id" --username "$email" \
      --user-attributes "Name=email,Value=$email" Name=email_verified,Value=true \
      --message-action SUPPRESS >/dev/null
  fi
  cognito_set_password "$id" "$email" "$password"
  if [[ "$target" == file ]]; then
    write_env_file "$email" "$password"
  else
    gh_env_exists "$hikers_repo" "$target" || run gh api -X PUT "repos/$hikers_repo/environments/$target" --silent
    printf '%s' "$email" | run gh secret set E2E_USER_EMAIL --repo "$hikers_repo" --env "$target"
    printf '%s' "$password" | run gh secret set E2E_USER_PASSWORD --repo "$hikers_repo" --env "$target"
  fi
  e2e_ensure_groups "$id" "$email"
  say "e2e user $email ($pool) password, shown once: $password"
}

phase4() {
  require_pr_inputs HIKERS_PR HIKERS_POOLS_PR
  require_hikers_dir
  require_env_file_ignored
  owner_email
  plan "Phase 4: pools and Hikers" \
    "Create $OWNER_EMAIL in the pools ${POOLS[*]} with a Cognito-emailed temporary password, in its legacy groups." \
    "Create one e2e user per pool (plus addresses on the owner's address), put it in hikers-editor and hikers-viewer (also on reruns); the password is printed once." \
    "Existing e2e users with stored credentials are kept as is and not verified; add --reset-e2e to reset their passwords and store them again (stale credentials)." \
    "Store them in the $OWNER/hikers Environments dev and preview (created if missing) and in $ENV_FILE_REL." \
    "Redeploy $CD_STACK (it now resolves the real pool id) and deploy $SANDBOX_STACK with the admin app." \
    "Merge $OWNER/hikers#$HIKERS_PR (phase 3 tier deploy, still reads the legacy pool) and $OWNER/hikers#$HIKERS_POOLS_PR (new pool params) back to back: retarget the second to main if needed (it stops with rebase instructions if GitHub reports it as conflicting). Only the CD run of the last merge commit (#$HIKERS_POOLS_PR) is checked: the CD of #$HIKERS_PR cannot go green because the -cd role already reads the new pool. Dev sign-in is back once that run is green."
  phase4_owner
  local pool
  for pool in "${POOLS[@]}"; do phase4_e2e_user "$pool"; done
  run cdk_admin deploy "$CD_STACK"
  if stack_is_healthy "$(stack_status "$SANDBOX_STACK")"; then
    say "$SANDBOX_STACK is already deployed. Skipping."
  else
    run cdk_admin deploy "$SANDBOX_STACK"
  fi
  merge_stacked_prs "$OWNER/hikers" "$HIKERS_PR" "$HIKERS_POOLS_PR"
}

# --- Phase 5: sandbox ---------------------------------------------------------

# The Hikers clone must be on a clean, current main: deploy and seed run its code.
hikers_ready() {
  local branch
  require_hikers_dir
  branch="$(git -C "$HIKERS_DIR" rev-parse --abbrev-ref HEAD)"
  [[ "$branch" == main ]] || die "$HIKERS_DIR is on $branch, expected main"
  [[ -z "$(git -C "$HIKERS_DIR" status --porcelain --untracked-files=no)" ]] || die "$HIKERS_DIR has local changes"
  git -C "$HIKERS_DIR" pull --ff-only
}

# Prints the table of a stack.
stack_table() {
  aws cloudformation list-stack-resources --stack-name "$1" \
    --query "StackResourceSummaries[?ResourceType=='AWS::DynamoDB::Table'].PhysicalResourceId | [0]" \
    --output text | sed 's/^None$//'
}

seed_table() {
  local table="$1"
  [[ -n "$table" ]] || die "no table to seed"
  # shellcheck disable=SC2086  # SEED_CMD is a command line to split on purpose
  ((DRY_RUN)) && { say "[dry-run] (cd $HIKERS_DIR && $SEED_CMD $table)"; return 0; }
  # shellcheck disable=SC2086
  (cd "$HIKERS_DIR" && $SEED_CMD "$table")
}

phase5() {
  local status table new_stack="${NEW_SANDBOX_ENV}-hikers"
  require_pr_inputs SEED_PR
  plan "Phase 5: sandbox" \
    "Merge $OWNER/hikers#$SEED_PR (the seed command) if it is still open." \
    "Update the Hikers clone ($HIKERS_DIR) to main." \
    "Destroy $OLD_SANDBOX_STACK (retained log groups go in phase 6)." \
    "Deploy $new_stack through the tier 1b chain with the admin session." \
    "Seed its table and ${ENV_NAME}-hikers-data with: $SEED_CMD <table> (upsert by key)."
  merge_pr "$OWNER/hikers" "$SEED_PR"
  hikers_ready
  status="$(stack_status "$OLD_SANDBOX_STACK")"
  if [[ "$status" == ABSENT ]]; then
    say "$OLD_SANDBOX_STACK is already gone. Skipping."
  else
    run aws cloudformation delete-stack --stack-name "$OLD_SANDBOX_STACK"
    run aws cloudformation wait stack-delete-complete --stack-name "$OLD_SANDBOX_STACK"
  fi
  status="$(stack_status "$new_stack")"
  if stack_is_healthy "$status"; then
    say "$new_stack is already deployed ($status). Skipping."
  else
    [[ "$status" == ABSENT ]] || die "$new_stack is in status $status; fix it first"
    run bash -c 'cd "$1/infra" && pnpm exec cdk deploy "$2" -c "env=$3" --require-approval never' _ \
      "$HIKERS_DIR" "$new_stack" "$NEW_SANDBOX_ENV"
  fi
  if ((DRY_RUN)); then table="<$new_stack table>"; else table="$(stack_table "$new_stack")"; fi
  seed_table "$table"
  seed_table "${ENV_NAME}-hikers-data"
}

# --- Phase 6: cleanup ---------------------------------------------------------

delete_stack_if_present() {
  local status
  status="$(stack_status "$1")"
  if [[ "$status" == ABSENT ]]; then
    say "$1 is already gone. Skipping."
    return 0
  fi
  run aws cloudformation delete-stack --stack-name "$1"
  run aws cloudformation wait stack-delete-complete --stack-name "$1"
}

legacy_log_groups() {
  aws logs describe-log-groups --log-group-name-pattern rpesandbox \
    --query 'logGroups[].logGroupName' --output json | jq -r '.[] | select(contains("rpesandbox"))'
}

phase6() {
  local pool groups group count
  plan "Phase 6: cleanup" \
    "Delete ${OLD_ROLES_STACK}." \
    "Delete ${OLD_AUTH_STACK} and its retained user pool." \
    "Delete the retained rpesandbox log groups (18 expected)."
  if ! ((DRY_RUN)); then
    stack_is_healthy "$(stack_status "$CD_STACK")" || die "$CD_STACK is not deployed; run the earlier phases first"
    stack_is_healthy "$(stack_status "${ENV_NAME}-platform-infra-auth")" || die "the new auth pool stack is not deployed; run phase 4 first"
  fi
  delete_stack_if_present "$OLD_ROLES_STACK"
  # Find the pool before its stack goes: the stack only retains it.
  pool="$(old_pool_id)"
  delete_stack_if_present "$OLD_AUTH_STACK"
  if [[ -z "$pool" ]]; then
    say "Legacy pool is already gone. Skipping."
  else
    run aws cognito-idp delete-user-pool --user-pool-id "$pool"
  fi
  groups="$(legacy_log_groups)"
  count="$(grep -c . <<<"$groups" || true)"
  if ((count == 0)); then
    say "No rpesandbox log groups left. Skipping."
    return 0
  fi
  say "Log groups to delete ($count, expected 18):"
  printf '  %s\n' "${groups//$'\n'/$'\n  '}"
  confirm "Delete these $count log groups?" || die "stopped by the admin"
  for group in $groups; do
    run aws logs delete-log-group --log-group-name "$group"
  done
}

# --- Phase 7: close hnb659fds -------------------------------------------------

# Names of the roles with a policy that mentions a CDK bootstrap role.
roles_naming_bootstrap() {
  aws iam get-account-authorization-details --filter Role LocalManagedPolicy --output json |
    jq -r '
      (.Policies | map({key: .Arn, value: ([.PolicyVersionList[] | select(.IsDefaultVersion) | .Document | tojson] | first)}) | from_entries) as $managed
      | .RoleDetailList[]
      | select(([.RolePolicyList[]?.PolicyDocument | tojson]
                + [.AttachedManagedPolicies[]?.PolicyArn | $managed[.] // ""]
                | map(contains("cdk-hnb659fds")) | any))
      | .RoleName'
}

phase7() {
  local role roles
  say
  say "=== Phase 7: close hnb659fds (manual audit) ==="
  say "The trust policies of the cdk-hnb659fds-* roles accept the account, so any principal"
  say "whose identity policy allows sts:AssumeRole on them can use them. Judge each by hand."
  say
  say "Bootstrap roles:"
  aws iam list-roles --query "Roles[?starts_with(RoleName, 'cdk-hnb659fds-')].RoleName" --output text | tr '\t' '\n' | sed 's/^/  /'
  say
  say "Roles with a policy that names a bootstrap role:"
  # Read the list first: a loop fed by process substitution would make confirm read the list.
  mapfile -t roles < <(roles_naming_bootstrap)
  for role in "${roles[@]}"; do
    [[ -n "$role" ]] || continue
    say "  - $role"
    confirm "Audited $role (access removed, or accepted and noted)?" || die "audit not finished; rerun --phase 7"
  done
  say
  say "Also check by hand, the list above cannot see them:"
  say "  - AdministratorAccess / PowerUser holders (SSO permission sets, users, groups): wildcard sts:AssumeRole."
  say "  - Permission boundaries and SCPs that would cap them."
  confirm "Audit complete: no role other than the admin SSO session can assume a cdk-hnb659fds role?" ||
    die "audit not finished; rerun --phase 7"
  say "Phase 7 done."
}

main() {
  parse_args "$@"
  require_tools
  require_admin_sso
  # Fail before phase 1 changes anything if phase 3 would lack its inputs.
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 3 ]]; then require_pr_inputs COMMON_PR; fi
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 4 ]]; then require_pr_inputs HIKERS_PR HIKERS_POOLS_PR; fi
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 5 ]]; then require_pr_inputs SEED_PR; fi
  if ((DRY_RUN)); then say "Dry run: mutating commands are printed, not run."; fi
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 1 ]]; then phase1; fi
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 2 ]]; then phase2; fi
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 3 ]]; then phase3; fi
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 4 ]]; then phase4; fi
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 5 ]]; then phase5; fi
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 6 ]]; then phase6; fi
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 7 ]]; then phase7; fi
  say
  say "Phases done."
}

# Do not run main when sourced (tests).
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
