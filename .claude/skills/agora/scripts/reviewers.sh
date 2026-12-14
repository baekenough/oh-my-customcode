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
# INT/TERM handling (#2020 item 6). Without it, a SIGINT/SIGTERM sent to this
# script left the vendor CLI, its grandchildren and the timeout watchdog
# running: run_with_timeout starts each of them under job control (`set -m`),
# so each sits in its OWN process group, and a signal to this script's group
# never reaches them. Measured on bash 3.2.57 / macOS:
#   - gtimeout makes itself a process-group leader (pgid == pid) and forwards
#     TERM to its child, with or without `set -m` in the caller;
#   - a trapped TERM interrupts `wait` immediately, but is DEFERRED while a
#     foreground subshell runs (`( ... )`, so the agy attempt below) — which is
#     why the trap lives in the main shell and kills by process-tree walk
#     rather than waiting for the foreground work to return;
#   - a script started as an async job of a non-interactive shell has SIGINT
#     ignored on entry, and an ignored signal cannot be trapped, so INT
#     handling only works when the script is started the usual way.
#
# On INT (exit 130) or TERM (exit 143) the main shell:
#   1. walks the process table (`ps`) for every descendant of this shell, plus
#      every process group registered by run_with_timeout (a grandchild whose
#      parent already died is no longer a descendant, but still has its pgid),
#   2. sends TERM to those pids and to every process group other than this
#      script's own (so the script never signals itself, nor its caller),
#   3. re-checks every 0.1 s for AGORA_KILL_GRACE_SECS (default 2) and sends KILL to
#      whatever is left,
#   4. removes the per-attempt temp paths recorded with _agora_note (agy cwd,
#      schema copy, capture file, mktemp result files),
#   5. exits; the EXIT trap removes the registry directory.
# A second signal while this runs is ignored, so it cannot cut the cleanup
# short. Exit codes 64-70 are used by the skill and are not reused here.
#
# The registry is a private `mktemp -d` directory (agora-reg.*). It is a plain
# shell variable, never exported, and every AGORA_* name is stripped from the
# vendor environment anyway. Not covered: SIGKILL of this script, and SIGHUP.
# ---------------------------------------------------------------------------
_agora_who='agora script'
_agora_reg=''
_agora_tp=''
_agora_tg=''

_agora_reg_init() {
  _agora_reg=$(mktemp -d "${TMPDIR:-/tmp}/agora-reg.XXXXXX" 2>/dev/null) || { _agora_reg=''; return 0; }
  # Absolute, so a later `cd` (the agy attempt) cannot change what it names.
  _agora_reg=$(CDPATH='' cd -- "$_agora_reg" 2>/dev/null && pwd -P) || _agora_reg=''
  return 0
}

# _agora_reg_add / _agora_reg_del <pid> — a backgrounded child (its pid is its
# process-group id under job control) is registered while it runs.
_agora_reg_add() {
  if [ -n "$_agora_reg" ]; then : > "$_agora_reg/g.$1" 2>/dev/null || true; fi
  return 0
}
_agora_reg_del() {
  if [ -n "$_agora_reg" ]; then rm -f -- "$_agora_reg/g.$1" 2>/dev/null || true; fi
  return 0
}

# _agora_note <kind> <path> — record a per-attempt temp path (kind: cwd,
# schema, out as in _agy_remove, or tmp for a mktemp result file) so the
# signal handler can remove it. A path that is already gone is a no-op there.
_agora_note() {
  local entry=''
  [ -n "$_agora_reg" ] || return 0
  entry=$(mktemp "$_agora_reg/a.XXXXXX" 2>/dev/null) || return 0
  printf '%s %s\n' "$1" "$2" > "$entry" 2>/dev/null || true
  return 0
}

