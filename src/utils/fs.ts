/**
 * File system utilities
 */

import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { companionsLast, withoutCompanions } from './companion-files.js';
import * as disk from './disk.js';
import { parseJson } from './parse.js';

/**
 * Result of path validation
 */
export interface PathValidationResult {
  /** Whether the path is valid */
  valid: boolean;
  /** Reason for rejection (if invalid) */
  reason?: string;
}

/**
 * Validate a preserveFiles path for security (path traversal prevention)
 *
 * @param filePath - The file path to validate
 * @param projectRoot - The project root directory
 * @returns Validation result with reason if invalid
 */
export function validatePreserveFilePath(
  filePath: string,
  projectRoot: string
): PathValidationResult {
  // Reject empty strings
  if (!filePath || filePath.trim() === '') {
    return {
      valid: false,
      reason: 'Path cannot be empty',
    };
  }

  // Reject absolute paths
  if (isAbsolute(filePath)) {
    return {
      valid: false,
      reason: 'Absolute paths are not allowed',
    };
  }

  // Resolve the path against the project root and verify it stays within bounds.
  // This handles all traversal patterns (../../etc/passwd) on both POSIX and Windows.
  const resolvedPath = resolve(projectRoot, filePath);
  const relativePath = relative(projectRoot, resolvedPath);

  // If relative path starts with .. or is absolute, it escaped the project root
  if (relativePath.startsWith('..') || isAbsolute(relativePath)) {
    return {
      valid: false,
      reason: 'Path cannot traverse outside project root',
    };
  }

  return { valid: true };
}

/** Makes the writes of a copy into a project (src/core/replace-guard.ts). */
export interface CopyGuard {
  /**
   * Make this directory, open for nobody who may not enter one with the bits `mode`; false when
   * nothing may be written in it, which the guard remembers
   */
  enterDirectory(dir: string, mode?: number): Promise<boolean>;
  /** Copy one file or symlink, or refuse it and remember why */
  copyEntry(source: string, dest: string, options: CopyEntryOptions): Promise<void>;
}

/** The options of a copy that matter for one entry. */
export type CopyEntryOptions = Pick<
  CopyOptions,
  'preserveTimestamps' | 'absoluteLinks' | 'relativeWithin'
>;

/**
 * Options for copying directories
 */
export interface CopyOptions {
  /** Whether to overwrite existing files; a `guard` does unless this is `false` */
  overwrite?: boolean;
  /** File patterns to exclude (glob patterns) */
  exclude?: string[];
  /** File patterns to include (glob patterns) */
  include?: string[];
  /** Preserve file timestamps */
  preserveTimestamps?: boolean;
  /** Preserve symlinks instead of following them */
  preserveSymlinks?: boolean;
  /**
   * Files or directories to skip, relative to the destination root of the whole copy (at every
   * depth, never by name alone). A directory, with or without a trailing '/', skips everything
   * below it; '' skips the whole copy.
   */
  skipPaths?: string[];
  /** Makes every write; symlinks are then copied as symlinks */
  guard?: CopyGuard;
  /** With `guard`: a relative symlink still leads to the same place as in the source */
  absoluteLinks?: boolean;
  /**
   * With `absoluteLinks`: files and folders that are copied too. A relative link to one of them, or
   * into it, stays as it is, so that the copy does not depend on its source.
   */
  relativeWithin?: readonly string[];
}

/**
 * Check if a file or directory exists
 */
export async function fileExists(path: string): Promise<boolean> {
  const fs = await import('node:fs/promises');
  try {
    await fs.access(path);
    return true;
  } catch {
    return false;
  }
}

/** Whether anything is at `path`, also a broken symlink, which {@link fileExists} calls missing. */
async function isTaken(path: string): Promise<boolean> {
  const fs = await import('node:fs/promises');
  return fs.lstat(path).then(
    () => true,
    () => false
  );
}

/**
 * Ensure a directory exists, creating it if necessary, then with the permission bits `mode`
 */
export async function ensureDirectory(path: string, mode?: number): Promise<void> {
  await disk.mkdir(path, { recursive: true, mode });
}

