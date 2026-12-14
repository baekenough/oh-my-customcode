#!/usr/bin/env bash
# judge.sh — separate-process judge with per-round model rotation.
# Spec: docs/superpowers/plans/2026-08-15-agora-anonymous-consensus-design.md §3 §8 §11
#
# This script receives ONLY the anonymous bundle path. It accepts no path to
# any other session material, neither as an argument nor through the
# environment — the judge process has no route back to who said what.
set -uo pipefail

# #1996 #1: `CDPATH= cd --` so an exported CDPATH can neither redirect the
# lookup nor make `cd` print the directory (a relative call such as
# `bash scripts/judge.sh` otherwise captured two lines here).
SCRIPT_DIR="$(CDPATH= cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)"
# AGORA_VERDICT_SCHEMA points this script at a substitute schema path. Unset —
# which is every non-test invocation — it resolves to the file shipped next to
# this script, byte-for-byte the previous behaviour. Same override convention
# as AGORA_CLAUDE_BIN / AGORA_AGY_BIN / AGORA_TIMEOUT_SECS /
# AGORA_FORCE_TIMEOUT_FALLBACK below: a test that needs to exercise the
# "schema unreadable" path points this at a path that does not exist, instead
# of moving the real tracked file aside and hoping its `finally` runs.
VERDICT_SCHEMA="${AGORA_VERDICT_SCHEMA:-$SCRIPT_DIR/verdict-schema.json}"

AGORA_CLAUDE_BIN="${AGORA_CLAUDE_BIN:-claude}"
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
# variable from the judge CLI's environment.
#
# The header above claims this script accepts no route back to who said what
# "neither as an argument nor through the environment". Argv was guarded; the
# environment was not. What agora.sh does not pass is beside the point — the
# OPERATOR's shell exports reach this process anyway. Measured: with
# AGORA_OUTPUT_ROOT set in the invoking shell, that value is inherited
# straight through into the judge CLI, and the session tree it names holds
# the sealed label-to-vendor record one glob below. That is the whole
# anonymity property, handed over by inheritance.
#
# Prefix rule rather than a hardcoded name list, deliberately: a name list
# leaks silently the day someone adds AGORA_SOMETHING_NEW, whereas the prefix
# fails CLOSED — a new variable is stripped unless someone argues it back in.
# Nothing outside the prefix is touched, so PATH, HOME, the judge CLI's own
# auth tokens and proxy settings all survive; `env -i` would leave it unable
# to authenticate at all.
#
# Read time and pass time are separate: the config reads above have already
# happened, so this script goes on using AGORA_CLAUDE_BIN, AGORA_TIMEOUT_SECS
# and AGORA_VERDICT_SCHEMA as ordinary shell variables. Only the CHILD's copy
# is removed, which is why test-injected configuration still works.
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

# spec REQ-3 rotation roster: three slots, disjoint from the reviewer
# roster by model (reviewers.sh uses claude-opus-4-8 and gemini-4-neon-high).
JUDGE_ROTATION=(
  'claude:claude-opus-5-5'
  'agy:claude-sonnet-5-5-high'
  'agy:gpt-oss-120b-medium'
)

