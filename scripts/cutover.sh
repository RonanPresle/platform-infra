#!/usr/bin/env bash
# Privilege tiers cutover (spec #118), phases 1 to 3. Run under the admin SSO session.
#
# Every phase prints its plan, waits for confirmation and is idempotent: it
# detects its own result in the live account and skips itself when done, so the
# script can stop and resume. See README.md, "Cutover script".
#
#   scripts/cutover.sh [--dry-run] [--phase 1|2|3] \
#     --common-pr <n> --platform-pr <n> --hikers-pr <n>
#
# Environment overrides: CUTOVER_ENV (dev), CUTOVER_ACCOUNT (288497659558),
# CUTOVER_REGION (ca-central-1), CUTOVER_OWNER (RonanPresle), CUTOVER_YES=1
# (skip confirmations, for tests only), CUTOVER_POLL_SECONDS (15).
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
PLATFORM_PR=""
HIKERS_PR=""

die() { printf 'error: %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }

usage() {
  sed -n '2,13p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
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
  read -r -p "$prompt [y/N] " answer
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
      --phase) ONLY_PHASE="${2:?--phase needs a value}"; shift ;;
      --common-pr) COMMON_PR="${2:?--common-pr needs a value}"; shift ;;
      --platform-pr) PLATFORM_PR="${2:?--platform-pr needs a value}"; shift ;;
      --hikers-pr) HIKERS_PR="${2:?--hikers-pr needs a value}"; shift ;;
      -h | --help) usage; exit 0 ;;
      *) usage >&2; die "unknown argument: $1" ;;
    esac
    shift
  done
  case "$ONLY_PHASE" in "" | 1 | 2 | 3) ;; *) die "--phase must be 1, 2 or 3" ;; esac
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

require_pr_inputs() {
  local name value
  for name in COMMON_PR PLATFORM_PR HIKERS_PR; do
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
    say "$CD_STACK is already deployed ($status). Skipping."
    return 0
  fi
  [[ "$status" == ABSENT ]] || die "$CD_STACK is in status $status; fix it first"
  run cdk_admin deploy "$CD_STACK"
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

merge_pr() {
  local repo="$1" pr="$2" info state sha
  info="$(gh pr view "$pr" --repo "$repo" --json state,mergeCommit)"
  state="$(jq -r '.state' <<<"$info")"
  case "$state" in
    MERGED) say "$repo#$pr is already merged." ;;
    OPEN)
      confirm "Merge $repo#$pr now?" || die "stopped by the admin"
      run gh pr merge "$pr" --repo "$repo" --squash
      ((DRY_RUN)) && return 0
      info="$(gh pr view "$pr" --repo "$repo" --json state,mergeCommit)"
      ;;
    *) die "$repo#$pr is $state, expected OPEN or MERGED" ;;
  esac
  sha="$(jq -r '.mergeCommit.oid // empty' <<<"$info")"
  [[ -n "$sha" ]] || die "$repo#$pr has no merge commit yet"
  wait_for_cd_run "$repo" "$sha" || die "CD of $repo#$pr failed; fix it, then rerun the script"
  say "$repo#$pr merged and CD green."
}

phase3() {
  require_pr_inputs
  plan "Phase 3: quiet window (CD and diff are down for minutes)" \
    "Shrink $OLD_ROLES_STACK by: ${REUSED_ROLES[*]}." \
    "Deploy $CD_STACK with the admin app." \
    "Merge $OWNER/rpsi-common#$COMMON_PR, then $OWNER/platform-infra#$PLATFORM_PR, then $OWNER/hikers#$HIKERS_PR, checking each CD run before the next merge (approve '$ENV_NAME' by hand)."
  phase3_shrink
  phase3_cd_stack
  merge_pr "$OWNER/rpsi-common" "$COMMON_PR"
  merge_pr "$OWNER/platform-infra" "$PLATFORM_PR"
  merge_pr "$OWNER/hikers" "$HIKERS_PR"
}

main() {
  parse_args "$@"
  require_tools
  require_admin_sso
  # Fail before phase 1 changes anything if phase 3 would lack its inputs.
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 3 ]]; then require_pr_inputs; fi
  if ((DRY_RUN)); then say "Dry run: mutating commands are printed, not run."; fi
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 1 ]]; then phase1; fi
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 2 ]]; then phase2; fi
  if [[ -z "$ONLY_PHASE" || "$ONLY_PHASE" == 3 ]]; then phase3; fi
  say
  say "Phases done. Phases 4 to 7 are not in this script yet."
}

# Do not run main when sourced (tests).
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then
  main "$@"
fi
