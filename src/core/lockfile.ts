/**
 * Lockfile module for three-way merge support
 *
 * Records SHA-256 checksums of all template files at install time.
 * Enables three-way merge during `omcustom update` by providing
 * the original template state (base) to detect user modifications
 * vs. upstream template changes.
 */

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, type Stats } from 'node:fs';
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import {
  fileExists,
  getPackageRoot,
  parseJsonWithoutBom,
  readJsonFile,
  resolveTemplatePath,
} from '../utils/fs.js';
import { debug, warn } from '../utils/logger.js';
import { isProtectedFile } from './file-preservation.js';
import { gitChildEnv } from './git-env.js';
import { getComponentPath, getProviderLayout, type InstallComponent } from './layout.js';
import {
  assertReplaceable,
  outsideFolderReason,
  outsideLinkReason,
  placeToWrite,
} from './project-path.js';
import { ReplaceGuard, RunBackup } from './replace-guard.js';
import { type FileRead, readUserFile, writtenAs } from './user-file.js';

export const LOCKFILE_NAME = '.omcustom.lock.json';
export const LOCKFILE_VERSION = 1 as const;

/**
 * Per-file entry in the lockfile
 */
export interface LockfileEntry {
  /** SHA-256 hash of the template file at install time */
  templateHash: string;
  /** File size in bytes at install time */
  size: number;
  /**
   * Component this file belongs to (rules, agents, skills, guides, hooks, contexts, or the
   * retired ontology, see RETIRED_LOCKFILE_COMPONENT_PATHS)
   */
  component: string;
}

/**
 * Root lockfile structure
 */
export interface Lockfile {
  /** Lockfile format version */
  lockfileVersion: typeof LOCKFILE_VERSION;
  /** oh-my-customcode version that generated this lockfile */
  generatorVersion: string;
  /**
   * ISO timestamp (`Date#toISOString()` format) of generation. Only
   * `generateAndWriteLockfileForDir` keeps the previous value when a regeneration changes
   * nothing; it is called by `bun run build` (scripts/sync-source-lockfile.ts), the installer
   * and the updater. `exportSnapshot` embeds a freshly generated lockfile (new timestamp) in
   * the export, and `syncCheck` compares an in-memory snapshot that is never written. It is
   * not part of the content comparison.
   */
  generatedAt: string;
  /** Template manifest version at install time */
  templateVersion: string;
  /**
   * True when every entry is the hash of content that a command of ours wrote, so that a file with
   * that hash holds no edits ({@link isTrustedLockfile}). Written since 2.0.46; the lockfiles before
   * it also recorded edited files as they were on disk (#2128).
   */
  recordsShipped?: true;
  /**
   * {@link managedEntryHash} of the region that `init` or `update` last rendered for the entry document.
   * Never made from the file on the disk, which can hold edits. Written since 2.0.53; older versions drop
   * it with every field that they do not know.
   */
  managedEntryHash?: string;
  /** Written by `init`, and kept by `update`: the installed version, and since when */
  version?: string;
  installedAt?: string;
  updatedAt?: string;
  /**
   * Per-file entries, keyed by relative path from project root. Generated in ascending
   * code-unit (locale-independent) path order so the serialized lockfile does not depend on
   * the filesystem's directory enumeration order.
   *
   * Only the fields declared here are read, compared and written: unknown top-level or
   * per-entry fields found in an existing lockfile are ignored and dropped on regeneration.
   */
  files: Record<string, LockfileEntry>;
}

/**
 * Diff result between two lockfiles
 */
export interface LockfileDiff {
  /** Files in current but not in base */
  added: string[];
  /** Files in base but not in current */
  removed: string[];
  /** Files in both but with different hashes */
  modified: string[];
  /** Files in both with same hash */
  unchanged: string[];
}

/**
 * Components tracked by the lockfile.
 * Derived from layout.ts to maintain a single source of truth.
 * Excludes 'entry-md' which is handled separately (project root docs).
 */
export const LOCKFILE_COMPONENTS: readonly InstallComponent[] = [
  'rules',
  'agents',
  'skills',
  'hooks',
  'contexts',
  'guides',
] as const;

/**
 * Component path mapping: directory path prefix -> component name.
 * Computed from layout.ts getComponentPath(). Only these roots are walked and listed.
 */
const COMPONENT_PATHS: ReadonlyArray<readonly [string, string]> = LOCKFILE_COMPONENTS.map(
  (component) => [getComponentPath(component), component] as const
);

/** Update merges this file, so its entry is the merged content. */
const RULES_INDEX_PATH = `${getComponentPath('rules')}/index.yaml`;

/** A component oh-my-customcode no longer installs (#1960). */
export type RetiredLockfileComponent = 'ontology';

/**
 * Retired components: directory path prefix -> component name. Never walked or listed (nothing is
 * installed there any more), but {@link resolveLockfileComponent} still resolves their paths, so
 * leftovers of an earlier install stay retirable (`isRetirablePath`, the retired-paths generator)
 * and their old lock entries can still be carried.
 */
export const RETIRED_LOCKFILE_COMPONENT_PATHS: ReadonlyArray<
  readonly [string, RetiredLockfileComponent]
> = [['.claude/ontology', 'ontology']];

/** Whether `component` (a {@link resolveLockfileComponent} result) is a retired component. */
export function isRetiredLockfileComponent(
  component: string
): component is RetiredLockfileComponent {
  return RETIRED_LOCKFILE_COMPONENT_PATHS.some(([, name]) => name === component);
}

/** Every prefix {@link resolveLockfileComponent} recognizes: the active ones first. */
const RESOLVABLE_COMPONENT_PATHS: ReadonlyArray<readonly [string, string]> = [
  ...COMPONENT_PATHS,
  ...RETIRED_LOCKFILE_COMPONENT_PATHS,
];

/**
 * Options for lockfile generation.
 */
