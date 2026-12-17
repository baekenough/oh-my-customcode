#!/usr/bin/env bash
# statusline.sh — Claude Code statusline renderer
#
# Reads JSON from stdin (Claude Code statusline API, ~300ms intervals)
# and outputs a formatted status line, e.g.:
#
#   $0.05 | my-project | develop | PR #160 | CTX:42%
#
# JSON input structure:
#   {
#     "model": { "display_name": "claude-opus-4-6" },
#     "workspace": { "current_dir": "/path/to/project" },
#     "context_window": { "used_percentage": 42, "context_window_size": 200000 },  (CTX% = used_percentage; from v2.1.336 it counts against the auto-compact window, same basis as /context)
#     "cost": { "total_cost_usd": 0.05 },
#     "rate_limits": {                          (v2.1.80+, optional)
#       "five_hour": { "used_percentage": 10, "resets_at": 1773979200 },
#       "seven_day": { "used_percentage": 90, "resets_at": 1773979200 }
#     },
#     "output_style": "korean-engineer",        (v2.1.145+, optional)
#     "gh": {                                   (v2.1.145+, optional, #1197)
#       "repo": "owner/repo",
#       "pr_number": 1234,
#       "pr_state": "OPEN"
#     },
#     "agents": [                               (v2.1.145+, optional, #1195)
#       { "name": "researcher-1", "status": "running" },
#       { "name": "researcher-2", "status": "running" }
#     ]
#   }
#
# External status line providers (#1275):
#   Set STATUSLINE_EXTRA_PROVIDERS to a colon-separated list of provider
#   script paths. Each is executed after the main status line and its output
#   is appended on its own line. Providers run fail-safe (errors never affect
#   the main line) with stdin redirected from /dev/null. Interpreter is chosen
#   by extension: .mjs/.js -> node, .sh -> bash, otherwise executed directly
#   if the file is executable. Unset by default (no behavior change).
#
#   Example:
#     export STATUSLINE_EXTRA_PROVIDERS="$HOME/.claude/hud/claudenews-hud.mjs:/opt/hud/extra.sh"

# ---------------------------------------------------------------------------
# 1. Color detection
# ---------------------------------------------------------------------------
if [[ -n "${NO_COLOR}" || "${TERM}" == "dumb" ]]; then
    # Colors disabled
    COLOR_RESET=""
    COLOR_OPUS=""
    COLOR_SONNET=""
    COLOR_HAIKU=""
    COLOR_CTX_OK=""
    COLOR_CTX_WARN=""
    COLOR_CTX_CRIT=""
else
    COLOR_RESET=$'\033[0m'
    COLOR_OPUS=$'\033[1;35m'    # Magenta bold
    COLOR_SONNET=$'\033[0;36m'  # Cyan
    COLOR_HAIKU=$'\033[0;32m'   # Green
    COLOR_CTX_OK=$'\033[0;32m'  # Green   (< 60%)
    COLOR_CTX_WARN=$'\033[0;33m' # Yellow (60-79%)
    COLOR_CTX_CRIT=$'\033[0;31m' # Red    (>= 80%)
fi

# ---------------------------------------------------------------------------
# 2. jq availability check
# ---------------------------------------------------------------------------
if ! command -v jq >/dev/null 2>&1; then
    echo "statusline: jq required"
    exit 0
fi

# ---------------------------------------------------------------------------
# 3. Read stdin into variable
# ---------------------------------------------------------------------------
json="$(cat)"

# Guard against empty input
if [[ -z "$json" ]]; then
    echo "statusline: no input"
    exit 0
fi

