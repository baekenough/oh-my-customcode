#!/usr/bin/env bash
# Dependency security audit (extracted from .github/workflows/security-audit.yml, #2016).
# Run from the repository root: bash .github/scripts/security-audit.sh
#
# Exit codes: 0 = `bun audit --audit-level=high` exited 0 (no high/critical findings outside the
# ignore list; lower-severity findings may exist), 1 = vulnerabilities found, audit did not
# complete, or the registry stayed unreachable after 3 attempts.
set -e

# bun audit, not npm audit: npm cannot resolve `workspace:*` dependencies
# Ignore GHSA-587h-7wmj-h5pm: vitepress 1 pins vite ^5 and no fixed 5.x exists;
# dev-server/Windows-only advisory. Drop the ignore once vitepress moves to a fixed vite.
# Request-failure wording by bun version (both are matched, fail closed):
#   bun 1.3.14: "<Error>: audit request failed" (also "... (status 500)"), non-zero exit
#   bun 1.4.2:  "warn: ... did not answer the audit request; skipped" and it may exit 0 even though
#               no audit ran, so exit 0 alone is not proof of an audit
# Completion evidence (bun 1.4.2 and 1.4.5 success: "No vulnerabilities found (checked N packages, ...)"; bun
# prints an "N vulnerabilities (" summary line when it found advisories). Exit 0 requires one of them.
for attempt in 1 2 3; do
  rc=0
  out=$(bun audit --audit-level=high --ignore=GHSA-587h-7wmj-h5pm 2>&1) || rc=$?
  echo "$out"
  # strip ANSI colors (FORCE_COLOR=1 wraps "N vulnerabilities" in escapes; NO_COLOR does not override it)
  out="$(printf '%s' "$out" | LC_ALL=C sed $'s/\033\\[[0-9;]*m//g')"
  if [[ "$out" == *"did not answer the audit request"* || "$out" == *"audit request failed"* ]]; then
    echo "::warning::Audit request failed (attempt $attempt/3)"
    [ "$attempt" -lt 3 ] && sleep $((attempt * 10))
    continue
  fi
  if [ "$rc" -eq 0 ]; then
    if [[ "$out" == *"No vulnerabilities found"* || "$out" == *[0-9]" vulnerabilities ("* ]]; then
      exit 0
    fi
    echo "::error::bun audit exited 0 without an audit result (no completion line); failing closed."
    exit 1
  fi
  if [[ "$out" == *[0-9]" vulnerabilities ("* ]]; then
    echo "::error::Security vulnerabilities found. Please update dependencies."
    exit 1
  fi
  echo "::error::Security audit did not complete (exit $rc); no audit result."
  exit 1
done
echo "::error::Audit request failed after 3 attempts (registry unreachable); no audit result."
exit 1