# _agora_ps_targets <pids> <pgids> — sets _agora_tp / _agora_tg to the live
# (non-zombie) pids and foreign process groups to signal: every descendant of
# this shell, every given pid still alive, and every process in a given group.
# The snapshot `ps` is written to a file and runs as a DIRECT child of this shell
# (a redirection forks no subshell), so the only row to leave out is a `ps`
# whose parent is this shell; a vendor or descendant that merely has a command
# name ending in `ps` is never hidden (#2020 review L1). This script's own
# group is excluded as well.
_agora_ps_targets() {
  local snap='' out='' kind='' id='' ok=1
  _agora_tp=''
  _agora_tg=''
  if [ -n "$_agora_reg" ]; then
    snap="$_agora_reg/ps.snap"
  else
    snap=$(mktemp "${TMPDIR:-/tmp}/agora-ps.XXXXXX" 2>/dev/null) || return 0
  fi
  ps -A -o pid= -o ppid= -o pgid= -o stat= -o comm= > "$snap" 2>/dev/null || ok=0
  if [ "$ok" -eq 1 ]; then
    out=$(awk -v root="$$" -v gp="$1" -v gg="$2" '
    BEGIN {
      n = split(gp, a, " "); for (i = 1; i <= n; i++) kp[a[i]] = 1
      n = split(gg, a, " "); for (i = 1; i <= n; i++) kg[a[i]] = 1
    }
    {
      c++; pid[c] = $1; ppid[c] = $2; pg[c] = $3; st[c] = substr($4, 1, 1); cm[c] = $5
      if ($1 == root) selfpg = $3
    }
    END {
      if (selfpg == "") exit
      mark[root] = 1
      do {
        ch = 0
        for (i = 1; i <= c; i++)
          if (!(pid[i] in mark) && (ppid[i] in mark)) { mark[pid[i]] = 1; ch = 1 }
      } while (ch)
      for (i = 1; i <= c; i++) {
        if (st[i] == "Z" || pid[i] == root) continue
        if (cm[i] ~ /(^|\/)ps$/ && ppid[i] == root) continue
        if (((pid[i] in mark) || (pid[i] in kp)) && !(pid[i] in sp)) { sp[pid[i]] = 1; print "P", pid[i] }
        if (pg[i] != selfpg && pg[i] > 1 && ((pid[i] in mark) || (pg[i] in kg)) && !(pg[i] in sg)) {
          sg[pg[i]] = 1; print "G", pg[i]
        }
      }
    }' "$snap" 2>/dev/null) || out=''
  fi
  rm -f -- "$snap" 2>/dev/null || true
  while read -r kind id; do
    case "$kind" in
      P) _agora_tp="$_agora_tp $id" ;;
      G) _agora_tg="$_agora_tg $id" ;;
    esac
  done <<< "$out"
  return 0
}

_agora_send() {
  local id=''
  for id in $_agora_tp; do kill -"$1" "$id" 2>/dev/null || true; done
  for id in $_agora_tg; do kill -"$1" -- "-$id" 2>/dev/null || true; done
  return 0
}

_agora_kill_tree() {
  local grace="${AGORA_KILL_GRACE_SECS:-2}" ticks=0 max=0 f='' groups='' p='' g=''
  case "$grace" in
    '' | *[!0-9]*) grace=2 ;;
  esac
  max=$(( grace * 10 ))
  if [ -n "$_agora_reg" ]; then
    for f in "$_agora_reg"/g.*; do
      [ -e "$f" ] || continue
      groups="$groups ${f##*/g.}"
    done
  fi
  _agora_ps_targets '' "$groups"
  [ -n "$_agora_tp$_agora_tg" ] || return 0
  while :; do
    _agora_send TERM
    [ "$ticks" -lt "$max" ] || break
    sleep 0.1
    ticks=$(( ticks + 1 ))
    p="$_agora_tp"
    g="$_agora_tg$groups"
    _agora_ps_targets "$p" "$g"
    [ -n "$_agora_tp$_agora_tg" ] || return 0
  done
  _agora_send KILL
  return 0
}

_agora_sweep_paths() {
  local f='' line='' kind='' path=''
  [ -n "$_agora_reg" ] || return 0
  for f in "$_agora_reg"/a.*; do
    [ -f "$f" ] || continue
    while IFS= read -r line || [ -n "$line" ]; do
      kind="${line%% *}"
      path="${line#* }"
      [ -n "$path" ] || continue
      case "$kind" in
        # A tmp entry is only ever a mktemp result (tmp.XXXX); any other basename
        # is refused without deleting anything, like the containment checks of
        # _agy_remove for the other kinds.
        tmp)
          case "${path##*/}" in
            tmp.?*) rm -f -- "$path" 2>/dev/null || true ;;
          esac
          ;;
        *) _agy_remove "$kind" "$path" 2>/dev/null || true ;;
      esac
    done < "$f"
  done
  return 0
}

