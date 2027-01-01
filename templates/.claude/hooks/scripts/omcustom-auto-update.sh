#!/usr/bin/env bash
# SessionStart auto-update hook — interactive omcustom update check
# Trigger: SessionStart, except after compaction
# Purpose: Check for oh-my-customcode updates, prompt user, optionally update
# Protocol: stdin JSON -> stdout is ONE JSON object with `systemMessage` when there is a new version and
#   no terminal to ask on, else nothing; exit 0 ALWAYS
# Design: GitHub issue #752

# Read stdin to its end; nothing in it is needed.
cat >/dev/null

# Anchor cwd to the project root (#1770): hooks may be launched from a subdirectory.
# Fallback is the git toplevel (or pwd), NOT the script location: tests run these scripts
# from a tmp cwd with inherited env. (schema-validator.sh instead uses a
# script-location fallback.) The guarded cd must not abort under set -e (e.g. mode-000 dir).
ROOT="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
{ [ -d "$ROOT" ] && cd "$ROOT"; } 2>/dev/null || true

# --- Guard: skip conditions ---

# Skip if explicitly disabled
if [ "${OMCUSTOM_SKIP_AUTO_UPDATE:-}" = "true" ]; then
  exit 0
fi

# Skip if /dev/tty not available (CI, Docker, non-interactive)
if ! [ -c /dev/tty ] 2>/dev/null; then
  exit 0
fi