const byName = (a: string, b: string): number => (a < b ? -1 : Number(a > b));
const sortedByName = (entries: readonly import('node:fs').Dirent[]) =>
  [...entries].sort((a, b) => byName(a.name, b.name));

/**
 * The entries of `dir` by name: the file system gives them in any order, on Linux not sorted. Without
 * the files that macOS adds for others, see `companion-files.ts`.
 */
export async function readSortedDirectory(dir: string): Promise<import('node:fs').Dirent[]> {
  const fs = await import('node:fs/promises');
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return sortedByName(await withoutCompanions(dir, entries, true));
}

/**
 * Check if entry should be skipped based on include/exclude patterns
 */
function shouldSkipEntry(entryName: string, options: CopyOptions): boolean {
  if (options.exclude?.some((pattern) => matchesPattern(entryName, pattern))) {
    return true;
  }
  if (options.include && !options.include.some((pattern) => matchesPattern(entryName, pattern))) {
    return true;
  }
  return false;
}

/**
 * Handle copying a symlink entry
 */
async function handleSymlink(
  srcPath: string,
  destPath: string,
  options: CopyOptions,
  destRoot: string,
  fs: typeof import('node:fs/promises')
): Promise<void> {
  const destExists = await isTaken(destPath);
  if (destExists && !options.overwrite) {
    return;
  }

  if (options.preserveSymlinks !== false) {
    await copyPreservedSymlink(srcPath, destPath, destExists, fs);
  } else {
    await copyFollowedSymlink(srcPath, destPath, destExists, options, destRoot, fs);
  }
}

/**
 * Copy symlink while preserving the link
 */
async function copyPreservedSymlink(
  srcPath: string,
  destPath: string,
  destExists: boolean,
  fs: typeof import('node:fs/promises')
): Promise<void> {
  const linkTarget = await fs.readlink(srcPath);
  if (destExists) {
    await disk.unlink(destPath);
  }
  await disk.symlink(linkTarget, destPath);
}

/**
 * Copy symlink by following it and copying the actual content
 */
async function copyFollowedSymlink(
  srcPath: string,
  destPath: string,
  destExists: boolean,
  options: CopyOptions,
  destRoot: string,
  fs: typeof import('node:fs/promises')
): Promise<void> {
  const realPath = await fs.realpath(srcPath);
  const stat = await fs.stat(realPath);

  if (stat.isDirectory()) {
    await copyTree(realPath, destPath, options, destRoot);
    return;
  }

  if (destExists) {
    await disk.unlink(destPath);
  }
  await disk.copyFile(realPath, destPath);
}

/**
 * Handle copying a regular file entry
 */
async function handleFile(
  srcPath: string,
  destPath: string,
  options: CopyOptions,
  fs: typeof import('node:fs/promises')
): Promise<void> {
  const destExists = await isTaken(destPath);
  if (destExists && !options.overwrite) {
    return;
  }

  await disk.copyFile(srcPath, destPath);

  if (options.preserveTimestamps) {
    const stats = await fs.stat(srcPath);
    await disk.utimes(destPath, stats.atime, stats.mtime);
  }
}

/**
 * Check if path should be skipped based on skipPaths option. Exported so the updater can tell
 * whether {@link copyDirectory} would write a file, with the same matcher.
 */
export function shouldSkipPath(destPath: string, destRoot: string, skipPaths?: string[]): boolean {
  if (!skipPaths || skipPaths.length === 0) {
    return false;
  }

  const relativePath = relative(destRoot, destPath).split(sep).join('/');

  return skipPaths.some((skipPath) => {
    const skipped = skipPath.split(sep).join('/').replace(/\/$/, '');
    return skipped === '' || relativePath === skipped || relativePath.startsWith(`${skipped}/`);
  });
}

/**
 * Copy a directory recursively
 */
export async function copyDirectory(
  src: string,
  dest: string,
  options: CopyOptions = {}
): Promise<void> {
  await copyTree(src, dest, options, dest);
}

