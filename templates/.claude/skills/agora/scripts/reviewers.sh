#!/usr/bin/env bash
# reviewers.sh — parallel 3-vendor adapter.
# Spec: docs/superpowers/plans/2026-08-15-agora-anonymous-consensus-design.md §3 §11
set -uo pipefail

# #1996 #1: `CDPATH= cd --` so an exported CDPATH can neither redirect the
# lookup nor make `cd` print the directory (a relative call such as
# `bash scripts/reviewers.sh` otherwise captured two lines here).
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
SCHEMA_PATH="$SCRIPT_DIR/response-schema.json"

# Ruling 12 (controller): keep the bare binary names as defaults. `claude` is
# the user's shell ALIAS and that alias appends --enable-auto-mode; aliases do
# not expand under non-interactive `bash script.sh`, and the script no longer
# adds the flag itself (#2011 B1): the claude reviewer runs with no tools
# (`--tools "" --strict-mcp-config`) behind a CLI version gate instead (see
# _claude_version_gate). The `agy` alias's permission-bypass flag is
# deliberately NOT passed either (#1985), and agy only runs when opted in
# (_agy_enabled below). omx has no alias (spec §2: /opt/homebrew/bin/omx), so
# its default is absolute.
AGORA_CLAUDE_BIN="${AGORA_CLAUDE_BIN:-claude}"
AGORA_OMX_BIN="${AGORA_OMX_BIN:-/opt/homebrew/bin/omx}"
AGORA_AGY_BIN="${AGORA_AGY_BIN:-agy}"
AGORA_TIMEOUT_SECS="${AGORA_TIMEOUT_SECS:-300}"

# #2011 F3 (= #1996 #10): _invoke_agy runs agy from an empty per-attempt cwd,
# so a relative AGORA_AGY_BIN that contains `/` (`relbin/agy`, `../bin/agy`)
# used to resolve against that temp cwd and fail. It is resolved here, once,
# against the caller's cwd at read time. An absolute path is kept as is, and a
# bare name without `/` is still looked up on PATH. A result that contains `=`
# is refused in _invoke_agy (review r1 Low 5).
case "$AGORA_AGY_BIN" in
  /*) ;;
  */*) AGORA_AGY_BIN="$PWD/$AGORA_AGY_BIN" ;;
esac

# ---------------------------------------------------------------------------
# _child_env_strip — the `env -u NAME` list that removes every AGORA_*
# variable from a vendor CLI's environment.
#
# The anonymity of this process rests on the vendors and the judge never
# reaching the sealed session material. Two guards already covered that:
# agora.sh exports nothing of its own, and no session path is ever passed in
# argv. Neither covers what the OPERATOR's shell exported before agora.sh
# ever ran. Measured: with AGORA_OUTPUT_ROOT set in the invoking shell, that
# value is inherited straight through agora.sh into every vendor CLI spawned
# here, and the whole session tree — sealed round records included — sits one
# glob below it. "We do not pass it" is no defence against a value that is
# already in the environment.
#
# Prefix rule rather than a hardcoded name list, deliberately: a name list
# leaks silently the day someone adds AGORA_SOMETHING_NEW, whereas the prefix
# fails CLOSED — a new variable is stripped unless someone argues it back in.
# Nothing outside the prefix is touched, so PATH, HOME, the vendors' own auth
# tokens and proxy settings all survive; `env -i` would leave the CLIs unable
# to authenticate at all.
#
# Read time and pass time are separate: the config reads above have already
# happened, so this script goes on using AGORA_CLAUDE_BIN, AGORA_TIMEOUT_SECS
# and friends as ordinary shell variables. Only the CHILD's copy is removed,
# which is why test-injected configuration still works.
#
# Built from the exported names actually present (compgen -e), so a prefixed
# variable this script has never heard of is covered too.
# ---------------------------------------------------------------------------
_child_env_strip=()
while IFS= read -r _agora_env_name; do
  [ -n "$_agora_env_name" ] || continue
  _child_env_strip+=(-u "$_agora_env_name")