# ---------------------------------------------------------------------------
# 4. Single jq call — extract all fields as TSV
#    Fields: model_name, project_dir, ctx_pct, ctx_size, cost_usd,
#            rl_5h_pct, rl_7d_pct, rl_5h_resets, rl_7d_resets,
#            gh_repo, gh_pr_number, gh_pr_state, agent_count (v2.1.145+)
# ---------------------------------------------------------------------------
#    Note: empty string fields are emitted as sentinel "_" to prevent
#          bash `read` from collapsing leading empty TSV fields (bash 3.2 IFS quirk).
IFS=$'\t' read -r model_name project_dir ctx_pct ctx_size cost_usd rl_5h_pct rl_7d_pct rl_5h_resets rl_7d_resets gh_repo gh_pr_number gh_pr_state agent_count <<< "$(
    printf '%s' "$json" | jq -r '[
        (.model.display_name // "unknown"),
        ((.workspace.current_dir // "") | if . == "" then "_" else . end),
        (.context_window.used_percentage // 0),
        (.context_window.context_window_size // 0),
        (.cost.total_cost_usd // 0),
        (.rate_limits.five_hour.used_percentage // -1),
        (.rate_limits.seven_day.used_percentage // -1),
        (.rate_limits.five_hour.resets_at // -1),
        (.rate_limits.seven_day.resets_at // -1),
        ((.gh.repo // "") | if . == "" then "_" else . end),
        (.gh.pr_number // -1),
        ((.gh.pr_state // "") | if . == "" then "_" else . end),
        (if (.agents | type) == "array" then (.agents | length) else -1 end)
    ] | @tsv'
)"

# Convert sentinel "_" back to empty string for downstream code
[[ "$project_dir" == "_" ]] && project_dir=""
[[ "$gh_repo" == "_" ]] && gh_repo=""
[[ "$gh_pr_state" == "_" ]] && gh_pr_state=""

# BEGIN omcustom-state-dir (#2048)
# Per-user state directory, identical in every caller and in omcustom-state-dir.sh (pinned by
# tests/unit/core/hooks-state-dir-2048.test.ts). A non-empty OMCUSTOM_STATE_DIR is used verbatim:
# not created, not checked (#2021). Otherwise the directory is <base>/omcustom-state-<uid>, with
# the uid from `id -u` (never the inherited UID/EUID). On darwin base is `getconf
# DARWIN_USER_TEMP_DIR` without its trailing slash and there is no /tmp fallback: a failed or
# non-absolute answer is a refusal. Elsewhere base is /tmp. The base must pass the
# omcustom-state-io parent rule (owned by this uid, or sticky and owned by root); on darwin it must
# be this uid's own (the per-user T/). Then `mkdir -m 700` (an existing name is left as it is) and
# ONE lstat (`find -P` never follows a link) must print the name back as a directory owned by this
# uid with owner rwx and no group or other bit; setuid, setgid and sticky are tolerated, as in
# context-pack-injector.sh. Off darwin an extended ACL (`ls -ld` mode string ending in `+`) is
# refused; this relies on an `ls` that marks ACLs with `+` (GNU coreutils does; busybox `ls` does
# not, so there an ACL goes undetected). On darwin that per-call ACL scan is skipped: the parent
# T/ is user-only, so no other user can reach the name. Accepted risk off darwin: another uid can
# pre-create /tmp/omcustom-state-<uid> (squat); that only forces a refusal, never a shared dir,
# so the state-backed gates fail open, session-env-check.sh tells the model at SessionStart, and
# the recovery is OMCUSTOM_STATE_DIR=<a dir you own, mode 0700>. Nothing is chmod-ed, followed,
# deleted or copied. Result: OMC_STATE_DIR; on refusal
# OMC_STATE_DIR=/dev/null/omcustom-state-refused (every path under it fails), _omc_state_refused=1,
# _omc_state_refused_reason says why and _omc_state_refused_path names the refused dir (empty when
# there was no usable base).
# shellcheck disable=SC2034 # each caller reads only the part of the result it needs
{
  _omc_state_refused=0
  _omc_state_refused_path=""
  _omc_state_refused_reason=""
  if [ -n "${OMCUSTOM_STATE_DIR:-}" ]; then
    OMC_STATE_DIR=$OMCUSTOM_STATE_DIR
  else
    OMC_STATE_DIR=""
    _omc_sd_uid=$(command id -u 2>/dev/null) || _omc_sd_uid=""
    case "$_omc_sd_uid" in '' | *[!0-9]*) _omc_sd_uid="" ;; esac
    _omc_sd_darwin=""
    _omc_sd_base=/tmp
    case "${OSTYPE:-}" in
      darwin*)
        _omc_sd_darwin=1
        _omc_sd_base=$(command getconf DARWIN_USER_TEMP_DIR 2>/dev/null) || _omc_sd_base=""
        while [ "${_omc_sd_base%/}" != "$_omc_sd_base" ]; do _omc_sd_base=${_omc_sd_base%/}; done
        ;;
    esac
    _omc_sd_d="$_omc_sd_base/omcustom-state-$_omc_sd_uid"
    case "$_omc_sd_base" in '' | [!/]* | *[[:cntrl:]]*) _omc_sd_base="" ;; esac
    if [ -z "$_omc_sd_uid" ]; then
      _omc_state_refused_reason='the uid is unavailable (id -u failed)'
    elif [ -z "$_omc_sd_base" ]; then
      _omc_state_refused_reason='getconf DARWIN_USER_TEMP_DIR failed or printed no absolute path'
    elif [ ! -O "$_omc_sd_base" ] && { [ -n "$_omc_sd_darwin" ] || [ ! -k "$_omc_sd_base" ] ||
      [ -z "$(command find "$_omc_sd_base/" -prune -user 0 2>/dev/null)" ]; }; then
      _omc_state_refused_reason="its parent is not owned by uid $_omc_sd_uid (nor, off darwin, sticky and owned by root)"
    else
      { command mkdir -m 700 "$_omc_sd_d"; } 2>/dev/null || true
      if [ "$(command find "$_omc_sd_d" -prune -type d -user "$_omc_sd_uid" -perm -0700 ! -perm -0040 \
        ! -perm -0020 ! -perm -0010 ! -perm -0004 ! -perm -0002 ! -perm -0001 2>/dev/null)" = "$_omc_sd_d" ]; then
        if [ -n "$_omc_sd_darwin" ]; then
          OMC_STATE_DIR=$_omc_sd_d
        else
          _omc_sd_ms=$(command ls -ld "$_omc_sd_d" 2>/dev/null) || _omc_sd_ms=""
          case "${_omc_sd_ms%% *}" in
            d?????????+*) _omc_state_refused_reason='carries an extended ACL' ;;
            d?????????*) OMC_STATE_DIR=$_omc_sd_d ;;
            *) _omc_state_refused_reason='its ACL state cannot be verified (ls -ld failed)' ;;
          esac
        fi
      elif [ -L "$_omc_sd_d" ]; then
        _omc_state_refused_reason='is a symbolic link'
      elif [ ! -e "$_omc_sd_d" ]; then
        _omc_state_refused_reason='does not exist and could not be created'
      elif [ ! -d "$_omc_sd_d" ]; then
        _omc_state_refused_reason='is not a directory'
      elif ! command -v find >/dev/null 2>&1; then
        _omc_state_refused_reason='cannot be verified (find is unavailable)'
      elif [ "$(command ls -ldn "$_omc_sd_d" 2>/dev/null | command awk '{ print $3 }')" != "$_omc_sd_uid" ]; then
        _omc_state_refused_reason="is not owned by uid $_omc_sd_uid"
      else
        _omc_state_refused_reason='has a mode other than owner-only (owner rwx missing or a group/other bit set)'
      fi
    fi
    if [ -z "$OMC_STATE_DIR" ]; then
      OMC_STATE_DIR=/dev/null/omcustom-state-refused
      _omc_state_refused=1
      [ -z "$_omc_sd_base" ] || _omc_state_refused_path=$_omc_sd_d
    fi
  fi
}
# END omcustom-state-dir

# BEGIN omcustom-state-io (#2021)
# Predictable state-file I/O, identical in every caller (pinned by
# tests/unit/core/hooks-state-io-2021-append.test.ts). A path is usable only when its parent is
# owned by this uid, or is sticky and owned by root, and one lstat (`find -P`, never following a
# link) sees a regular file owned by this uid with link count 1; then only root or this uid can
# rename or unlink that name before we use it. Nothing is created, written or read under any other
# parent. The uid comes from `id -u`, never from the inherited UID/EUID. Refusals are silent and
# return 0; only state_append returns non-zero (1, missing parent, #1800), and not even that after
# the omcustom-state-dir block refused the state directory (_omc_state_refused=1, #2048). Nothing
# here opens a FIFO, device or directory, follows a final symlink, or exits the hook. Without `id`
# or `find` on PATH every helper refuses.
_omc_uid=$(command id -u 2>/dev/null) || _omc_uid=""
case "$_omc_uid" in '' | *[!0-9]*) _omc_uid="" ;; esac
_omc_parent() {
  case "$1" in
    */*) _omc_d=${1%/*}; [ -n "$_omc_d" ] || _omc_d=/ ;;
    *) _omc_d=. ;;
  esac
}
# _omc_parent_ok PATH -> rc 0 when the parent of PATH is owned by this uid, or is sticky and
# owned by root (condition only).
_omc_parent_ok() {
  [ -n "$_omc_uid" ] || return 1
  _omc_parent "$1"
  [ -O "$_omc_d" ] && return 0
  [ -k "$_omc_d" ] && [ -n "$(command find "$_omc_d/" -prune -user 0 2>/dev/null)" ]
}
# state_ok PATH -> rc 0 usable, rc 1 not usable (use only as a condition). No output.
state_ok() {
  _omc_parent_ok "$1" || return 1
  [ -n "$(command find "$1" -prune -type f -user "$_omc_uid" -links 1 2>/dev/null)" ]
}
# state_dir_ok DIR (no trailing slash) -> rc 0 when DIR passes the parent test and one lstat sees a
# directory owned by this uid that is not world-writable.
state_dir_ok() {
  _omc_parent_ok "$1" || return 1
  [ -n "$(command find "$1" -prune -type d -user "$_omc_uid" ! -perm -0002 2>/dev/null)" ]
}
# state_create PATH -> creates a missing PATH by link(2) from our own mktemp name, which never opens
# or follows a node planted meanwhile; nothing when the parent test fails; rc 0, no stderr.
state_create() {
  local t
  _omc_parent_ok "$1" || return 0
  if [ ! -e "$1" ] && [ ! -L "$1" ]; then
    t=$(command mktemp "$1.XXXXXX" 2>/dev/null) || return 0
    command ln -n "$t" "$1" 2>/dev/null || true
    command rm -f "$t" 2>/dev/null || true
  fi
  return 0
}
# state_append PATH LINE -> appends LINE plus newline when usable; rc 0 (refused or failed
# silently), rc 1 with "PATH: No such file or directory" on stderr when the parent is missing,
# except rc 0 and no stderr when the state directory was refused (#2048).
state_append() {
  state_create "$1"
  if state_ok "$1"; then
    { printf '%s\n' "$2" >> "$1"; } 2>/dev/null || true
    return 0
  fi
  _omc_parent "$1"
  if [ ! -d "$_omc_d" ]; then
    [ "${_omc_state_refused:-0}" != 1 ] || return 0
    printf '%s: No such file or directory\n' "$1" >&2
    return 1
  fi
  return 0
}
# state_write PATH CONTENT -> when the parent test passes, replaces PATH with CONTENT plus newline
# via a mktemp sibling and rename(2), never following a final symlink (GNU `mv -T`, else BSD
# `mv -h`); rc 0, no stderr.
state_write() {
  local t
  _omc_parent_ok "$1" || return 0
  [ -d "$1" ] && return 0
  t=$(command mktemp "$1.XXXXXX" 2>/dev/null) || return 0
  if { printf '%s\n' "$2" > "$t"; } 2>/dev/null; then
    command mv -fT "$t" "$1" 2>/dev/null || command mv -fh "$t" "$1" 2>/dev/null ||
      command rm -f "$t" 2>/dev/null || true
  else
    command rm -f "$t" 2>/dev/null || true
  fi
  return 0
}
# state_read PATH -> prints PATH when usable, else nothing; rc 0, no stderr.
state_read() {
  if state_ok "$1"; then command cat -- "$1" 2>/dev/null || true; fi
  return 0
}
# state_count_lines PATH -> prints the line count when usable, else 0; rc 0, no stderr.
state_count_lines() {
  local n=0
  if state_ok "$1"; then n=$({ command wc -l < "$1"; } 2>/dev/null) || n=0; fi
  n=${n//[!0-9]/}
  printf '%s\n' "${n:-0}"
  return 0
}
# END omcustom-state-io

# Debug logging for CTX investigation (opt-in). The line goes through state_append, which refuses a
# link, hard link, FIFO, directory or another uid's file at the path (#2040).
if [[ -n "${STATUSLINE_DEBUG:-}" ]]; then
    state_append "${OMC_STATE_DIR}/.claude-statusline-debug-${PPID}.jsonl" "$json" 2>/dev/null || true
fi

# ---------------------------------------------------------------------------
# 4b. Cost & context data bridge — write to temp file for hooks
# ---------------------------------------------------------------------------
# state_write publishes through its own mktemp sibling and rename(2); the former predictable
# `.tmp.$$` name was opened with `>` and followed a planted link (#2021).
COST_BRIDGE_FILE="${OMC_STATE_DIR}/.claude-cost-${PPID}"
state_write "$COST_BRIDGE_FILE" "$(printf '%s\t%s\t%s\t%s\t%s\t%s\t%s' "$cost_usd" "$ctx_pct" "$(date +%s)" "$rl_5h_pct" "$rl_7d_pct" "$rl_5h_resets" "$rl_7d_resets")"

# ---------------------------------------------------------------------------
# 4c. Countdown helper — converts resets_at epoch to human-readable duration
# ---------------------------------------------------------------------------
_countdown() {
    local resets_at="$1"
    if [[ "$resets_at" =~ ^[0-9]+$ ]] && [[ "$resets_at" -gt 0 ]]; then
        local now
        now=$(date +%s)
        local remaining=$((resets_at - now))
        if [[ "$remaining" -gt 0 ]]; then
            local days=$((remaining / 86400))
            local hours=$(( (remaining % 86400) / 3600 ))
            if [[ "$days" -gt 0 ]]; then
                printf '%dd%dh' "$days" "$hours"
            elif [[ "$hours" -gt 0 ]]; then
                local mins=$(( (remaining % 3600) / 60 ))
                printf '%dh%dm' "$hours" "$mins"
            else
                local mins=$((remaining / 60))
                printf '%dm' "$mins"
            fi
        fi
    fi
}

# ---------------------------------------------------------------------------
# 5. Model display name + color (bash 3.2 compatible case pattern matching)
#    Model detection (kept for internal reference, not displayed in statusline)
# ---------------------------------------------------------------------------
case "$model_name" in
    *[Oo]pus*)   model_display="Opus";   model_color="${COLOR_OPUS}" ;;
    *[Ss]onnet*) model_display="Sonnet"; model_color="${COLOR_SONNET}" ;;
    *[Hh]aiku*)  model_display="Haiku";  model_color="${COLOR_HAIKU}" ;;
    *)           model_display="$model_name"; model_color="${COLOR_RESET}" ;;
esac

# ---------------------------------------------------------------------------
# 5b. Cost display — format and colorize session API cost
# ---------------------------------------------------------------------------
# Ensure cost_usd is a valid number (fallback to 0)
if [[ -z "$cost_usd" ]] || ! printf '%f' "$cost_usd" >/dev/null 2>&1; then
    cost_usd="0"
fi

cost_display=$(printf '$%.2f' "$cost_usd")

# Color by cost threshold (cents for integer comparison)
cost_cents=$(printf '%.0f' "$(echo "$cost_usd * 100" | bc 2>/dev/null || echo 0)")
if ! [[ "$cost_cents" =~ ^[0-9]+$ ]]; then
    cost_cents=0
fi

if [[ "$cost_cents" -ge 500 ]]; then
    cost_color="${COLOR_CTX_CRIT}"    # Red    (>= $5.00)
elif [[ "$cost_cents" -ge 100 ]]; then
    cost_color="${COLOR_CTX_WARN}"    # Yellow ($1.00 - $4.99)
else
    cost_color="${COLOR_CTX_OK}"      # Green  (< $1.00)
fi

# ---------------------------------------------------------------------------
# 6. Project name — basename of workspace current_dir
# ---------------------------------------------------------------------------
if [[ -n "$project_dir" ]]; then
    project_name="${project_dir##*/}"
else
    project_name="unknown"
fi

# ---------------------------------------------------------------------------
# 7. Git branch — read .git/HEAD directly (no subprocess, fast)
# ---------------------------------------------------------------------------
git_head_file="${project_dir}/.git/HEAD"
git_branch=""
if [[ -f "$git_head_file" ]]; then
    git_head="$(cat "$git_head_file")"
    case "$git_head" in
        "ref: refs/heads/"*)
            # Normal branch: strip the prefix
            git_branch="${git_head#ref: refs/heads/}"
            ;;
        *)
            # Detached HEAD: show first 7 chars of commit hash
            git_branch="${git_head:0:7}"
            ;;
    esac
fi

# ---------------------------------------------------------------------------
# 7b. Branch URL — for OSC 8 clickable link
# ---------------------------------------------------------------------------
branch_url=""
if [[ -n "$git_branch" && -n "$project_dir" ]]; then
    # Get remote URL from git config
    git_config="${project_dir}/.git/config"
    if [[ -f "$git_config" ]]; then
        # Extract remote origin URL from git config (no subprocess)
        remote_url=""
        in_remote_origin=false
        while IFS= read -r line; do
            case "$line" in
                '[remote "origin"]')
                    in_remote_origin=true
                    ;;
                '['*)
                    in_remote_origin=false
                    ;;
                *)
                    if $in_remote_origin; then
                        case "$line" in
                            *url\ =*)
                                remote_url="${line#*url = }"
                                ;;
                        esac
                    fi
                    ;;
            esac
        done < "$git_config"

        # Convert remote URL to HTTPS browse URL
        if [[ -n "$remote_url" ]]; then
            case "$remote_url" in
                git@github.com:*)
                    # git@github.com:owner/repo.git → https://github.com/owner/repo
                    repo_path="${remote_url#git@github.com:}"
                    repo_path="${repo_path%.git}"
                    branch_url="https://github.com/${repo_path}/tree/${git_branch}"
                    ;;
                https://github.com/*)
                    # https://github.com/owner/repo.git → https://github.com/owner/repo
                    repo_path="${remote_url#https://github.com/}"
                    repo_path="${repo_path%.git}"
                    branch_url="https://github.com/${repo_path}/tree/${git_branch}"
                    ;;
            esac
        fi
    fi
