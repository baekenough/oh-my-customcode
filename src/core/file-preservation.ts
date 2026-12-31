/**
 * Which files need the user's word before an update replaces them, and the permission bits of what
 * `init` moves away.
 */

import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';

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