export interface LockfileGenerationOptions {
  /**
   * Record only files git would carry into a fresh clone of this working tree: tracked files
   * (including force-added files that match an ignore rule) plus untracked files that are
   * not ignored. Files matched by an ignore rule and not tracked are left out (#1819).
   *
   * Intended for the source repository's own lockfile (`bun run build`), whose tracked copy
   * must be reproducible from a clone. Installed projects (installer/updater) keep the
   * default `false`: there the lockfile describes what was installed, which is deliberately
   * independent of git.
   *
   * A walked file is kept only if `git ls-files --cached --others --exclude-standard` lists it,
   * so git's own structure rules decide: nothing below a symlinked directory, an untracked
   * nested repository (listed as `dir/`) or a gitlink is recorded, while tracked files are kept
   * even if someone ran `git init` inside their directory. When git spells a path differently
   * from the file system, matching falls back from exact bytes to NFC-normalized comparison
   * (NFD names on macOS), then — only when the repository's `core.ignorecase` is true — to a
   * case-insensitive comparison (case-only renames). Invariant: a tracked file present on disk
   * is never dropped over a spelling difference. Caveats: the fallbacks fail toward inclusion,
   * so an ignored spelling twin of a visible path (same name up to NFC or case) is also kept;
   * and keys use the on-disk spelling, which can differ from a clone's (a clone writes git's
   * spelling, e.g. NFC).
   *
   * Requires `targetDir` to be the root of its own git work tree, with a `git` binary on PATH;
   * otherwise generation rejects (never silently falls back to an unfiltered walk, and never
   * filters against a parent repository's rules). Ignore rules come from
   * `git ls-files --exclude-standard`: the repository's `.gitignore` files and
   * `.git/info/exclude`, and per-user excludes (`core.excludesFile`, default
   * `$XDG_CONFIG_HOME/git/ignore`) also apply. That is deliberate: a file this machine's user
   * ignores is never added from this machine, so it is not in a clone either. Defaults to
   * `false`.
   */
  excludeGitIgnored?: boolean;
  /**
   * Additional exact canonical relative paths retired by an installed-project migration. Files may
   * remain on disk for user preservation, but must not become managed template entries again.
   * The three built-in retired RTK paths are always excluded, including with an empty list.
   * No glob, prefix, case-folding or Unicode normalization matching is performed.
   */
  retiredPaths?: readonly string[];
  /**
   * Template directory that defines ownership (#1935). When set, a walked file is recorded only
   * if the same relative path names a file under this directory (`templates/<path>`, following
   * symlinks, exact code-unit match). That is the mapping `updateComponent` and the installer use
   * to copy templates (`templates/<component path>/<rel>` → `<target>/<component path>/<rel>`),
   * so files without a template counterpart — user-created custom files and leftovers that
   * oh-my-customcode no longer ships — are not recorded. A user-modified template file is still
   * recorded, with its on-disk hash. When unset, every walked file is recorded.
   */
  templateRoot?: string;
  /** Record only the paths this accepts; the others are not even read */
  isIncluded?: (path: string) => boolean;
}

/**
 * Options for {@link generateAndWriteLockfileForDir}.
 */
export interface LockfileWriteOptions extends LockfileGenerationOptions {
  /**
   * Record only template-owned files (default `true`): when `templateRoot` is unset, it defaults
   * to this package's `templates/` directory. Installed projects (init/update) use the default
   * (#1935). `false` records every walked file and ignores `templateRoot`; the source repository
   * build (scripts/sync-source-lockfile.ts) opts out because its lockfile describes the
   * repository's own `.claude/` and `guides/`, not an installation.
   */
  templateOwned?: boolean;
  /**
   * Entries of the previous lockfile to keep although the walk does not record them (#1935
   * follow-up): leftovers of files oh-my-customcode no longer ships that are still unmodified
   * shipped copies, so a later update can still prove ownership and remove them. The caller
   * (the updater) decides which entries qualify; this function only adds them. A carried key is
   * ignored when it is not an exact canonical relative file path inside a lockfile component,
   * when it is a retired path (`retiredPaths`, including the built-in RTK paths), or when the
   * walk already recorded it. Only `templateHash`, `size` and `component` are written.
   */
  carriedEntries?: Readonly<Record<string, LockfileEntry>>;
  /**
   * The lockfile before this run (null: there was none). When given, the new lockfile records only
   * what our commands wrote and says so ({@link Lockfile.recordsShipped}, #2128): a file that
   * differs from the template keeps the entry it had in a trusted lockfile, or gets the one of the
   * template. Recording the content on disk instead would make an edited file look unmodified, and
   * the next update would replace it without a backup.
   */
  shippedBaseline?: Lockfile | null;
  /**
   * With `shippedBaseline`: the bytes of the rules index that this run's merge made. Every other
   * entry is the hash of a template file, or of what an earlier run recorded.
   */
  rulesIndex?: Buffer;
  /**
   * With `shippedBaseline`: {@link managedEntryHash} of the region that this run rendered. Without it, the
   * one that `shippedBaseline` has stays.
   */
  entryHash?: string;
  /** False when a carried entry is not known to be shipped content: the lockfile then proves nothing */
  carriedAreShipped?: boolean;
  /** The guard of the run, which saves a file that is not a lockfile of ours */
  guard?: ReplaceGuard;
  /** The lockfile file that `shippedBaseline` was read from: only that one is replaced */
  read?: FileRead;
  /** Also record the version as installed, in the same write (`init`) */
  asInstalled?: boolean;
}

const execFileAsync = promisify(execFile);

/** Guidance appended to every git failure in `excludeGitIgnored` mode. */
const GIT_REQUIRED_HINT =
  'build from a git checkout: excluding ignored local files from the lockfile requires git (#1819)';

async function runGit(targetDir: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd: targetDir,
      env,
      encoding: 'utf-8',
      maxBuffer: 256 * 1024 * 1024,
    });
    return stdout;
  } catch (err) {
    const detail = err instanceof Error ? err.message.trim() : String(err);
    throw new Error(`git ${args[0]} failed in ${targetDir}: ${detail} — ${GIT_REQUIRED_HINT}`);
  }
}

/**
 * Paths git would carry into a fresh clone, indexed for exact and fallback matching.
 */
interface GitVisiblePaths {
  /** Paths exactly as git printed them. */
  exact: ReadonlySet<string>;
  /** The same paths, NFC-normalized. */
  nfc: ReadonlySet<string>;
  /** NFC-normalized and lower-cased; `null` unless the repository sets `core.ignorecase`. */
  folded: ReadonlySet<string> | null;
}

function foldCase(nfcPath: string): string {
  return nfcPath.toLowerCase();
}

