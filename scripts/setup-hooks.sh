#!/bin/sh
# Lets git run the hooks in .husky/ of this repository. `prepare` runs this on every `bun install`.
#
# It sets core.hooksPath to the relative path .husky, so the main folder and every linked worktree
# run the hook of their own checkout. A copy in .git/hooks would go stale, and in a linked worktree
# .git is a file. The script never changes a hooks path that is already set, and never writes to or
# disables a hook that somebody else put into the hooks folder of git.

HOOKS=.husky
# Up to v2.0.51 this script copied .husky/pre-commit into the hooks folder of git. These are the
# git ids of all versions it can have copied. The list is complete, because no copy is made any more.
SHIPPED="
7902c893052691373e31d81413a383df2523db32
63ee43d6f7e522c499d979ecf4af64b8385a084a
79f6658c2c7e0cbcbadb3cf9a41fab923ef7a1fc
3713303c8617fb0171b6d5a1ad5403bdcbb75c1f
7dd162156577461a9eca162a52ca975ab42df7a3
dfe17dbffb5c5b0847d00553ffaaffbe2e799259
090af4261a97708d0f56366b6c821f5f2eefd41b
5353c712892700f610ffe0c0e88c2bb041475382
ae194c64d406a6bbf044665fe404f3b9dce3361b
a33d67cd7f625a8bee2bbd3deafa284eb787971b
e996a505fd0fb24a14dc8c1fa9820a20bbd3bfe9
411e9474b5a23d43bfbb22b3702369c42f4e10ec
"

say() {
    echo "Git hooks: $1"
}

root=$(cd "$(dirname "$0")/.." && pwd -P) || exit 1
cd "$root" || exit 1

if ! command -v git >/dev/null 2>&1; then
    say "git not found, nothing to set up."
    exit 0
fi
# An exported tree can lie inside another repository, whose settings are not ours to change.
if [ "$(git rev-parse --show-toplevel 2>/dev/null)" != "$root" ]; then
    say "$root is not the top folder of a git repository, nothing to set up."
    exit 0
fi
if [ ! -x "$HOOKS/pre-commit" ]; then
    say "$HOOKS/pre-commit is missing or not executable, nothing was set up." >&2
    exit 1
fi

current=$(git config --get core.hooksPath)
status=$?
if [ "$status" -gt 1 ]; then # 1 means that the key is not set
    say "git could not read core.hooksPath (exit $status), nothing was set up." >&2
    exit 1
fi
if [ "$status" -eq 0 ]; then
    if [ "$(cd "$current" 2>/dev/null && pwd -P)" = "$root/$HOOKS" ]; then
        say "already active ($HOOKS)."
    else
        say "core.hooksPath is '$current', left as it is. To use the hooks of this folder: git config core.hooksPath $HOOKS"
    fi
    exit 0
fi

# With core.hooksPath set, git ignores its own hooks folder. So look for hooks of the user first.
if ! folder=$(git rev-parse --git-common-dir); then
    say "git could not name its folder, nothing was set up." >&2
    exit 1
fi
folder=$folder/hooks

# is_our_copy <file>: an unchanged copy that this script made, or a copy of the present hook. With
# any other content it is a hook of the user, even when it began as our copy.
is_our_copy() {
    [ "$1" = "$folder/pre-commit" ] || return 1
    if cmp -s "$1" "$HOOKS/pre-commit"; then
        return 0
    fi
    id=$(git hash-object --no-filters "$1") || return 1
    case "$SHIPPED" in
        *"
$id
"*) return 0 ;;
    esac
    return 1
}

for hook in "$folder"/*; do
    case "$hook" in
        *.sample) continue ;;
    esac
    [ -f "$hook" ] || continue
    if ! is_our_copy "$hook"; then
        say "found your hook $hook, nothing was changed. To use $HOOKS instead: git config core.hooksPath $HOOKS"
        exit 0
    fi
done

if ! git config core.hooksPath "$HOOKS"; then
    say "core.hooksPath could not be set, nothing was set up." >&2
    exit 1
fi
say "active, core.hooksPath is now $HOOKS."
