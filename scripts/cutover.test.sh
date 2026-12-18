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
  "run list") echo '[{"databaseId":1,"status":"completed","conclusion":"'"${STUB_CONCLUSION:-success}"'"}]' ;;
  *) echo "unexpected gh call: $*" >&2; exit 99 ;;
esac
STUB
chmod +x "$TMP/bin/"*

reset_state() {
  rm -f "${STATE:?}"/*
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
ARGS=(--common-pr 1 --platform-pr 2 --hikers-pr 3)

reset_state
out="$("$SCRIPT" "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "full run deletes the old OIDC stack" 'grep -q "delete-stack --stack-name dev-shared-github-oidc-provider" "$STATE/calls"'
check "full run imports the provider" 'grep -q "cdk import" "$STATE/calls"'
check "roles shrunk to the hikers deploy role" '[[ "$(jq -c "[.Resources|keys[]]" "$STATE/roles-template.json")" == "[\"E\"]" ]]'
check "dangling outputs removed, kept output stays" '[[ "$(jq -c "[.Outputs|keys[]]" "$STATE/roles-template.json")" == "[\"OE\"]" ]]'
check "CD stack deployed" 'grep -q "cdk deploy" "$STATE/calls"'
merges="$(grep '^gh pr merge' "$STATE/calls" | awk '{print $4}' | tr '\n' ' ')"
check "PRs merged in order" '[[ "$merges" == "1 2 3 " ]]'

: >"$STATE/calls"
out="$("$SCRIPT" "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "rerun skips phase 1" 'grep -q "Phase 1: already done" <<<"$out"'
check "rerun skips shrink" 'grep -q "already shrunk" <<<"$out"'
check "rerun skips CD deploy" 'grep -q "already deployed" <<<"$out"'
check "rerun makes no mutating call" '! grep -Eq "delete-stack|update-stack|cdk import|cdk deploy|pr merge" "$STATE/calls"'

reset_state
out="$("$SCRIPT" --dry-run "${ARGS[@]}" 2>&1)" || { echo "$out"; fail=1; }
check "dry run mutates nothing" '! grep -Eq "delete-stack|update-stack|cdk import|cdk deploy|pr merge" "$STATE/calls"'
check "dry run prints the commands" 'grep -q "\[dry-run\] gh pr merge 1" <<<"$out"'

reset_state
check "refuses a wrong account" '! STUB_ACCOUNT=111111111111 "$SCRIPT" "${ARGS[@]}" >/dev/null 2>&1'
check "refuses a non-SSO session" '! STUB_ARN=arn:aws:iam::288497659558:user/me "$SCRIPT" "${ARGS[@]}" >/dev/null 2>&1'
check "refuses missing PR numbers" '! "$SCRIPT" --common-pr 1 >/dev/null 2>&1'
check "wrong account touched nothing" '! grep -Eq "delete-stack|update-stack" "$STATE/calls"'

reset_state
check "a red CD run stops before the next merge" '! STUB_CONCLUSION=failure "$SCRIPT" "${ARGS[@]}" >/dev/null 2>&1 && ! grep -q "pr merge 2" "$STATE/calls"'

exit "$fail"