/**
 * Whether a walked path (relative, forward slashes, on-disk spelling) is one git lists:
 * exact bytes first, then NFC-normalized, then case-insensitive when `core.ignorecase` is set.
 */
function isGitVisible(visible: GitVisiblePaths, relativePath: string): boolean {
  if (visible.exact.has(relativePath)) {
    return true;
  }
  const nfc = relativePath.normalize('NFC');
  if (visible.nfc.has(nfc)) {
    return true;
  }
  return visible.folded?.has(foldCase(nfc)) ?? false;
}

/** Remove one trailing newline (git's line terminator); path characters, spaces included, stay. */
function stripFinalNewline(output: string): string {
  return output.endsWith('\n') ? output.slice(0, -1) : output;
}

/**
 * Reject unless `targetDir` is the root of its own work tree (compared by realpath, so `/var`
 * and `/private/var` agree): a subdirectory, or a directory inside another repository
 * (including one that repository ignores), would otherwise be filtered by the wrong rules.
 */
async function assertGitWorkTreeRoot(targetDir: string, env: NodeJS.ProcessEnv): Promise<void> {
  const topLevel = stripFinalNewline(
    await runGit(targetDir, ['rev-parse', '--show-toplevel'], env)
  );
  let realTop: string;
  let realTarget: string;
  try {
    [realTop, realTarget] = await Promise.all([realpath(topLevel), realpath(targetDir)]);
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(
      `cannot resolve the git work tree root of ${targetDir}: ${detail} — ${GIT_REQUIRED_HINT}`
    );
  }
  if (realTop !== realTarget) {
    throw new Error(
      `${targetDir} is not the root of its git work tree (root: ${topLevel}) — ${GIT_REQUIRED_HINT}`
    );
  }
}

/**
 * List the paths under the component roots that git would carry into a fresh clone: tracked
 * entries plus untracked entries not matched by an ignore rule (`ls-files --cached --others
 * --exclude-standard`), relative to `targetDir` with forward slashes. `-z` keeps unusual file
 * names (spaces, non-ASCII, newlines) unquoted.
 *
 * @throws when git fails or `targetDir` is not the root of its own git work tree
 */
async function listGitVisiblePaths(targetDir: string): Promise<GitVisiblePaths> {
  const env = gitChildEnv();
  await assertGitWorkTreeRoot(targetDir, env);

  const pathspecs = COMPONENT_PATHS.map(([prefix]) => prefix);
  const [listing, ignoreCase] = await Promise.all([
    runGit(
      targetDir,
      ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...pathspecs],
      env
    ),
    runGit(
      targetDir,
      ['config', '--type=bool', '--default=false', '--get', 'core.ignorecase'],
      env
    ),
  ]);

  const exact = new Set(listing.split('\0').filter((entry) => entry.length > 0));
  const nfc = new Set([...exact].map((entry) => entry.normalize('NFC')));
  const folded = stripFinalNewline(ignoreCase) === 'true' ? new Set([...nfc].map(foldCase)) : null;
  return { exact, nfc, folded };
}

/**
 * Compute SHA-256 hash of a file using a read stream.
 * Returns lowercase hex digest.
 */
export function computeFileHash(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);

    stream.on('error', (err) => {
      reject(err);
    });

    stream.on('data', (chunk) => {
      hash.update(chunk);
    });

    stream.on('end', () => {
      resolve(hash.digest('hex'));
    });
  });
}

/** Every top-level key that a version of ours wrote. Any other one is somebody's own. */
const OWN_KEYS: ReadonlySet<string> = new Set([
  'lockfileVersion',
  'generatorVersion',
  'generatedAt',
  'templateVersion',
  'recordsShipped',
  'managedEntryHash',
  'files',
  'version',
  'installedAt',
  'updatedAt',
  'components',
  'customizations',
  'snapshot',
]);

/** What is at the place of the lockfile. No file, one that cannot be read and another format differ. */
export type LockfileState =
  | { kind: 'absent'; read: FileRead }
  | { kind: 'unreadable'; reason: string }
  | {
      kind: 'present';
      /** The file as it was read, which is the only one that may be replaced */
      read: FileRead;
      /** The parsed file; undefined when it is not JSON */
      data: unknown;
      /** Why it is not JSON */
      reason?: string;
      /** It has the shape of a lockfile, or of the record that a snapshot install writes */
      isRecord: boolean;
      /** A record with no key of somebody else */
      isOurs: boolean;
    };

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function isRecordShape(data: unknown): data is Record<string, unknown> {
  if (!isObject(data)) return false;
  if (data.lockfileVersion === LOCKFILE_VERSION) return isObject(data.files);
  return (
    data.lockfileVersion === undefined &&
    typeof data.version === 'string' &&
    typeof data.installedAt === 'string'
  );
}

export async function readLockfileState(targetDir: string): Promise<LockfileState> {
  try {
    return stateOfLockfile(await readUserFile(join(targetDir, LOCKFILE_NAME)));
  } catch (err) {
    return { kind: 'unreadable', reason: String(err) };
  }
}

/** What a lockfile that was read is. */
function stateOfLockfile(read: FileRead): LockfileState {
  if (read.bytes === null) return { kind: 'absent', read };
  const text = read.bytes.toString('utf-8');
  try {
    const data = parseJsonWithoutBom(text);
    const isRecord = isRecordShape(data);
    const isOurs = isRecord && Object.keys(data).every((key) => OWN_KEYS.has(key));
    return { kind: 'present', read, data, isRecord, isOurs };
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return { kind: 'present', read, data: undefined, reason, isRecord: false, isOurs: false };
  }
}

/** The lockfile in a state, or null when it is none. Says nothing about why. */
export function lockfileOf(state: LockfileState): Lockfile | null {
  if (state.kind !== 'present' || state.reason !== undefined) return null;
  const { data } = state;
  const isLockfile =
    isObject(data) && data.lockfileVersion === LOCKFILE_VERSION && isObject(data.files);
  return isLockfile ? (data as unknown as Lockfile) : null;
}

/**
 * Read the lockfile from targetDir.
 * Returns null if the file does not exist or has an invalid lockfileVersion.
 */
export async function readLockfile(targetDir: string): Promise<Lockfile | null> {
  return (await readLockfileFile(targetDir)).lockfile;
}

