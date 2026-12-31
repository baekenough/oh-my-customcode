#!/bin/bash
# Verify R006 Context Fork Criteria count matches actual SKILL.md frontmatter
# Usage: bash .github/scripts/verify-fork-list.sh
# Exit 0: match. Exit 1: drift detected, or a file could not be read.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
RULE_FILE="${ROOT}/.claude/rules/MUST-agent-design.md"

if [[ ! -f "${RULE_FILE}" ]]; then
    echo "error: ${RULE_FILE} not found"
    exit 1
fi

DOC_COUNT=$(sed -nE '/Current: [0-9]+\/12/{s/.*Current: ([0-9]+)\/12.*/\1/p;q;}' "${RULE_FILE}")
if [[ -z "${DOC_COUNT}" ]]; then
    echo "error: no \"Current: N/12\" in ${RULE_FILE}"
    exit 1
fi

# Names of the skills whose frontmatter sets the key. The body is not read: skills show the line in
# examples (#2148). No fork skill at all is a valid result; an unreadable or missing file is not.
if ! ACTUAL_SKILLS=$(awk '
    { sub(/\r$/, "") }
    FNR == 1 { inside = ($0 == "---"); next }
    inside && /^---[ \t]*$/ { inside = 0 }
    inside && /^context:[ \t]*["\047]?fork["\047]?[ \t]*(#.*)?$/ {
        inside = 0
        name = FILENAME
        sub(/\/SKILL\.md$/, "", name)
        sub(/.*\//, "", name)
        print name
    }
' "${ROOT}/.claude/skills/"*/SKILL.md | sort); then
    echo "error: the skills in ${ROOT}/.claude/skills could not be read"
    exit 1
fi
ACTUAL_COUNT=0
if [[ -n "${ACTUAL_SKILLS}" ]]; then
    ACTUAL_COUNT=$(($(wc -l <<<"${ACTUAL_SKILLS}")))
fi

echo "R006 documented count: ${DOC_COUNT}"
echo "Actual fork skill count: ${ACTUAL_COUNT}"
echo ""
echo "Actual fork skills:"
echo "${ACTUAL_SKILLS:-(none)}" | sed 's/^/  - /'

if [[ "${DOC_COUNT}" != "${ACTUAL_COUNT}" ]]; then
    echo ""
    echo "✗ DRIFT: R006 claims ${DOC_COUNT} fork skills, actual filesystem has ${ACTUAL_COUNT}"
    echo "  Fix: update Context Fork Criteria section in ${RULE_FILE}"
    exit 1
fi

echo ""
echo "✓ R006 fork count matches actual SKILL.md frontmatter (${ACTUAL_COUNT}/12)"