fi

# ---------------------------------------------------------------------------
# 8. PR number — prefer v2.1.145 native gh.* JSON fields; fall back to gh CLI cache
# ---------------------------------------------------------------------------
pr_display=""

# 8a. Native gh.* fields (CC v2.1.145+, #1197) — zero-cost, no subprocess
if [[ "$gh_pr_number" =~ ^[0-9]+$ ]] && [[ "$gh_pr_number" -gt 0 ]]; then
    case "$gh_pr_state" in
        OPEN)   pr_state_label="open" ;;
        CLOSED) pr_state_label="closed" ;;
        MERGED) pr_state_label="merged" ;;
        DRAFT)  pr_state_label="draft" ;;
        "")     pr_state_label="" ;;
        *)      # bash 3.2 compatible lowercase via tr
                pr_state_label="$(printf '%s' "$gh_pr_state" | tr '[:upper:]' '[:lower:]')" ;;
    esac
    if [[ -n "$pr_state_label" ]]; then
        pr_display="PR #${gh_pr_number} (${pr_state_label})"
    else
        pr_display="PR #${gh_pr_number}"
    fi
fi

# 8b. Fallback — gh CLI with per-branch cache (pre-v2.1.145 or repos without native gh.*)
if [[ -z "$pr_display" ]] && [[ -n "$git_branch" ]] && command -v gh >/dev/null 2>&1; then
    cache_file="${OMC_STATE_DIR}/statusline-pr-${project_name}"
    cached_branch=""
    cached_pr=""

    # Only this uid's own regular file is read; a planted FIFO used to hang `read <` (#2021).
    if state_ok "$cache_file"; then
        pr_cache_line=$(state_read "$cache_file") || pr_cache_line=''
        IFS=$'\t' read -r cached_branch cached_pr <<< "$pr_cache_line"
    fi

    if [[ "$cached_branch" == "$git_branch" ]]; then
        # Cache hit — use cached PR number
        pr_number="$cached_pr"
    else
        # Cache miss — query gh and update cache
        # Timeout-guarded gh pr view (2 second limit)
        # Prefer a real timeout binary (GNU `timeout`, or Homebrew coreutils `gtimeout` on macOS).
        _omc_to=""
        if command -v timeout >/dev/null 2>&1; then
            _omc_to=timeout
        elif command -v gtimeout >/dev/null 2>&1; then
            _omc_to=gtimeout
        fi
        if [[ -n "$_omc_to" ]]; then
            pr_number="$("$_omc_to" 2 gh pr view --json number -q .number 2>/dev/null || echo "")"
        elif command -v perl >/dev/null 2>&1; then
            # No timeout binary (stock macOS): a small perl wrapper (perl ships with macOS; python3
            # is not used because /usr/bin/python3 can be an install-dialog stub). The wrapper:
            #  - runs gh in its own process group whose id belongs to a sentinel child that stays
            #    unreaped until the very end, so every signal to that group is sent while the id
            #    cannot be recycled, and gh itself is only signalled through the group before reaping;
            #  - after 2s sends SIGTERM to the group, waits 0.3s, then SIGKILL, so grandchildren that
            #    hold the $(...) pipe die too (the group is also SIGKILLed when gh exits on its own);
            #  - stops at once if its caller (this statusline) dies; the sentinel SIGKILLs the group if
            #    the wrapper itself is killed;
            #  - exits with gh's status (124 on timeout) so a failure empties pr_number.
            _omc_perl_to='use POSIX qw(:sys_wait_h :signal_h); use Time::HiRes qw(time sleep);