done < <(compgen -e 2>/dev/null | grep '^AGORA_' || true)
unset _agora_env_name

# ---------------------------------------------------------------------------
# run_with_timeout <seconds> <cmd>... — R005: macOS ships no GNU timeout.
# Returns 124 on timeout, otherwise the command's own exit code.
#
# AGORA_FORCE_TIMEOUT_FALLBACK=1 is a TEST-ONLY switch (default off, never
# set in production) that forces the wait-based fallback branch even when
# gtimeout is installed locally, so both the gtimeout path and the fallback
# path can be exercised deterministically regardless of what happens to be
# on the machine running the tests (dev boxes have coreutils; GitHub-hosted
# macos CI runners may not).
#
# F1 (review round 2, controller-measured): the fallback watchdog kills the
# WHOLE PROCESS GROUP of the backgrounded command, not just its direct PID.
# `kill -TERM "$pid"` alone only reaches the direct child — a vendor CLI
# that forks a grandchild (common in Node-wrapped CLIs) orphans it, and the
# orphan keeps running (and, against a real vendor, keeps making API calls)
# after this function has already reported the vendor as timed out/missing.
# Measured: `kill -TERM "$pid"` left 2/3 descendants of a forking stub
# alive; `kill -TERM -- -"$pid"` (negative PID = process group) left 0.
# `gtimeout`'s own default (non `--foreground`) mode already targets the
# whole group, so only this fallback branch needed the fix.
#
# Getting a process group AT ALL requires job control (`set -m`) to be on —
# without it, `"$@" &` inherits this shell's own process group, and a
# negative-PID kill would hit this script's group, not just the timed-out
# command's. macOS ships no `setsid`, so `set -m` is the only portable way
# to get the backgrounded command its own group here. Scoped strictly to
# this function: only turned on if not already on, and turned back off
# before returning, so the rest of reviewers.sh (and any caller) is
# unaffected by the job-control side effects (e.g. "Terminated" job
# notifications on stray fds).
# ---------------------------------------------------------------------------
run_with_timeout() {
  local secs="$1"; shift
  if [ "${AGORA_FORCE_TIMEOUT_FALLBACK:-0}" != "1" ] && command -v gtimeout >/dev/null 2>&1; then
    gtimeout "$secs" "$@"
    return $?
  fi

  local restore_job_control=0
  case $- in
    *m*) ;;
    *) set -m; restore_job_control=1 ;;
  esac

  "$@" &
  local pid=$!
  # Negative PID targets the whole process group (job-control-assigned pgid
  # == the group leader's pid), so grandchildren the command forks are
  # reaped too, not just the direct child.
  ( sleep "$secs"; kill -TERM -- "-$pid" 2>/dev/null ) &
  local watcher=$!

  local rc=0
  # 2>/dev/null: suppresses this shell's own job-control "Terminated"
  # notification, which (only under `set -m`) prints as a side effect of
  # `wait` reaping a signal-killed background job — noise, not a diagnostic
  # this script itself emits.
  wait "$pid" 2>/dev/null || rc=$?
  # F1 (review round 3, measured): the watchdog must be torn down by PROCESS
  # GROUP for exactly the reason the command itself is — `kill -TERM
  # "$watcher"` reaches only the subshell, and its `sleep` child is orphaned
  # and re-parented to init, where it lingers for the full AGORA_TIMEOUT_SECS
  # (default 300). This is the SUCCESS path: when the command finishes first
  # the watchdog's sleep is still running, so every completed vendor call
  # leaked one. Measured before the fix: 1 orphaned `sleep` per call — up to
  # 6 per round (3 reviewers + 3 judge attempts). On timeout nothing leaked,
  # because the sleep had already elapsed by definition, which is why the
  # existing timeout-path tests never saw it.
  # Safe under `set -m` (guaranteed on in this branch by the block above):
  # measured pgid(watcher) == pid(watcher) != pgid(this script), so the
  # negative-PID kill cannot reach this script's own group. The pid also
  # cannot have been recycled onto an unrelated group, because $watcher is
  # still an unreaped child here — its zombie holds both the pid and the
  # group until the `wait` below.
  kill -TERM -- "-$watcher" 2>/dev/null || true
  wait "$watcher" 2>/dev/null || true

  [ "$restore_job_control" -eq 1 ] && set +m

  # 143 = SIGTERM from the watchdog; normalize to the GNU timeout convention.
  [ "$rc" -eq 143 ] && rc=124
  return "$rc"
}

