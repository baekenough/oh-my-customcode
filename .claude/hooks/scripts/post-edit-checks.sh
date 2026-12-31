#!/bin/bash
# Post-Edit Checks — format the edited file, store its hash, then check it, in that order
# Trigger: PostToolUse on Edit. One script, because hooks of one event start at the same time: as six
#   separate hooks nothing kept the hash from being taken before the formatter had finished.
# Protocol: stdin JSON -> stdout is ONE JSON object (hookSpecificOutput.additionalContext) when there
#   is something to say, else nothing. stderr stays empty. Always exits 0.
#
#   1. format  .js .jsx .ts .tsx  prettier
#              .go                gofmt
#              .py                ruff format, then ruff check --fix
#      Only when the tool is on PATH AND the project of the file uses it (uses_* below), and not when
#      it would take its configuration from outside (own_config). Nothing is downloaded: no npx, no
#      package manager. The formatter never writes the file: `replace` does.
#   2. hash    content-hash-validator.sh stores the hash of the formatted file. It runs before the
#              checks, so a slow check cannot cost the hash.
#   3. check   .ts .tsx  tsc of the project, errors of the edited file only (at most 10)
#              .py       ty, first 10 lines
#
# Tools run only for a file in the project of the session or in a worktree of the same repository, and
# they and their configuration come from there or from PATH (`inside`). For every other file, and while
# an `omcustom init` is not finished, only the hash is stored.
#
# A missing tool is no news: nothing is said about it. The tools share one time limit (45 s, lower
# with OMCUSTOM_POST_EDIT_LIMIT=<seconds>); register the hook with a timeout of 60 s.

# shellcheck disable=SC2329 # run, find_up, own_config and trap call functions by name

set -uo pipefail

# Without jq: read stdin to its end (else its writer gets a broken pipe) and stop.
command -v jq >/dev/null 2>&1 || { command cat >/dev/null || true; exit 0; }

exec 2>/dev/null # first: bash 4.4 and later warn about a NUL byte in $(cat)
input=$(cat)
exec </dev/null