my $p = $$; my $pp = getppid();
my $l = fork; exit 125 unless defined $l;
if (!$l) { setpgrp(0, 0); open STDIN, "<", "/dev/null"; open STDOUT, ">", "/dev/null";
  $SIG{$_} = "IGNORE" for qw(TERM INT HUP PIPE);
  sleep 0.05 while getppid() == $p; kill "KILL", -$$; exit 0 }
setpgrp($l, $l); my $live = 1;
$SIG{$_} = sub { kill "KILL", -$l if $live; exit 143 } for qw(TERM INT HUP);
my $set = POSIX::SigSet->new(SIGTERM, SIGINT, SIGHUP); sigprocmask(SIG_BLOCK, $set);
my $g = fork; if (!defined $g) { kill "KILL", -$l; waitpid($l, 0); exit 125 }
if (!$g) { setpgrp(0, $l); $SIG{$_} = "DEFAULT" for qw(TERM INT HUP);
  sigprocmask(SIG_UNBLOCK, $set); exec { $ARGV[0] } @ARGV; exit 127 }
setpgrp($g, $l); sigprocmask(SIG_UNBLOCK, $set);
my ($st, $to, $end) = (undef, 0, time + 2);
while (1) { my $r = waitpid($g, WNOHANG); if ($r == $g) { $st = $?; last }
  if ($r < 0) { $st = 127 << 8; last }
  if (time >= $end || getppid() != $pp) { $to = 1; last } sleep 0.02 }