# --- Configuration ---
# Cache location. Deliberate difference from the TS resolver (src/utils/home.ts
# resolveHomeDir, which falls back to the OS/passwd home): when HOME is unset, empty or not
# an absolute path, this hook SKIPS the cache entirely (no read, no write, no mkdir) rather
# than resolving to "/.oh-my-customcode" or a passwd home (#1775).
CACHE_ENABLED=true
CACHE_DIR=""
CACHE_FILE=""
case "${HOME:-}" in
  /*)
    CACHE_DIR="$HOME/.oh-my-customcode"
    CACHE_FILE="${CACHE_DIR}/self-update-cache.json"
    ;;
  *) CACHE_ENABLED=false ;;
esac
CACHE_MAX_AGE=3600  # 1 hour in seconds
NPM_TIMEOUT=3       # seconds for each question to npm
INPUT_TIMEOUT=10     # seconds for user prompt
PACKAGE_NAME="oh-my-customcode"

# --- Helper: semantic version compare ---
# Returns 0 if $1 < $2 (update available)
version_lt() {
  local older
  older=$(printf '%s\n' "$1" "$2" | sort -V | head -1)
  [ "$older" = "$1" ] && [ "$1" != "$2" ]
}

# BEGIN omcustom-claim-dir
# claim_dir PATH: rc 0 only for the caller whose mkdir(2) created PATH (identical in every marker claim).
# uutils `mkdir` (Ubuntu 26.04) looks, calls mkdir(2), then accepts "exists" when PATH is a directory, so
# concurrent callers all got rc 0 (#2115). perl returns the system call's own result; without perl, `mkdir`.
claim_dir() {
  [ ! -e "$1" ] && [ ! -L "$1" ] || return 1
  if command -v perl >/dev/null 2>&1; then
    PERL5OPT='' PERL5LIB='' command perl -e 'exit(mkdir($ARGV[0], 0700) ? 0 : 1)' -- "$1" >/dev/null 2>&1
  else
    command mkdir -m 700 "$1" >/dev/null 2>&1
  fi
}
# END omcustom-claim-dir

# --- Helper: time limit ---
# limited SECONDS COMMAND... -> runs COMMAND, and kills it after SECONDS. It gets a process group of its
# own (`set -m`), and what is left of the group is killed also when it ends by itself. macOS 26 has
# no `timeout`; that of uutils leaves children alone, and without -k a program that ignores SIGTERM
# is never stopped. Call it only as $(limited ... 2>/dev/null): bash reports killed jobs on stderr.
limited() {
  local seconds=$1 command watch
  shift
  set -m
  "$@" </dev/null &
  command=$!
  { sleep "$seconds"; kill -KILL -- "-$command"; } >/dev/null &
  watch=$!
  set +m
  wait "$command"
  kill -KILL -- "-$watch" "-$command"
}

# --- Helpers: read only what is certain ---
# json_text FILTER FILE -> the text that FILTER finds in FILE, which must hold exactly one JSON object
json_text() {
  jq -rs "select(length == 1) | .[0] | objects | $1 | strings" "$2" 2>/dev/null
}
# is_version TEXT -> rc 0 for a release version such as 2.0.51
is_version() {
  local LC_ALL=C number='(0|[1-9][0-9]*)'
  [[ $1 =~ ^$number\.$number\.$number$ ]]
}

# --- Step 1: Get current installed version ---
CURRENT_VERSION=""

# .omcustomrc.json in the project root, else (no such file) the global installation
if [ -f ".omcustomrc.json" ]; then
  CURRENT_VERSION=$(json_text .version .omcustomrc.json)
else
  CURRENT_VERSION=$(limited "$NPM_TIMEOUT" npm list -g "$PACKAGE_NAME" --depth=0 2>/dev/null)
  CURRENT_VERSION=$(printf '%s\n' "$CURRENT_VERSION" | grep -o "${PACKAGE_NAME}@[^ ]*" | cut -d'@' -f2)
fi

# Cannot determine current version — skip
if ! is_version "$CURRENT_VERSION"; then
  exit 0
fi

# --- Step 2: Get latest version (cache-first, network fallback) ---
LATEST_VERSION=""
CACHE_HIT=false

# Ensure cache directory exists
if [ "$CACHE_ENABLED" = true ]; then
  mkdir -p "$CACHE_DIR" 2>/dev/null
fi

# Check cache freshness
if [ "$CACHE_ENABLED" = true ] && [ -f "$CACHE_FILE" ]; then
  LATEST_VERSION=$(json_text "select(.timestamp | type == \"number\")
    | select(now - .timestamp | fabs < $CACHE_MAX_AGE) | .version" "$CACHE_FILE")
  if is_version "$LATEST_VERSION"; then
    CACHE_HIT=true
  fi
fi

# Cache miss or stale — fetch from npm registry
if [ "$CACHE_HIT" = false ]; then
  if command -v npm >/dev/null 2>&1; then
    LATEST_VERSION=$(limited "$NPM_TIMEOUT" npm view "$PACKAGE_NAME" version 2>/dev/null)

    # Update cache on successful fetch
    if is_version "$LATEST_VERSION" && [ "$CACHE_ENABLED" = true ]; then
      NOW=$(date +%s)
      cat > "$CACHE_FILE" << EOF
{
  "version": "${LATEST_VERSION}",
  "timestamp": ${NOW},
  "source": "npm-registry"
}
EOF
    fi
  fi
fi

# Could not determine latest version — skip
if ! is_version "$LATEST_VERSION"; then
  exit 0
fi

# --- Step 3: Compare versions ---
if ! version_lt "$CURRENT_VERSION" "$LATEST_VERSION"; then
  # Already up to date
  exit 0
fi

# --- Step 4: No terminal to ask on -> one line on the screen, once per new version ---
# Claude Code starts hooks in a session of their own (measured: 2.1.358), where /dev/tty exists but
# cannot be opened and stderr is shown to nobody. One marker per version: a notice that cannot be
# remembered would come back in every session, so it is not given. `claude -p` and the SDK have no
# screen and must not use the notice up. The repository of the package itself is not updated this way.
if ! { : </dev/tty; } 2>/dev/null; then
  case "${CLAUDE_CODE_ENTRYPOINT:-cli}" in cli) ;; *) exit 0 ;; esac
  [ "$CACHE_ENABLED" = true ] && [ "$(json_text .name package.json)" != "$PACKAGE_NAME" ] || exit 0
  notice=$(jq -cn --arg latest "$LATEST_VERSION" --arg current "$CURRENT_VERSION" --arg package "$PACKAGE_NAME" \
    '{systemMessage: "[omcustom] \($package) v\($latest) is available (this project has v\($current)). To update: npm install -g \($package)@latest && omcustom update"}' \
    2>/dev/null) || exit 0
  claim_dir "${CACHE_DIR}/update-notice-${LATEST_VERSION}" || exit 0
  printf '%s\n' "$notice"
  exit 0
fi

# --- Step 5: Prompt user for update ---
echo "" >&2
echo "--- [oh-my-customcode Update Available] ---" >&2
echo "  New version: v${LATEST_VERSION} (current: v${CURRENT_VERSION})" >&2
echo "" >&2

# Interactive prompt via /dev/tty (SessionStart stdin is JSON pipe)
printf "  Update oh-my-customcode to v%s? [y/N] " "$LATEST_VERSION" >/dev/tty 2>/dev/null
if read -r -t "$INPUT_TIMEOUT" answer </dev/tty 2>/dev/null; then
  case "$answer" in
    [yY]|[yY][eE][sS])
      echo "  Installing oh-my-customcode@${LATEST_VERSION}..." >&2
      if npm install -g "${PACKAGE_NAME}@latest" >&2 2>&1; then
        echo "  ✓ Updated to v${LATEST_VERSION}" >&2

        # Check if project harness should be updated too
        if [ -f ".omcustomrc.json" ]; then
          printf "  Update project harness too? [y/N] " >/dev/tty 2>/dev/null
          if read -r -t "$INPUT_TIMEOUT" harness_answer </dev/tty 2>/dev/null; then
            case "$harness_answer" in
              [yY]|[yY][eE][sS])
                echo "  Updating project harness..." >&2
                if command -v omcustom >/dev/null 2>&1; then
                  if omcustom update --force >&2 2>&1; then
                    echo "  ✓ Project harness updated" >&2
                  else
                    echo "  ⚠ Harness update failed or was only partly done (non-blocking); see the messages above" >&2
                  fi
                else
                  echo "  ⚠ omcustom command not found after install" >&2
                fi
                ;;
              *)
                echo "  Skipped harness update" >&2
                ;;
            esac
          else
            echo "" >&2
            echo "  Timed out — skipped harness update" >&2
          fi
        fi
      else
        echo "  ⚠ Update failed (non-blocking, continuing session)" >&2
      fi
      ;;
    *)
      echo "  Skipped update" >&2
      ;;
  esac
else
  echo "" >&2
  echo "  Timed out — skipped update" >&2
fi

echo "------------------------------------" >&2

exit 0