# ---------------------------------------------------------------------------
# judge_model_for_round <round> [offset] — R1/R2/R3 fixed, R4+ cycles; an
# offset advances to the next rotation slot (used for judge failover).
# ---------------------------------------------------------------------------
judge_model_for_round() {
  local round="$1" offset="${2:-0}"
  local n=${#JUDGE_ROTATION[@]}
  local idx=$(( (round - 1 + offset) % n ))
  printf '%s\n' "${JUDGE_ROTATION[$idx]}"
}

# ---------------------------------------------------------------------------
# judge_prompt <anon_file> <model_id> — assembles the judge's instructions.
# Only the anonymous bundle's own content is ever embedded here — no path or
# reference to any other session material.
# ---------------------------------------------------------------------------
judge_prompt() {
  local anon_file="$1" model_id="$2"
  cat <<PROMPT
당신은 익명 리뷰 합의 절차의 심판입니다.

입력은 아래 익명 번들 JSON 뿐입니다. 리뷰어는 A/B/C 라벨로만 식별되며,
라벨이 어떤 도구·모델에 대응하는지는 알 수 없고 추측해서도 안 됩니다.
참여 인원은 reviewers 배열의 길이와 같습니다 — 배열에 없는 라벨의 침묵을
유의미한 신호로 해석하지 마십시오.

수행할 일은 세 가지입니다.
1. 리뷰어 의견을 평가하여 consensus 와 verdict 를 판정합니다.
2. 다음 라운드 의제(agenda)를 설정합니다.
3. 재작성된 통합 초안(draft)을 제시합니다.

출력은 아래 JSON 스키마를 정확히 따르는 JSON 객체 하나여야 하며,
"judge" 필드에는 "$model_id" 를 그대로 넣습니다. 다른 텍스트를 덧붙이지 마십시오.

$(cat "$VERDICT_SCHEMA")

--- 익명 번들 ---
$(cat "$anon_file")
PROMPT
}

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
# Kept self-contained here (not shared with reviewers.sh) matching this
# directory's existing convention of scripts that do not import one another.
# Same construction and same measured fix as reviewers.sh's run_with_timeout:
# on timeout, kills the WHOLE PROCESS GROUP of the backgrounded command, not
# just its direct PID — a judge CLI that forks a grandchild is not left
# running after this function reports it as timed out. Getting a process
# group at all requires job control (`set -m`); scoped strictly to this
# function so the rest of the script is unaffected. AGORA_FORCE_TIMEOUT_FALLBACK=1
# is a test-only switch that forces the wait-based fallback branch even when
# gtimeout is installed, so both branches can be exercised deterministically.
# Returns 124 on timeout, otherwise the command's own exit code.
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
# on whatever `claude` a shell would find. Same code as reviewers.sh (this
# directory's scripts do not import one another).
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
# otherwise. run_judge handles 69 like any failed slot and advances the
# rotation.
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
# invoke_judge <model_id> <prompt> — dispatches to the vendor-specific CLI
# argument shape, applying run_sanitized uniformly so the judge runs under
# both the timeout and the env strip. argv carries only the prompt string
# (itself built from nothing but the anonymous bundle) — no session path, no
# material beyond the bundle itself.
#
# No branch passes a permission-bypass flag, and this is not a
# missed flag: the judge's only legitimate input is the anonymous bundle
# (--anon-file, turned into argv above), and a bypass flag would let the
# judge CLI touch the filesystem without prompting — what this skill's
# sealing exists to deny (the sealed mapping directory holds the
# label-to-vendor record the judge must never read). For claude the reason is
# now moot: since #2011 B1 the claude judge runs with `--tools ""
# --strict-mcp-config`, and the B1 probe (CC 2.1.333, stream-json system/init
# event) listed tools [] and mcp_servers [], so it has no file-reading tool.
# False for agy: agy in its headless default mode reads, writes and runs shell
# commands with no flag at all (#1985), so agy slots run only when opted in
# (AGORA_AGY_ENABLE=1, see _agy_enabled). reviewers.sh passes agy no bypass
# flag either, and since #2011 B1 neither script passes claude
# --enable-auto-mode: both claude calls run with `--tools ""
# --strict-mcp-config` behind _claude_version_gate.
# Reviewers need no filesystem access: attachments are inlined into their
# prompt (agora.sh build_reviewer_prompt).
#
# Named in prose, never as a path literal, and not by accident: a source
# guard in tests/unit/skills/agora-scripts.test.ts asserts this file
# contains no spelling of that directory at all. The guard is the cheap
# deterministic proof of the paragraph above — code that never names the
# location cannot be assembling a route to it — so describing the
# directory is fine while writing its path is a test failure. Do not
# "clarify" this comment by substituting the concrete path back in.
#
# Operational consequence, so a future session does not "fix" this by
# adding the flag: in an environment where the judge CLI would otherwise
# block on a permission prompt, that attempt times out under
# AGORA_TIMEOUT_SECS (rc=124, handled in run_judge below) and the 3-slot
# rotation (spec REQ-3, judge_model_for_round) advances to the next model;
# exhausting all three slots is exit 4 (run_judge, "every rotation model
# failed"). If the judge keeps failing for this reason, the fix is to check
# the CLI's own permission state (e.g. run it once interactively to grant
# whatever it needs) — never to add the bypass flag here.
# ---------------------------------------------------------------------------
invoke_judge() {
  local model_id="$1" prompt="$2"
  local cli="${model_id%%:*}" model="${model_id#*:}"
  case "$cli" in
    claude)
      # #2011 B1: no tools and no MCP servers, same argv shape as the claude
      # reviewer (reviewers.sh invoke_vendor). The prompt stays positional;
      # another option follows `--tools ""` so the prompt is never read as a
      # tool list. A refused version gate (69) is a failed slot.
      _claude_version_gate || return $?
      run_sanitized "$AGORA_TIMEOUT_SECS" "$AGORA_CLAUDE_BIN" \
        -p --model "$model" --tools "" --strict-mcp-config "$prompt"
      ;;
    agy)
      # #1985: the prompt is the value of -p (it used to trail a bare -p and
      # agy rejected the argv). Reached only when opted in (run_judge skips
      # agy slots unless _agy_enabled).
      _invoke_agy "$model" "$VERDICT_SCHEMA" "$prompt"
      ;;
    *) return 65 ;;
  esac
}