/** The recursion behind {@link copyDirectory}: `destRoot` stays the root of the whole copy. */
async function copyTree(
  src: string,
  dest: string,
  options: CopyOptions,
  destRoot: string
): Promise<void> {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');

  // A copy of a private folder is private; the files in it are often readable for everybody
  const mode = ((await fs.stat(src)).mode & 0o777) | 0o700;
  if (options.guard) {
    if (!(await options.guard.enterDirectory(dest, mode))) return;
  } else {
    await ensureDirectory(dest, mode);
  }

  // A backup is whole. What is installed or exported gets the companions of its own disk
  const entries = options.guard
    ? await readSortedDirectory(src)
    : sortedByName(await fs.readdir(src, { withFileTypes: true }));

  for (const entry of companionsLast(entries)) {
    if (shouldSkipEntry(entry.name, options)) {
      continue;
    }

    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);

    // Check if this path should be skipped
    if (shouldSkipPath(destPath, destRoot, options.skipPaths)) {
      continue;
    }

    if (entry.isDirectory()) {
      await copyTree(srcPath, destPath, options, destRoot);
    } else if (entry.isSymbolicLink() || entry.isFile()) {
      await copyTreeEntry(entry, srcPath, destPath, options, destRoot, fs);
    }
  }
}

/** Copy one file or symlink of a tree. */
async function copyTreeEntry(
  entry: import('node:fs').Dirent,
  srcPath: string,
  destPath: string,
  options: CopyOptions,
  destRoot: string,
  fs: typeof import('node:fs/promises')
): Promise<void> {
  if (options.guard) {
    if (options.overwrite === false && (await isTaken(destPath))) return;
    await options.guard.copyEntry(srcPath, destPath, options);
  } else if (entry.isSymbolicLink()) {
    await handleSymlink(srcPath, destPath, options, destRoot, fs);
  } else {
    await handleFile(srcPath, destPath, options, fs);
  }
}

/**
 * Read a JSON file and parse it
 */
export async function readJsonFile<T>(path: string): Promise<T> {
  const fs = await import('node:fs/promises');
  const content = await fs.readFile(path, 'utf-8');
  return parseJsonWithoutBom(content, basename(path)) as T;
}

/** `JSON.parse` rejects a leading UTF-8 BOM, which some editors write. */
export function parseJsonWithoutBom(content: string, file?: string): unknown {
  return parseJson(content.replace(/^\uFEFF/, ''), file);
}

/**
 * Write data to a JSON file
 */
export async function writeJsonFile(path: string, data: unknown): Promise<void> {
  const content = JSON.stringify(data, null, 2);
  await disk.writeFile(path, content, 'utf-8');
}

/**
 * Text-level conventions of a JSON file that JSON.parse/JSON.stringify do not carry
 */
export interface JsonTextFormat {
  /** File starts with a UTF-8 byte order mark (U+FEFF) */
  bom: boolean;
  /** File ends with a newline */
  trailingNewline: boolean;
}

const UTF8_BOM = '\uFEFF';

/**
 * Parse JSON text, tolerating one leading UTF-8 BOM, and report the text conventions.
 * Pure: no filesystem access. Throws a `ParseError` on invalid JSON.
 */
export function parseJsonText<T>(raw: string, file?: string): { data: T; format: JsonTextFormat } {
  const bom = raw.startsWith(UTF8_BOM);
  const text = bom ? raw.slice(UTF8_BOM.length) : raw;
  return {
    data: parseJson(text, file) as T,
    format: { bom, trailingNewline: text.endsWith('\n') },
  };
}

/**
 * Serialize data as JSON (2-space indent, like writeJsonFile) using the given text conventions.
 * Pure: no filesystem access.
 */
export function stringifyJson(data: unknown, format: JsonTextFormat): string {
  return `${format.bom ? UTF8_BOM : ''}${JSON.stringify(data, null, 2)}${
    format.trailingNewline ? '\n' : ''
  }`;
}

/**
 * Read a text file
 */
export async function readTextFile(path: string): Promise<string> {
  const fs = await import('node:fs/promises');
  return fs.readFile(path, 'utf-8');
}

/**
 * Delete a file or directory
 */