# A path with a line break is left alone: $(...) would cut it and name another file.
given=$(printf '%s\n' "$input" | jq -r 'objects | .tool_input? | objects | .file_path? | strings
  | select(contains("\n") | not)') || given=""
[ -n "$given" ] || exit 0
case "$given" in
  /*) file=$given ;;
  *) file=$PWD/$given ;;
esac
[ -f "$file" ] || exit 0

here=${BASH_SOURCE[0]%/*}
[ "$here" != "${BASH_SOURCE[0]}" ] || here=.
hook_ppid=$PPID

SECONDS=0
limit=45
case "${OMCUSTOM_POST_EDIT_LIMIT:-}" in
  [1-9] | [1-3][0-9] | 4[0-4]) limit=$OMCUSTOM_POST_EDIT_LIMIT ;;
esac

# --- Running a tool, and the report ---

# The work folder, only for this user and made when the first tool needs it: in (what the file should
# hold now), out and err (of the tool that runs), new and staged (the text that goes into the file),
# stopped (a time limit was used up), clock (nobody writes to it).
work=""
beside="" # its stand-in for `staged` beside the file, when that is on another volume
work_folder() {
  [ -n "$work" ] || work=$(mktemp -d "${TMPDIR:-/tmp}/omcustom-post-edit.XXXXXX") || return 1
  [ -p "$work/clock" ] || mkfifo "$work/clock"
}
cleanup() {
  local job
  for job in $(jobs -p); do kill -KILL -- "-$job"; done
  [ -z "$beside" ] || rm -rf -- "$beside"
  [ -z "$work" ] || rm -rf -- "$work"
}
trap cleanup EXIT
trap 'exit 0' HUP INT TERM

report=""
say() { report+="$1"$'\n'; }
# say_output FILE LINES TITLE -> TITLE and the first lines of FILE (blank ones left out), each cut to a
# sane length.
say_output() {
  local text
  text=$(command grep -v '^[[:space:]]*$' "$work/$1" | head -n "$2" | LC_ALL=C cut -b1-400)
  say "$3${text:+:$'\n'$text}"
}

# run MAX COMMAND... -> its exit code, or 124 when it was stopped after MAX seconds or when the shared
# limit is used up. The command gets its own process group (`set -m`; macOS has no `timeout`), and
# what is left of the group is ended whatever the exit code. The watchdog is a group of its own, so it
# ends the tool also when this hook is killed. It waits with `read`: a `sleep` could outlive it.
run() {
  local max=$1 left=$((limit - SECONDS)) pid watch rc
  shift
  work_folder || return 127
  [ "$max" -le "$left" ] || max=$left
  [ "$max" -gt 0 ] || return 124
  rm -f -- "$work/stopped"
  set -m
  "$@" <"${from:-/dev/null}" >"$work/out" 2>"$work/err" &
  pid=$!
  { read -rt "$max" <>"$work/clock"; : >"$work/stopped"; kill -KILL -- "-$pid"; } >/dev/null &
  watch=$!
  set +m
  wait "$pid"
  rc=$?
  kill -KILL -- "-$watch" "-$pid"
  wait "$watch"
  [ ! -e "$work/stopped" ] || rc=124
  return "$rc"
}
run_in() { cd -- "$1" && shift && exec "$@"; }

# --- Which project the file belongs to ---

# folder DIR -> its physical path. place FILE -> the physical path after all links; rc 1 when that is
# not certain. below DIR PATH -> rc 0 when the physical PATH is DIR or lies in it. It compares the
# folders themselves, not their names: `pwd -P` keeps the letter case that was typed (macOS).
unset CDPATH
folder() { cd -P -- "$1/" && pwd -P; }
place() {
  local path=$1 dir target hops=0
  while :; do
    dir=$(folder "${path%/*}") || return 1
    path=${dir%/}/${path##*/}
    [ -L "$path" ] || break
    hops=$((hops + 1))
    [ "$hops" -le 40 ] && target=$(readlink "$path") || return 1
    case "$target" in /*) path=$target ;; *) path=${dir%/}/$target ;; esac
  done
  [ "$path" -ef "$1" ] && printf '%s' "$path"
}
below() {
  local d=$2
  while [ -n "$d" ]; do
    [ ! "$d" -ef "$1" ] || return 0
    d=${d%/*}
  done
  [ / -ef "$1" ]
}

# init_open -> rc 0 while an `omcustom init` is not finished in the project, or in the worktree that
# holds the file: then nothing is written there.
project=$(folder "${CLAUDE_PROJECT_DIR:-.}")
init_open() {
  local dir
  for dir in "$project" "${bound:-$project}"; do
    dir+=/.omcustom-init-unfinished.json
    [ ! -e "$dir" ] && [ ! -L "$dir" ] || return 0
  done
  return 1
}

# inside -> rc 0 with $bound, the folder that no search leaves, and $real, the physical path of the file,
# or rc 1 when no tool may run for the file. Decided once, and from then on only $real is used: the
# path that was given can lead through a link outside, which can change at any moment. $bound is the project, or the worktree that holds the file when it belongs to the
# repository of the project. A nested repository, a submodule, another folder of the same repository
# and every doubt are outside.
bound=""
real=""
decided=""
inside() {
  [ -n "$decided" ] || { decided=1 && decide; }
  [ -n "$bound" ]
}
decide() {
  local root line store other
  [ -n "$project" ] && ! init_open && real=$(place "$file") || return 0
  root=${real%/*}
  while [ -n "$root" ] && [ ! -e "$root/.git" ] && [ ! -L "$root/.git" ]; do root=${root%/*}; done
  if below "$project" "$real" && { [ -z "$root" ] || below "$root" "$project"; }; then
    bound=$project
    return 0
  fi
  # Git lists its worktrees by itself: a .git file can claim anything. The same store on both sides,
  # because another repository can stand where a worktree was.
  [ -n "$root" ] && ! below "$root" "$project" && run 10 git_in "$project" worktree list --porcelain || return 0
  while IFS= read -r line; do
    case "$line" in "worktree "*) [ ! "${line#worktree }" -ef "$root" ] || break ;; esac
  done <"$work/out"
  [ -n "$line" ] && store=$(git_store "$project") && other=$(git_store "$root") && [ "$store" -ef "$other" ] || return 0
  bound=$root
  ! init_open || bound=""
}
# Without the GIT_* variables of a git that started this session: they would name its repository.
git_in() {
  unset "${!GIT_@}"
  cd -- "$1" && shift && exec git "$@"
}
git_store() {
  run 10 git_in "$1" rev-parse --git-common-dir && cd -- "$1" && folder "$(cat "$work/out")"
}

# own FILE -> rc 0 for a file whose real place is within $bound.
own() {
  local at
  [ -f "$1" ] && at=$(place "$1") && below "$bound" "$at"
}

# find_up DIR TEST -> rc 0 with $found, the nearest folder from DIR upwards for which TEST holds. DIR is
# a physical path within $bound. Ends at $bound, and before a HOME that is no repository: what lies
# there belongs to the user, not to a project.
found=""
find_up() {
  local d=$1
  while [ -n "$d" ]; do
    [ -e "$d/.git" ] || ! [ "$d" -ef "${HOME:-/}" ] || return 1
    if "$2" "$d"; then
      found=$d
      return 0
    fi
    [ ! "$d" -ef "$bound" ] || return 1
    d=${d%/*}
  done
  return 1
}
any_own() {
  local f
  for f in "$@"; do ! own "$f" || return 0; done
  return 1
}
uses_prettier() {
  any_own "$1/node_modules/.bin/prettier" "$1/.prettierrc" "$1"/.prettierrc.* "$1"/prettier.config.* ||
    { own "$1/package.json" && command grep -qE '"prettier"[[:space:]]*:' "$1/package.json"; }
}
uses_go() { any_own "$1/go.mod" "$1/go.work"; }
# A section, a dependency or a pre-commit hook; not a comment or another package such as ruff-lsp.
uses_ruff() {
  local entry='^[[:space:]]*(\[tool\.ruff[].]|ruff[[:space:]]*([]=<>!~;@[]|#|$))'
  local f within='^[^#]*(["'\'']ruff[[:space:]]*["'\''=<>!~;@[]|id:[[:space:]]*["'\'']?ruff|/ruff-pre-commit)'
  any_own "$1/ruff.toml" "$1/.ruff.toml" "$1/.venv/bin/ruff" "$1/venv/bin/ruff" && return 0
  for f in "$1/pyproject.toml" "$1/.pre-commit-config.yaml" "$1"/requirements*.txt; do
    ! own "$f" || ! command grep -qE "$entry|$within" "$f" || return 0
  done
  return 1
}
has_package() { own "$1/package.json"; }
has_tsc() { own "$1/node_modules/.bin/tsc" && [ -x "$1/node_modules/.bin/tsc" ]; }
has_pyproject() { own "$1/pyproject.toml"; }
has_editorconfig() { own "$1/.editorconfig"; }

# Prettier, Ruff and ty look for their configuration themselves, up to the root of the disk: the first two
# from the file, ty from the folder it runs in.
# own_config DIR LIST -> rc 1 when the first one on that way is not within $bound: the tool would format
# with the settings of someone else, or run them (prettier.config.js is a program). LIST puts the
# configurations of one folder into $configs. No configuration at all is rc 0.
configs=()
own_config() {
  local d=$1 f
  while :; do
    configs=()
    "$2" "$d"
    for f in ${configs[@]+"${configs[@]}"}; do own "$f" || return 1; done
    [ "${#configs[@]}" -eq 0 ] || return 0
    [ -n "$d" ] || return 0
    d=${d%/*}
  done
}
prettier_configs() {
  local f
  for f in "$1/.prettierrc" "$1"/.prettierrc.* "$1"/prettier.config.*; do
    [ -f "$f" ] || continue
    # An ending that is not known is no configuration here (a backup copy), but may be one above.
    case "${f##*/}" in
      .prettierrc | *.json | *.json5 | *.yaml | *.yml | *.toml | *.js | *.ts | *.[cm]js | *.[cm]ts) ;;
      *) ! below "$bound" "$1" || continue ;;
    esac
    configs+=("$f")
  done
  f=$1/package.json
  [ -f "$f" ] && jq -e 'objects | .prettier' "$f" >/dev/null && configs+=("$f")
  f=$1/package.yaml
  [ -f "$f" ] && command grep -qE "^[\"']?prettier[\"']?[[:space:]]*:" "$f" && configs+=("$f")
}
# toml_configs TOOL FOLDER FILE... -> each FILE, and pyproject.toml when it has a section [tool.TOOL].
toml_configs() {
  local tool=$1 folder=$2 f
  shift 2
  for f in "$@"; do [ ! -f "$folder/$f" ] || configs+=("$folder/$f"); done
  f=$folder/pyproject.toml
  [ -f "$f" ] && command grep -qE "^[[:space:]]*\\[[[:space:]]*tool[[:space:]]*\\.[[:space:]]*${tool}[[:space:]]*[].]" "$f" &&
    configs+=("$f")
}
ruff_configs() { toml_configs ruff "$1" ruff.toml .ruff.toml; }
ty_configs() { toml_configs ty "$1" ty.toml; }

