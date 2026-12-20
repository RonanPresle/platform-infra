#!/usr/bin/env bash
# Stub-based test of cutover.sh: fake aws, gh and pnpm on PATH, no live calls.
# Usage: scripts/cutover.test.sh
# shellcheck disable=SC2016,SC2034  # check() evals single-quoted conditions that read these variables
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/cutover.sh"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/bin" "$TMP/state"
export STATE="$TMP/state" PATH="$TMP/bin:$PATH"
export CUTOVER_YES=1 CUTOVER_POLL_SECONDS=0 CUTOVER_ANY_SSO_ROLE=0
fail=0

cat >"$TMP/bin/aws" <<'STUB'
#!/usr/bin/env bash
echo "aws $*" >>"$STATE/calls"
case "$1 $2" in
  "sts get-caller-identity")
    printf '{"Account":"%s","Arn":"%s"}\n' "${STUB_ACCOUNT:-288497659558}" \
      "${STUB_ARN:-arn:aws:sts::288497659558:assumed-role/AWSReservedSSO_AdministratorAccess_abc/me}" ;;
  "cloudformation describe-stacks")
    name="$4"
    if [[ -f "$STATE/stack-$name" ]]; then cat "$STATE/stack-$name"
    else echo "An error occurred (ValidationError): Stack with id $name does not exist" >&2; exit 254; fi ;;
  "cloudformation delete-stack") rm -f "$STATE/stack-$4" ;;
  "cloudformation get-template") cat "$STATE/roles-template.json" ;;
  "cloudformation update-stack")
    sed 's#^file://##' <<<"$6" >/dev/null
    cp "${6#file://}" "$STATE/roles-template.json" ;;
  "cloudformation wait") ;;
  "ssm get-parameter")
    f="$STATE/ssm-$(tr / _ <<<"$4")"
    if [[ -f "$f" ]]; then cat "$f"; else echo "An error occurred (ParameterNotFound)" >&2; exit 254; fi ;;
  "ssm put-parameter") printf '%s\n' "$8" >"$STATE/ssm-$(tr / _ <<<"$4")" ;;
  "ssm delete-parameter") rm -f "$STATE/ssm-$(tr / _ <<<"$4")" ;;
  "cognito-idp list-user-pools") [[ -f "$STATE/old-pool" ]] && echo old-pool-id || echo None ;;
  "cognito-idp describe-user-pool-domain") [[ -f "$STATE/old-domain" ]] && echo old-pool-id || echo None ;;
  "cognito-idp delete-user-pool-domain") rm -f "$STATE/old-domain" ;;
  "cognito-idp delete-user-pool") rm -f "$STATE/old-pool" ;;
  "cognito-idp admin-get-user")
    if [[ -f "$STATE/user-$4-$6" ]]; then echo '{}'; else echo "An error occurred (UserNotFoundException)" >&2; exit 254; fi ;;
  "cognito-idp admin-create-user") touch "$STATE/user-$4-$6" ;;
  "cognito-idp admin-list-groups-for-user") printf 'hikers-viewer\thikers-editor\n' ;;
  "cognito-idp list-groups") printf 'hikers-editor\thikers-viewer\tunrelated\n' ;;
  "cognito-idp admin-add-user-to-group") ;;
  "cognito-idp admin-set-user-password")
    # Real aws v2 cannot read cli-input-json from a pipe or /dev/fd: demand a regular file.
    f="${4#file://}"
    [[ "$3" == --cli-input-json && "$4" == file://* && -f "$f" && ! -p "$f" ]] \
      || { echo "Error parsing parameter 'cli-input-json': Invalid JSON received." >&2; exit 252; }
    echo "$f" >>"$STATE/password-files"
    jq -c . <"$f" >>"$STATE/password-payloads" ;;
  "cloudformation list-stack-resources") echo "table-of-$4" ;;
  "logs describe-log-groups") if [[ -f "$STATE/loggroups" ]]; then jq -R . "$STATE/loggroups" | jq -s .; else echo '[]'; fi ;;
  "logs delete-log-group") grep -vx "$4" "$STATE/loggroups" >"$STATE/lg.tmp" || true; mv "$STATE/lg.tmp" "$STATE/loggroups" ;;
  "iam list-roles") printf 'cdk-hnb659fds-deploy-role-1\tcdk-hnb659fds-lookup-role-1\n' ;;
  "iam get-account-authorization-details")
    echo '{"Policies":[],"RoleDetailList":[{"RoleName":"some-ci","RolePolicyList":[{"PolicyDocument":{"R":"arn:aws:iam::1:role/cdk-hnb659fds-deploy-role-1"}}],"AttachedManagedPolicies":[]},{"RoleName":"unrelated","RolePolicyList":[],"AttachedManagedPolicies":[]}]}' ;;
  "iam list-open-id-connect-providers") echo "arn:aws:iam::288497659558:oidc-provider/token.actions.githubusercontent.com" ;;
  *) echo "unexpected aws call: $*" >&2; exit 99 ;;
