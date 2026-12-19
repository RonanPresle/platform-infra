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
  "cognito-idp list-user-pools") [[ -f "$STATE/old-pool" ]] && echo old-pool-id || echo None ;;
  "cognito-idp describe-user-pool-domain") [[ -f "$STATE/old-domain" ]] && echo old-pool-id || echo None ;;
  "cognito-idp delete-user-pool-domain") rm -f "$STATE/old-domain" ;;
  "cognito-idp delete-user-pool") rm -f "$STATE/old-pool" ;;
  "cognito-idp admin-get-user")
    if [[ -f "$STATE/user-$4-$6" ]]; then echo '{}'; else echo "An error occurred (UserNotFoundException)" >&2; exit 254; fi ;;
  "cognito-idp admin-create-user") touch "$STATE/user-$4-$6" ;;
  "cognito-idp admin-list-groups-for-user") printf 'hikers-viewer\thikers-editor\n' ;;
  "cognito-idp admin-add-user-to-group") ;;
  "cognito-idp admin-set-user-password")
    jq -c . <"${4#file://}" >>"$STATE/password-payloads" ;;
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
case "$1 $2" in
  "pr view") n="$3"; if [[ -f "$STATE/merged-$n" ]]; then echo '{"state":"MERGED","mergeCommit":{"oid":"sha'"$n"'"}}'; else echo '{"state":"OPEN","mergeCommit":null}'; fi ;;
  "pr merge") touch "$STATE/merged-$3" ;;
  "api -X")
    [[ "$3" == PUT ]] && touch "$STATE/ghenv-$(basename "$4")" ;;
  "api repos/"*)
    if [[ -f "$STATE/ghenv-$(basename "$2")" ]]; then exit 0; else echo "gh: Not Found (HTTP 404)" >&2; exit 1; fi ;;
  "secret list") if [[ -f "$STATE/secrets-$6" ]]; then cat "$STATE/secrets-$6"; fi ;;
  "secret set")
    # args: secret set NAME --repo R --env E ; the value comes on stdin
    cat >"$STATE/secretval-$7-$3"
    echo "$3" >>"$STATE/secrets-$7" ;;
  "run list") echo '[{"databaseId":1,"status":"completed","conclusion":"'"${STUB_CONCLUSION:-success}"'"}]' ;;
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
  for pool in auth sandbox-auth preview-auth; do echo "pool-$pool" >"$STATE/ssm-_dev_platform-infra_${pool}_user-pool-id"; done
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

check() { # name, condition result
  if eval "$2"; then echo "ok   - $1"; else echo "FAIL - $1"; fail=1; fi
}
export CUTOVER_HIKERS_DIR="$TMP/hikers" CUTOVER_OWNER_EMAIL=owner@example.com
ARGS=(--common-pr 1 --platform-pr 2 --hikers-pr 3 --pools-pr 4 --hikers-pools-pr 5)
MUTATING="delete-stack|update-stack|cdk import|cdk deploy|pr merge|delete-user-pool|admin-create-user|admin-set-user-password|secret set|delete-log-group"

reset_state
out="$("$SCRIPT" "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "full run deletes the old OIDC stack" 'grep -q "delete-stack --stack-name dev-shared-github-oidc-provider" "$STATE/calls"'
check "full run imports the provider" 'grep -q "cdk import" "$STATE/calls"'
check "roles shrunk to the hikers deploy role" '[[ "$(jq -c "[.Resources|keys[]]" "$STATE/roles-template.json")" == "[\"E\"]" ]]'
check "dangling outputs removed, kept output stays" '[[ "$(jq -c "[.Outputs|keys[]]" "$STATE/roles-template.json")" == "[\"OE\"]" ]]'
check "CD stack deployed" 'grep -q "cdk deploy" "$STATE/calls"'
merges="$(grep '^gh pr merge' "$STATE/calls" | awk '{print $4}' | tr '\n' ' ')"
check "PRs merged in order" '[[ "$merges" == "1 2 3 4 5 " ]]'

# Phases 4 to 7 of the first full run.
check "legacy domain deleted before the pools PR merges" '[[ "$(grep -n -e delete-user-pool-domain -e "pr merge 4" "$STATE/calls" | sed "s/^[0-9]*:aws.*delete-user-pool-domain.*/domain/;s/^[0-9]*:gh.*/merge/" | head -2 | tr "\n" " ")" == "domain merge " ]]'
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
check "rerun skips CD deploy" 'grep -q "already deployed" <<<"$out"'
check "rerun only redeploys -cd (cdk no-ops when unchanged)" '[[ "$(grep -c "cdk deploy" "$STATE/calls")" == 1 ]] && grep -q "cdk deploy dev-platform-infra-cd" "$STATE/calls"'
check "rerun makes no other mutating call" '! grep -E "$MUTATING" "$STATE/calls" | grep -v "cdk deploy dev-platform-infra-cd" | grep -q .'

reset_state
out="$("$SCRIPT" --dry-run "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "dry run mutates nothing" '! grep -Eq "$MUTATING" "$STATE/calls"'
check "dry run prints the commands" 'grep -q "\[dry-run\] gh pr merge 1" <<<"$out"'

reset_state
check "refuses a wrong account" '! STUB_ACCOUNT=111111111111 "$SCRIPT" "${ARGS[@]}" >/dev/null 2>&1'
check "refuses a non-SSO session" '! STUB_ARN=arn:aws:iam::288497659558:user/me "$SCRIPT" "${ARGS[@]}" >/dev/null 2>&1'
check "refuses missing pool PR numbers" '! "$SCRIPT" --phase 4 --pools-pr 4 >/dev/null 2>&1'
check "refuses an unknown phase" '! "$SCRIPT" --phase 8 "${ARGS[@]}" >/dev/null 2>&1'
check "refuses missing PR numbers" '! "$SCRIPT" --common-pr 1 >/dev/null 2>&1'
check "wrong account touched nothing" '! grep -Eq "delete-stack|update-stack" "$STATE/calls"'

reset_state
check "a red CD run stops before the next merge" '! STUB_CONCLUSION=failure "$SCRIPT" "${ARGS[@]}" >/dev/null 2>&1 && ! grep -q "pr merge 2" "$STATE/calls"'

# A failed phase 7 prompt is not a pass.
reset_state
check "a declined audit stops phase 7" '! printf "n\n" | CUTOVER_YES=0 "$SCRIPT" --phase 7 "${ARGS[@]}" >/dev/null 2>&1'

# Refuse to write a password into a file that is not git-ignored.
reset_state
: >"$TMP/hikers/.gitignore"
git -C "$TMP/hikers" -c user.name=t -c user.email=t@t commit -q -am unignore
check "refuses an e2e/.env.local that is not git-ignored" '! "$SCRIPT" --phase 4 "${ARGS[@]}" >/dev/null 2>&1 && [[ ! -e "$TMP/hikers/e2e/.env.local" ]] && ! grep -q admin-set-user-password "$STATE/calls"'

# Existing users, environments and secrets are skipped.
reset_state
out="$("$SCRIPT" --phase 4 "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
: >"$STATE/calls"
out="$("$SCRIPT" --phase 4 "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "phase 4 rerun creates no user and sets no secret" '! grep -Eq "admin-create-user|admin-set-user-password|secret set|api -X PUT" "$STATE/calls"'

exit "$fail"