# formatter NAME TEST [LIST] -> rc 0 when NAME is on PATH, the project of the file uses it, with a
# configuration of its own if any, and the file is no link and may be written (a replaced file would not
# ask). Reads the file, once for all steps.
formatter() {
  type -P "$1" >/dev/null && inside && [ ! -L "$file" ] && [ "$real" -ef "$file" ] &&
    [ -w "$real" ] && find_up "${real%/*}" "$2" && { [ -z "${3:-}" ] || own_config "${real%/*}" "$3"; } &&
    work_folder && cat -- "$real" >"$work/in"
}

# --- 1. Format ---

# replace -> puts $work/new in the place of the file, by rename(2): at every moment, whatever is killed,
# the name holds the whole old or the whole new text. (The Edit tool replaces the file in the same
# way, so there is no inode to keep.) The new file starts as a copy of the old one, for its mode, owner
# and attributes, in a folder that only this user can enter. rc 1 and no change when it cannot have
# them, or when the file no longer holds what the formatter read: another edit came, and it wins.
identity() { command ls -ldn -- "$1" | awk '{ sub(/[@.]$/, "", $1); print $1, $2, $3, $4 }'; }
volume() { stat -c %d -- "$1" || stat -f %d -- "$1"; }
copy() {
  case "$OSTYPE" in
    darwin* | *bsd*) cp -p -- "$1" "$2" ;;
    *) cp --preserve=all -- "$1" "$2" ;;
  esac
}
# swap IN FILE STAGED -> compares and renames in one process, which leaves the least time in between.
swap() {
  if type -P perl >/dev/null; then
    PERL5OPT='' PERL5LIB='' perl -e 'my @t = map { open my $f, "<:raw", $_ or exit 1; local $/; <$f> } @ARGV[0, 1];
      exit !($t[0] eq $t[1] && rename $ARGV[2], $ARGV[1])' -- "$@"
  else
    cmp -s -- "$1" "$2" && { mv -fT -- "$3" "$2" || mv -fh -- "$3" "$2"; } # GNU, else BSD: never into a folder
  fi
}
replace() {
  local place=$work here_volume rc
  [ ! -L "$file" ] && [ "$(place "$file")" = "$real" ] && ! init_open || return 1
  here_volume=$(volume "$work") && [ -n "$here_volume" ] && [ "$here_volume" = "$(volume "${real%/*}")" ] ||
    { beside=$(mktemp -d "${real%/*}/.omcustom-XXXXXX") && place=$beside; } || return 1
  copy "$real" "$place/staged" && [ "$(identity "$place/staged")" = "$(identity "$real")" ] &&
    cat -- "$work/new" >"$place/staged" && swap "$work/in" "$real" "$place/staged"
  rc=$?
  [ -z "$beside" ] || rm -rf -- "$beside"
  beside=""
  return "$rc"
}
# format NAME COMMAND... -> gives the text to COMMAND on stdin and takes the result from its stdout, with
# exit code 0 only. Something else may be on stdout too (a configuration or a wrapper that prints), so
# before a replacement the same call must print nothing for an empty text, and the result again for the
# result. rc 0 when the next step may follow.
# 126 and 127 mean that the tool is not really there (a version-manager shim, a missing interpreter).
format() {
  local name=$1 rc from=$work/in # `run` reads $from
  shift
  run 10 "$@"
  rc=$?
  if [ "$rc" -eq 0 ] && [ -s "$work/out" ] && ! cmp -s -- "$work/in" "$work/out"; then
    mv -f -- "$work/out" "$work/new"
    from=/dev/null
    run 10 "$@"
    rc=$?
    if [ "$rc" -eq 0 ] && [ ! -s "$work/out" ]; then
      from=$work/new
      run 10 "$@"
      rc=$?
      if [ "$rc" -eq 0 ] && cmp -s -- "$work/new" "$work/out"; then
        replace && mv -f -- "$work/new" "$work/in"
        return
      fi
    fi
    if [ "$rc" -ne 124 ]; then
      say "$name was not applied: it prints more than the formatted text (its configuration or a wrapper?), or another text each time."
      return 1
    fi
  fi
  case "$rc" in
    0) return 0 ;;
    126 | 127) ;;
    124) say "$name was stopped by the time limit; the file is as it was." ;;
    *) say_output err 5 "$name failed (exit $rc)" ;;
  esac
  return 1
}
case "$file" in
  *.ts | *.tsx | *.js | *.jsx)
    # Prettier reads its ignore files in the folder where it runs: the one of the session when that is
    # above the file, within the project, and has some, else the project. An .editorconfig is looked for
    # as far up as it can, so without one in the project it is switched off.
    if formatter prettier uses_prettier prettier_configs; then
      home=$found
      base=$(pwd -P)
      if below "$bound" "$base" && below "$base" "$real" && any_own "$base/.prettierignore" "$base/.gitignore"; then
        home=$base
      fi
      if find_up "${real%/*}" has_editorconfig; then
        format prettier run_in "$home" prettier --stdin-filepath "$real"
      else
        format prettier run_in "$home" prettier --no-editorconfig --stdin-filepath "$real"
      fi
    fi
    ;;
  *.go)
    if formatter gofmt uses_go; then format gofmt gofmt; fi
    ;;
  *.py)
    # --exit-zero: findings that stay are no failure; a failed run still is.
    if formatter ruff uses_ruff ruff_configs; then
      format 'ruff format' ruff format --quiet --stdin-filename "$real" - &&
        format 'ruff check' ruff check --fix --exit-zero --quiet --stdin-filename "$real" -
    fi
    ;;
esac

# --- 2. Hash of the formatted file ---

# None when the file is no longer what the formatter read or what replaced it: then the next Edit shall
# warn, or the hook of the other edit stores its own. The text goes along, so that a change in this very
# moment is not taken for known. The store is named by the parent of the hook, not of this child.
known=${work:+$work/in}
[ -e "$known" ] || known=""
if [ -z "$known" ] || cmp -s -- "$known" "$file"; then
  printf '%s\n' "$input" | OMCUSTOM_HOOK_PPID=$hook_ppid OMCUSTOM_HOOK_CONTENT=$known \
    bash "$here/content-hash-validator.sh" >/dev/null
fi

# --- 3. Check ---

# A linked file or folder is checked as part of the project that holds it, not of the one that links it.

# own_errors -> the tsc errors of the file on stdin, first the count, then at most 10 lines. Runs in the
# folder tsc ran in: `-ef` compares the files themselves, so links and relative paths do not matter.
# The place can also be part of a path or of the message, hence every candidate from the right.
own_errors() {
  local line path count=0 kept="" re='^(.*)\([0-9]+,[0-9]+\): error TS[0-9]+: '
  while IFS= read -r line || [ -n "$line" ]; do
    path=$line
    while [[ $path =~ $re ]]; do
      path=${BASH_REMATCH[1]}
      [ "$path" -ef "$real" ] || continue
      count=$((count + 1))
      [ "$count" -gt 10 ] || kept+=$'\n'$line
      break
    done
  done
  printf '%s%s' "$count" "$kept"
}
check_types() {
  local root errors
  find_up "${real%/*}" has_package && own "$found/tsconfig.json" || return 0
  root=$found
  find_up "$root" has_tsc || return 0
  run 30 run_in "$root" "$found/node_modules/.bin/tsc" --noEmit --pretty false
  if [ $? -eq 124 ]; then
    say 'tsc was stopped by the time limit; the types were not checked.'
    return 0
  fi
  errors=$(cd -- "$root" && own_errors <"$work/out" | LC_ALL=C cut -b1-400)
  case "$errors" in
    '' | 0*) return 0 ;;
  esac
  say "TypeScript errors in this file: ${errors%%$'\n'*} (at most 10 shown)"
  say "${errors#*$'\n'}"
}
check_python() {
  local root=$bound
  type -P ty >/dev/null || return 0
  if find_up "${real%/*}" has_pyproject; then root=$found; fi
  own_config "$root" ty_configs || return 0
  run 30 run_in "$root" ty check "$real"
  case $? in
    1) say_output out 10 'ty reports' ;;
    124) say 'ty was stopped by the time limit; the types were not checked.' ;;
  esac
}
case "$file" in
  *.ts | *.tsx) ! inside || init_open || check_types ;;
  *.py) ! inside || init_open || check_python ;;
esac

[ -n "$report" ] || exit 0
# A cut in the middle of a character leaves U+FFFD at the end of the line.
jq -cn --arg file "$file" --arg report "$report" '
  {hookSpecificOutput: {hookEventName: "PostToolUse", additionalContext:
    ("[Edit-Checks] \($file)\n" + ($report | gsub("\ufffd+(?=\n)"; "") | rtrimstr("\n")))}}'
exit 0
