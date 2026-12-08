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
// The hooks keep predictable files under /tmp (e.g. /tmp/.claude-task-outcomes-<PPID>). Any other
// local user can plant a FIFO, a symlink or a hard link at such a name, so these files are read
// only through readOwnedStateFile(): it never throws and never blocks.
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

/** Directory that holds the hook state files: OMCUSTOM_STATE_DIR, else the literal /tmp. */
export function stateDir(): string {
  return envValue('OMCUSTOM_STATE_DIR') ?? '/tmp';
}

/** Path of the outcome log for one session: OMCUSTOM_TASK_OUTCOMES_FILE, else <dir>/.claude-task-outcomes-<ppid>. */
export function taskOutcomesPath(ppid: string): string {
  return envValue('OMCUSTOM_TASK_OUTCOMES_FILE') ?? `${stateDir()}/.claude-task-outcomes-${ppid}`;
}

/**
 * Outcome files to read. OMCUSTOM_TASK_OUTCOMES_FILE set means only that file; otherwise the
 * names in stateDir() that match /^\.claude-task-outcomes-\d+$/ (sorted).
 */
export function findTaskOutcomeFiles(): string[] {
  const override = envValue('OMCUSTOM_TASK_OUTCOMES_FILE');
  if (override) return [override];
  const dir = stateDir();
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
