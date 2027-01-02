/**
 * Layout of `--backup` copies and their git hygiene (#1943).
 *
 * Claude Code loads `.claude/` skills and rules, and `CLAUDE.md`-style instruction files, from
 * nested directories. A backup that kept those names verbatim would load as active configuration
 * whenever a session touched a file below the backup, so the backup renames them.
 */

import { execFile } from 'node:child_process';
import type { Dirent } from 'node:fs';
import { readlink, stat } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { promisify } from 'node:util';
import {
  assertNothingBeside,
  link,
  removeTree,
  symlink,
  unlink,
  writeFile,
} from '../utils/disk.js';
import { createTempDir, readSortedDirectory } from '../utils/fs.js';
import { debug, info, warn } from '../utils/logger.js';
import { gitChildEnvLocationOnly } from './git-env.js';
import { isWrittenElsewhere } from './own-files.js';
import { linkedPathOf, lstatOrNull } from './project-path.js';
import { ReplaceGuard } from './replace-guard.js';
import { BACKUP_PREFIXES, isInstructionFileName, RunBackup } from './run-backup.js';
import { readUserFile } from './user-file.js';

export { isInstructionFileName };

const execFileAsync = promisify(execFile);

/** Suffix that keeps a backed-up instruction file from loading. */
export const INSTRUCTION_BACKUP_SUFFIX = '.backup';

/** Upper bound on `.backup-N` names tried for one file. */
const MAX_COLLISION_SUFFIX = 1000;

/**
 * The name a top-level item is stored under inside a backup: instruction files get a `.backup`
 * suffix, a leading dot folder loses its dot (`.claude` -> `claude`, the same convention as the
 * retired-file backup), anything else keeps its name.
 */
export function backupEntryName(name: string): string {
  if (isInstructionFileName(name)) return `${name}${INSTRUCTION_BACKUP_SUFFIX}`;
  return name.replace(/^\.+/, '');
}

function errorCode(err: unknown): string | undefined {
  return (err as NodeJS.ErrnoException | null)?.code;
}

/**
 * Move `from` to `to` without ever replacing something at `to`: it gets the second name first, and
 * loses the old one then, so a program that has it open still writes into it. Throws EEXIST when `to`
 * is taken. Where hard links do not work, a regular file stays and it throws: a copy would leave that
 * program behind. A symbolic link needs none: it is made again under the new name.
 */
async function moveWithoutOverwrite(from: string, to: string, isLink: boolean): Promise<void> {
  await assertNothingBeside(from);
  if (isLink) await symlink(await readlink(from), to);
  else await link(from, to);
  try {
    await unlink(from);
  } catch (err) {
    // Both names would remain and the original would still load: take the new name back
    await unlink(to).catch(() => undefined);
    throw err;
  }
}

/** `file.backup`, or `file.backup-1`, `file.backup-2`, … when the earlier names are taken. */
async function renameToBackupName(path: string, isLink: boolean): Promise<string> {
  for (let n = 0; n <= MAX_COLLISION_SUFFIX; n++) {
    const target = `${path}${INSTRUCTION_BACKUP_SUFFIX}${n === 0 ? '' : `-${n}`}`;
    try {
      await moveWithoutOverwrite(path, target, isLink);
      return target;
    } catch (err) {
      if (errorCode(err) !== 'EEXIST') throw err;
    }
  }
  throw new Error(`no free backup name for ${path}`);
}

/** A renamed instruction file whose plain `.backup` name was taken: it got `.backup-N`. */
export interface CollidedRename {
  /** Where it is now, relative to the backup root (`…/CLAUDE.md.backup-1`) */
  stored: string;
  /** What to rename it back to, relative to the backup root (`…/CLAUDE.md`) */
  original: string;
}

/** Result of {@link renameNestedInstructionFilesDetailed}. */
export interface NestedRenameResult {
  /** How many instruction files were renamed (collided ones included) */
  renamed: number;
  /** The renamed files that got a `.backup-N` name because `.backup` was taken */
  collided: CollidedRename[];
  /** The files that still have their name, because they could not be renamed */
  unchanged: string[];
}

