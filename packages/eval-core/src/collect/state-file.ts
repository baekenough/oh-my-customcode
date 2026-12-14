import { execFileSync } from 'node:child_process';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readdirSync,
  readSync,
  type Stats,
  statSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

// ---------------------------------------------------------------------------
// Hook state-file reader (#2021)
//
// The hooks keep their state files in a per-user directory (#2048: <base>/omcustom-state-<uid>, e.g.
// .claude-task-outcomes-<PPID>). The directory is private (0700), but a file inside it may still be
// planted or swapped, so state files are read only through readOwnedStateFile(): it never throws
// and never blocks. The directory itself is resolved read-only by resolveStateDir().
//
// This module imports Node built-ins only. The same logic (tab-indented) lives in
// packages/serve/src/lib/server/state-file.ts; the two packages do not depend on each other.
// ---------------------------------------------------------------------------

export const DEFAULT_MAX_STATE_BYTES = 1_048_576;

// `.claude-task-outcomes-<digits>` only: excludes mktemp siblings such as
// `.claude-task-outcomes-123.AbCdEf` that the hooks create next to the real file.
const OUTCOME_FILE_NAME = /^\.claude-task-outcomes-\d+$/;

const RETRY = Symbol('retry');

type Attempt = string | null | typeof RETRY;

/** The parts of fs.Stats that the parent-directory check reads. */
export type ParentStat = Pick<Stats, 'isDirectory' | 'mode' | 'uid'>;

/**
 * TEST-ONLY seam for readOwnedStateFileWithSeam(). Production code calls readOwnedStateFile(),
 * which passes an empty seam. The seam lets a test reach states that need a second uid or a race:
 * a parent directory owned by someone else, and a swap between the lstat and the open.
 */
export interface StateFileSeam {
  /** Replaces statSync for the parent directory; the real owner/sticky rule still runs on it. */
  statParent?: (dir: string) => ParentStat;
  /** Called between the lstat and the open of attempt number `tries` (0, then 1 after a retry). */
  afterLstat?: (tries: number) => void;
}

// Empty counts as unset, like the hooks' `${VAR:-default}`.
function envValue(name: string): string | undefined {
  const value = process.env[name];
  return value ? value : undefined;
}

const GETCONF_PATH = '/usr/bin/getconf';
const GETCONF_TIMEOUT_MS = 2000;
const STATE_DIR_PREFIX = 'omcustom-state-';

/** The parts of fs.Stats that the state-directory check reads. */
export type StateDirStat = Pick<Stats, 'isDirectory' | 'mode' | 'uid'>;

/**
 * Injection points for resolveStateDir(). Production code calls stateDir(), which passes none of
 * them; every field defaults to the real process/OS value. Tests use them to reach darwin and
 * linux branches, getconf failures and a directory owned by another uid on any machine.
 */
export interface StateDirDeps {
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  uid?: number;
  /** Raw stdout of `getconf DARWIN_USER_TEMP_DIR`, or null when it cannot be obtained. */
  getconf?: () => string | null;
  /** Replaces lstatSync for the final path component only; the mode/owner rule still runs on it. */
  lstat?: (path: string) => StateDirStat;
}

let cachedGetconfOutput: string | undefined;