if ($to) { kill "TERM", -$l; my $e = time + 0.3;
  while (time < $e) { if (waitpid($g, WNOHANG) == $g) { $st = $?; last } sleep 0.02 } }
kill "KILL", -$l; waitpid($g, 0) unless defined $st;
$SIG{$_} = "IGNORE" for qw(TERM INT HUP); $live = 0; waitpid($l, 0);
exit 124 if $to; exit($st & 127 ? 128 + ($st & 127) : $st >> 8);'
            pr_number="$(exec perl -e "$_omc_perl_to" gh pr view --json number -q .number 2>/dev/null)" \
                || pr_number=""
        else
            pr_number=""
        fi
        # Only a bare PR number is cached; partial or error output is dropped.
        [[ "$pr_number" =~ ^[0-9]+$ ]] || pr_number=""
        state_write "$cache_file" "$(printf '%s\t%s' "$git_branch" "$pr_number")"
    fi

    if [[ -n "$pr_number" ]]; then
        pr_display="PR #${pr_number}"
    fi
fi

# ---------------------------------------------------------------------------
# 9. Context percentage with color
# ---------------------------------------------------------------------------
# ctx_pct may arrive as a float (e.g. 42.5); truncate to integer for comparison
ctx_int="${ctx_pct%%.*}"
# Ensure it's a valid integer (fallback to 0)
if ! [[ "$ctx_int" =~ ^[0-9]+$ ]]; then
    ctx_int=0