# ---------------------------------------------------------------------------
# run_sanitized <seconds> <cmd>... — run_with_timeout with the AGORA_*
# variables removed from the command's environment (see _child_env_strip).
# Wrapping the command in `env` rather than unsetting the variables in this
# shell is what keeps the read/pass split above intact. `env` execs the
# command in place, so the pid and process group that run_with_timeout's
# watchdog targets are the command's own, exactly as before.
# ---------------------------------------------------------------------------
run_sanitized() {
  local secs="$1"; shift
  run_with_timeout "$secs" env ${_child_env_strip[@]+"${_child_env_strip[@]}"} "$@"
}

# ---------------------------------------------------------------------------
# _claude_version_gate — #2011 B1: the claude slot runs only on a Claude Code
# CLI at or above AGORA_CLAUDE_MIN_VERSION. Checked on the binary that is
# actually executed ("$AGORA_CLAUDE_BIN" --version, under run_sanitized), not
# on whatever `claude` a shell would find.
#
# Why 2.1.305: `--tools` applies to built-in tools registered after launch only
# from CC 2.1.295, and 2.1.304 failed every request in gateway environments
# when ToolSearch was left out of `--tools` (fixed in 2.1.305; guide 15). Since
# 2.1.333 some `--tools` lists given as several values stop the launch;
# `--tools ""` is one value.
#
# The first output line must start with <major>.<minor>.<patch> (1-9 digits
# each, then a non-digit or the end), and the command must exit 0. Anything
# else — no output, a non-zero exit, a timeout, text before the version — is
# "cannot read a version" and the slot is refused (fail closed). The raw
# output is never printed: it is the output of an operator-chosen binary.
#
# The three numbers compared come from AGORA_CLAUDE_MIN_VERSION, so moving the
# floor is a one-line change. A prerelease of the floor itself (`2.1.305-beta`:
# a `-` right after the triple) sorts below the floor in semver order and is
# refused; a prerelease of a later version (`2.1.306-beta`) is accepted.
# `--version` runs under its own short timeout (AGORA_CLAUDE_VERSION_TIMEOUT_SECS,
# 10 s), not AGORA_TIMEOUT_SECS: a CLI whose --version hangs is refused after
# 10 s (rc=124 in the refusal line) instead of after the full model-call
# timeout.
#
# Returns 0 when the slot may run; 69 (EX_UNAVAILABLE) with one stderr line
# otherwise. call_vendor handles 69 like any failed attempt (retry, then
# missing), the same as a vendor CLI that is not installed.
# ---------------------------------------------------------------------------
AGORA_CLAUDE_MIN_VERSION='2.1.305'
AGORA_CLAUDE_VERSION_TIMEOUT_SECS=10
_claude_version_gate() {
  local out='' line='' rc=0 suffix='' i=0 order=0
  local re='^([0-9]{1,9})\.([0-9]{1,9})\.([0-9]{1,9})([^0-9]|$)'
  local have=() floor=()
  out=$(run_sanitized "$AGORA_CLAUDE_VERSION_TIMEOUT_SECS" "$AGORA_CLAUDE_BIN" --version 2>/dev/null) || rc=$?
  line="${out%%$'\n'*}"
  if [ "$rc" -ne 0 ] || ! [[ "$line" =~ $re ]]; then
    printf '[agora] claude: cannot read a version from the claude CLI (AGORA_CLAUDE_BIN --version, rc=%s); refusing the claude slot (needs %s or later)\n' \
      "$rc" "$AGORA_CLAUDE_MIN_VERSION" >&2
    return 69
  fi
  have=("$((10#${BASH_REMATCH[1]}))" "$((10#${BASH_REMATCH[2]}))" "$((10#${BASH_REMATCH[3]}))")
  suffix="${BASH_REMATCH[4]}"
  if ! [[ "$AGORA_CLAUDE_MIN_VERSION" =~ $re ]]; then
    printf '[agora] claude: internal error: AGORA_CLAUDE_MIN_VERSION is not <major>.<minor>.<patch>; refusing the claude slot\n' >&2
    return 69
  fi
  floor=("$((10#${BASH_REMATCH[1]}))" "$((10#${BASH_REMATCH[2]}))" "$((10#${BASH_REMATCH[3]}))")
  for i in 0 1 2; do
    if [ "${have[$i]}" -gt "${floor[$i]}" ]; then order=1; break; fi
    if [ "${have[$i]}" -lt "${floor[$i]}" ]; then order=-1; break; fi
  done
  if [ "$order" -gt 0 ] || { [ "$order" -eq 0 ] && [ "$suffix" != '-' ]; }; then
    return 0
  fi
  if [ "$order" -eq 0 ]; then
    printf '[agora] claude: CLI version %s.%s.%s with a prerelease suffix is below %s; refusing the claude slot (--tools "" needs %s or later)\n' \
      "${have[0]}" "${have[1]}" "${have[2]}" "$AGORA_CLAUDE_MIN_VERSION" "$AGORA_CLAUDE_MIN_VERSION" >&2
  else
    printf '[agora] claude: CLI version %s.%s.%s is below %s; refusing the claude slot (--tools "" needs %s or later)\n' \
      "${have[0]}" "${have[1]}" "${have[2]}" "$AGORA_CLAUDE_MIN_VERSION" "$AGORA_CLAUDE_MIN_VERSION" >&2
  fi
  return 69
}