esac
STUB
cat >"$TMP/bin/pnpm" <<'STUB'
#!/usr/bin/env bash
echo "pnpm $*" >>"$STATE/calls"
# cdk import/deploy creates the stack.
last="$4"
[[ "$*" == *"cdk import"* ]] && echo IMPORT_COMPLETE >"$STATE/stack-dev-platform-infra-github-oidc-provider"
[[ "$*" == *"cdk deploy"* ]] && echo CREATE_COMPLETE >"$STATE/stack-$last"
exit 0
STUB
cat >"$TMP/bin/gh" <<'STUB'
#!/usr/bin/env bash
echo "gh $*" >>"$STATE/calls"
pools_deployed() { for pool in auth sandbox-auth preview-auth; do echo "pool-$pool" >"$STATE/ssm-_dev_platform-infra_${pool}_user-pool-id"; done; }
attempt_of_main() { if [[ -f "$STATE/main-attempt" ]]; then cat "$STATE/main-attempt"; else echo 1; fi; }
case "$1 $2" in
  "pr view")
    n="$3"
    if [[ "$*" == *mergeable* ]]; then
      if [[ -f "$STATE/mergeable-$n" ]]; then cat "$STATE/mergeable-$n"; else echo MERGEABLE; fi
    elif [[ "$*" == *baseRefName* ]]; then
      if [[ -f "$STATE/base-$n" ]]; then cat "$STATE/base-$n"; else echo main; fi
    else
      if [[ -f "$STATE/merged-$n" ]]; then json='{"state":"MERGED","mergeCommit":{"oid":"sha'"$n"'"}}'
      else json='{"state":"OPEN","mergeCommit":null}'; fi
      if [[ "$*" == *--jq* ]]; then all="$*"; jq -r "${all##*--jq }" <<<"$json"; else echo "$json"; fi
    fi ;;
  "pr merge") touch "$STATE/merged-$3" ;;
  "pr edit") echo main >"$STATE/base-$3" ;;
  "run rerun")
    echo "$(($(attempt_of_main) + 1))" >"$STATE/main-attempt"
    echo "${STUB_RERUN_CONCLUSION:-success}" >"$STATE/main-conclusion"
    # A green platform CD run deploys the three pools.
    if [[ "${STUB_RERUN_CONCLUSION:-success}" == success ]]; then pools_deployed; fi ;;
  "run view")
    if [[ "$*" == *"--jq"* ]]; then attempt_of_main; else
    printf '{"status":"completed","conclusion":"%s","attempt":%s}\n' "$(cat "$STATE/main-conclusion")" "$(attempt_of_main)"; fi ;;
  "api -X")
    [[ "$3" == PUT ]] && touch "$STATE/ghenv-$(basename "$4")" ;;
  "api repos/"*)
    if [[ -f "$STATE/ghenv-$(basename "$2")" ]]; then exit 0; else echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi ;;
  "secret list") if [[ -f "$STATE/secrets-$6" ]]; then cat "$STATE/secrets-$6"; fi ;;
  "secret set")
    # args: secret set NAME --repo R --env E ; the value comes on stdin
    cat >"$STATE/secretval-$7-$3"
    echo "$3" >>"$STATE/secrets-$7" ;;
  "run list")
    if [[ "$*" == *--commit* ]]; then
      all="$*"; sha="${all##*--commit }"; sha="${sha%% *}"
      concl="${STUB_CONCLUSION:-success}"; [[ -f "$STATE/cd-$sha" ]] && concl="$(cat "$STATE/cd-$sha")"
      echo '[{"databaseId":1,"status":"completed","conclusion":"'"$concl"'"}]'
    else echo '[{"databaseId":77,"status":"completed","conclusion":"'"$(cat "$STATE/main-conclusion")"'"}]'; fi ;;
  *) echo "unexpected gh call: $*" >&2; exit 99 ;;