/** {@link readLockfile} with what was read, for a run that writes a new one; undefined: unreadable. */
export async function readLockfileFile(
  targetDir: string
): Promise<{ lockfile: Lockfile | null; read: FileRead | undefined }> {
  const path = join(targetDir, LOCKFILE_NAME);
  const state = await readLockfileState(targetDir);
  const read = state.kind === 'unreadable' ? undefined : state.read;
  const lockfile = lockfileOf(state);
  if (state.kind === 'absent') debug('lockfile.not_found', { path });
  else if (state.kind === 'unreadable' || state.reason !== undefined) {
    warn('lockfile.read_failed', { path, error: state.reason ?? '' });
  } else if (lockfile === null) {
    const isVersion = isObject(state.data) && state.data.lockfileVersion === LOCKFILE_VERSION;
    if (isVersion) warn('lockfile.invalid_structure', { path });
    else warn('lockfile.invalid_version', { path });
  }
  return { lockfile, read };
}

/** The guard of a command that has none of its own. */
const ownGuard = (targetDir: string): ReplaceGuard =>
  new ReplaceGuard(targetDir, new RunBackup(targetDir, '.omcustom-backup-', 'retired'));

/** Throws when it cannot be replaced; otherwise whether the project itself holds it. */
async function assertLockfileReplaceable(targetDir: string): Promise<boolean> {
  const { file, replacedLink } = await placeToWrite(targetDir, join(targetDir, LOCKFILE_NAME));
  await assertReplaceable(file);
  return replacedLink === null;
}

/** Whether the lockfile on disk already says all of `next`, whatever else it holds. */
const isSameRecord = (next: Lockfile, previous: Lockfile | null): boolean =>
  previous !== null &&
  next.recordsShipped === previous.recordsShipped &&
  next.managedEntryHash === previous.managedEntryHash &&
  hasSameLockfileContent(next, previous);

/** What a new lockfile replaces, and how. */
export interface LockfileWrite {
  /** The guard of the run, which knows what was replaced afterwards */
  guard?: ReplaceGuard;
  /** The file that the new content was made from; without it, what is there now */
  read?: FileRead;
  /** Permission bits of the new content; an existing file can be stricter */
  mode?: number;
}

/**
 * The one writer of the lockfile. It replaces only what `read` says. The old one always
 * stays in the backup. Returns what is there now.
 */
export async function replaceLockfile(
  targetDir: string,
  lockfile: object,
  { guard, read, mode }: LockfileWrite = {}
): Promise<FileRead> {
  const path = join(targetDir, LOCKFILE_NAME);
  await assertLockfileReplaceable(targetDir);
  const old = read ?? (await readUserFile(path));
  const next = Buffer.from(JSON.stringify(lockfile, null, 2));
  const writer = guard ?? ownGuard(targetDir);
  const bits = old.bytes === null ? { createMode: mode } : { mode };
  const change = { read: old.bytes, place: old.place, next, ...bits };
  await writer.replaceText(path, change).catch((err: unknown) => {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`${LOCKFILE_NAME}: ${reason}`, { cause: err });
  });
  if (guard === undefined) writer.tellCaller();
  debug('lockfile.written', { path });
  return writer.isPreview ? old : writtenAs(path, next);
}

/** The keys that say which version is installed, and since when. */
function installRecord(previous: unknown, version: string): Record<string, string> {
  const now = new Date().toISOString();
  const since = isObject(previous) ? previous.installedAt : undefined;
  return {
    version,
    installedAt: typeof since === 'string' && since !== '' ? since : now,
    updatedAt: now,
  };
}

/** Record an installed version (a snapshot install), keeping everything a lockfile there holds. */
export async function recordInstalledVersion(
  targetDir: string,
  version: string,
  guard?: ReplaceGuard
): Promise<void> {
  const state = await readLockfileState(targetDir);
  if (state.kind === 'unreadable') throw new Error(state.reason);
  const existing = state.kind === 'present' && state.isRecord ? state.data : undefined;
  const record = { ...(isObject(existing) ? existing : {}), ...installRecord(existing, version) };
  await replaceLockfile(targetDir, record, { guard, read: state.read });
}

/**
 * Determine the lockfile component name for a relative path (`.claude/skills/x/SKILL.md` →
 * `skills`, `guides/x/y.md` → `guides`, `.claude/ontology/x.yaml` → the retired `ontology`). Uses
 * the first matching prefix from RESOLVABLE_COMPONENT_PATHS. Falls back to 'unknown' if no prefix
 * matches.
 */
export function resolveLockfileComponent(relativePath: string): string {
  // Normalize to forward slashes for cross-platform matching
  const normalized = relativePath.replace(/\\/g, '/');

  for (const [prefix, component] of RESOLVABLE_COMPONENT_PATHS) {
    if (normalized === prefix || normalized.startsWith(`${prefix}/`)) {
      return component;
    }
  }

  return 'unknown';
}

/** Whether init and update write `path`: a component file, a folder of them, or the entry doc. */
export async function isShippedPath(path: string): Promise<boolean> {
  if (path === getProviderLayout().entryFile) return true;
  return (
    resolveLockfileComponent(path) !== 'unknown' && (await fileExists(resolveTemplatePath(path)))
  );
}

/** What is at `path`, or behind the link there; the link itself when a file is outside the project. */
async function statEntry(path: string, projectRoot: string, followLinks: boolean): Promise<Stats> {
  const found = await stat(path);
  if (followLinks || found.isDirectory()) return found;
  const own = await lstat(path);
  const isOutside = own.isSymbolicLink() && (await outsideLinkReason(projectRoot, path)) !== null;
  return isOutside ? own : found;
}

/**
 * Walk a directory recursively and collect all file paths.
 * Skips entries that are not regular files. Links are followed while they stay inside the project;
 * the template walk follows all of them (`followLinks`).
 * Skips hidden entries (starting with '.') only at the top level of targetDir.
 */