# ---------------------------------------------------------------------------
# invoke_vendor <slug> <prompt_file> — dispatches to the vendor-specific CLI
# argument shape (spec §2 REQ-1) and applies run_sanitized uniformly, so
# every vendor is launched under both the timeout and the env strip.
# ---------------------------------------------------------------------------
invoke_vendor() {
  local slug="$1" prompt_file="$2"
  local prompt; prompt=$(cat "$prompt_file")
  case "$slug" in
    claude)
      # #2011 B1: no tools and no MCP servers (`--tools ""` +
      # `--strict-mcp-config`; probe on CC 2.1.333: the stream-json
      # system/init event listed tools [] and mcp_servers []). The prompt
      # stays positional; another option follows `--tools ""` so the prompt
      # is never read as a tool list. --enable-auto-mode is no longer passed.
      _claude_version_gate || return $?
      run_sanitized "$AGORA_TIMEOUT_SECS" "$AGORA_CLAUDE_BIN" \
        -p --model claude-opus-4-8 --tools "" --strict-mcp-config "$prompt"
      ;;
    omx)
      # omx is a plain binary, not a shell alias (spec §2 measured) — no
      # extra flag is needed.
      run_sanitized "$AGORA_TIMEOUT_SECS" "$AGORA_OMX_BIN" exec "$prompt"
      ;;
    agy)
      # #1985: no permission-bypass flag and no --mode; the prompt is the
      # value of -p. Reached only when opted in (run_reviewers checks
      # _agy_enabled); _invoke_agy runs the CLI in an empty per-attempt cwd
      # and unwraps its JSON envelope.
      _invoke_agy gemini-4-neon-high "$SCHEMA_PATH" "$prompt"
      ;;
    *) return 65 ;;
  esac
}