fi

if [[ "$ctx_int" -ge 80 ]]; then
    ctx_color="${COLOR_CTX_CRIT}"
elif [[ "$ctx_int" -ge 60 ]]; then
    ctx_color="${COLOR_CTX_WARN}"
else
    ctx_color="${COLOR_CTX_OK}"
fi

ctx_display="CTX:${ctx_int}%"

# ---------------------------------------------------------------------------
# 9b. Rate limit percentage with color (v2.1.80+, optional)
# ---------------------------------------------------------------------------
rl_display=""
rl_color=""
# rl_5h_pct is -1 when rate_limits field is absent (pre-v2.1.80 compatibility)
rl_5h_int="${rl_5h_pct%%.*}"
# Ensure it's a valid integer (fallback to -1)
if ! [[ "$rl_5h_int" =~ ^-?[0-9]+$ ]]; then
    rl_5h_int=-1
fi

if [[ "$rl_5h_int" -ge 0 ]]; then
    rl_display="RL:${rl_5h_int}%"
    if [[ "$rl_5h_int" -ge 80 ]]; then
        rl_color="${COLOR_CTX_CRIT}"     # Red    (>= 80%)
    elif [[ "$rl_5h_int" -ge 50 ]]; then
        rl_color="${COLOR_CTX_WARN}"     # Yellow (50-79%)
    else
        rl_color="${COLOR_CTX_OK}"       # Green  (< 50%)
    fi
