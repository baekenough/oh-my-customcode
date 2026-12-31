#!/usr/bin/env bash
# find-polluter.sh — Binary search for test pollution source
# Source: https://github.com/tmdgusya/engineering-disciplines (MIT License)
#
# Usage: ./find-polluter.sh <test-runner-cmd> <failing-test-pattern> [timeout-seconds]
# Example: ./find-polluter.sh "bun test" "should not have side effects" 60
#
# How it works:
# 1. Runs all tests to confirm the failure exists
# 2. Binary searches through the test list to find which test causes pollution
# 3. Reports the file that reproduces the target failure
#
# The pattern is a literal string, not a regular expression, and must be in one test file only.
#
# Requirements: Test runner must support running specific test files
# Works with: jest, vitest run, bun test, mocha
# Pass "vitest run": plain "vitest" waits in watch mode. With jest or vitest, use a verbose
# reporter ("jest --verbose", "vitest run --reporter=verbose") so passing titles are printed.

set -euo pipefail

# Configuration
TEST_CMD="${1:-bun test}"
FAILING_TEST="${2:-}"
TIMEOUT="${3:-60}"  # seconds per test run

if [[ -z "$FAILING_TEST" ]]; then
  echo "Usage: $0 <test-runner-cmd> <failing-test-pattern> [timeout-seconds]"
  echo "Example: $0 'bun test' 'should not have side effects' 60"
  exit 1
fi

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
NC='\033[0m' # No Color

log_info() { echo -e "${GREEN}[INFO]${NC} $*"; }
log_warn() { echo -e "${YELLOW}[WARN]${NC} $*"; }
log_error() { echo -e "${RED}[ERROR]${NC} $*"; }

# Step 1: Collect all test files
log_info "Collecting test files..."
ALL_TEST_FILES=()
while IFS= read -r file; do
  ALL_TEST_FILES+=("$file")
done < <(find . -type d -name node_modules -prune -o -type f \
  \( -name "*.test.ts" -o -name "*.test.js" -o -name "*.spec.ts" -o -name "*.spec.js" \) -print | sort)

if [[ ${#ALL_TEST_FILES[@]} -eq 0 ]]; then
  log_error "No test files found"
  exit 1
fi

log_info "Found ${#ALL_TEST_FILES[@]} test files"

if command -v timeout >/dev/null 2>&1; then
  TIMER=timeout
elif command -v gtimeout >/dev/null 2>&1; then
  TIMER=gtimeout
else
  TIMER=""
  log_warn "Neither timeout nor gtimeout found. Running without a time limit."
fi

# Keep only failed test titles. Suite headers, passing tests and stack traces
# may also contain the target pattern, even when a different test failed.
failed_titles() {
  awk '
    { gsub(/\033\[[0-9;]*m/, "") }
    /^[[:space:]]*[0-9]+\) / {
      # Mocha can put the final title on a separate, indented line.
      sub(/^[[:space:]]*[0-9]+\) /, "")
      mocha = 1
      print
      next
    }
    mocha && /^      +[^ ]/ {
      if (sub(/:[[:space:]]*$/, "")) { print; mocha = 0 }
      next
    }
    { mocha = 0 }
    sub(/^[[:space:]]*(\(fail\)|FAIL:?|✗|✕|✖|×|●)[[:space:]]+/, "") {
      # A Jest FAIL line may name only a file. Vitest can prefix a title with its path.
      if (/\.(test|spec)\.[jt]s([[:space:]]+\(.*\))?[[:space:]]*$/) next
      sub(/^.*\.(test|spec)\.[jt]s[[:space:]]+>[[:space:]]+/, "")
      print
    }
  '
}

run_tests() {
  local command=(bash -c "$TEST_CMD \"\$@\"" _ "$@")
  if [[ -n "$TIMER" ]]; then
    command=("$TIMER" "$TIMEOUT" "${command[@]}")
  fi

  RUN_STATUS=0
  RUN_OUTPUT=$("${command[@]}" 2>&1) || RUN_STATUS=$?
  case "$RUN_STATUS" in
    124) log_error "Test run timed out after $TIMEOUT seconds"; exit 1 ;;
    125|126|127) log_error "Could not start test runner (exit $RUN_STATUS): $RUN_OUTPUT"; exit 1 ;;
  esac

  FAILED_TITLES=$(failed_titles <<< "$RUN_OUTPUT")
  if (( RUN_STATUS >= 128 )) || { (( RUN_STATUS != 0 )) && [[ -z "$FAILED_TITLES" ]]; }; then
    log_error "Test runner failed (exit $RUN_STATUS): $RUN_OUTPUT"
    exit 1
  fi
}

