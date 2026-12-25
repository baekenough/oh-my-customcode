#!/bin/bash
# Stop hook: Final audit for console.log and session diagnostics
# Always exits 0 (never blocks session termination)
# Ref: https://github.com/baekenough/oh-my-customcode/issues/206

# Whatever fails, the hook goes on to the end; an exported SHELLOPTS can switch errexit on.
set +e -uo pipefail

# stdin waits on fd 3 and is copied to stdout at the end: a shell variable would drop NUL bytes and
# trailing newlines. Everything in between reads /dev/null.
{ exec 3<&0; } 2>/dev/null || exec 3</dev/null
exec </dev/null

# grep takes no options (colours, say) from the environment: neither the variable nor a function.
unset -v GREP_OPTIONS
unset -f grep

# --- Session diagnostics ---
# Output session status for debugging stop evaluator false positives
echo "[Stop] Session termination audit starting..." >&2

# Check for background task output files (helps diagnose evaluator false positives)
# Trailing slash is required: on macOS /tmp is a symlink and `find /tmp` does not follow it (counts 0).
# OMCUSTOM_STOP_AUDIT_TMPDIR exists only so tests can point the scan at a fixture dir (default /tmp/).
# A failing find (folder missing or unreadable, entry gone mid-scan) must not end the hook under
# pipefail; what it did list is still counted (#2130).
bg_task_files=$({ find "${OMCUSTOM_STOP_AUDIT_TMPDIR:-/tmp/}" -maxdepth 1 -name "claude-*.output" 2>/dev/null || true; } | wc -l | tr -d ' ')
if [ "${bg_task_files:-0}" -gt 0 ]; then
  echo "[Stop] Background task output files found: ${bg_task_files} (informational only — these are normal)" >&2
fi

# --- Console.log audit ---
# Contract: this audits the working copy, as it is now, of the files that git lists as changed
# against HEAD; before the first commit (HEAD names a branch that does not exist yet), of the staged
# ones. A listed file that is gone holds nothing to audit.
# Prints a line per file with console.log and warns on stderr; non-zero when git fails. Runs at the
# top of the work tree, where `$1` leads: git names the files from there. NUL bytes separate the
# names, so each one arrives as it is.
audit_changed_files() (
  cd -P -- "$1" 2>/dev/null || exit 1 # git counts `..` from the real folder, not through a link
  since=HEAD
  if ! git rev-parse --verify --quiet HEAD && git symbolic-ref --quiet HEAD; then
    since=--cached
  fi >/dev/null 2>&1
  git diff --name-only -z "$since" 2>/dev/null |
    while IFS= read -r -d '' file; do
      [[ $file == *.ts || $file == *.tsx || $file == *.js || $file == *.jsx ]] || continue
      if [ -f "./$file" ] && grep -q "console\.log" "./$file" 2>/dev/null; then
        # A control character in a name must not reach the terminal.
        printf '[Stop] WARNING: console.log found in %s\n' "${file//[[:cntrl:]]/?}" >&2
        echo found
      fi
    done
)

# A relative path in these two counts from here, not from the top.
for name in GIT_DIR GIT_WORK_TREE; do
  case "${!name:-}" in
    '' | /*) ;;
    *) export "$name=$PWD/${!name}" ;;
  esac
done
if top=$(git rev-parse --show-cdup 2>/dev/null); then
  found=$(audit_changed_files "${top:-.}") ||
    echo "[Stop] git could not list the changed files; the console.log audit is incomplete" >&2
  if [ -n "$found" ]; then
    echo "[Stop] Remove console.log statements before committing" >&2
  fi
fi

echo "[Stop] Audit complete. Session safe to terminate." >&2

# CRITICAL: Always pass through input and exit 0
# This hook MUST NEVER block session termination
cat <&3 || true
exit 0