# ---------------------------------------------------------------------------
# agy is OFF by default (#1985). AGORA_AGY_ENABLE=1 (that exact value) opts
# in; any other value or no value leaves it off.
#
# Why off: with agy 1.5.15 in its headless default mode, no bypass flag and
# no --mode, the model was observed writing files outside its cwd, reading
# files outside its cwd and running shell commands. Turning agy on hands an
# external model those abilities over material that contains session paths.
# The empty cwd, the OLDPWD/PWD/CLAUDE* env strip and the schema copy below
# only remove passive location hints; none of them is a sandbox.
#
# The switch is read here as an ordinary shell variable. It is AGORA_-
# prefixed, so _child_env_strip removes it from every vendor child as well.
# ---------------------------------------------------------------------------
_agy_enabled() {
  [ "${AGORA_AGY_ENABLE:-}" = "1" ]
}

# ---------------------------------------------------------------------------
# _agy_remove <cwd|schema|out> <path> — delete one per-attempt path, only if
# it still matches the mktemp template it was made from (cwd: agora-agy.*,
# schema: agora-schema.*, out: agora-agyout.*). A mismatch deletes nothing
# and returns 70. `rm -rf -- "$path"` (no trailing slash, no glob) removes a
# symlink in the last path element itself, never what it points at. An empty path is a no-op.
# ---------------------------------------------------------------------------
_agy_remove() {
  local kind="$1" path="$2"
  [ -n "$path" ] || return 0
  case "$kind:$path" in
    cwd:*/agora-agy.*)       rm -rf -- "$path" ;;
    schema:*/agora-schema.*) rm -f -- "$path" ;;
    out:*/agora-agyout.*)    rm -f -- "$path" ;;
    *)
      printf '[agora] agy: per-attempt %s path failed its containment check; not deleting it\n' "$kind" >&2
      return 70
      ;;
  esac
}

# ---------------------------------------------------------------------------
# _agy_mkfile <prefix> — mktemp "${TMPDIR:-/tmp}/<prefix>.XXXXXX" and print
# its absolute (pwd -P) path. rc 70 and no output when the file cannot be
# made, is not a regular file, or the result does not match <prefix>.*.
# ---------------------------------------------------------------------------
_agy_mkfile() {
  local prefix="$1" path='' dir=''
  path=$(mktemp "${TMPDIR:-/tmp}/$prefix.XXXXXX") || return 70
  [ -n "$path" ] && [ -f "$path" ] || return 70
  dir=$(CDPATH= cd -- "$(dirname -- "$path")" && pwd -P) || return 70
  path="$dir/$(basename -- "$path")"
  case "$path" in
    */"$prefix".*) ;;
    *) return 70 ;;
  esac
  printf '%s\n' "$path"
}

