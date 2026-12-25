/**
 * File preservation module for init backup
 *
 * Extracts critical user files before backup, restores them after installation.
 */

import { lstat, readdir, readFile, readlink, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import {
  copyDirectory,
  copyFile,
  ensureDirectory,
  fileExists,
  parseJsonText,
  readTextFile,
  stringifyJson,
} from '../utils/fs.js';
import { debug, warn } from '../utils/logger.js';
import { mergeHookBlocks } from './hook-group-merge.js';
import { followPath, lstatOrNull, writeSettingsFile } from './project-path.js';
import { ReplaceGuard, RunBackup } from './replace-guard.js';

/**
 * Files/directories that must be preserved during init backup.
 * These contain user customizations that cannot be regenerated from templates.
 */
export const DEFAULT_CRITICAL_FILES = ['settings.json', 'settings.local.json'] as const;

/**
 * Directories that must be preserved during init backup.
 */
export const DEFAULT_CRITICAL_DIRECTORIES = ['agent-memory', 'agent-memory-local'] as const;

/**
 * Framework files that contain AI behavioral constraints.
 * These MUST NOT be auto-updated without explicit user confirmation.
 * Overwriting these files could subvert AI safety controls.
 *
 * This list is hardcoded (not configurable) to prevent
 * a compromised config file from removing protection.
 */
export const PROTECTED_FRAMEWORK_FILES = ['CLAUDE.md', 'AGENTS.md'] as const;

/**
 * Glob patterns for protected rule files.
 * MUST-*.md files define AI behavioral constraints that should
 * never be silently overwritten during updates.
 */
export const PROTECTED_RULE_PATTERNS = ['rules/MUST-*.md'] as const;

/**
 * Check if a file path matches a protected framework file or pattern.
 * @param relativePath - Path relative to the .claude/ directory (or project root for entry docs)
 * @returns true if the file is protected
 */
export function isProtectedFile(relativePath: string): boolean {
  // Check exact matches (entry docs at project root level)
  const basename = relativePath.split('/').pop() ?? '';
  if ((PROTECTED_FRAMEWORK_FILES as readonly string[]).includes(basename)) {
    return true;
  }

  // Check rule patterns
  for (const pattern of PROTECTED_RULE_PATTERNS) {
    if (matchesGlobPattern(relativePath, pattern)) {
      return true;
    }
  }

  return false;
}

/**
 * Simple glob pattern matcher for protected file checks.
 * Supports only the * wildcard (not **).
 */
function matchesGlobPattern(filePath: string, pattern: string): boolean {
  // Convert glob pattern to regex
  const regexStr = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&') // Escape regex special chars
    .replace(/\*/g, '[^/]*'); // Convert * to match within single path segment
  const regex = new RegExp(`(^|/)${regexStr}$`);
  return regex.test(filePath);
}

/**
 * Result of file preservation extraction
 */
export interface PreservationResult {
  /** Temporary directory where files were extracted */
  tempDir: string;
  /** Files successfully extracted */
  extractedFiles: string[];
  /** Directories successfully extracted */
  extractedDirs: string[];
  /** Files that failed to extract (with reasons) */
  failures: { path: string; reason: string }[];
  /** Files or directories that are links to a place which stays: the link comes back, no copy */
  links?: { path: string; target: string }[];
}

/**
 * Result of file preservation restoration
 */
export interface RestorationResult {
  /** Files successfully restored */
  restoredFiles: string[];
  /** Directories successfully restored */
  restoredDirs: string[];
  /** Files that failed to restore (with reasons) */
  failures: { path: string; reason: string }[];
}

/**
 * Extract a single file to the temp directory.
 * Pushes to result.extractedFiles on success, result.failures on error.
 */
async function extractSingleFile(
  fileName: string,
  rootDir: string,
  tempDir: string,
  result: PreservationResult
): Promise<void> {
  const srcPath = join(rootDir, fileName);
  const destPath = join(tempDir, fileName);
  try {
    if (await fileExists(srcPath)) {
      await copyFile(srcPath, destPath);
      result.extractedFiles.push(fileName);
      debug('preserve.extracted_file', { file: fileName });
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    result.failures.push({ path: fileName, reason });
    warn('preserve.extract_failed', { file: fileName, error: reason });
  }
}

/**
 * Extract a single directory to the temp directory.
 * Pushes to result.extractedDirs on success, result.failures on error.
 */
async function extractSingleDir(
  dirName: string,
  rootDir: string,
  tempDir: string,
  result: PreservationResult
): Promise<void> {
  const srcPath = join(rootDir, dirName);
  const destPath = join(tempDir, dirName);
  try {
    if (await fileExists(srcPath)) {
      await copyDirectory(srcPath, destPath, { overwrite: true, preserveTimestamps: true });
      result.extractedDirs.push(dirName);
      debug('preserve.extracted_dir', { dir: dirName });
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    result.failures.push({ path: dirName, reason });
    warn('preserve.extract_dir_failed', { dir: dirName, error: reason });
  }
}

/**
 * The text of the link at `path` when it still leads to the same place after `.claude/` and
 * `guides/` moved into the backup, else null.
 */
async function stayingLink(rootDir: string, path: string): Promise<string | null> {
  const target = await readlink(path).catch(() => null);
  if (target === null) return null;
  // A linked .claude/ becomes a folder in another place: a relative link would lead elsewhere
  if ((await lstat(rootDir)).isSymbolicLink()) return null;
  const project = await realpath(dirname(rootDir));
  const moved = [basename(rootDir), 'guides'].map((name) => join(project, name));
  const full = join(await realpath(rootDir), basename(path));
  const isMoved = (place: string): boolean =>
    moved.some((dir) => place === dir || place.startsWith(dir + sep));
  let isBehindLink = false;
  let isMoving = false;
  await followPath(full, (place) => {
    if (isBehindLink && isMoved(place)) isMoving = true;
    if (place === full) isBehindLink = true;
  });
  // The real place has the real names, also when the link spells them in another case
  const real = await realpath(full).catch(() => null);
  return isMoving || (real !== null && isMoved(real)) ? null : target;
}

/** The permission bits of `names` in the project and of everything below them, by path. */
export async function readModes(
  targetDir: string,
  names: readonly string[]
): Promise<Map<string, number>> {
  const modes = new Map<string, number>();
  const read = async (path: string): Promise<void> => {
    const full = join(targetDir, path);
    const found = await stat(full).catch(() => null);
    if (found === null) return;
    modes.set(path, found.mode & 0o777);
    if (!found.isDirectory()) return;
    for (const entry of await readdir(full, { withFileTypes: true }).catch(() => [])) {
      const child = `${path}/${entry.name}`;
      if (entry.isDirectory()) await read(child);
      else {
        const mode = (await stat(join(targetDir, child)).catch(() => null))?.mode;
        if (mode !== undefined) modes.set(child, mode & 0o777);
      }
    }
  };
  for (const name of names) await read(name);
  return modes;
}

/**
 * Extract critical user files from .claude/ to a temp directory before backup. A link that still
 * works afterwards is noted instead: its content is not copied into the project.
 *
 * @param rootDir - The .claude directory path (e.g., /project/.claude)
 * @param tempDir - Temporary directory to extract files to
 * @param additionalFiles - Extra files to preserve beyond defaults
 * @returns PreservationResult
 */
export async function extractCriticalFiles(
  rootDir: string,
  tempDir: string,
  additionalFiles: string[] = []
): Promise<PreservationResult> {
  const result: PreservationResult = {
    tempDir,
    extractedFiles: [],
    extractedDirs: [],
    failures: [],
    links: [],
  };

  await ensureDirectory(tempDir);

  const isKeptAsLink = async (path: string): Promise<boolean> => {
    const target = await stayingLink(rootDir, join(rootDir, path)).catch(() => null);
    if (target !== null) result.links?.push({ path, target });
    return target !== null;
  };
  const filesToExtract = [...DEFAULT_CRITICAL_FILES, ...additionalFiles];
  for (const fileName of filesToExtract) {
    if (await isKeptAsLink(fileName)) continue;
    await extractSingleFile(fileName, rootDir, tempDir, result);
  }

  for (const dirName of DEFAULT_CRITICAL_DIRECTORIES) {
    if (await isKeptAsLink(dirName)) continue;
    await extractSingleDir(dirName, rootDir, tempDir, result);
  }

  return result;
}

/**
 * Put the links back that `extractCriticalFiles` noted, right after `.claude/` moved away: the
 * install then treats them like an update does. A failure is reported with those of the extraction.
 */
export async function restoreLinks(
  rootDir: string,
  { links = [], failures }: PreservationResult,
  guard: ReplaceGuard
): Promise<void> {
  for (const { path, target } of links) {
    const place = join(rootDir, path);
    try {
      // Still there when the backup could not move the folder
      if ((await lstatOrNull(place)) === null) await guard.all(() => guard.makeLink(place, target));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      failures.push({ path, reason });
      warn('preserve.restore_failed', { file: path, error: reason });
    }
  }
}

/**
 * Restore previously extracted critical files back to .claude/ after installation.
 *
 * For JSON files (settings.json, settings.local.json), performs deep merge
 * to combine user customizations with new template defaults.
 * For directories, copies them back directly.
 *
 * Failure limits (#1784 A-L4): if a fresh JSON target already exists, invalid or null
 * preserved JSON makes the merge fail. The failure is reported, the target is left as-is,
 * and the extracted original is not rewritten. If the target is absent, valid parsed JSON
 * (including null) is copied byte-for-byte instead; invalid JSON fails before that copy.
 *
 * @param rootDir - The .claude directory path
 * @param preservation - Result from extractCriticalFiles
 * @param guard - The guard of the run; nothing is restored through a link that leads out
 * @returns RestorationResult
 */
export async function restoreCriticalFiles(
  rootDir: string,
  preservation: PreservationResult,
  guard: ReplaceGuard = new ReplaceGuard(
    dirname(rootDir),
    new RunBackup(dirname(rootDir), '.claude-backup-')
  )
): Promise<RestorationResult> {
  const result: RestorationResult = {
    restoredFiles: [],
    restoredDirs: [],
    failures: [],
  };

  // Restore files (with deep merge for JSON files)
  for (const fileName of preservation.extractedFiles) {
    const preservedPath = join(preservation.tempDir, fileName);
    const targetPath = join(rootDir, fileName);

    try {
      if (fileName.endsWith('.json')) {
        await mergeJsonFile(preservedPath, targetPath);
      } else {
        await guard.copyFile(preservedPath, targetPath);
      }
      result.restoredFiles.push(fileName);
      debug('preserve.restored_file', { file: fileName });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      result.failures.push({ path: fileName, reason });
      warn('preserve.restore_failed', { file: fileName, error: reason });
    }
  }

  // Restore directories
  for (const dirName of preservation.extractedDirs) {
    const preservedPath = join(preservation.tempDir, dirName);
    const targetPath = join(rootDir, dirName);

    try {
      await guard.copyTree(preservedPath, targetPath, {
        overwrite: false,
        preserveTimestamps: true,
      });
      result.restoredDirs.push(dirName);
      debug('preserve.restored_dir', { dir: dirName });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      result.failures.push({ path: dirName, reason });
      warn('preserve.restore_dir_failed', { dir: dirName, error: reason });
    }
  }

  return result;
}

/** Settings files whose `hooks` key is generated by omcustom and merged group-wise. */
const HOOKS_MERGE_FILES: ReadonlySet<string> = new Set(['settings.json', 'settings.local.json']);

/** True for an event -> matcher-group-array object, the shape of a generated hooks block. */
function isGeneratedHookBlock(value: unknown): value is Record<string, unknown[]> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((groups) => Array.isArray(groups))
  );
}

/**
 * Deep merge a preserved JSON file with the newly installed version.
 *
 * Strategy for successful object merges: preserved (user) values take precedence over new
 * (template) values. Parsing or merging failures throw before writing an existing target;
 * restoreCriticalFiles reports the failure instead of copying unusable JSON over that target.
 * The preserved input is only read. With no target, parsing still happens first, then the
 * original bytes are copied for any successfully parsed JSON value, including null (#1784 A-L4).
 *
 * Text conventions (leading UTF-8 BOM, trailing newline) follow the preserved
 * (user) file, not the fresh template file (#1776). A BOM on either input is
 * tolerated when parsing.
 *
 * Exception (#1768 D1): for settings.json / settings.local.json whose freshly installed
 * `hooks` block is present, `hooks` is rebuilt with {@link mergeHookBlocks} instead of
 * deepMerge. deepMerge replaces arrays per event, which would pin stale omcustom hook groups
 * from the old file; mergeHookBlocks keeps the fresh groups and the user's own hooks.
 */
export async function mergeJsonFile(preservedPath: string, targetPath: string): Promise<void> {
  const { data: preservedData, format } = parseJsonText<Record<string, unknown>>(
    await readTextFile(preservedPath)
  );
  const { mode } = await stat(preservedPath);

  if (await fileExists(targetPath)) {
    const { data: targetData } = parseJsonText<Record<string, unknown>>(
      await readTextFile(targetPath)
    );
    const merged = deepMerge(targetData, preservedData);
    if (HOOKS_MERGE_FILES.has(basename(targetPath)) && isGeneratedHookBlock(targetData.hooks)) {
      merged.hooks = mergeHookBlocks(preservedData.hooks, targetData.hooks);
    }
    await writeSettingsFile(targetPath, stringifyJson(merged, format), { mode });
    debug('preserve.merged_json', { file: basename(targetPath) });
  } else {
    // No new file installed, just copy preserved file back
    await writeSettingsFile(targetPath, await readFile(preservedPath), { mode });
    debug('preserve.copied_json', { file: basename(targetPath) });
  }
}

/**
 * Deep merge two objects. Source values take precedence.
 * Arrays are replaced (not concatenated) to avoid duplicates.
 */
export function deepMerge(
  target: Record<string, unknown>,
  source: Record<string, unknown>
): Record<string, unknown> {
  const result = { ...target };

  for (const key of Object.keys(source)) {
    const sourceVal = source[key];
    const targetVal = result[key];

    if (
      sourceVal !== null &&
      typeof sourceVal === 'object' &&
      !Array.isArray(sourceVal) &&
      targetVal !== null &&
      typeof targetVal === 'object' &&
      !Array.isArray(targetVal)
    ) {
      result[key] = deepMerge(
        targetVal as Record<string, unknown>,
        sourceVal as Record<string, unknown>
      );
    } else {
      // Source (preserved user data) takes precedence
      result[key] = sourceVal;
    }
  }

  return result;
}

/**
 * Cleanup temporary preservation directory
 */
export async function cleanupPreservation(tempDir: string): Promise<void> {
  try {
    const { rm } = await import('node:fs/promises');
    await rm(tempDir, { recursive: true, force: true });
    debug('preserve.cleanup', { dir: tempDir });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    warn('preserve.cleanup_failed', { dir: tempDir, error: reason });
  }
}