/** Rename one instruction file, recording the result; a failure is a warning, never fatal. */
async function renameOneInstructionFile(
  base: string,
  path: string,
  isLink: boolean,
  out: NestedRenameResult
): Promise<void> {
  try {
    const target = await renameToBackupName(path, isLink);
    out.renamed++;
    if (target !== `${path}${INSTRUCTION_BACKUP_SUFFIX}`) {
      out.collided.push({ stored: relative(base, target), original: relative(base, path) });
    }
  } catch (err) {
    out.unchanged.push(relative(base, path));
    warn('backup.instruction_rename_failed', {
      path,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

async function renameNestedInto(base: string, dir: string, out: NestedRenameResult): Promise<void> {
  let entries: Dirent[];
  try {
    entries = await readSortedDirectory(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      await renameNestedInto(base, path, out);
    } else if (isInstructionFileName(entry.name)) {
      await renameOneInstructionFile(base, path, entry.isSymbolicLink(), out);
    }
  }
}

/**
 * Give every instruction file at any depth below `root` the `.backup` suffix (symlinked
 * directories are not followed). A name that is already taken is never overwritten: the file gets
 * `.backup-1`, `.backup-2`, … instead and is reported in `collided`. One that cannot be renamed
 * is left as it was (undone if half done) with a warning, never fatal.
 */
export async function renameNestedInstructionFilesDetailed(
  root: string
): Promise<NestedRenameResult> {
  const out: NestedRenameResult = { renamed: 0, collided: [], unchanged: [] };
  await renameNestedInto(root, root, out);
  return out;
}

/** {@link renameNestedInstructionFilesDetailed}, returning only how many were renamed. */
export async function renameNestedInstructionFiles(root: string): Promise<number> {
  return (await renameNestedInstructionFilesDetailed(root)).renamed;
}

/** One rename a restore needs: `stored` (inside the backup) back to `original` (project root). */
export interface BackupRename {
  stored: string;
  original: string;
}

/** The renames needed to restore the given top-level items; items stored unchanged are omitted. */
export function backupRestoreRenames(names: readonly string[]): BackupRename[] {
  return names
    .map((original) => ({ stored: backupEntryName(original), original }))
    .filter((rename) => rename.stored !== rename.original);
}

/**
 * Log one hint line naming every rename and, when `nestedRenamed` instruction files deeper in
 * the backup got the suffix, saying so (and how a taken name was resolved); nothing when there is
 * nothing to restore by renaming.
 */
export function logBackupRestoreHint(
  backupDir: string,
  names: readonly string[],
  nestedRenamed = 0,
  collided: readonly CollidedRename[] = []
): void {
  const renames = backupRestoreRenames(names).map((r) => `${r.stored} -> ${r.original}`);
  const plain = nestedRenamed - collided.length;
  if (plain > 0) {
    renames.push(
      `nested *.md.backup (${plain}) -> drop the .backup suffix` +
        (collided.length > 0 ? ' (except the files named in this hint)' : '')
    );
  }
  // The plain `.backup` next to a collided file was already there: it is the user's and stays
  for (const c of collided) {
    renames.push(`${c.stored} -> ${c.original} (the existing .backup file next to it stays)`);
  }
  if (renames.length === 0) return;
  info('backup.restore_hint', { path: backupDir, renames: renames.join('\n  ') });
}

/**
 * Run git in `cwd` and report whether it exited 0. Strip set: location only
 * (`gitChildEnvLocationOnly`, #1983), so a parent git process (a hook) cannot make a directory
 * outside any repository look like a work tree, while an env-supplied `safe.directory` still
 * applies.
 */
async function git(cwd: string, args: string[]): Promise<boolean> {
  try {
    await execFileAsync('git', args, { cwd, env: gitChildEnvLocationOnly() });
    return true;
  } catch {
    return false;
  }
}

/** What git says about a backup directory: ignored, un-ignored by a `!` pattern, or neither. */
type IgnoreStatus = 'ignored' | 'negated' | 'none' | 'unknown';

/**
 * Ask git, from every ignore source (.gitignore, .git/info/exclude, global excludes).
 * `check-ignore -v --no-index` prints `<source>:<line>:<pattern>\t<path>`; a pattern starting with
 * `!` is a negation. Exit 1 means no pattern matches; any other failure is 'unknown'. Strip set:
 * location only (`gitChildEnvLocationOnly`, #1983), so inherited `GIT_DIR`/`GIT_COMMON_DIR`
 * (another repository's info/exclude) are dropped. Env-injected configuration is kept, as at
 * a5018576: dropping it also drops an env-supplied `safe.directory`, and on a foreign-owned repo
 * (`GIT_TEST_ASSUME_DIFFERENT_OWNER=1`, git 2.52.0) this command then exits 128, so a negation
 * in .git/info/exclude is missed and the pattern is appended over it.
 */
async function ignoreStatus(
  cwd: string,
  name: string,
  config: readonly string[] = []
): Promise<{ status: IgnoreStatus; source?: string }> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      [...config, 'check-ignore', '-v', '--no-index', '--', name],
      {
        cwd,
        env: gitChildEnvLocationOnly(),
      }
    );
    const negation = /^([^\t]*?):\d+:!/.exec(stdout);
    return negation ? { status: 'negated', source: negation[1] } : { status: 'ignored' };
  } catch (err) {
    return { status: (err as { code?: unknown }).code === 1 ? 'none' : 'unknown' };
  }
}

/**
 * {@link ignoreStatus} for a folder that does not exist yet. The slash says that it will be one, but
 * git names a `!` pattern only for a folder that is there. So ask once more with an ignore pattern of
 * the lowest rank, in the place of the global excludes: only a `!` pattern can win against it.
 */
async function ignoreStatusOfUpcoming(
  cwd: string,
  name: string
): Promise<{ status: IgnoreStatus; source?: string }> {
  const found = await ignoreStatus(cwd, `${name}/`);
  if (found.status !== 'none') return found;
  const scratch = await createTempDir('omcustom-ignore-');
  try {
    const file = join(scratch, 'excludes');
    await writeFile(file, `${name}/\n`);
    const { status } = await ignoreStatus(cwd, `${name}/`, ['-c', `core.excludesFile=${file}`]);
    return { status: status === 'none' ? 'negated' : 'none' };
  } finally {
    await removeTree(scratch);
  }
}

/** {@link ignoreStatus} for a backup folder that is there, or that this run will make. */
async function ignoreStatusOf(cwd: string, name: string): ReturnType<typeof ignoreStatus> {
  const isThere = (await lstatOrNull(join(cwd, name))) !== null;
  return isThere ? ignoreStatus(cwd, name) : ignoreStatusOfUpcoming(cwd, name);
}

/** Fallback when git cannot answer: a `!` line in .gitignore naming this prefix. */
function textNegates(gitignore: string, prefix: string): boolean {
  return gitignore.split(/\r?\n/).some((raw) => {
    const line = raw.trim();
    return line.startsWith('!') && line.slice(1).replace(/^\//, '').startsWith(prefix);
  });
}

/**
 * Per prefix: `missing` when the pattern line is absent and some backup directory is not ignored;
 * `negated` when something un-ignores a backup directory, so a pattern appended after it would
 * override a deliberate choice.
 */
async function classifyPrefixes(
  cwd: string,
  backupNames: readonly string[],
  gitignore: string
): Promise<{ missing: string[]; negated: string[]; negationSources: string[] }> {
  const lines = new Set(gitignore.split(/\r?\n/).map((line) => line.trim()));
  const missing: string[] = [];
  const negated: string[] = [];
  const negationSources = new Set<string>();
  for (const prefix of BACKUP_PREFIXES) {
    const pattern = `${prefix}*/`;
    const statuses: IgnoreStatus[] = [];
    for (const name of backupNames.filter((n) => n.startsWith(prefix))) {
      const found = await ignoreStatusOf(cwd, name);
      statuses.push(found.status);
      if (found.source) negationSources.add(found.source);
    }
    if (
      statuses.includes('negated') ||
      (statuses.includes('unknown') && textNegates(gitignore, prefix))
    ) {
      negated.push(pattern);
    } else if (!lines.has(pattern) && statuses.some((s) => s === 'none' || s === 'unknown')) {
      missing.push(pattern);
    }
  }
  return { missing, negated, negationSources: [...negationSources] };
}

async function listBackupFolders(targetDir: string): Promise<string[]> {
  const entries = await readSortedDirectory(targetDir);
  return entries
    .filter((entry) => entry.isDirectory() && BACKUP_PREFIXES.some((p) => entry.name.startsWith(p)))
    .map((entry) => entry.name);
}

/**
 * Where a backup folder of the project has a copy of `path`, relative to the project; null when none
 * does. The newest one, in every layout that a release used.
 */
export async function findBackupCopy(targetDir: string, path: string): Promise<string | null> {
  const timeOf = (name: string): string => name.replace(/^\.(?:omcustom|claude)-backup-/, '');
  const folders = await listBackupFolders(targetDir).catch(() => []);
  folders.sort((a, b) => (timeOf(a) < timeOf(b) ? 1 : -1));
  const undotted = path.replace(/^\./, '');
  for (const folder of folders) {
    for (const stored of [undotted, path, `retired/${undotted}`, `changed/${undotted}`]) {
      const copy = `${folder}/${stored}`;
      if ((await stat(join(targetDir, copy)).catch(() => null))?.isFile()) return copy;
    }
  }
  return null;
}

/** `gitignore` with `patterns` at its end, in its own line endings. */
function withPatterns(gitignore: string, patterns: readonly string[]): string {
  const eol = gitignore.includes('\r\n') ? '\r\n' : '\n';
  const base = gitignore === '' || gitignore.endsWith('\n') ? gitignore : `${gitignore}${eol}`;
  const separator = base === '' ? '' : eol;
  return `${base}${separator}# oh-my-customcode backups${eol}${patterns.join(eol)}${eol}`;
}

/**
 * An appended pattern would override the user's deliberate un-ignore. Name the file git reports
 * (e.g. .git/info/exclude), or the .gitignore when git could not say.
 */
function reportNegated(target: string, negated: string[], sources: string[]): void {
  if (negated.length === 0) return;
  info('backup.gitignore_negated', {
    path: sources.join(', ') || target,
    target,
    patterns: negated.join(', '),
  });
}

export interface BackupGitignoreOptions {
  dryRun?: boolean;
  /** Dry run: the name of the backup folder that the real run would make */
  upcoming?: string;
  /** Told why the file could not be changed; without it, that is logged */
  onFailure?: (reason: string) => void;
  /** Permission bits to make a new `.gitignore` with, less what the umask takes */
  createMode?: number;
  /** The guard of the run, whose backup gets the old file; without it, a folder of its own */
  guard?: ReplaceGuard;
}

const guardOfItsOwn = (targetDir: string, preview: boolean): ReplaceGuard =>
  new ReplaceGuard(targetDir, new RunBackup(targetDir, BACKUP_PREFIXES[0]), { preview });

/** Patterns of git do not belong into another file of omcustom that the name leads to. */
async function assertLeadsToNoOwnFile(targetDir: string, path: string): Promise<void> {
  const linked = await linkedPathOf(targetDir, path);
  if (linked === null || !(await isWrittenElsewhere(linked, '.gitignore'))) return;
  throw new Error(`it is a link to ${linked}`);
}

/**
 * Make sure the project `.gitignore` ignores the backup directories this tool leaves in the
 * project root. Idempotent, does nothing outside a git work tree, creates `.gitignore` only when
 * it is absent, never writes in a dry run and never throws; a failure is a warning. A prefix whose
 * backup directories git reports as un-ignored by a `!` pattern is left alone (decided per prefix).
 * Returns whether it changed the file, or in a dry run, whether it would.
 */
export async function ensureBackupGitignore(
  targetDir: string,
  options: BackupGitignoreOptions = {}
): Promise<boolean> {
  const { dryRun = false, upcoming, createMode } = options;
  const guard = options.guard ?? guardOfItsOwn(targetDir, dryRun);
  try {
    const names = await listBackupFolders(targetDir);
    if (upcoming !== undefined) names.push(upcoming);
    if (names.length === 0) return false;
    if (!(await git(targetDir, ['rev-parse', '--is-inside-work-tree']))) return false;

    const gitignorePath = join(targetDir, '.gitignore');
    const { bytes: read, place } = await readUserFile(gitignorePath);
    // One character per byte, so that text in any encoding stays as it is
    const existing = read?.toString('latin1') ?? '';
    // The old `.gitignore` goes into a backup folder, which has to be ignored as well
    const folder = read === null ? [] : [basename(guard.backup.root)];
    let found = await classifyPrefixes(targetDir, names, existing);
    if (found.missing.length > 0) {
      found = await classifyPrefixes(targetDir, [...new Set([...names, ...folder])], existing);
    }
    const { missing, negated, negationSources } = found;
    if (!dryRun) reportNegated(gitignorePath, negated, negationSources);
    if (missing.length === 0) return false;
    await assertLeadsToNoOwnFile(targetDir, gitignorePath);
    const content = Buffer.from(withPatterns(existing, missing), 'latin1');
    await guard.replaceText(gitignorePath, { read, place, next: content, createMode });
    if (options.guard === undefined) guard.tellCaller();
    if (dryRun) debug('backup.gitignore_dry_run', { patterns: missing.join(', ') });
    else info('backup.gitignore_updated', { path: gitignorePath, patterns: missing.join(', ') });
    return true;
  } catch (err) {
    const { onFailure = (error) => warn('backup.gitignore_failed', { error }) } = options;
    onFailure(err instanceof Error ? err.message : String(err));
    return false;
  }
}