# _agora_on_signal <exit code> <INT|TERM>
_agora_on_signal() {
  trap '' INT TERM
  _agora_kill_tree
  _agora_sweep_paths
  printf '[agora] %s: interrupted by SIG%s; vendor processes terminated, per-attempt temp paths removed\n' \
    "$_agora_who" "$2" >&2
  exit "$1"
}

_agora_on_exit() {
  case "$_agora_reg" in
    */agora-reg.*) rm -rf -- "$_agora_reg" 2>/dev/null || true ;;
  esac
  _agora_reg=''
}

# _agora_install_traps <script name> — called by `--run` only, so --help and
# --model-for-round create nothing and install nothing.
_agora_install_traps() {
  _agora_who="$1"
  _agora_reg_init
  trap '_agora_on_signal 130 INT' INT
  trap '_agora_on_signal 143 TERM' TERM
  trap '_agora_on_exit' EXIT
}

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
  local restore_job_control=0 pid='' watcher='' rc=0
  case $- in
    *m*) ;;
    *) set -m; restore_job_control=1 ;;
  esac

  # #2020 item 6: both branches run the command in the BACKGROUND and `wait`,
  # so a trapped INT/TERM interrupts the `wait` at once (a foreground
  # `gtimeout` would defer the trap until it returned) and the registry below
  # always names the live process group (job control gives the background
  # command its own group: pgid == pid). A group that is still registered when
  # a signal arrives is killed by _agora_on_signal; an entry is removed as soon
  # as its `wait` returns, so a finished command's pid is never signalled.
  if [ "${AGORA_FORCE_TIMEOUT_FALLBACK:-0}" != "1" ] && command -v gtimeout >/dev/null 2>&1; then
    gtimeout "$secs" "$@" &
    pid=$!
    _agora_reg_add "$pid"
    # 2>/dev/null: job-control "Terminated" notice of a signal-killed job.
    wait "$pid" 2>/dev/null || rc=$?
    _agora_reg_del "$pid"
    [ "$restore_job_control" -eq 1 ] && set +m
    return "$rc"
  fi

  "$@" &
  pid=$!
  _agora_reg_add "$pid"
  # Negative PID targets the whole process group (job-control-assigned pgid
  # == the group leader's pid), so grandchildren the command forks are
  # reaped too, not just the direct child.
  ( sleep "$secs"; kill -TERM -- "-$pid" 2>/dev/null ) &
  watcher=$!
  _agora_reg_add "$watcher"

  wait "$pid" 2>/dev/null || rc=$?
  # F1 (review round 3, measured): tear the watchdog down by PROCESS GROUP —
  # `kill -TERM "$watcher"` reaches only the subshell and orphans its `sleep`
  # for the full AGORA_TIMEOUT_SECS (one leaked `sleep` per completed call
  # before the fix). Safe under `set -m`: pgid(watcher) == pid(watcher) !=
  # pgid(this script), and $watcher is still an unreaped child here, so its
  # pid/group cannot have been recycled before the `wait` below.
  kill -TERM -- "-$watcher" 2>/dev/null || true
  wait "$watcher" 2>/dev/null || true
  _agora_reg_del "$pid"
  _agora_reg_del "$watcher"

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
# a cwd or schema-copy cleanup failure (rm error) returns 70, also over 124.
# A TERM/INT delivered to the script is covered by _agora_on_signal, which
# removes the three paths (each is recorded with _agora_note as it is made);
# HUP/KILL still leave them behind.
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
  _agora_note cwd "$cwd"

  schema_copy=$(_agy_mkfile agora-schema) && cp -- "$schema" "$schema_copy" || {
    printf '[agora] agy: cannot create the per-attempt --json-schema copy; not starting agy (the original schema path is never passed instead)\n' >&2
    _agy_remove schema "$schema_copy" || true
    _agy_remove cwd "$cwd" || true
    return 70
  }
  _agora_note schema "$schema_copy"
  out=$(_agy_mkfile agora-agyout) || {
    printf '[agora] agy: cannot create the per-attempt output capture file; not starting agy\n' >&2
    _agy_remove schema "$schema_copy" || true
    _agy_remove cwd "$cwd" || true
    return 70
  }
  _agora_note out "$out"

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
  _agora_note tmp "$tmp"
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
    --run) shift; _agora_install_traps reviewers.sh; run_reviewers "$@" ;;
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
