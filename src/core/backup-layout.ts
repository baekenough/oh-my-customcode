/**
 * Layout of `--backup` copies and their git hygiene (#1943).
 *
 * Claude Code loads `.claude/` skills and rules, and `CLAUDE.md`-style instruction files, from
 * nested directories. A backup that kept those names verbatim would load as active configuration
 * whenever a session touched a file below the backup, so the backup renames them.
 */

import { execFile } from 'node:child_process';
import { type Dirent, constants as fsConstants } from 'node:fs';
import {
  copyFile,
  link,
  readFile,
  readlink,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';
import { createTempDir, fileExists, readSortedDirectory } from '../utils/fs.js';
import { debug, info, warn } from '../utils/logger.js';
import { gitChildEnvLocationOnly } from './git-env.js';
import { writeProjectFile } from './project-path.js';

const execFileAsync = promisify(execFile);

/**
 * Instruction files Claude Code and other agents load from every directory they work in, in
 * lower case: matching is case-insensitive because a case-insensitive file system opens
 * `CLAUDE.md` for a file named `claude.md`.
 */
const INSTRUCTION_FILES: ReadonlySet<string> = new Set([
  'claude.md',
  'claude.local.md',
  'agents.md',
]);

/** Backup directory prefixes: `update --backup` and `init --backup` (the provider layout's). */
const BACKUP_PREFIXES = ['.omcustom-backup-', '.claude-backup-'] as const;

/** Suffix that keeps a backed-up instruction file from loading. */
const INSTRUCTION_BACKUP_SUFFIX = '.backup';

/** Upper bound on `.backup-N` names tried for one file. */
const MAX_COLLISION_SUFFIX = 1000;

/** Whether `name` is an instruction file that must not keep its name inside a backup. */
export function isInstructionFileName(name: string): boolean {
  return INSTRUCTION_FILES.has(name.toLowerCase());
}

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
 * Move `from` to `to` without ever replacing something at `to`: the target is created
 * exclusively (a hard link, or an exclusive copy where links are unsupported), then `from` is
 * removed. Throws EEXIST when `to` is taken, leaving `from` in place.
 */
async function moveWithoutOverwrite(from: string, to: string, isLink: boolean): Promise<void> {
  if (isLink) {
    await symlink(await readlink(from), to);
  } else {
    try {
      await link(from, to);
    } catch (err) {
      if (errorCode(err) === 'EEXIST') throw err;
      try {
        await copyFile(from, to, fsConstants.COPYFILE_EXCL);
      } catch (copyErr) {
        // A failed copy can leave a partial file; EEXIST means `to` is not ours to remove
        if (errorCode(copyErr) !== 'EEXIST') await unlink(to).catch(() => undefined);
        throw copyErr;
      }
    }
  }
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
  const out: NestedRenameResult = { renamed: 0, collided: [] };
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
    await rm(scratch, { recursive: true, force: true });
  }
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
  backupNames: readonly string[],
  gitignore: string,
  ask: (name: string) => ReturnType<typeof ignoreStatus>
): Promise<{ missing: string[]; negated: string[]; negationSources: string[] }> {
  const lines = new Set(gitignore.split(/\r?\n/).map((line) => line.trim()));
  const missing: string[] = [];
  const negated: string[] = [];
  const negationSources = new Set<string>();
  for (const prefix of BACKUP_PREFIXES) {
    const pattern = `${prefix}*/`;
    const statuses: IgnoreStatus[] = [];
    for (const name of backupNames.filter((n) => n.startsWith(prefix))) {
      const found = await ask(name);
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
  try {
    const backupNames = await listBackupFolders(targetDir);
    if (upcoming !== undefined) backupNames.push(upcoming);
    if (backupNames.length === 0) return false;
    if (!(await git(targetDir, ['rev-parse', '--is-inside-work-tree']))) return false;

    const gitignorePath = join(targetDir, '.gitignore');
    const existing = (await fileExists(gitignorePath))
      ? await readFile(gitignorePath, 'utf-8')
      : '';
    const { missing, negated, negationSources } = await classifyPrefixes(
      backupNames,
      existing,
      (name) => (name === upcoming ? ignoreStatusOfUpcoming : ignoreStatus)(targetDir, name)
    );
    if (!dryRun) reportNegated(gitignorePath, negated, negationSources);
    if (missing.length === 0) return false;
    await writeProjectFile(targetDir, gitignorePath, withPatterns(existing, missing), {
      preview: dryRun,
      createMode,
    });
    if (dryRun) debug('backup.gitignore_dry_run', { patterns: missing.join(', ') });
    else info('backup.gitignore_updated', { path: gitignorePath, patterns: missing.join(', ') });
    return true;
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    if (options.onFailure) options.onFailure(error);
    else warn('backup.gitignore_failed', { error });
    return false;
  }
}