async function collectFiles(
  dir: string,
  projectRoot: string,
  isTopLevel: boolean,
  followLinks = false,
  /** The real folders this one is in, so that a link back to one of them ends the walk */
  above: readonly string[] = []
): Promise<string[]> {
  const results: string[] = [];

  let entries: string[];
  let real: string;
  try {
    real = await realpath(dir);
    const isOutside = !followLinks && (await outsideFolderReason(projectRoot, dir)) !== null;
    entries = above.includes(real) || isOutside ? [] : await readdir(dir);
  } catch {
    // Directory does not exist or is not readable — skip silently
    return results;
  }

  for (const entry of entries) {
    // Skip hidden entries only at the project root level
    if (isTopLevel && entry.startsWith('.') && entry !== '.claude') {
      continue;
    }

    const fullPath = join(dir, entry);

    let fileStat: Stats;
    try {
      fileStat = await statEntry(fullPath, projectRoot, followLinks);
    } catch {
      // File disappeared between readdir and stat — skip
      continue;
    }

    if (fileStat.isDirectory()) {
      const subFiles = await collectFiles(fullPath, projectRoot, false, followLinks, [
        ...above,
        real,
      ]);
      results.push(...subFiles);
    } else if (fileStat.isFile()) {
      results.push(fullPath);
    }
    // Symlinks and other special files are intentionally skipped
  }

  return results;
}

/**
 * Return a copy of `files` with keys in ascending UTF-16 code-unit order.
 * Deliberately not `localeCompare`: the order must not vary with the host locale.
 */
function sortFilesByPath(files: Record<string, LockfileEntry>): Record<string, LockfileEntry> {
  const sorted = Object.keys(files).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(sorted.map((key) => [key, files[key]]));
}

export const RETIRED_RTK_PATHS = [
  '.claude/skills/rtk-exec/SKILL.md',
  '.claude/skills/rtk-exec/scripts/rtk-wrapper.cjs',
  '.claude/hooks/scripts/rtk-intercept.sh',
] as const;

/**
 * Whether `path` is an exact canonical relative file path: forward slashes only, no empty, `.` or
 * `..` segment (so no leading or trailing slash), and none of the characters `\ : * ? [ ] { }`
 * or NUL. Such a path is matched literally — it cannot act as a glob, escape the project root
 * or be absolute.
 */
export function isCanonicalRelativeFilePath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    !/[\\:*?[\]{}\0]/.test(path) &&
    !path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')
  );
}

/** Validates exact retirement keys before generation performs any filesystem work. */
function getRetiredPaths(options: LockfileGenerationOptions): Set<string> {
  const retiredPaths = new Set([...RETIRED_RTK_PATHS, ...(options.retiredPaths ?? [])]);
  for (const path of retiredPaths) {
    if (!isCanonicalRelativeFilePath(path)) {
      throw new Error('retiredPaths must contain exact canonical relative file paths');
    }
  }
  return retiredPaths;
}

/**
 * Relative paths (forward slashes) of every file under the component roots of `templateRoot`,
 * found with the same walk as the target. An absent template directory yields an empty set.
 */
export async function listTemplateFiles(templateRoot: string): Promise<Set<string>> {
  const files = new Set<string>();
  for (const [prefix] of COMPONENT_PATHS) {
    for (const absolutePath of await collectFiles(
      join(templateRoot, prefix),
      templateRoot,
      false,
      true
    )) {
      files.add(relative(templateRoot, absolutePath).replace(/\\/g, '/'));
    }
  }
  return files;
}

/**
 * Whether a walked path passes the optional git-visibility and template-ownership filters.
 */
function isRecordable(
  relativePath: string,
  gitVisible: GitVisiblePaths | null,
  templateFiles: ReadonlySet<string> | null
): boolean {
  if (gitVisible !== null && !isGitVisible(gitVisible, relativePath)) {
    debug('lockfile.entry_git_excluded', { path: relativePath });
    return false;
  }
  if (templateFiles !== null && !templateFiles.has(relativePath)) {
    debug('lockfile.entry_not_template_owned', { path: relativePath });
    return false;
  }
  return true;
}

/**
 * Generate a lockfile by walking all installed template files in targetDir.
 * Computes SHA-256 for each file and resolves the component from the path.
 * With `options.excludeGitIgnored`, only files git would carry into a fresh clone are kept.
 * With `options.templateRoot`, only files with a template counterpart are kept (#1935).
 */
export async function generateLockfile(
  targetDir: string,
  generatorVersion: string,
  templateVersion: string,
  options: LockfileGenerationOptions = {}
): Promise<Lockfile> {
  const retiredPaths = getRetiredPaths(options);
  const templateFiles =
    options.templateRoot === undefined ? null : await listTemplateFiles(options.templateRoot);
  return buildLockfile(
    targetDir,
    generatorVersion,
    templateVersion,
    options,
    retiredPaths,
    templateFiles
  );
}

/**
 * The walk behind {@link generateLockfile}, with the retired paths already validated and the
 * template file set (or `null` for no ownership filter) already listed.
 */
async function buildLockfile(
  targetDir: string,
  generatorVersion: string,
  templateVersion: string,
  options: LockfileGenerationOptions,
  retiredPaths: ReadonlySet<string>,
  templateFiles: ReadonlySet<string> | null
): Promise<Lockfile> {
  const files: Record<string, LockfileEntry> = {};
  const gitVisible = options.excludeGitIgnored ? await listGitVisiblePaths(targetDir) : null;

  // Walk each component root that may exist in the target directory
  const componentRoots = COMPONENT_PATHS.map(([prefix]) => join(targetDir, prefix));

  for (const componentRoot of componentRoots) {
    const exists = await fileExists(componentRoot);
    if (!exists) {
      debug('lockfile.component_dir_missing', { path: componentRoot });
      continue;
    }

    const allFiles = (await collectFiles(componentRoot, targetDir, false)).filter(
      (absolutePath) => !retiredPaths.has(relative(targetDir, absolutePath).replace(/\\/g, '/'))
    );

    for (const absolutePath of allFiles) {
      const relativePath = relative(targetDir, absolutePath).replace(/\\/g, '/');

      if (options.isIncluded?.(relativePath) === false) continue;
      if (!isRecordable(relativePath, gitVisible, templateFiles)) {
        continue;
      }

      let hash: string;
      let size: number;

      try {
        hash = await computeFileHash(absolutePath);
        const fileStat = await stat(absolutePath);
        size = fileStat.size;
      } catch (err) {
        warn('lockfile.hash_failed', { path: absolutePath, error: String(err) });
        continue;
      }

      const component = resolveLockfileComponent(relativePath);

      files[relativePath] = {
        templateHash: hash,
        size,
        component,
      };

      debug('lockfile.entry_added', { path: relativePath, component });
    }
  }

  return {
    lockfileVersion: LOCKFILE_VERSION,
    generatorVersion,
    generatedAt: new Date().toISOString(),
    templateVersion,
    files: sortFilesByPath(files),
  };
}