fi

# Append countdown to RL display if available
rl_countdown="$(_countdown "$rl_5h_resets")"
if [[ -n "$rl_countdown" && -n "$rl_display" ]]; then
    rl_display="${rl_display} ${rl_countdown}"
fi

# ---------------------------------------------------------------------------
# 9c. Weekly rate limit percentage with color (v2.1.80+, optional)
# ---------------------------------------------------------------------------
wl_display=""
wl_color=""
wl_7d_int="${rl_7d_pct%%.*}"
if ! [[ "$wl_7d_int" =~ ^-?[0-9]+$ ]]; then
    wl_7d_int=-1
fi

if [[ "$wl_7d_int" -ge 0 ]]; then
    wl_display="WL:${wl_7d_int}%"
    if [[ "$wl_7d_int" -ge 80 ]]; then
        wl_color="${COLOR_CTX_CRIT}"     # Red    (>= 80%)
    elif [[ "$wl_7d_int" -ge 50 ]]; then
        wl_color="${COLOR_CTX_WARN}"     # Yellow (50-79%)
    else
        wl_color="${COLOR_CTX_OK}"       # Green  (< 50%)
    fi
fi

# Append countdown to WL display if available
wl_countdown="$(_countdown "$rl_7d_resets")"
if [[ -n "$wl_countdown" && -n "$wl_display" ]]; then
    wl_display="${wl_display} ${wl_countdown}"