# ---------------------------------------------------------------------------
# _invoke_agy <model> <schema> <prompt> — one agy attempt. The body is a
# subshell, so the `cd` and every variable stay inside the attempt; the
# caller's cwd and any relative path it holds are untouched.
#
# Per attempt, all from mktemp under ${TMPDIR:-/tmp}: a fresh empty cwd
# (agora-agy.*), a copy of <schema> (agora-schema.*) used ONLY as the
# --json-schema value, and a capture file for agy's stdout (agora-agyout.*,
# kept out of the cwd so the cwd is empty when agy starts). Failing to make
# any of them is rc 70 with agy not started; the original schema path is
# never passed instead. The cwd is checked non-empty and a directory before
# any `cd`, absolutized with `pwd -P` (a relative TMPDIR would otherwise
# resolve against the new cwd) and must match */agora-agy.* before use.
#
# Child env (agy only): OLDPWD and every name starting with CLAUDE removed,
# PWD set to the temp cwd. A `cd` alone hands the child the caller's
# directory through one of OLDPWD and PWD (measured, bash 3.2.57).
#
# Cleanup runs after every return of run_sanitized (success, failure,
# timeout). agy's rc is saved first and returned unchanged (124 included);
# a cwd or schema-copy cleanup failure (rm error) returns 70, also over 124. Not covered: a
# TERM/INT/HUP/KILL delivered to this script leaves the paths behind
# (deferred, #2011).
#
# On rc 0 the captured stdout must be exactly one top-level JSON object with
# .status == "SUCCESS" and an object .structured_output; that object is
# printed. Anything else is rc 65. `.response` is never parsed.
# ---------------------------------------------------------------------------
_invoke_agy() (
  local model="$1" schema="$2" prompt="$3"
  local cwd='' schema_copy='' out='' name='' body='' rc=0 clean=0
  local child_env=()

  # Review r1 Low 5: env(1) reads a leading NAME=VALUE word as an assignment,
  # so a resolved AGORA_AGY_BIN that contains `=` (a caller cwd such as `a=b`,
  # or such an absolute path) made env exec the next argument (`--model`)
  # instead of agy. Refused before anything is created: rc 69, handled like a
  # CLI that is not installed (reviewer: retry, then missing; judge: slot
  # failure).
  case "$AGORA_AGY_BIN" in
    *=*)
      printf '[agora] agy: AGORA_AGY_BIN resolves to a path that contains "=" (env would read it as a variable assignment); not starting agy\n' >&2
      return 69
      ;;
  esac

  cwd=$(mktemp -d "${TMPDIR:-/tmp}/agora-agy.XXXXXX") || {
    printf '[agora] agy: cannot create the per-attempt working directory; not starting agy\n' >&2
    return 70
  }
  [ -n "$cwd" ] && [ -d "$cwd" ] || {
    printf '[agora] agy: cannot create the per-attempt working directory; not starting agy\n' >&2
    return 70
  }
  cwd=$(CDPATH= cd -- "${cwd:?}" && pwd -P) || {
    printf '[agora] agy: cannot resolve the per-attempt working directory; not starting agy\n' >&2
    return 70
  }
  case "$cwd" in
    */agora-agy.*) ;;
    *)
      printf '[agora] agy: per-attempt working directory failed its containment check; not starting agy\n' >&2
      return 70
      ;;
  esac

  schema_copy=$(_agy_mkfile agora-schema) && cp -- "$schema" "$schema_copy" || {
    printf '[agora] agy: cannot create the per-attempt --json-schema copy; not starting agy (the original schema path is never passed instead)\n' >&2
    _agy_remove schema "$schema_copy" || true
    _agy_remove cwd "$cwd" || true
    return 70
  }
  out=$(_agy_mkfile agora-agyout) || {
    printf '[agora] agy: cannot create the per-attempt output capture file; not starting agy\n' >&2
    _agy_remove schema "$schema_copy" || true
    _agy_remove cwd "$cwd" || true
    return 70
  }

  child_env=(-u OLDPWD)
  while IFS= read -r name; do
    [ -n "$name" ] || continue
    child_env+=(-u "$name")
  done < <(compgen -e 2>/dev/null | grep '^CLAUDE' || true)
  child_env+=("PWD=$cwd")

  if cd -- "$cwd"; then
    run_sanitized "$AGORA_TIMEOUT_SECS" "${child_env[@]}" "$AGORA_AGY_BIN" \
      --model "$model" --output-format json --json-schema "$schema_copy" \
      -p "$prompt" > "$out" || rc=$?
    cd / || true
  else
    rc=70
  fi

  _agy_remove cwd "$cwd" || clean=70
  _agy_remove schema "$schema_copy" || clean=70
  if [ "$clean" -ne 0 ] || [ "$rc" -ne 0 ]; then
    _agy_remove out "$out" || true
    [ "$clean" -ne 0 ] && return "$clean"
    return "$rc"
  fi

  body=$(jq -c -s '
    if length == 1
       and (.[0] | type) == "object"
       and .[0].status == "SUCCESS"
       and (.[0].structured_output | type) == "object"
    then .[0].structured_output
    else empty end' "$out" 2>/dev/null) || body=''
  _agy_remove out "$out" || return 70
  [ -n "$body" ] || {
    printf '[agora] agy: output is not exactly one JSON object with status "SUCCESS" and an object structured_output\n' >&2
    return 65
  }
  printf '%s\n' "$body"
)