# ---------------------------------------------------------------------------
# agy is OFF by default (#1985). AGORA_AGY_ENABLE=1 (that exact value) opts
# in; any other value or no value leaves it off, and run_judge then skips
# both agy rotation slots, so every round tries the claude slot alone.
#
# Why off: with agy 1.5.15 in its headless default mode, no bypass flag and
# no --mode, the model was observed writing files outside its cwd, reading
# files outside its cwd and running shell commands. Turning agy on hands an
# external model those abilities over material that contains session paths.
# The empty cwd, the OLDPWD/PWD/CLAUDE* env strip and the schema copy below
# only remove passive location hints; none of them is a sandbox.
#
# The switch is read here as an ordinary shell variable. It is AGORA_-
# prefixed, so _child_env_strip removes it from the judge child as well.
# The helpers below are kept self-contained (same code as reviewers.sh),
# matching this directory's convention of scripts that do not import one
# another.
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
# _invoke_agy <model> <schema> <prompt> — one agy judge attempt. The body is
# a subshell, so the `cd` and every variable stay inside the attempt: a
# persistent `cd` would break a relative --out-file. (run_judge now runs
# invoke_judge as a background job and `wait`s for it, #2020 item 6; the
# subshell stays for the same reason.)
#
# Per attempt, all from mktemp under ${TMPDIR:-/tmp}: a fresh empty cwd
# (agora-agy.*), a copy of <schema> (agora-schema.*) used ONLY as the
# --json-schema value (validate_verdict and judge_prompt keep reading the
# original VERDICT_SCHEMA), and a capture file for agy's stdout
# (agora-agyout.*, kept out of the cwd so the cwd is empty when agy starts).
# Failing to make any of them is rc 70 with agy not started; the original
# schema path is never passed instead. The cwd is checked non-empty and a
# directory before any `cd`, absolutized with `pwd -P` (a relative TMPDIR
# would otherwise resolve against the new cwd) and must match */agora-agy.*
# before use.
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
# _emit_judge_stderr_tail <model_id> <err_file> — mirrors reviewers.sh's
# _emit_vendor_stderr_tail: fold the last lines of a failed judge's own
# stderr into this script's diagnostic output instead of discarding it, so
# the actual cause (auth, rate-limit, model deprecation, timeout) is
# debuggable.
#
# #2011 F1: the tail is judge CLI output, so it is printed through
# AGORA_JQ_TAIL, never raw. `jq -R` reads each line as a string (invalid UTF-8
# bytes become U+FFFD), cuts it to 500 characters (marked " [cut]"), and
# writes these characters as \uXXXX: C0 controls except the tab, DEL, C1
# controls (U+0080-U+009F), U+00AD, U+061C, U+180E, U+200B, U+200E, U+200F,
# U+2028, U+2029, the bidi embeddings/overrides (U+202A-U+202E), U+2060, the
# bidi isolates (U+2066-U+2069), U+FEFF and U+FFF9-U+FFFB. U+200C/U+200D are
# kept (joiners in ordinary text), and so are the variation selectors
# (U+FE00-U+FE0F) and tag characters (U+E0000-U+E007F): emoji sequences use
# them. If jq fails, one fixed line is printed instead of any of the tail.
# Same definition as reviewers.sh.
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
_emit_judge_stderr_tail() {
  local model_id="$1" err_file="$2" shown=''
  if [ -s "$err_file" ]; then
    printf '[agora] judge %s stderr (last 20 lines):\n' "$model_id" >&2
    shown=$(tail -n 20 "$err_file" | jq -R -r "$AGORA_JQ_TAIL" 2>/dev/null) \
      || shown='[agora] (stderr tail not shown: it could not be made printable; the per-attempt log is kept)'
    printf '%s\n' "$shown" >&2
  fi
}