/**
 * Every way `previous` (typically read from disk) differs in content from `next` (typically
 * freshly generated), one human-readable line each: the three version fields, then paths only
 * in `next`, paths only in `previous`, and paths whose `templateHash`/`size`/`component`
 * differ. Empty when the content is the same. `generatedAt` is deliberately NOT compared, and
 * key order of `files` is irrelevant (comparison is by key lookup, not by serialization).
 * `previous` may come from disk, so its entries are checked defensively.
 */
export function describeLockfileMismatches(next: Lockfile, previous: Lockfile): string[] {
  return [...describeVersionMismatches(next, previous), ...describeEntryMismatches(next, previous)];
}

function describeVersionMismatches(next: Lockfile, previous: Lockfile): string[] {
  const lines: string[] = [];
  for (const field of ['lockfileVersion', 'generatorVersion', 'templateVersion'] as const) {
    if (next[field] !== previous[field]) {
      lines.push(
        `${field}: lockfile has ${JSON.stringify(previous[field])}, tree generates ${JSON.stringify(next[field])}`
      );
    }
  }
  return lines;
}

function describeEntryMismatches(next: Lockfile, previous: Lockfile): string[] {
  const nextKeys = Object.keys(next.files).sort();
  const previousKeys = Object.keys(previous.files).sort();
  const lines: string[] = [];
  for (const key of nextKeys) {
    if (!Object.hasOwn(previous.files, key)) {
      lines.push(`in the tree but missing from the lockfile: ${key}`);
    }
  }
  for (const key of previousKeys) {
    if (!Object.hasOwn(next.files, key)) {
      lines.push(`in the lockfile but not in the tree: ${key}`);
    }
  }
  for (const key of nextKeys) {
    if (Object.hasOwn(previous.files, key)) {
      const line = describeChangedEntry(key, next.files[key], previous.files[key]);
      if (line !== null) {
        lines.push(line);
      }
    }
  }
  return lines;
}

/** The mismatch line for one path present on both sides, or `null` when its entries agree. */
function describeChangedEntry(key: string, after: LockfileEntry, before: unknown): string | null {
  if (typeof before !== 'object' || before === null) {
    return `changed: ${key} (lockfile entry is not an object)`;
  }
  const entry = before as Partial<LockfileEntry>;
  const changed = (['templateHash', 'size', 'component'] as const).filter(
    (field) => entry[field] !== after[field]
  );
  return changed.length > 0 ? `changed: ${key} (${changed.join(', ')})` : null;
}

/**
 * Whether two lockfiles describe the same content: identical format/generator/template
 * versions and identical per-file entries (see {@link describeLockfileMismatches}).
 */
export function hasSameLockfileContent(next: Lockfile, previous: Lockfile): boolean {
  return describeLockfileMismatches(next, previous).length === 0;
}

/**
 * Whether `value` is a timestamp in exactly the format this module writes
 * (`Date#toISOString()`). `Date.parse` alone is too lenient: it accepts `"1"`, `"2026"`
 * or `"March 7, 2020"`, which must not be carried forward as a generation time.
 */
function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  const time = new Date(value).getTime();
  return !Number.isNaN(time) && new Date(time).toISOString() === value;
}

/**
 * Keep the previous `generatedAt` when the regenerated lockfile has the same content,
 * so rebuilding without any change leaves the tracked lockfile byte-identical (#1796).
 *
 * Content = `lockfileVersion`, `generatorVersion`, `templateVersion` and every file entry's
 * `templateHash`/`size`/`component` (strict equality; keys compared as a set, order-free).
 * Returns `next` unchanged (fresh timestamp) when there is no previous lockfile, when the
 * previous `generatedAt` is not in `toISOString()` format, or when any of that differs.
 *
 * The result always has the structure and key order of `next`: unknown top-level fields or
 * per-entry fields in `previous` are ignored (they neither affect the comparison nor are
 * carried over), only the timestamp value is taken from `previous`. Never mutates its
 * arguments.
 */
export function preserveGeneratedAt(next: Lockfile, previous: Lockfile | null): Lockfile {
  if (previous === null || !isIsoTimestamp(previous.generatedAt)) {
    return next;
  }

  if (!hasSameLockfileContent(next, previous)) {
    return next;
  }

  return { ...next, generatedAt: previous.generatedAt };
}

/**
 * Whether the entries of a lockfile prove that a file holds no edits. The one place that decides
 * it: any doubt (no statement, no usable version, no lockfile) is a no. A version alone would not
 * do, because the version of a build changes only at its release.
 */
export function isTrustedLockfile(lockfile: Lockfile | null): lockfile is Lockfile {
  return (
    lockfile?.recordsShipped === true &&
    lockfile.lockfileVersion === LOCKFILE_VERSION &&
    typeof lockfile.generatorVersion === 'string' &&
    /^\d+\.\d+\.\d+$/.test(lockfile.generatorVersion)
  );
}

const hashOf = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

/** The hash of the text between the markers of an entry document, with LF. */
export const managedEntryHash = (region: string): string => hashOf(Buffer.from(region));

/** Whether the lockfile proves that `bytes` at exactly this `path` are what we wrote there. */
export function provesShipped(lockfile: Lockfile | null, path: string, bytes: Buffer): boolean {
  if (!isTrustedLockfile(lockfile) || !Object.hasOwn(lockfile.files, path)) return false;
  const entry = lockfile.files[path];
  return entry?.size === bytes.length && entry.templateHash === hashOf(bytes);
}

/**
 * The entry for a file that differs from the template: what a trusted lockfile knew, else what the
 * template says, or none.
 */
function entryOfDifferingFile(
  path: string,
  onDisk: LockfileEntry,
  template: LockfileEntry,
  previous: Lockfile | null
): LockfileEntry | null {
  const recorded =
    previous !== null && Object.hasOwn(previous.files, path) ? previous.files[path] : undefined;
  if (recorded && isTrustedLockfile(previous)) return recorded;
  // Without an entry, update backs these up: a merged index, a rule that may be edited or old
  if (path === RULES_INDEX_PATH) return null;
  const isKnownEdit = recorded !== undefined && recorded.templateHash !== onDisk.templateHash;
  return isProtectedFile(path) && !isKnownEdit ? null : template;
}