fi

# ---------------------------------------------------------------------------
# 9d. Active agents count (CC v2.1.145+, #1195)
#     Only displayed when 1+ agents are active. agent_count=-1 means field absent.
# ---------------------------------------------------------------------------
agent_display=""
if [[ "$agent_count" =~ ^[0-9]+$ ]] && [[ "$agent_count" -ge 1 ]]; then
    agent_display="A:${agent_count}"
fi

# ---------------------------------------------------------------------------
# 10. Assemble and output the status line
# ---------------------------------------------------------------------------
# Format branch with optional OSC 8 hyperlink
if [[ -n "$branch_url" && -n "${COLOR_RESET}" ]]; then
    # OSC 8 hyperlink: ESC]8;;URL BEL visible-text ESC]8;; BEL
    branch_display=$'\033]8;;'"${branch_url}"$'\a'"${git_branch}"$'\033]8;;\a'
else
    branch_display="$git_branch"
fi

# Build the PR segment (with separator) if present
pr_segment=""
if [[ -n "$pr_display" ]]; then
    pr_segment=" | ${pr_display}"
fi

# Build the RL segment (with separator) if present
rl_segment=""
if [[ -n "$rl_display" ]]; then
    rl_segment=" | ${rl_color}${rl_display}${COLOR_RESET}"
fi

# Build the WL segment (with separator) if present
wl_segment=""
if [[ -n "$wl_display" ]]; then
    wl_segment=" | ${wl_color}${wl_display}${COLOR_RESET}"
fi

# Build the agents segment (with separator) if present
agent_segment=""
if [[ -n "$agent_display" ]]; then
    agent_segment=" | ${agent_display}"
fi

if [[ -n "$git_branch" ]]; then
    printf "${cost_color}%s${COLOR_RESET} | %s | %s%s%s%s%s | ${ctx_color}%s${COLOR_RESET}\n" \
        "$cost_display" \
        "$project_name" \
        "$branch_display" \
        "$pr_segment" \
        "$rl_segment" \
        "$wl_segment" \
        "$agent_segment" \
        "$ctx_display"
else
    printf "${cost_color}%s${COLOR_RESET} | %s%s%s%s%s | ${ctx_color}%s${COLOR_RESET}\n" \
        "$cost_display" \
        "$project_name" \
        "$pr_segment" \
        "$rl_segment" \
        "$wl_segment" \
        "$agent_segment" \
        "$ctx_display"
fi

# ---------------------------------------------------------------------------
# 11. External status line providers (#1275)
#     Merge output from external HUD/status providers (e.g. claudenews) so they
#     coexist with the internal status line instead of being shadowed by the
#     project's statusLine.command. Opt-in via STATUSLINE_EXTRA_PROVIDERS
#     (colon-separated paths). Unset = no behavior change (backward compatible).
#
#     Each provider runs fail-safe:
#       - existence (-f) + interpreter availability checked before running
#       - stdin redirected from /dev/null (statusline stdin already consumed)
#       - stderr suppressed; failures never affect the main status line
#       - output appended only when non-empty, on its own line
#     Interpreter by extension: .mjs/.js -> node, .sh -> bash,
#     otherwise executed directly if the file is executable.
# ---------------------------------------------------------------------------
if [[ -n "${STATUSLINE_EXTRA_PROVIDERS}" ]]; then
    # bash 3.2 compatible split on ':' without arrays/mapfile
    _saved_ifs="$IFS"
    IFS=':'
    set -f  # disable globbing while iterating raw paths
    for _provider in ${STATUSLINE_EXTRA_PROVIDERS}; do
        [[ -z "$_provider" ]] && continue
        [[ -f "$_provider" ]] || continue

        _provider_out=""
        case "$_provider" in
            *.mjs|*.js)
                if command -v node >/dev/null 2>&1; then
                    _provider_out="$(node "$_provider" </dev/null 2>/dev/null)"
                fi
                ;;
            *.sh)
                if command -v bash >/dev/null 2>&1; then
                    _provider_out="$(bash "$_provider" </dev/null 2>/dev/null)"
                fi
                ;;
            *)
                # No known interpreter — run directly only if executable
                if [[ -x "$_provider" ]]; then
                    _provider_out="$("$_provider" </dev/null 2>/dev/null)"
                fi
                ;;
        esac

        if [[ -n "$_provider_out" ]]; then
            printf '%s\n' "$_provider_out"
        fi
    done
    set +f
    IFS="$_saved_ifs"
fi