# ---------------------------------------------------------------------------
# _emit_vendor_stderr_tail <slug> <err_file> — F2 (review round 2): print the
# last 20 lines of a vendor's captured stderr as part of THIS script's own
# diagnostic output, so a failure's actual cause (auth, rate-limit, model
# deprecation, network) is debuggable instead of silently discarded. A
# vendor's session/hook logs can be long (omx in particular), so only the
# tail is surfaced, not the whole file.
#
# #2011 F1: the tail is vendor output, so it is printed through
# AGORA_JQ_TAIL, never raw. `jq -R` reads each line as a string (invalid UTF-8
# bytes become U+FFFD), cuts it to 500 characters (marked " [cut]"), and
# writes these characters as \uXXXX: C0 controls except the tab, DEL, C1
# controls (U+0080-U+009F), U+00AD, U+061C, U+180E, U+200B, U+200E, U+200F,
# U+2028, U+2029, the bidi embeddings/overrides (U+202A-U+202E), U+2060, the
# bidi isolates (U+2066-U+2069), U+FEFF and U+FFF9-U+FFFB. U+200C/U+200D are
# kept (joiners in ordinary text), and so are the variation selectors
# (U+FE00-U+FE0F) and tag characters (U+E0000-U+E007F): emoji sequences use
# them. If jq fails, one fixed line is printed instead of any of the tail.
# judge.sh holds the same definition for the judge's stderr tail.
# ---------------------------------------------------------------------------
AGORA_JQ_TAIL='
  def hex4: ("0123456789abcdef") as $h
    | [(. / 4096 | floor) % 16, (. / 256 | floor) % 16, (. / 16 | floor) % 16, . % 16]
    | map($h[.:. + 1]) | join("");
  def tail_bad: (. < 32 and . != 9) or (. >= 127 and . <= 159) or . == 173
    or . == 1564 or . == 6158 or . == 8203 or . == 8206 or . == 8207
    or (. >= 8232 and . <= 8238) or . == 8288 or (. >= 8294 and . <= 8297)
    or . == 65279 or (. >= 65529 and . <= 65531);
  def tail_line($n):
    (if length > $n then [.[0:$n], " [cut]"] else [., ""] end) as [$s, $mark]
    | ($s | explode | map(if tail_bad then "\\u" + hex4 else ([.] | implode) end) | join(""))
      + $mark;
  tail_line(500)
'
_emit_vendor_stderr_tail() {
  local slug="$1" err_file="$2" shown=''
  if [ -s "$err_file" ]; then
    printf '[agora] %s stderr (last 20 lines):\n' "$slug" >&2
    shown=$(tail -n 20 "$err_file" | jq -R -r "$AGORA_JQ_TAIL" 2>/dev/null) \
      || shown='[agora] (stderr tail not shown: it could not be made printable; the per-attempt log is kept)'
    printf '%s\n' "$shown" >&2
  fi
}