# ---------------------------------------------------------------------------
# validate_verdict <file> — spec §8: `jq -e .` (the caller's syntactic-JSON
# check) only proves the response IS json; it does not prove the response
# HAS the right shape. A response can be syntactically valid and still be
# missing a required field, or carry an enum typo (verdict: "MERGE") that
# would flow straight into Task 1's decide_stop and silently compare false
# forever. The required-field list, the declared TYPES and the enum values
# are all read FROM verdict-schema.json itself — never hardcoded here — so
# this cannot drift from the schema file the same way anonymize.sh's
# fingerprint guard reads its own banned-pattern constant directly instead
# of duplicating it.
#
# F1 (review round 3, measured): presence + enums alone let a WRONG-TYPED
# field through. A judge returning `"agenda": "1. 단일 의제"` (string where
# the schema declares an array) passed every check here and was written to
# verdict/round-N.json. agora.sh's run_round then reads it back next round
# and runs `jq '. + $extra'`, which dies with `string and array cannot be
# added`; the rc is discarded by the `agenda=$(...)` assignment, so agenda
# collapses to empty, build_reviewer_prompt renders a BLANK agenda section,
# and all three vendors are invoked and billed before anonymize.sh's later
# `--agenda ''` finally surfaces the problem. That is precisely the failure
# agora.sh's own --extra-agenda pre-check exists to prevent — but that guard
# only covers USER input into that slot, and the judge's own output lands in
# the same slot with no equivalent guard. This closes it at the source.
#
# Nested levels: the checks above only covered the top level, so
# `unresolved[].positions: 3`, `severity: "SEVERE"` or `agenda: [1]` passed
# and later aborted agora.sh's gate display or report join. Every array
# property whose schema declares `items` is now walked recursively: each item
# must have the declared type, carry every required field (non-null), match
# each declared property type and stay inside each declared enum.
#
# Unknown keys are not a rejection. They are STRIPPED after validation
# succeeded: the allowed key sets are the keys of the schema's `.properties`
# (top level) and of `.properties.<array property>.items.properties` (items),
# read from the schema file, never hardcoded. This function does not read the
# schema's `additionalProperties`; there it is documentation for the judge
# (judge_prompt embeds the schema file) and the --json-schema constraint for
# agy. A harmless extra key therefore costs no rotation slot, but it never
# reaches the verdict file. Because items are checked as objects before
# anything is stripped, the strip never runs on a non-object item.
#
# Exactly one document (F6): `jq -e .` accepts a stream of several JSON
# documents, and the type check then read the stream as a multi-line `type`
# result and failed by accident with a misleading message. The first check
# now counts the documents (`jq -n '[inputs] | length'`) and rejects anything
# but one, naming the count.
#
# Enum values at the top level are compared EXACTLY against the schema's enum
# with jq (F1). The earlier `grep -qxF` over a newline-joined value matched if
# ANY line equalled an enum value (so "SPLIT\nUNANIMOUS" passed), and an empty
# string was skipped by an `-n` test. Both now fail.
#
# Every rejected value that is echoed to stderr (top-level enum, nested
# type/enum messages) and every stripped key name is escaped by the `esc`
# definition in _JQ_ESC: jq `tojson` escapes C0 controls and DEL, and `esc`
# additionally writes C1 controls (U+0080-U+009F), U+00AD, U+061C, U+180E,
# U+200B, U+200E, U+200F, U+2028, U+2029, the bidi controls (U+202A-U+202E,
# U+2066-U+2069), U+2060, U+FEFF and U+FFF9-U+FFFB as \uXXXX (#2011 F2 and
# review r1 Low 3; `tojson` leaves all of these as they are), after cutting
# the value to a fixed length. U+200C/U+200D, the variation selectors
# (U+FE00-U+FE0F) and the tag characters (U+E0000-U+E007F) are kept: ordinary
# text and emoji sequences use them. agora.sh
# holds the same character set in AGORA_JQ_CLEAN, where those characters are
# removed instead of escaped, for the gate and report.
#
# Prints every rejection reason to stderr; returns 0 only when the output is
# exactly one JSON document, every required field is present (and non-null),
# every field's value matches the type the schema declares for it, and every
# enum value it carries is one of the schema's allowed values, at the top
# level and in every item. On success with unknown keys it names them on
# stderr and rewrites <file> through a second temp file.
# ---------------------------------------------------------------------------
_JQ_ESC='
  def hex4: ("0123456789abcdef") as $h
    | [(. / 4096 | floor) % 16, (. / 256 | floor) % 16, (. / 16 | floor) % 16, . % 16]
    | map($h[.:. + 1]) | join("");
  def esc($n):
    (if type == "string" then .[0:$n] | tojson | .[1:-1] else (tojson | .[0:$n]) end)
    | explode
    | map(if (. >= 128 and . <= 159) or . == 173 or . == 1564 or . == 6158
             or . == 8203 or . == 8206 or . == 8207 or (. >= 8232 and . <= 8238)
             or . == 8288 or (. >= 8294 and . <= 8297) or . == 65279
             or (. >= 65529 and . <= 65531)
          then "\\u" + hex4 else ([.] | implode) end)
    | join("");
  def qesc($n): if type == "string" then "\"" + esc($n) + "\"" else esc($n) end;