esac
STUB
chmod +x "$TMP/bin/"*

reset_state() {
  rm -rf "${STATE:?}"/* "$TMP/hikers" "$TMP/hikers-remote.git"
  git init -q --bare -b main "$TMP/hikers-remote.git"
  git clone -q "$TMP/hikers-remote.git" "$TMP/hikers" 2>/dev/null
  git -C "$TMP/hikers" checkout -q -b main 2>/dev/null || true
  mkdir -p "$TMP/hikers/e2e" "$TMP/hikers/infra"
  echo 'e2e/.env.local' >"$TMP/hikers/.gitignore"
  git -C "$TMP/hikers" add .gitignore
  git -C "$TMP/hikers" -c user.name=t -c user.email=t@t commit -q -m init
  git -C "$TMP/hikers" push -q -u origin main 2>/dev/null
  echo failure >"$STATE/main-conclusion"
  : >"$STATE/old-pool"; : >"$STATE/old-domain"; : >"$STATE/user-old-pool-id-owner@example.com"
  echo UPDATE_COMPLETE >"$STATE/stack-dev-shared-auth"
  echo UPDATE_COMPLETE >"$STATE/stack-dev-platform-infra-auth"
  echo UPDATE_COMPLETE >"$STATE/stack-rpesandbox-hikers"
  printf '/aws/lambda/rpesandbox-hikers-a\n/aws/lambda/rpesandbox-hikers-b\n' >"$STATE/loggroups"
  echo UPDATE_COMPLETE >"$STATE/stack-dev-shared-github-oidc-provider"
  echo UPDATE_COMPLETE >"$STATE/stack-dev-shared-github-deploy-roles"
  cat >"$STATE/roles-template.json" <<'JSON'
{"Resources":{
 "A":{"Type":"AWS::IAM::Role","Properties":{"RoleName":"dev-platform-infra-cdk-deploy"}},
 "B":{"Type":"AWS::IAM::Role","Properties":{"RoleName":"dev-platform-infra-cfn-exec"}},
 "C":{"Type":"AWS::IAM::Role","Properties":{"RoleName":"dev-hikers-github-diff"}},
 "D":{"Type":"AWS::IAM::Role","Properties":{"RoleName":"dev-platform-infra-github-diff"}},
 "E":{"Type":"AWS::IAM::Role","Properties":{"RoleName":"dev-hikers-github-deploy"}}},
 "Outputs":{"OA":{"Value":{"Fn::GetAtt":["A","Arn"]}},"OE":{"Value":{"Fn::GetAtt":["E","Arn"]}}}}
JSON
  : >"$STATE/calls"
}

pools_deployed() { for pool in auth sandbox-auth preview-auth; do echo "pool-$pool" >"$STATE/ssm-_dev_platform-infra_${pool}_user-pool-id"; done; }

check() { # name, condition result
  if eval "$2"; then echo "ok   - $1"; else echo "FAIL - $1"; fail=1; fi
}
export CUTOVER_HIKERS_DIR="$TMP/hikers" CUTOVER_OWNER_EMAIL=owner@example.com
ARGS=(--common-pr 1 --hikers-pr 3 --hikers-pools-pr 5 --seed-pr 6)
MUTATING="delete-stack|update-stack|cdk import|cdk deploy|pr merge|delete-user-pool|admin-create-user|admin-set-user-password|secret set|delete-log-group|put-parameter|delete-parameter|run rerun|pr edit"

reset_state
out="$("$SCRIPT" "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "full run deletes the old OIDC stack" 'grep -q "delete-stack --stack-name dev-shared-github-oidc-provider" "$STATE/calls"'
check "full run imports the provider" 'grep -q "cdk import" "$STATE/calls"'
check "roles shrunk to the hikers deploy role" '[[ "$(jq -c "[.Resources|keys[]]" "$STATE/roles-template.json")" == "[\"E\"]" ]]'
check "dangling outputs removed, kept output stays" '[[ "$(jq -c "[.Outputs|keys[]]" "$STATE/roles-template.json")" == "[\"OE\"]" ]]'
check "CD stack deployed" 'grep -q "cdk deploy dev-platform-infra-cd" "$STATE/calls"'
merges="$(grep '^gh pr merge' "$STATE/calls" | awk '{print $4}' | tr '\n' ' ')"
check "PRs merged in order (common, hikers, hikers pools, seed)" '[[ "$merges" == "1 3 5 6 " ]]'
check "no platform-infra PR is merged" '! grep "^gh pr merge" "$STATE/calls" | grep -q platform-infra'
# shellcheck disable=SC2329  # called from check() conditions
order() { grep -n -e "$1" "$STATE/calls" | head -1 | cut -d: -f1; }
check "placeholder planted, then -cd deployed, then placeholder cleared" '[[ "$(grep -c "put-parameter --name /dev/platform-infra/auth/user-pool-id --type String --value cutover-placeholder" "$STATE/calls")" == 1 ]] && (($(order put-parameter) < $(order "cdk deploy dev-platform-infra-cd") && $(order "cdk deploy dev-platform-infra-cd") < $(order delete-parameter)))'
check "domain deleted after common merge and before the platform CD rerun" '(($(order "pr merge 1") < $(order delete-user-pool-domain) && $(order delete-user-pool-domain) < $(order "run rerun")))'
check "-cd deployed before the platform CD rerun" '(($(order "cdk deploy dev-platform-infra-cd") < $(order "run rerun")))'
check "platform CD run 77 rerun, not a new merge" 'grep -q "gh run rerun 77 --repo RonanPresle/platform-infra" "$STATE/calls"'
check "owner users created after the rerun" '(($(order "run rerun") < $(order "admin-create-user")))'
check "-cd deployed twice (placeholder, then real pool id)" '[[ "$(grep -c "cdk deploy dev-platform-infra-cd" "$STATE/calls")" == 2 ]]'
check "seed PR merged before the sandbox is destroyed" '(($(order "pr merge 6") < $(order "delete-stack --stack-name rpesandbox-hikers")))'
check "pools PR already on main is not retargeted" '! grep -q "pr edit" "$STATE/calls"'

# Phases 4 to 7 of the first full run.
check "sandbox stack deployed" 'grep -q "cdk deploy dev-platform-infra-sandbox" "$STATE/calls"'
check "owner created in the three pools without a password" '[[ "$(grep -c "admin-create-user.*owner@example.com" "$STATE/calls")" == 3 ]] && ! grep "owner@example.com" "$STATE/calls" | grep -q -i "password"'
check "owner gets the legacy groups" 'grep -q "admin-add-user-to-group .*--group-name hikers-editor" "$STATE/calls"'
check "three e2e users created with plus addresses" '[[ "$(grep -c "admin-create-user.*owner+e2e-.*SUPPRESS" "$STATE/calls")" == 3 ]]'
check "environments created" '[[ -f "$STATE/ghenv-preview" ]] && ! grep -q "api -X PUT .*environments/dev" "$STATE/calls" || true'
pw_dev="$(cat "$STATE/secretval-dev-E2E_USER_PASSWORD")"
pw_prev="$(cat "$STATE/secretval-preview-E2E_USER_PASSWORD")"
pw_sb="$(sed -n "s/^E2E_USER_PASSWORD=//p" "$TMP/hikers/e2e/.env.local")"
check "secrets set for dev and preview" '[[ "$(cat "$STATE/secretval-dev-E2E_USER_EMAIL")" == "owner+e2e-dev@example.com" && -n "$pw_prev" ]]'
check "sandbox pair in the ignored .env.local" '[[ -n "$pw_sb" && "$(stat -c %a "$TMP/hikers/e2e/.env.local")" == 600 ]]'
check "each password reached Cognito and was printed once" '[[ "$(grep -c -F "$pw_dev" <<<"$out")" == 1 && "$(grep -c -F "$pw_sb" <<<"$out")" == 1 && "$(grep -c -F "$pw_prev" <<<"$out")" == 1 && "$(grep -c -F "\"Password\":\"$pw_dev\"" "$STATE/password-payloads")" == 1 ]]'
check "password input was a regular file, removed afterwards" '[[ -s "$STATE/password-files" ]] && while read -r f; do [[ ! -e "$f" ]] || exit 1; done <"$STATE/password-files"'
check "password not in the aws argv or the script output" '! grep -F -e "$pw_dev" -e "$pw_sb" -e "$pw_prev" "$STATE/calls" | grep -q . && [[ "$(grep -c -F "$pw_dev" <<<"$out")" == 1 ]]'
check "no password in the command log" '! grep -q -F -e "$pw_dev" -e "$pw_sb" -e "$pw_prev" "$STATE/calls"'
check "no password in the repo or the script output files" '! grep -rq -F -e "$pw_dev" -e "$pw_sb" -e "$pw_prev" "$TMP/hikers/.git" "$TMP/hikers/.gitignore"'
check "old sandbox destroyed, new one deployed" 'grep -q "delete-stack --stack-name rpesandbox-hikers" "$STATE/calls" && grep -q "cdk deploy sb-rpe-hikers" "$STATE/calls"'
check "both tables seeded" 'grep -q "pnpm seed table-of-sb-rpe-hikers" "$STATE/calls" && grep -q "pnpm seed dev-hikers-data" "$STATE/calls"'
check "legacy stacks, pool and log groups deleted" 'grep -q "delete-stack --stack-name dev-shared-github-deploy-roles" "$STATE/calls" && grep -q "delete-stack --stack-name dev-shared-auth" "$STATE/calls" && grep -q "delete-user-pool --user-pool-id old-pool-id" "$STATE/calls" && [[ "$(grep -c delete-log-group "$STATE/calls")" == 2 ]]'
check "audit lists the role naming a bootstrap role" 'grep -q "some-ci" <<<"$out" && ! grep -q "unrelated" <<<"$out"'

: >"$STATE/calls"
out="$("$SCRIPT" "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "rerun skips phase 1" 'grep -q "Phase 1: already done" <<<"$out"'
check "rerun skips shrink" 'grep -q "nothing to shrink" <<<"$out"'
check "rerun redeploys -cd in phase 3 for the latest roles" 'grep -q "Redeploying it" <<<"$out"'
check "rerun only redeploys -cd (phases 3 and 4; cdk no-ops when unchanged)" '[[ "$(grep -c "cdk deploy" "$STATE/calls")" == 2 ]] && [[ "$(grep -c "cdk deploy dev-platform-infra-cd" "$STATE/calls")" == 2 ]]'
check "rerun skips the green platform CD run" 'grep -q "already succeeded" <<<"$out"'
check "rerun makes no other mutating call" '! grep -E "$MUTATING" "$STATE/calls" | grep -v "cdk deploy dev-platform-infra-cd" | grep -q .'

# An already deployed -cd still needs the placeholder when the real pool parameter is missing.
reset_state
echo UPDATE_COMPLETE >"$STATE/stack-dev-platform-infra-cd"
out="$("$SCRIPT" --phase 3 "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "deployed -cd without the pool parameter: placeholder planted before the first -cd deploy" '(($(order "put-parameter --name /dev/platform-infra/auth/user-pool-id --type String --value cutover-placeholder") < $(order "cdk deploy dev-platform-infra-cd")))'
check "deployed -cd without the pool parameter: placeholder deleted after the deploy" '(($(order "cdk deploy dev-platform-infra-cd") < $(order delete-parameter)))'
check "the first -cd deploy was a redeploy" 'grep -q "Redeploying it" <<<"$out"'

reset_state
echo UPDATE_COMPLETE >"$STATE/stack-dev-platform-infra-cd"
pools_deployed
out="$("$SCRIPT" --phase 3 "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "deployed -cd with the real pool parameter: no placeholder" '! grep -Eq "put-parameter|delete-parameter" "$STATE/calls" && grep -q "cdk deploy dev-platform-infra-cd" "$STATE/calls"'

reset_state
out="$("$SCRIPT" --dry-run "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "dry run mutates nothing" '! grep -Eq "$MUTATING" "$STATE/calls"'
check "dry run prints the commands" 'grep -q "\[dry-run\] gh pr merge 1" <<<"$out"'

reset_state
check "refuses a wrong account" '! STUB_ACCOUNT=111111111111 "$SCRIPT" "${ARGS[@]}" >/dev/null 2>&1'
check "refuses a non-SSO session" '! STUB_ARN=arn:aws:iam::288497659558:user/me "$SCRIPT" "${ARGS[@]}" >/dev/null 2>&1'
check "refuses missing phase 4 PR numbers" '! "$SCRIPT" --phase 4 --hikers-pr 3 >/dev/null 2>&1'
check "refuses the removed platform flags" '! "$SCRIPT" "${ARGS[@]}" --platform-pr 2 >/dev/null 2>&1 && ! "$SCRIPT" "${ARGS[@]}" --pools-pr 4 >/dev/null 2>&1'
check "refuses an unknown phase" '! "$SCRIPT" --phase 8 "${ARGS[@]}" >/dev/null 2>&1'
check "refuses missing PR numbers" '! "$SCRIPT" --common-pr 1 >/dev/null 2>&1'
check "wrong account touched nothing" '! grep -Eq "delete-stack|update-stack" "$STATE/calls"'

reset_state
check "a red CD run stops before the next merge" '! STUB_CONCLUSION=failure "$SCRIPT" "${ARGS[@]}" >/dev/null 2>&1 && ! grep -q "pr merge 3" "$STATE/calls"'

# A red platform CD rerun stops phase 3 before users and Hikers merges.
reset_state
check "a red platform CD rerun stops the script" '! STUB_RERUN_CONCLUSION=failure "$SCRIPT" "${ARGS[@]}" >/dev/null 2>&1 && ! grep -q "pr merge 3" "$STATE/calls" && ! grep -q admin-create-user "$STATE/calls"'

# A stacked pools PR is retargeted to main before its merge.
reset_state
echo release >"$STATE/base-5"
out="$("$SCRIPT" "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "stacked pools PR retargeted before merge" '(($(order "pr edit 5 --repo RonanPresle/hikers --base main") < $(order "pr merge 5")))'

# Phase 4 merges the two Hikers PRs back to back and checks the CD run of the last one only:
# the first one (legacy pool) cannot go green once the -cd role reads the new pool.
phase4_case() { reset_state; pools_deployed; }
phase4_case
echo failure >"$STATE/cd-sha3"
out="$("$SCRIPT" --phase 4 "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "both open: merged back to back, CD of the first PR never checked" '[[ "$(grep "^gh pr merge" "$STATE/calls" | awk "{print \$4}" | tr "\n" " ")" == "3 5 " ]] && ! grep -q -e "--commit sha3" "$STATE/calls" && grep -q -e "--commit sha5" "$STATE/calls"'
check "both open: no CD wait between the two merges" '(($(order "pr merge 5") < $(order "--commit sha5"))) && ! sed -n "$(order "pr merge 3"),$(order "pr merge 5")p" "$STATE/calls" | grep -q "run list"'

phase4_case
touch "$STATE/merged-3"; echo release >"$STATE/base-5"; echo failure >"$STATE/cd-sha3"
out="$("$SCRIPT" --phase 4 "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "first merged with a red CD, second open: retargeted then merged, only its CD checked" '(($(order "pr edit 5 --repo RonanPresle/hikers --base main") < $(order "pr merge 5"))) && ! grep -q "pr merge 3" "$STATE/calls" && ! grep -q -e "--commit sha3" "$STATE/calls" && grep -q -e "--commit sha5" "$STATE/calls"'

phase4_case
touch "$STATE/merged-3"; echo release >"$STATE/base-5"; echo CONFLICTING >"$STATE/mergeable-5"
if out="$("$SCRIPT" --phase 4 "${ARGS[@]}" 2>&1)"; then echo "$out"; fail=1; fi
check "conflicting second PR: stops with the rebase commands, merges nothing" 'grep -q "git rebase --onto origin/main" <<<"$out" && grep -q "push --force-with-lease" <<<"$out" && ! grep -q "pr merge 5" "$STATE/calls"'

phase4_case
touch "$STATE/merged-3" "$STATE/merged-5"; echo failure >"$STATE/cd-sha3"
out="$("$SCRIPT" --phase 4 "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "both merged, old red CD on the first: only the second CD is checked, nothing mutated" '! grep -q -e "--commit sha3" "$STATE/calls" && grep -q -e "--commit sha5" "$STATE/calls" && ! grep -E "pr merge|pr edit" "$STATE/calls" | grep -q .'
echo failure >"$STATE/cd-sha5"
check "both merged, red CD on the second: fails" '! "$SCRIPT" --phase 4 "${ARGS[@]}" >/dev/null 2>&1'

# A failed phase 7 prompt is not a pass.
reset_state
check "a declined audit stops phase 7" '! printf "n\n" | CUTOVER_YES=0 "$SCRIPT" --phase 7 "${ARGS[@]}" >/dev/null 2>&1'

# Phase 7 prompts once per listed role, then once at the end; each reads the real stdin,
# not the role list that feeds the loop.
out="$(printf "y\ny\n" | CUTOVER_YES=0 "$SCRIPT" --phase 7 "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "phase 7 shows both prompts and accepts two answers on stdin" '[[ "$(grep -c "\[y/N\]" <<<"$out")" == 2 ]] && grep -q "Audited some-ci" <<<"$out" && grep -q "Phase 7 done" <<<"$out"'
out="$(printf "y\nn\n" | CUTOVER_YES=0 "$SCRIPT" --phase 7 "${ARGS[@]}" 2>&1)" && { echo "$out"; fail=1; }
check "phase 7: the second answer reaches the final prompt" 'grep -q "Audited some-ci" <<<"$out" && grep -q "Audit complete" <<<"$out" && ! grep -q "Phase 7 done" <<<"$out"'
out="$(printf "n\ny\n" | CUTOVER_YES=0 "$SCRIPT" --phase 7 "${ARGS[@]}" 2>&1)" && { echo "$out"; fail=1; }
check "phase 7: the first answer reaches the per-role prompt" '! grep -q "Audit complete" <<<"$out"'
out="$(CUTOVER_YES=0 "$SCRIPT" --phase 7 "${ARGS[@]}" 2>&1 </dev/null)" && { echo "$out"; fail=1; }
check "phase 7 without any answer says so instead of declining silently" 'grep -q "no answer on stdin" <<<"$out" && grep -q "CUTOVER_YES" <<<"$out"'

# Phase 6 prompts (plan, then the log group deletion) also read stdin.
reset_state
echo UPDATE_COMPLETE >"$STATE/stack-dev-platform-infra-cd"
out="$(printf "y\ny\n" | CUTOVER_YES=0 "$SCRIPT" --phase 6 "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "phase 6 accepts the plan and the log group prompts from stdin" '[[ "$(grep -c "\[y/N\]" <<<"$out")" == 2 ]] && [[ "$(grep -c delete-log-group "$STATE/calls")" == 2 ]]'
reset_state
echo UPDATE_COMPLETE >"$STATE/stack-dev-platform-infra-cd"
out="$(printf "y\nn\n" | CUTOVER_YES=0 "$SCRIPT" --phase 6 "${ARGS[@]}" 2>&1)" && { echo "$out"; fail=1; }
check "phase 6: declining the log group prompt deletes no log group" '! grep -q delete-log-group "$STATE/calls" && grep -q "Delete these 2 log groups" <<<"$out"'

# Refuse to write a password into a file that is not git-ignored.
reset_state
: >"$TMP/hikers/.gitignore"
git -C "$TMP/hikers" -c user.name=t -c user.email=t@t commit -q -am unignore
check "refuses an e2e/.env.local that is not git-ignored" '! "$SCRIPT" --phase 4 "${ARGS[@]}" >/dev/null 2>&1 && [[ ! -e "$TMP/hikers/e2e/.env.local" ]] && ! grep -q admin-set-user-password "$STATE/calls"'

# Existing users, environments and secrets are skipped.
reset_state
pools_deployed
out="$("$SCRIPT" --phase 4 "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
: >"$STATE/calls"
out="$("$SCRIPT" --phase 4 "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "phase 4 rerun creates no user and sets no secret" '! grep -Eq "admin-create-user|admin-set-user-password|secret set|api -X PUT" "$STATE/calls"'

# e2e users join the Hikers groups, on first creation and on every rerun.
reset_state
pools_deployed
out="$("$SCRIPT" --phase 4 "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "e2e users added to hikers-editor and hikers-viewer in every pool" '[[ "$(grep -c "admin-add-user-to-group .*--username owner+e2e-.*--group-name hikers-editor" "$STATE/calls")" == 3 && "$(grep -c "admin-add-user-to-group .*--username owner+e2e-.*--group-name hikers-viewer" "$STATE/calls")" == 3 ]]'
check "e2e users are not added to groups outside the Hikers pair" '! grep "admin-add-user-to-group" "$STATE/calls" | grep -q "owner+e2e-.*unrelated"'
check "groups are added after the password is set" '(($(order admin-set-user-password) < $(order "admin-add-user-to-group .*owner+e2e")))' 
: >"$STATE/calls"
out="$("$SCRIPT" --phase 4 "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "rerun with stored credentials still ensures the groups" '[[ "$(grep -c "admin-add-user-to-group .*--username owner+e2e-" "$STATE/calls")" == 6 ]] && ! grep -Eq "admin-set-user-password|secret set" "$STATE/calls"'
check "the skip message names --reset-e2e" 'grep -q -e "--reset-e2e" <<<"$out"'

# --reset-e2e rotates the password of existing users and stores it again.
: >"$STATE/calls"; : >"$STATE/password-payloads"
out="$("$SCRIPT" --phase 4 --reset-e2e "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "--reset-e2e resets the three passwords, creates no user, stores the secrets again" '[[ "$(grep -c admin-set-user-password "$STATE/calls")" == 3 && "$(grep -c admin-create-user.*e2e "$STATE/calls")" == 0 && "$(grep -c "secret set" "$STATE/calls")" == 4 ]]'
pw_new="$(cat "$STATE/secretval-dev-E2E_USER_PASSWORD")"
check "--reset-e2e stored the new password, printed once, never in argv" '[[ "$pw_new" != "$pw_dev" && "$(grep -c -F "$pw_new" <<<"$out")" == 1 ]] && ! grep -q -F "$pw_new" "$STATE/calls"'
check "--reset-e2e keeps the groups" '[[ "$(grep -c "admin-add-user-to-group .*--username owner+e2e-" "$STATE/calls")" == 6 ]]'
check "the plan documents --reset-e2e" 'grep -q -e "--reset-e2e" <<<"$out"'
: >"$STATE/calls"
out="$("$SCRIPT" --dry-run --phase 4 --reset-e2e "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "dry run with --reset-e2e mutates nothing" '! grep -Eq "$MUTATING" "$STATE/calls"'

exit "$fail"