# ---------------------------------------------------------------------------
# call_vendor <slug> <prompt_file> <out_file> — one retry, then missing
# (spec §11). Writes <out_file> ONLY on a verified-parseable success; a
# missing vendor leaves no file at all (silent-failure avoidance: callers
# distinguish "responded" from "missing" by file existence, never by an
# empty/partial file).
#
# F2 (review round 2): each attempt's vendor stderr is captured to
# <out_dir>/<slug>.attempt-<N>.stderr.log — inside SEALED/raw/round-N/, the
# same trust boundary as the raw response itself (never under anon/). On
# success the log is removed (no noise from chatty vendors); on failure it
# is left on disk for audit AND its tail is folded into this script's own
# diagnostic stderr via _emit_vendor_stderr_tail.
# ---------------------------------------------------------------------------
call_vendor() {
  local slug="$1" prompt_file="$2" out_file="$3"
  local attempt rc tmp err_file out_dir_path
  tmp=$(mktemp)
  out_dir_path="$(dirname "$out_file")"

  for attempt in 1 2; do
    rc=0
    err_file="$out_dir_path/$slug.attempt-$attempt.stderr.log"
    invoke_vendor "$slug" "$prompt_file" > "$tmp" 2> "$err_file" || rc=$?

    if [ "$rc" -eq 124 ]; then
      printf '[agora] %s timeout on attempt %s\n' "$slug" "$attempt" >&2
      _emit_vendor_stderr_tail "$slug" "$err_file"
    elif [ "$rc" -ne 0 ]; then
      printf '[agora] %s exited %s on attempt %s\n' "$slug" "$rc" "$attempt" >&2
      _emit_vendor_stderr_tail "$slug" "$err_file"
    elif ! jq -e . "$tmp" >/dev/null 2>&1; then
      printf '[agora] %s returned unparsable output on attempt %s\n' "$slug" "$attempt" >&2
      _emit_vendor_stderr_tail "$slug" "$err_file"
      rc=65
    else
      # Success is written to the final path ONLY after the response has
      # been confirmed valid JSON — never before the check is settled.
      rm -f "$err_file"
      mv "$tmp" "$out_file"
      return 0
    fi

    [ "$attempt" -eq 1 ] && printf '[agora] %s retry\n' "$slug" >&2
  done

  rm -f "$tmp"
  printf '[agora] %s missing after retry\n' "$slug" >&2
  return 1
}

# ---------------------------------------------------------------------------
# run_reviewers --session-dir <dir> --round <N> --prompt-file <file>
# Fans out call_vendor to all three vendors in parallel, then aborts the
# round (exit 3) once two or more are missing (spec §11: a single opinion is
# not a consensus process).
# ---------------------------------------------------------------------------
run_reviewers() {
  local dir='' round='' prompt_file=''
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --session-dir) dir="$2";         shift 2 ;;
      --round)       round="$2";       shift 2 ;;
      --prompt-file) prompt_file="$2"; shift 2 ;;
      *) printf 'reviewers.sh: unknown option %s\n' "$1" >&2; return 64 ;;
    esac
  done
  [ -n "$dir" ] && [ -n "$round" ] && [ -n "$prompt_file" ] || {
    printf 'reviewers.sh: --session-dir, --round and --prompt-file are required\n' >&2
    return 64
  }

  local out_dir="$dir/SEALED/raw/round-$round"
  mkdir -p "$out_dir"

  local pids=() slugs=(claude omx agy) slug missing=0
  if _agy_enabled; then
    printf '[agora] WARNING: agy reviewer enabled (AGORA_AGY_ENABLE=1) for round %s: agy can write, read and run shell commands outside its empty per-attempt cwd; the empty cwd and env strip are not a sandbox\n' "$round" >&2
  fi
  for slug in "${slugs[@]}"; do
    # Off by default (_agy_enabled): agy is never started, gets no retry and
    # counts as missing, so the round needs both claude and omx.
    if [ "$slug" = agy ] && ! _agy_enabled; then
      printf '[agora] agy reviewer disabled by default (opt in with AGORA_AGY_ENABLE=1); counted as missing for round %s\n' "$round" >&2
      missing=$(( missing + 1 ))
      continue
    fi
    call_vendor "$slug" "$prompt_file" "$out_dir/$slug.json" &
    pids+=("$!")
  done

  local i
  for i in "${!pids[@]}"; do
    wait "${pids[$i]}" || missing=$(( missing + 1 ))
  done

  if [ "$missing" -ge 2 ]; then
    printf '[agora] 2 or more reviewers missing (%s) — aborting round %s\n' "$missing" "$round" >&2
    return 3
  fi
  printf '[agora] round %s reviewers: %s responded\n' "$round" "$(( 3 - missing ))" >&2
  return 0
}

main() {
  case "${1:---help}" in
    --run) shift; run_reviewers "$@" ;;
    --help | -h)
      cat <<'USAGE'
Usage:
  reviewers.sh --run --session-dir <dir> --round <N> --prompt-file <file>
USAGE
      ;;
    *) printf 'reviewers.sh: unknown option %s\n' "$1" >&2; return 64 ;;
  esac
}

main "$@"