export async function remove(path: string): Promise<void> {
  const fs = await import('node:fs/promises');
  const stat = await fs.stat(path);

  if (stat.isDirectory()) {
    await disk.removeTree(path);
  } else {
    await disk.unlink(path);
  }
}

/**
 * Get the package root directory
 */
export function getPackageRoot(): string {
  // In ESM, we need to derive the package root from import.meta.url
  // This works both in development and when installed as a package
  const currentFile = fileURLToPath(import.meta.url);
  const currentDir = dirname(currentFile);

  // Navigate up from src/utils to package root
  return resolve(currentDir, '..', '..');
}

/**
 * Resolve a path relative to the templates directory
 */
export function resolveTemplatePath(relativePath: string): string {
  const packageRoot = getPackageRoot();
  return join(packageRoot, 'templates', relativePath);
}

/**
 * List files in a directory
 */
export async function listFiles(
  dir: string,
  options: { recursive?: boolean; pattern?: string } = {}
): Promise<string[]> {
  const path = await import('node:path');
  const files: string[] = [];

  const entries = await readSortedDirectory(dir);

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory() && options.recursive) {
      const subFiles = await listFiles(fullPath, options);
      files.push(...subFiles);
    } else if (entry.isFile()) {
      if (!options.pattern || matchesPattern(entry.name, options.pattern)) {
        files.push(fullPath);
      }
    }
  }

  return files;
}

/**
 * Get file stats
 */
export async function getFileStats(path: string): Promise<{
  size: number;
  created: Date;
  modified: Date;
  isDirectory: boolean;
  isFile: boolean;
}> {
  const fs = await import('node:fs/promises');
  const stats = await fs.stat(path);

  return {
    size: stats.size,
    created: stats.birthtime,
    modified: stats.mtime,
    isDirectory: stats.isDirectory(),
    isFile: stats.isFile(),
  };
}

/**
 * Copy a single file
 */
export async function copyFile(src: string, dest: string): Promise<void> {
  await ensureDirectory(dirname(dest));
  await disk.copyFile(src, dest);
}

/**
 * Move a file or directory
 */
export async function move(src: string, dest: string): Promise<void> {
  await ensureDirectory(dirname(dest));
  await disk.rename(src, dest);
}

/**
 * Create a temporary directory
 */
export async function createTempDir(prefix = 'omcustom-'): Promise<string> {
  const os = await import('node:os');
  const path = await import('node:path');

  // A folder of its own also for two runs that start at the same time
  return disk.mkdtemp(path.join(os.tmpdir(), prefix));
}

/**
 * Calculate file checksum (MD5)
 */
export async function calculateChecksum(path: string): Promise<string> {
  const fs = await import('node:fs/promises');
  const crypto = await import('node:crypto');

  const content = await fs.readFile(path);
  const hash = crypto.createHash('md5');
  hash.update(content);

  return hash.digest('hex');
}

/**
 * Check if two files are identical
 */
export async function filesAreIdentical(path1: string, path2: string): Promise<boolean> {
  const [checksum1, checksum2] = await Promise.all([
    calculateChecksum(path1),
    calculateChecksum(path2),
  ]);

  return checksum1 === checksum2;
}

/**
 * Simple pattern matching (supports * wildcard)
 */
function matchesPattern(filename: string, pattern: string): boolean {
  // Convert glob pattern to regex
  const regexPattern = pattern.replace(/\./g, '\\.').replace(/\*/g, '.*').replace(/\?/g, '.');

  const regex = new RegExp(`^${regexPattern}$`);
  return regex.test(filename);
}

/**
 * Get relative path from base
 */
export function getRelativePath(basePath: string, fullPath: string): string {
  return relative(basePath, fullPath);
}

/**
 * Normalize path separators for cross-platform compatibility
 */
export function normalizePath(inputPath: string): string {
  return inputPath.replace(/\\/g, '/');
}

/**
 * Check if path is absolute
 */
export function isAbsolutePath(inputPath: string): boolean {
  return isAbsolute(inputPath);
}

/**
 * Resolve path relative to current working directory
 */
export function resolvePath(...paths: string[]): string {
  return resolve(...paths);
}
