"""Where codex keeps the trust of a folder in a git checkout (#2118). Read-only.

Usage: python3 -I worktree.py main DIR
         Prints the main checkout of the linked worktree DIR is in, or nothing.
       python3 -I worktree.py root DIR
         Prints the folder codex trusts when asked about DIR: the main checkout
         of a linked worktree, else the checkout root, else DIR itself.

This follows openai/codex rust-v0.180.0, codex-rs/git-utils/src/trust.rs
(resolve_root_git_project_for_trust), with the same validation: a child can
write the repository's .git, so a worktree counts only when its .git file, the
`gitdir` file of <main>/.git/worktrees/<id> and the main checkout agree.
Directories are compared by (st_dev, st_ino). Nothing is run.
"""
import os
import stat
import sys

METADATA_MAX = 64 * 1024


def real_directory(path):
    """True if `path` itself (no symlink) is a directory."""
    try:
        return stat.S_ISDIR(os.lstat(path).st_mode)
    except OSError:
        return False


def read_metadata(path):
    """The stripped bytes of a small regular file (no symlink), or None."""
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW)
        try:
            if not stat.S_ISREG(os.fstat(fd).st_mode):
                return None
            data = os.read(fd, METADATA_MAX + 1)
        finally:
            os.close(fd)
    except (OSError, ValueError):
        return None
    data = data.strip()
    # git cannot mean a path with a NUL byte, and os functions raise on one.
    return data if data and len(data) <= METADATA_MAX and b"\0" not in data else None


def named_path(path, prefix=b""):
    """The path written in the metadata file `path` after `prefix`, made
    absolute against its directory, or None."""
    data = read_metadata(path)
    if data is None or not data.startswith(prefix):
        return None
    target = data[len(prefix):].strip()
    return os.path.join(os.path.dirname(path), os.fsdecode(target)) if target else None


def same_directory(a, b):
    """True if both paths are one existing directory."""
    try:
        st_a, st_b = os.stat(a), os.stat(b)
    except (OSError, ValueError):
        return False
    return stat.S_ISDIR(st_a.st_mode) and os.path.samestat(st_a, st_b)


def checkout_root(directory):
    """The nearest directory at or above `directory` holding `.git`, or None."""
    d = os.path.realpath(directory)
    while not os.path.lexists(os.path.join(d, ".git")):
        up = os.path.dirname(d)
        if up == d:
            return None
        d = up
    return d


def linked_worktree(root):
    """The main checkout of the linked worktree `root`,
    or None unless every link between the three agrees."""
    git_dir = named_path(os.path.join(root, ".git"), b"gitdir:")
    if git_dir is None or not real_directory(git_dir):
        return None
    canonical = os.path.realpath(git_dir)
    worktrees = os.path.dirname(canonical)
    common = os.path.dirname(worktrees)
    back = named_path(os.path.join(canonical, "gitdir"))
    named_common = named_path(os.path.join(canonical, "commondir"))
    if (
        os.path.basename(worktrees) != "worktrees"
        or back is None
        or os.path.basename(back) != ".git"
        or not same_directory(os.path.dirname(back), root)
        or named_common is None
        or not same_directory(named_common, common)
    ):
        return None
    main = os.path.dirname(os.path.dirname(os.path.dirname(os.path.normpath(git_dir))))
    main_git = os.path.join(main, ".git")
    if not real_directory(main_git):
        main_git = named_path(main_git, b"gitdir:")
    if main_git is None or not same_directory(main_git, common):
        return None
    return main


def main():
    args = sys.argv[1:]
    if len(args) != 2 or args[0] not in ("main", "root"):
        print("usage: worktree.py main|root DIR", file=sys.stderr)
        sys.exit(2)
    root = checkout_root(args[1])
    folder = linked_worktree(root) if root else None
    if args[0] == "root":
        folder = os.path.realpath(folder or root or args[1])
    if folder:
        sys.stdout.buffer.write(os.fsencode(folder) + b"\n")


if __name__ == "__main__":
    main()