'
validate_verdict() {
  local file="$1"
  local reasons=() key val want got enum_field r nested doc_n

  # Exactly one JSON document (F6); anything else stops here with one reason.
  doc_n=$(jq -n '[inputs] | length' "$file" 2>/dev/null) || doc_n=0
  if [ "$doc_n" != 1 ]; then
    printf '[agora] verdict schema violation: output must be exactly one JSON document, found %s\n' "$doc_n" >&2
    return 1
  fi

  while IFS= read -r key; do
    [ -n "$key" ] || continue
    if ! jq -e --arg k "$key" 'has($k) and (.[$k] != null)' "$file" >/dev/null 2>&1; then
      reasons+=("missing required field: $key")
    fi
  done < <(jq -r '.required[]' "$VERDICT_SCHEMA")

  # Type check, driven entirely by the schema's own .properties[].type.
  # jq's `type` yields exactly the JSON Schema primitive names (object,
  # array, string, number, boolean, null), so the comparison is direct.
  # Absent and null values are skipped here: every property in this schema
  # is also in .required, so the loop above already reports them, and
  # reporting the same defect twice would only add noise. Properties whose
  # `type` is not a plain string (e.g. a ["string","null"] union) are
  # skipped rather than guessed at, so a future schema edit degrades to
  # "not type-checked" instead of to a false rejection.
  while IFS=$'\t' read -r key want; do
    [ -n "$key" ] && [ -n "$want" ] || continue
    got=$(jq -r --arg k "$key" 'if has($k) then (.[$k] | type) else "absent" end' "$file" 2>/dev/null)
    case "$got" in absent | null) continue ;; esac
    if [ "$got" != "$want" ]; then
      reasons+=("field $key: expected $want, got $got")
    fi
  done < <(jq -r '
    .properties | to_entries[]
    | select(.value.type | type == "string")
    | "\(.key)\t\(.value.type)"' "$VERDICT_SCHEMA")

  # Exact comparison in jq. An absent or null field is skipped here: the
  # required-field loop above already reports it.
  for enum_field in consensus verdict; do
    if jq -e --arg f "$enum_field" --slurpfile sch "$VERDICT_SCHEMA" \
      '.[$f] as $v | ($v == null) or ($sch[0].properties[$f].enum | any(. == $v))' \
      "$file" >/dev/null 2>&1; then
      continue
    fi
    val=$(jq -r --arg f "$enum_field" "$_JQ_ESC"'.[$f] | esc(60)' "$file" 2>/dev/null) || val='?'
    reasons+=("invalid $enum_field: $val")
  done

  # Nested check. Only array-typed top-level fields are walked; a top-level
  # field of the wrong type is already reported above and is skipped here.
  # Fail closed: a jq failure here is a rejection, never a silent pass.
  nested=$(jq -r --slurpfile sch "$VERDICT_SCHEMA" "$_JQ_ESC"'
    def chk($v; $s; $p):
      ( if (($s.type | type) == "string") and (($v | type) != $s.type)
          then "\($p): expected \($s.type), got \($v | type)"
        elif (($s.enum | type) == "array") and (($s.enum | any(. == $v)) | not)
          then "\($p): invalid value \($v | qesc(60))"
        else empty end ),
      ( if ($s.type == "object") and (($v | type) == "object") then
          ( ($s.required // [])[] as $k
            | select((($v | has($k)) | not) or ($v[$k] == null))
            | "\($p).\($k): missing required field" ),
          ( ($s.properties // {}) | to_entries[] as $e
            | select(($v | has($e.key)) and ($v[$e.key] != null))
            | chk($v[$e.key]; $e.value; "\($p).\($e.key)") )
        elif ($s.type == "array") and (($v | type) == "array") and (($s.items | type) == "object") then
          ( $v | to_entries[] as $it | chk($it.value; $s.items; "\($p)[\($it.key)]") )
        else empty end );
    . as $doc
    | ($sch[0].properties // {}) | to_entries[] as $e
    | select((($e.value.items | type) == "object") and (($doc[$e.key] | type) == "array"))
    | $doc[$e.key] | to_entries[] as $it
    | chk($it.value; $e.value.items; "\($e.key)[\($it.key)]")' "$file" 2>/dev/null) \
    || reasons+=("could not evaluate nested fields")
  while IFS= read -r r; do
    [ -n "$r" ] || continue
    reasons+=("$r")
  done <<< "$nested"

  if [ "${#reasons[@]}" -gt 0 ]; then
    for r in "${reasons[@]}"; do
      printf '[agora] verdict schema violation: %s\n' "$r" >&2
    done
    return 1
  fi

  # Strip unknown keys (validated above, so every array item is an object).
  # The list of stripped keys is reported before the rewrite; the key text is
  # judge output, so it is cut to 40 characters and JSON-escaped.
  local stripped=() stripped_n=0 stripped_list='' stripped_raw tmp2
  stripped_raw=$(jq -r --slurpfile sch "$VERDICT_SCHEMA" "$_JQ_ESC"'
    def unk($o; $keys; $p):
      $o | keys_unsorted[] | select(. as $k | ($keys | any(. == $k)) | not)
      | "\($p)\(esc(40))";
    . as $doc
    | ($sch[0].properties // {}) as $props
    | unk($doc; $props | keys; ""),
      ( $props | to_entries[] as $e
        | select((($e.value.items.properties | type) == "object") and (($doc[$e.key] | type) == "array"))
        | $doc[$e.key] | to_entries[] as $it
        | unk($it.value; $e.value.items.properties | keys; "\($e.key)[\($it.key)].") )' "$file" 2>/dev/null) || {
    printf '[agora] verdict schema violation: could not evaluate unknown keys\n' >&2
    return 1
  }
  while IFS= read -r r; do
    [ -n "$r" ] || continue
    stripped+=("$r")
  done <<< "$stripped_raw"
  stripped_n="${#stripped[@]}"
  if [ "$stripped_n" -gt 0 ]; then
    tmp2=$(mktemp) || return 1
    if jq -c --slurpfile sch "$VERDICT_SCHEMA" '
        def keep($o; $keys): $o | with_entries(select(.key as $k | $keys | any(. == $k)));
        ($sch[0].properties // {}) as $props
        | keep(.; $props | keys)
        | reduce ($props | to_entries[]) as $e (.;
            if (($e.value.items.properties | type) == "object") and ((.[$e.key] | type) == "array")
              then .[$e.key] |= map(keep(.; $e.value.items.properties | keys))
              else . end)' "$file" > "$tmp2" 2>/dev/null; then
      mv -f "$tmp2" "$file" || { rm -f "$tmp2"; return 1; }
    else
      rm -f "$tmp2"
      printf '[agora] verdict schema violation: could not strip unknown keys\n' >&2
      return 1
    fi
    for r in "${stripped[@]:0:20}"; do
      stripped_list="${stripped_list:+$stripped_list, }$r"
    done
    printf '[agora] verdict: stripped %s unknown key(s): %s\n' "$stripped_n" "$stripped_list" >&2
    if [ "$stripped_n" -gt 20 ]; then
      printf '[agora] verdict: (+%s more stripped keys not listed)\n' "$(( stripped_n - 20 ))" >&2
    fi
  fi
  return 0
}

# ---------------------------------------------------------------------------
# run_judge --anon-file <path> --out-file <path> --round <N>
# Tries the three rotation slots in order (spec §11 failover). Writes
# <out-file> only after the response is confirmed valid JSON AND schema-valid
# (validate_verdict), then stamps .judge/.round onto it. Each attempt's
# stderr is captured next to the verdict output itself (never any other
# session path) and removed on success; a failing attempt's log is left on
# disk for audit and its tail is folded into this script's own diagnostic
# stderr.
# ---------------------------------------------------------------------------
run_judge() {
  local anon_file='' out_file='' round=''
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --anon-file) anon_file="$2"; shift 2 ;;
      --out-file)  out_file="$2";  shift 2 ;;
      --round)     round="$2";     shift 2 ;;
      *) printf 'judge.sh: unknown option %s\n' "$1" >&2; return 64 ;;
    esac
  done
  [ -n "$anon_file" ] && [ -n "$out_file" ] && [ -n "$round" ] || {
    printf 'judge.sh: --anon-file, --out-file and --round are required\n' >&2
    return 64
  }
  [ -f "$anon_file" ] || { printf 'judge.sh: %s not found\n' "$anon_file" >&2; return 66; }

  # F1 (review round): fail explicitly and up front if the schema this
  # script validates against cannot even be read/parsed — required-field and
  # enum checks below are read FROM this file, so a silently-missing schema
  # would silently disable validation instead of loudly failing.
  jq -e . "$VERDICT_SCHEMA" >/dev/null 2>&1 || {
    printf 'judge.sh: cannot read or parse verdict schema at %s\n' "$VERDICT_SCHEMA" >&2
    return 68
  }

  local out_dir; out_dir="$(dirname "$out_file")"
  mkdir -p "$out_dir"

  local tmp; tmp=$(mktemp)
  _agora_note tmp "$tmp"
  local offset model_id prompt rc err_file
  if _agy_enabled; then
    printf '[agora] WARNING: agy judge slots enabled (AGORA_AGY_ENABLE=1) for round %s: agy can write, read and run shell commands outside its empty per-attempt cwd; the empty cwd and env strip are not a sandbox\n' "$round" >&2
  fi
  for offset in 0 1 2; do
    model_id=$(judge_model_for_round "$round" "$offset")
    # Off by default (_agy_enabled): an agy slot is skipped without being
    # started, so the claude slot is the only one tried.
    if [ "${model_id%%:*}" = agy ] && ! _agy_enabled; then
      printf '[agora] judge %s skipped for round %s: agy disabled by default (opt in with AGORA_AGY_ENABLE=1)\n' "$model_id" "$round" >&2
      continue
    fi
    prompt=$(judge_prompt "$anon_file" "$model_id")
    # F2 (review round): the round is part of the filename so a later round
    # retried in the same out_dir never overwrites an earlier round's audit
    # log — offset alone collided across rounds.
    err_file="$out_dir/.judge-round-$round-attempt-$offset.stderr.log"

    rc=0
    # #2020 item 6: in the background and `wait`ed, so a trapped INT/TERM
    # interrupts at once instead of being deferred until the judge CLI (or the
    # foreground agy subshell) returns. The wait status is invoke_judge's own.
    invoke_judge "$model_id" "$prompt" > "$tmp" 2> "$err_file" &
    wait "$!" || rc=$?

    if [ "$rc" -eq 124 ]; then
      printf '[agora] judge %s timed out for round %s\n' "$model_id" "$round" >&2
      _emit_judge_stderr_tail "$model_id" "$err_file"
    elif [ "$rc" -ne 0 ]; then
      printf '[agora] judge %s failed (rc=%s) for round %s\n' "$model_id" "$rc" "$round" >&2
      _emit_judge_stderr_tail "$model_id" "$err_file"
    elif ! jq -e . "$tmp" >/dev/null 2>&1; then
      printf '[agora] judge %s returned unparsable output for round %s\n' "$model_id" "$round" >&2
      _emit_judge_stderr_tail "$model_id" "$err_file"
      rc=65
    elif ! validate_verdict "$tmp"; then
      printf '[agora] judge %s returned a schema-violating verdict for round %s\n' "$model_id" "$round" >&2
      rc=65
    else
      # Success is written to the final path ONLY after the response has
      # been confirmed valid JSON — never before the check is settled.
      rm -f "$err_file"
      jq -c --arg j "$model_id" --argjson r "$round" '.judge = $j | .round = $r' "$tmp" > "$out_file"
      printf '[agora] round %s judged by rotation slot %s (%s)\n' "$round" "$(( offset + 1 ))" "$model_id" >&2
      rm -f "$tmp"
      return 0
    fi

    printf '[agora] advancing judge rotation for round %s\n' "$round" >&2
  done

  rm -f "$tmp"
  printf '[agora] every rotation model failed for round %s\n' "$round" >&2
  return 4
}

main() {
  case "${1:---help}" in
    --model-for-round) shift; judge_model_for_round "$@" ;;
    --run)             shift; _agora_install_traps judge.sh; run_judge "$@" ;;
    --help | -h)
      cat <<'USAGE'
Usage:
  judge.sh --model-for-round <round> [offset]
  judge.sh --run --anon-file <path> --out-file <path> --round <N>
USAGE
      ;;
    *) printf 'judge.sh: unknown option %s\n' "$1" >&2; return 64 ;;
  esac
}

main "$@"