target_failed() {
  [[ -n "$FAILED_TITLES" ]] && grep -q -F -e "$FAILING_TEST" <<< "$FAILED_TITLES"
}

# Step 2: Confirm the failure exists when running all tests
log_info "Confirming failure exists with full test suite..."
run_tests
if ! grep -q -F -e "$FAILING_TEST" <<< "$RUN_OUTPUT"; then
  log_error "Failing test pattern '$FAILING_TEST' not found in test output"
  log_error "Check that the test exists and the pattern is correct"
  log_error "With jest or vitest, use a verbose reporter so that passing titles are printed"
  exit 1
fi
if ! target_failed; then
  log_warn "No failure reported for '$FAILING_TEST' in the full suite"
  exit 0
fi
log_info "Failure confirmed in full suite"

# Step 3: Confirm the test passes in isolation
MATCHING_FILES=()
for f in "${ALL_TEST_FILES[@]}"; do
  if grep -q -F -e "$FAILING_TEST" "$f"; then
    MATCHING_FILES+=("$f")
  fi
done

# The length of an empty array is safe under "set -u" in bash 3.2; its expansion is not.
if [[ ${#MATCHING_FILES[@]} -eq 0 ]]; then
  log_error "Could not find file containing test: $FAILING_TEST"
  exit 1
fi
if [[ ${#MATCHING_FILES[@]} -gt 1 ]]; then
  log_error "Pattern '$FAILING_TEST' is in more than one test file. Use a more specific pattern:"
  printf '  %s\n' "${MATCHING_FILES[@]}"
  exit 1
fi
FAILING_TEST_FILE="${MATCHING_FILES[0]}"

log_info "Failing test is in: $FAILING_TEST_FILE"
log_info "Testing in isolation..."

run_tests "$FAILING_TEST_FILE"
if target_failed; then
  log_warn "Test fails even in isolation - this is not a pollution issue"
  log_warn "The test itself has a bug, not pollution from another test"
  exit 0
else
  log_info "Test passes in isolation - pollution confirmed"
fi

# Step 4: Binary search for the polluter
# Remove the failing test file from the list of candidates
CANDIDATE_FILES=()
for f in "${ALL_TEST_FILES[@]}"; do
  if [[ "$f" != "$FAILING_TEST_FILE" ]]; then
    CANDIDATE_FILES+=("$f")
  fi
done

log_info "Binary searching through ${#CANDIDATE_FILES[@]} candidate files..."

low=0
high=$((${#CANDIDATE_FILES[@]} - 1))
found_polluter=""

while [[ $low -le $high ]]; do
  mid=$(( (low + high) / 2 ))

  # Test with files from 0 to mid, plus the failing test
  SUBSET=("${CANDIDATE_FILES[@]:0:$((mid + 1))}" "$FAILING_TEST_FILE")

  log_info "Testing subset of $((mid + 1)) files (indices 0-$mid) + failing test..."

  run_tests "${SUBSET[@]}"
  if target_failed; then
    log_info "Failure reproduced with subset 0-$mid"
    high=$((mid - 1))
    found_polluter="${CANDIDATE_FILES[$mid]}"
  else
    log_info "Target did not fail with subset 0-$mid, checking higher indices"
    low=$((mid + 1))
  fi
done

# Step 5: Report results
echo ""
echo "=========================================="
if [[ -n "$found_polluter" ]]; then
  log_info "POLLUTER FOUND: $found_polluter"
  echo ""
  echo "This test file causes '$FAILING_TEST' to fail when run before it."
  echo ""
  echo "To verify:"
  printf '  %s %q %q\n' "$TEST_CMD" "$found_polluter" "$FAILING_TEST_FILE"
  echo ""
  echo "Next steps:"
  echo "  1. Open $found_polluter"
  echo "  2. Look for: global state mutations, missing afterEach/afterAll cleanup"
  echo "  3. Check for: database records not deleted, files not cleaned up"
  echo "  4. Check for: environment variables set but not restored"
  echo "  5. Add proper cleanup in afterEach/afterAll"
else
  log_warn "Polluter not found via binary search"
  log_warn "This may happen if multiple tests together cause the pollution"
  log_warn "Try running subsets manually to narrow down"
fi
echo "=========================================="