/** Applies `LockfileWriteOptions.shippedBaseline` to a freshly walked lockfile, in place. */
async function recordShippedOnly(
  lockfile: Lockfile,
  previous: Lockfile | null,
  templateRoot: string,
  rulesIndex: Buffer | undefined
): Promise<void> {
  for (const [path, onDisk] of Object.entries(lockfile.files)) {
    const isMergedIndex = path === RULES_INDEX_PATH && rulesIndex !== undefined;
    // What is on disk by now may already hold an edit: only the bytes we wrote are recorded
    const shipped = isMergedIndex
      ? rulesIndex
      : await readFile(join(templateRoot, path)).catch(() => null);
    const written = shipped && { ...onDisk, templateHash: hashOf(shipped), size: shipped.length };
    const entry =
      written === null || isMergedIndex || onDisk.templateHash === written.templateHash
        ? written
        : entryOfDifferingFile(path, onDisk, written, previous);
    if (entry === null) delete lockfile.files[path];
    else lockfile.files[path] = entry;
  }
}

/**
 * Copy of `lockfile` with the carried entries added (see `LockfileWriteOptions.carriedEntries`):
 * keys that are not canonical component paths, retired paths and keys the walk recorded are
 * skipped. Keeps the code-unit key order. Never mutates its arguments.
 */
function addCarriedEntries(
  lockfile: Lockfile,
  carriedEntries: Readonly<Record<string, LockfileEntry>> | undefined,
  retiredPaths: ReadonlySet<string>
): Lockfile {
  if (carriedEntries === undefined) {
    return lockfile;
  }
  const files: Record<string, LockfileEntry> = { ...lockfile.files };
  let added = false;
  for (const [path, entry] of Object.entries(carriedEntries)) {
    if (
      !isCanonicalRelativeFilePath(path) ||
      resolveLockfileComponent(path) === 'unknown' ||
      retiredPaths.has(path) ||
      Object.hasOwn(files, path)
    ) {
      debug('lockfile.entry_carry_skipped', { path });
      continue;
    }
    files[path] = {
      templateHash: entry.templateHash,
      size: entry.size,
      component: entry.component,
    };
    added = true;
    debug('lockfile.entry_carried', { path });
  }
  return added ? { ...lockfile, files: sortFilesByPath(files) } : lockfile;
}

/**
 * Generate the lockfile for a target directory in memory, exactly as
 * {@link generateAndWriteLockfileForDir} would before writing it: versions come from the package
 * root's package.json and templates/manifest.json, ownership filtering and `carriedEntries` follow
 * `options`. Neither reads nor writes `.omcustom.lock.json`; `generatedAt` is a fresh timestamp.
 *
 * @throws on any failure (git failure when `options.excludeGitIgnored` is set, unreadable
 *   package files, a template directory without any component file)
 */
export async function generateLockfileForDir(
  targetDir: string,
  options: LockfileWriteOptions = {}
): Promise<Lockfile> {
  const packageRoot = getPackageRoot();
  const {
    templateOwned,
    carriedEntries,
    shippedBaseline,
    rulesIndex,
    carriedAreShipped,
    entryHash = shippedBaseline?.managedEntryHash,
    guard: _guard,
    asInstalled: _asInstalled,
    ...generationOptions
  } = options;
  const retiredPaths = getRetiredPaths(generationOptions);
  let templateFiles: Set<string> | null = null;
  if (templateOwned !== false) {
    const templateRoot = generationOptions.templateRoot ?? join(packageRoot, 'templates');
    templateFiles = await listTemplateFiles(templateRoot);
    if (templateFiles.size === 0) {
      throw new Error(`no template files found under ${templateRoot}`);
    }
  }
  const manifest = await readJsonFile<{ version: string }>(
    join(packageRoot, 'templates', 'manifest.json')
  );
  const { version: generatorVersion } = await readJsonFile<{ version: string }>(
    join(packageRoot, 'package.json')
  );
  const walked = await buildLockfile(
    targetDir,
    generatorVersion,
    manifest.version,
    generationOptions,
    retiredPaths,
    templateFiles
  );
  if (shippedBaseline !== undefined) {
    await recordShippedOnly(walked, shippedBaseline, join(packageRoot, 'templates'), rulesIndex);
    if (carriedAreShipped !== false) walked.recordsShipped = true;
    if (typeof entryHash === 'string') walked.managedEntryHash = entryHash;
  }
  return addCarriedEntries(walked, carriedEntries, retiredPaths);
}

/**
 * Generate and write a lockfile for a target directory.
 * Reads package.json and manifest.json from the package root to determine versions.
 * Keeps the existing lockfile's `generatedAt` when nothing else changed (idempotent rebuild).
 * Records only template-owned files unless `options.templateOwned` is `false` (#1935); a
 * template directory without any component file is a failure (an empty template-owned lockfile
 * would silently drop every ownership record). `options.carriedEntries` are added after the walk.
 * Non-throwing: on failure (including git failure when `options.excludeGitIgnored` is set)
 * returns `{ fileCount: 0, warning }` and writes nothing.
 */
export async function generateAndWriteLockfileForDir(
  targetDir: string,
  options: LockfileWriteOptions = {}
): Promise<{ fileCount: number; warning?: string }> {
  try {
    const { guard, read, asInstalled, ...generation } = options;
    const generated = await generateLockfileForDir(targetDir, generation);
    const previous =
      generation.shippedBaseline === undefined
        ? await readLockfile(targetDir)
        : generation.shippedBaseline;
    const kept = preserveGeneratedAt(generated, previous);
    // As before every other write, so that a dry run, which cannot compare, says the same
    const isInProject = await assertLockfileReplaceable(targetDir);
    const isUpdate = !asInstalled && generation.shippedBaseline;
    if (isUpdate && isInProject && isSameRecord(kept, previous)) {
      return { fileCount: Object.keys(kept.files).length };
    }
    const isRecorded = asInstalled || (isUpdate && previous?.installedAt !== undefined);
    const lockfile = isRecorded
      ? { ...kept, ...installRecord(previous, kept.generatorVersion) }
      : kept;
    await replaceLockfile(targetDir, lockfile, { guard, read });
    return { fileCount: Object.keys(lockfile.files).length };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { fileCount: 0, warning: `Lockfile generation failed: ${msg}` };
  }
}