// Absolute path, not a PATH lookup: the reader must not run a planted `getconf`. Only a successful
// non-empty answer is cached; a failure is retried on the next call.
function runGetconf(): string | null {
  if (cachedGetconfOutput !== undefined) return cachedGetconfOutput;
  try {
    const output = execFileSync(GETCONF_PATH, ['DARWIN_USER_TEMP_DIR'], {
      encoding: 'utf8',
      timeout: GETCONF_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    if (output.trim() === '') return null;
    cachedGetconfOutput = output;
    return output;
  } catch {
    return null;
  }
}

// getconf prints an absolute directory with a trailing slash and newline. Anything else is refused.
function darwinBase(getconf: () => string | null): string | null {
  let raw: string | null;
  try {
    raw = getconf();
  } catch {
    return null;
  }
  if (raw === null) return null;
  const base = raw.replace(/\n+$/, '').replace(/\/+$/, '');
  return base.startsWith('/') ? base : null;
}

// One lstat of the final component: a symlink reports isDirectory() === false, so it is refused.
function isPrivateOwnedDir(stat: StateDirStat, uid: number): boolean {
  return (
    stat.isDirectory() &&
    stat.uid === uid &&
    (stat.mode & 0o077) === 0 &&
    (stat.mode & 0o700) === 0o700
  );
}

/**
 * Resolves the hook state directory without creating it (read-only).
 * OMCUSTOM_STATE_DIR set and non-empty: returned verbatim, not created and not checked (the
 * #2021 semantics, same as the hooks; file-level hasSafeParent() still guards each file in it).
 * Otherwise the computed default <base>/omcustom-state-<uid>, with base = `getconf
 * DARWIN_USER_TEMP_DIR` (trailing slash stripped) on darwin, /tmp elsewhere. Only the default is
 * checked: null, never a fallback path, when getconf fails or prints nothing, the uid is unknown,
 * or one lstat does not show a real directory owned by this uid with no group/other bits and
 * owner rwx (missing, symlink, foreign owner, wrong mode).
 */
export function resolveStateDir(deps: StateDirDeps = {}): string | null {
  try {
    const override = (deps.env ?? process.env).OMCUSTOM_STATE_DIR;
    if (override) return override;
    const uid = deps.uid ?? (typeof process.getuid === 'function' ? process.getuid() : undefined);
    if (uid === undefined) return null;
    const platform = deps.platform ?? process.platform;
    const base = platform === 'darwin' ? darwinBase(deps.getconf ?? runGetconf) : '/tmp';
    if (base === null) return null;
    const dir = `${base}/${STATE_DIR_PREFIX}${uid}`;
    const stat = (deps.lstat ?? ((path: string) => lstatSync(path)))(dir);
    return isPrivateOwnedDir(stat, uid) ? dir : null;
  } catch {
    return null; // missing directory, no permission, or an unreadable path: show no live data
  }
}

/** Directory that holds the hook state files, or null when there is no safe one (see resolveStateDir). */
export function stateDir(): string | null {
  return resolveStateDir();
}

/**
 * Path of the outcome log for one session: OMCUSTOM_TASK_OUTCOMES_FILE, else
 * <state dir>/.claude-task-outcomes-<ppid>; null when there is no override and no safe state dir.
 * `deps` is the test-only StateDirDeps seam; production callers omit it.
 */
export function taskOutcomesPath(ppid: string, deps?: StateDirDeps): string | null {
  const override = envValue('OMCUSTOM_TASK_OUTCOMES_FILE');
  if (override) return override;
  const dir = resolveStateDir(deps);
  return dir === null ? null : `${dir}/.claude-task-outcomes-${ppid}`;
}

/**
 * Outcome files to read. OMCUSTOM_TASK_OUTCOMES_FILE set means only that file; otherwise the
 * names in stateDir() (none when it is null) that match /^\.claude-task-outcomes-\d+$/ (sorted).
 */
export function findTaskOutcomeFiles(): string[] {
  const override = envValue('OMCUSTOM_TASK_OUTCOMES_FILE');
  if (override) return [override];
  const dir = stateDir();
  if (dir === null) return [];
  try {
    return readdirSync(dir)
      .filter((name) => OUTCOME_FILE_NAME.test(name))
      .sort()
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
}

// The parent must be (sticky and root-owned) or owned by us. statSync follows a symlinked
// parent (macOS /tmp -> /private/tmp, root-owned and sticky). Throws when the parent is missing.
export function hasSafeParent(
  path: string,
  uid: number,
  statParent: (dir: string) => ParentStat = (dir) => statSync(dir)
): boolean {
  const parent = statParent(dirname(path));
  if (!parent.isDirectory()) return false;
  return ((parent.mode & 0o1000) !== 0 && parent.uid === 0) || parent.uid === uid;
}

function isUsable(stat: Stats, uid: number, maxBytes: number): boolean {
  return stat.isFile() && stat.uid === uid && stat.nlink === 1 && stat.size <= maxBytes;
}

function readAll(fd: number, size: number): string {
  const buffer = Buffer.allocUnsafe(size);
  let offset = 0;
  while (offset < size) {
    const bytes = readSync(fd, buffer, offset, size - offset, null);
    if (bytes === 0) break;
    offset += bytes;
  }
  return buffer.toString('utf8', 0, offset);
}

function readPinned(fd: number, before: Stats, uid: number, maxBytes: number): Attempt {
  const after = fstatSync(fd);
  if (after.dev !== before.dev || after.ino !== before.ino) return RETRY;
  if (!isUsable(after, uid, maxBytes)) return RETRY;
  return readAll(fd, after.size);
}

function attempt(
  path: string,
  uid: number,
  maxBytes: number,
  tries: number,
  seam: StateFileSeam
): Attempt {
  const before = lstatSync(path);
  if (!isUsable(before, uid, maxBytes)) return null;
  seam.afterLstat?.(tries);
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch {
    return RETRY; // ELOOP (swapped to a symlink) or a vanished name
  }
  try {
    return readPinned(fd, before, uid, maxBytes);
  } finally {
    try {
      closeSync(fd);
    } catch {
      // nothing to do: the descriptor is gone either way
    }
  }
}

/**
 * Reads a hook state file only when it is safe to: one lstat must show a regular file owned by
 * this uid with link count 1, of at most maxBytes, inside a sticky root-owned or self-owned
 * parent; the file is then opened O_NOFOLLOW|O_NONBLOCK and fstat must show the same dev/ino.
 * A mismatch (our own ring-buffer rename swaps the inode) is retried once.
 * Returns null on any failure or refusal; never throws, never blocks (a FIFO is never read).
 */
export function readOwnedStateFile(
  path: string,
  maxBytes: number = DEFAULT_MAX_STATE_BYTES
): string | null {
  return readOwnedStateFileWithSeam(path, maxBytes, {});
}

/** Same as readOwnedStateFile(); the third argument is the test-only StateFileSeam. */
export function readOwnedStateFileWithSeam(
  path: string,
  maxBytes: number,
  seam: StateFileSeam
): string | null {
  try {
    if (typeof process.getuid !== 'function') return null;
    const uid = process.getuid();
    if (!hasSafeParent(path, uid, seam.statParent)) return null;
    for (let tries = 0; tries < 2; tries++) {
      const result = attempt(path, uid, maxBytes, tries, seam);
      if (result !== RETRY) return result;
    }
    return null;
  } catch {
    return null;
  }
}
