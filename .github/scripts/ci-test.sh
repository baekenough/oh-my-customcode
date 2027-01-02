#!/usr/bin/env bash
# Runs one part of the test suite in CI: ci-test.sh coverage|plain|all
# Which files a part has is decided by select-tests.ts. `coverage` and `all` measure coverage.
#
# Writes to $GITHUB_OUTPUT, and only after a run in which every selected file ran and passed:
#   func=, line=  the "All files" percentages (not for `plain`)
#   ran=yes
# It does not judge the percentages: ci.yml (job "Test") and release.yml do.
set -euo pipefail

mode="${1:-}"
tmp="${RUNNER_TEMP:?}"

fail() {
  echo "::error::$1"
  exit 1
}

# Not a process substitution: its exit code would be lost.
bun --no-install .github/scripts/select-tests.ts "$mode" > "$tmp/test-files"
files=()
while IFS= read -r -d '' file; do files+=("$file"); done < "$tmp/test-files"
[ "${#files[@]}" -gt 0 ] || fail "No test files selected for '$mode'"

args=(--parallel)
if [ "$mode" = plain ]; then
  # bunfig.toml turns coverage on and bun has no flag that turns it off.
  sed 's/^coverage = true$/coverage = false/' bunfig.toml > "$tmp/bunfig-plain.toml"
  grep -qx 'coverage = false' "$tmp/bunfig-plain.toml" || fail "No 'coverage = true' in bunfig.toml"
  args+=("--config=$tmp/bunfig-plain.toml")
else
  args+=(--coverage)
fi

# A HOME for the tests, as in .husky/pre-commit
home="$tmp/home"
mkdir -p "$home"

echo "Running ${#files[@]} test files ($mode)"
log="$tmp/test-output.txt"
# Any non-zero exit of bun fails the job, also with " 0 fail": a leaked process.exitCode or an
# unhandled error ends that way.
env -u FORCE_COLOR NO_COLOR=1 HOME="$home" OMCUSTOM_TEST_HOME="$home" \
  bun test "${args[@]}" -- "${files[@]}" 2>&1 | tee "$log" || {
  rc=$?
  echo "::error::Tests failed with exit code $rc"
  exit "$rc"
}

grep -Eq "^Ran [0-9]+ tests? across ${#files[@]} files?\." "$log" ||
  fail "bun did not report a run of all ${#files[@]} selected files"
# "Ran" counts skipped tests too.
grep -Eq '^ *[1-9][0-9]* pass$' "$log" || fail "No test passed"

if [ "$mode" = plain ]; then
  ! grep -Eq '^All files +\|' "$log" || fail "The run without coverage measured coverage"
else
  [ "$(grep -Ec '^All files +\|' "$log")" = 1 ] || fail "Expected one \"All files\" line"
  # "All files | <functions> | <lines> |"
  awk -F'|' '/^All files +\|/ { gsub(/ /, "", $2); gsub(/ /, "", $3); print "func=" $2; print "line=" $3 }' \
    "$log" | tee -a "$GITHUB_OUTPUT"
fi
echo 'ran=yes' >> "$GITHUB_OUTPUT"