/** Outcome of {@link checkLockfileForDir}. */
export interface LockfileCheckResult {
  /** `true` only when the lockfile on disk has the content a rebuild would produce. */
  ok: boolean;
  /** Why the check failed, one line each; empty exactly when `ok`. */
  problems: string[];
  /** Observations that do not fail the check (e.g. format-only drift). */
  notes: string[];
  /** Number of entries the tree generates (0 when generation failed). */
  fileCount: number;
}

/** Appended to the problems a rebuild fixes. */
const REBUILD_HINT = 'run `bun run build` and stage .omcustom.lock.json';

/** Longest list of mismatch lines reported before the remainder is summarized as a count. */
const MAX_REPORTED_MISMATCHES = 50;

type RawLockfile = { lockfile: Lockfile; text: string } | { problem: string };

/**
 * Read `.omcustom.lock.json` from disk without the lenient `readLockfile` (which maps every
 * failure to `null`), so a missing, unparsable or wrong-format file is reported distinctly.
 */
async function readRawLockfile(targetDir: string): Promise<RawLockfile> {
  const path = join(targetDir, LOCKFILE_NAME);
  let text: string;
  try {
    text = await readFile(path, 'utf-8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return {
      problem:
        code === 'ENOENT'
          ? `${LOCKFILE_NAME} is missing — ${REBUILD_HINT}`
          : `${LOCKFILE_NAME} cannot be read: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  let data: unknown;
  try {
    data = parseJsonWithoutBom(text, LOCKFILE_NAME);
  } catch (err) {
    return {
      problem: `${err instanceof Error ? err.message : String(err)} — ${REBUILD_HINT}`,
    };
  }

  const record = typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {};
  if (record.lockfileVersion !== LOCKFILE_VERSION) {
    return {
      problem: `${LOCKFILE_NAME} has lockfileVersion ${JSON.stringify(record.lockfileVersion)}, expected ${LOCKFILE_VERSION} — ${REBUILD_HINT}`,
    };
  }
  if (typeof record.files !== 'object' || record.files === null || Array.isArray(record.files)) {
    return { problem: `${LOCKFILE_NAME} has no \`files\` object — ${REBUILD_HINT}` };
  }
  return { lockfile: data as Lockfile, text };
}

/**
 * Verify, without writing anything, that the lockfile on disk has the content
 * {@link generateAndWriteLockfileForDir} would produce for `targetDir` with the same `options`
 * (`generatedAt` is ignored). Fails closed: a missing, unparsable or wrong-format lockfile, a
 * generation failure (git failure, `targetDir` not the git work tree root, unreadable package
 * files) and a generated lockfile without entries are all problems, as is any content mismatch.
 * Never throws for those causes.
 *
 * Content equality is not byte equality: when the content is equal but the bytes a rebuild
 * would write differ (key order, unknown fields, a non-ISO `generatedAt`, formatting), the check
 * still passes and adds a note.
 */
export async function checkLockfileForDir(
  targetDir: string,
  options: LockfileWriteOptions = {}
): Promise<LockfileCheckResult> {
  const problems: string[] = [];
  const notes: string[] = [];

  let generated: Lockfile | null = null;
  try {
    generated = await generateLockfileForDir(targetDir, options);
  } catch (err) {
    problems.push(
      `cannot generate the lockfile from the tree: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const raw = await readRawLockfile(targetDir);
  if ('problem' in raw) {
    problems.push(raw.problem);
  }

  if (generated === null) {
    return { ok: false, problems, notes, fileCount: 0 };
  }

  const fileCount = Object.keys(generated.files).length;
  if (fileCount === 0) {
    problems.push('the tree generates a lockfile with 0 entries (no component files found)');
  }
  if (!('problem' in raw)) {
    const drift = compareWithDisk(generated, raw);
    problems.push(...drift.problems);
    notes.push(...drift.notes);
  }

  return { ok: problems.length === 0, problems, notes, fileCount };
}

/**
 * Compare a freshly generated lockfile with the one read from disk: content differences are
 * problems (capped at {@link MAX_REPORTED_MISMATCHES} lines); equal content whose rebuilt bytes
 * still differ is a note.
 */
function compareWithDisk(
  generated: Lockfile,
  raw: { lockfile: Lockfile; text: string }
): { problems: string[]; notes: string[] } {
  const mismatches = describeLockfileMismatches(generated, raw.lockfile);
  if (mismatches.length === 0) {
    const rebuilt = JSON.stringify(preserveGeneratedAt(generated, raw.lockfile), null, 2);
    return {
      problems: [],
      notes:
        rebuilt === raw.text
          ? []
          : [
              `format-only drift: content is equal, but \`bun run build\` would rewrite the bytes of ${LOCKFILE_NAME}`,
            ],
    };
  }

  const problems = [
    `${LOCKFILE_NAME} is out of date (${mismatches.length} difference${mismatches.length === 1 ? '' : 's'}) — ${REBUILD_HINT}`,
    ...mismatches.slice(0, MAX_REPORTED_MISMATCHES).map((line) => `  ${line}`),
  ];
  if (mismatches.length > MAX_REPORTED_MISMATCHES) {
    problems.push(`  ...and ${mismatches.length - MAX_REPORTED_MISMATCHES} more`);
  }
  return { problems, notes: [] };
}

/**
 * Compare two lockfiles and return a categorized diff.
 */
export function diffLockfiles(base: Lockfile, current: Lockfile): LockfileDiff {
  const baseKeys = new Set(Object.keys(base.files));
  const currentKeys = new Set(Object.keys(current.files));

  const added: string[] = [];
  const removed: string[] = [];
  const modified: string[] = [];
  const unchanged: string[] = [];

  for (const key of currentKeys) {
    if (!baseKeys.has(key)) {
      added.push(key);
    } else if (base.files[key].templateHash !== current.files[key].templateHash) {
      modified.push(key);
    } else {
      unchanged.push(key);
    }
  }

  for (const key of baseKeys) {
    if (!currentKeys.has(key)) {
      removed.push(key);
    }
  }

  return { added, removed, modified, unchanged };
}
