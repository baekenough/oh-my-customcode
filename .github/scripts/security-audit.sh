#!/usr/bin/env bash
# Dependency security audit (extracted from .github/workflows/security-audit.yml, #2016).
# Run from the repository root: bash .github/scripts/security-audit.sh
#
# Exit codes: 0 = `bun audit --audit-level=high` exited 0 and printed a completion line that names no
# high or critical finding (lower-severity findings may exist), 1 = vulnerabilities found, no
# completion line, exit 0 next to a high/critical summary or a line saying the audit was skipped,
# aborted or not run, or the registry stayed unreachable after 3 attempts.
set -e

# bun audit, not npm audit: npm cannot resolve `workspace:*` dependencies
# Ignore GHSA-587h-7wmj-h5pm: vitepress 1 pins vite ^5 and no fixed 5.x exists;
# dev-server/Windows-only advisory. Drop the ignore once vitepress moves to a fixed vite.
# Request-failure wording by bun version (both are matched, fail closed):
#   bun 1.3.14: "<Error>: audit request failed" (also "... (status 500)"), non-zero exit
#   bun 1.4.2:  "warn: ... did not answer the audit request; skipped" and it may exit 0 even though
#               no audit ran, so exit 0 alone is not proof of an audit
# Completion evidence is a WHOLE line of the colour-stripped output (blanks or a CR may follow),
# never a part of a line: a cut-off line or a sentence with the same words proves nothing. Only forms
# that bun 1.4.2 printed against a local registry (#2146), and the bare success line the older tests
# record, are accepted:
#   success: "No vulnerabilities found (checked N package[s][, K below --audit-level=L][, M ignored])
#            [T ms|s]". With "M skipped" a registry was not asked: not a success line.
#   summary: "<total> vulnerability|vulnerabilities (K <severity>[, ...])", severity critical, high,
#            moderate or low, the counts adding up to the total.
# Matched in the C locale, so only the ten ASCII digits count.
SUCCESS_LINE='No vulnerabilities found( \(checked [0-9]+ packages?(, [0-9]+ below --audit-level=(low|moderate|high|critical))?(, [0-9]+ ignored)?\))?( \[[0-9]+(\.[0-9]+)?(ms|s)\])?[[:space:]]*'
SEVERITY='(critical|high|moderate|low)'
SUMMARY_LINE="[0-9]+ vulnerabilit(y|ies) \\([0-9]+ $SEVERITY(, [0-9]+ $SEVERITY)*\\)[[:space:]]*"
# whole_lines <pattern>: prints the lines of $out that the pattern matches from start to end.
whole_lines() {
  printf '%s\n' "$out" | LC_ALL=C grep -xE -- "$1"
}
# summaries: the summary lines whose counts add up to their total.
summaries() {
  whole_lines "$SUMMARY_LINE" |
    LC_ALL=C awk '{ n = split($0, f, /[ (),]+/); sum = 0; for (i = 3; i <= n; i += 2) sum += f[i]; if (sum == f[1] + 0) print }'
}
# stopped: a line that is not indented speaks of the audit and says it was skipped, aborted or not
# run. bun indents its advisory lines, whose titles are free text.
stopped() {
  printf '%s\n' "$out" | LC_ALL=C grep -v '^[[:space:]]' | LC_ALL=C grep -i 'audit' |
    LC_ALL=C grep -qiE 'skipped|aborted|not run|not started'
}
for attempt in 1 2 3; do
  rc=0
  out=$(bun audit --audit-level=high --ignore=GHSA-587h-7wmj-h5pm 2>&1) || rc=$?
  echo "$out"
  # strip ANSI colors (FORCE_COLOR=1 wraps the summary line in escapes; NO_COLOR does not override it)
  out="$(printf '%s' "$out" | LC_ALL=C sed $'s/\033\\[[0-9;]*m//g')"
  if [[ "$out" == *"did not answer the audit request"* || "$out" == *"audit request failed"* ]]; then
    echo "::warning::Audit request failed (attempt $attempt/3)"
    [ "$attempt" -lt 3 ] && sleep $((attempt * 10))
    continue
  fi
  if [ "$rc" -eq 0 ]; then
    if summaries | grep -qE ' (high|critical)[,)]'; then
      echo "::error::bun audit exited 0 but its summary names high or critical vulnerabilities; failing closed."
      exit 1
    fi
    if stopped; then
      echo "::error::bun audit exited 0 but says the audit was skipped, aborted or not run; failing closed."
      exit 1
    fi
    if summaries | grep -q . || whole_lines "$SUCCESS_LINE" >/dev/null; then
      exit 0
    fi
    echo "::error::bun audit exited 0 without an audit result (no completion line); failing closed."
    exit 1
  fi
  if ! stopped && summaries | grep -q .; then
    echo "::error::Security vulnerabilities found. Please update dependencies."
    exit 1
  fi
  echo "::error::Security audit did not complete (exit $rc); no audit result."
  exit 1
done
echo "::error::Audit request failed after 3 attempts (registry unreachable); no audit result."
exit 1
