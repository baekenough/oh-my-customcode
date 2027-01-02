/**
 * Local project registry for oh-my-customcode
 *
 * Stores registered projects in ~/.oh-my-customcode/projects.json so that
 * project discovery does not rely on directory-scanning heuristics.
 */

import { realpathSync } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve, sep } from 'node:path';
import { mkdir, writeFile } from '../utils/disk.js';
import { parseJsonWithoutBom } from '../utils/fs.js';
import { resolveHomeDir } from '../utils/home.js';
import { realPlace, swapFile } from './project-path.js';

/**
 * Override for the registry directory path, used in tests only.
 * Set this to a temp directory to isolate tests from the real registry.
 */
let _registryDirOverride: string | undefined;

/**
 * Override the registry directory for testing.
 * Call with `undefined` to restore the default behavior.
 *
 * @internal — exported for unit tests only.
 */
export function _setRegistryDirForTesting(dir: string | undefined): void {
  _registryDirOverride = dir;
}

/**
 * Check whether a path is inside a well-known temporary directory.
 *
 * Prevents E2E test runs from polluting the real registry with /tmp or
 * /var/folders paths (#859).
 */
export function isTempPath(projectPath: string): boolean {
  const normalized = resolve(projectPath);
  const candidates = new Set<string>();

  candidates.add(resolve(tmpdir()));
  for (const envKey of ['TMPDIR', 'TMP', 'TEMP'] as const) {
    const value = process.env[envKey];
    if (value) candidates.add(resolve(value));
  }
  candidates.add('/tmp');
  candidates.add('/var/tmp');
  candidates.add('/var/folders');

  // #1806: on macOS /var and /tmp are symlinks into /private, and process.cwd()
  // returns the realpath form, so also accept each candidate's realpath. The
  // input path is deliberately not realpath'd: registry entries may no longer
  // exist, and the expanded candidate set already covers both forms.
  for (const candidate of [...candidates]) {
    try {
      candidates.add(realpathSync(candidate));
    } catch {
      // Candidate does not exist (e.g. TMPDIR points at a missing dir) — skip it.
    }
  }

  for (const candidate of candidates) {
    if (normalized === candidate || normalized.startsWith(candidate + sep)) {
      return true;
    }
  }
  return false;
}

/**
 * Compute the registry directory path at call-time (respects HOME env changes in tests).
 *
 * @internal — exported for unit tests only.
 */
export function registryDir(home?: string): string {
  if (_registryDirOverride !== undefined) return _registryDirOverride;
  // #859: subprocess test isolation via env var
  const envOverride = process.env.OMCUSTOM_REGISTRY_DIR;
  if (envOverride) return envOverride;
  // #1794: resolveHomeDir() reads HOME on every call and skips an empty value, so
  // HOME="" can never yield the relative path ".oh-my-customcode" under Node.
  const resolved = home ?? resolveHomeDir();
  if (resolved === '') {
    throw new Error('Could not determine the home directory for the project registry');
  }
  return join(resolved, '.oh-my-customcode');
}

/** Compute the registry file path at call-time. */
function registryPath(): string {
  return join(registryDir(), 'projects.json');
}

/**
 * Per-project entry stored in the registry
 */
export interface RegistryEntry {
  version: string;
  installedAt: string;
  updatedAt: string;
}

/**
 * Full registry schema persisted to disk
 */
export interface Registry {
  projects: Record<string, RegistryEntry>;
}

/**
 * Create a fresh empty registry.
 * Must return a new `projects` object on every call — sharing one object across
 * reads lets a later mutation pollute subsequent empty reads (#1783).
 */
function emptyRegistry(): Registry {
  return { projects: {} };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/**
 * Read the raw registry file from disk.
 * Returns an empty registry if the file does not exist or cannot be parsed.
 */
async function readRegistryRaw(): Promise<Registry> {
  try {
    const content = await readFile(registryPath(), 'utf-8');
    const parsed = parseJsonWithoutBom(content);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'projects' in parsed &&
      typeof (parsed as Registry).projects === 'object' &&
      (parsed as Registry).projects !== null
    ) {
      return parsed as Registry;
    }
    return emptyRegistry();
  } catch {
    // File not found or invalid JSON — return empty registry (non-blocking)
    return emptyRegistry();
  }
}

/**
 * Change the registry on disk. It is read again right before the write, because another `omcustom`
 * may have written it, and replaced in one step, so nobody reads half of it.
 */
async function changeRegistry(change: (registry: Registry) => void): Promise<void> {
  await mkdir(registryDir(), { recursive: true });
  // A registry that is a link stays one
  const file = await realPlace(registryPath());
  const mode = (await stat(file).catch(() => null))?.mode;
  await swapFile(file, async (temporary) => {
    const registry = await readRegistryRaw();
    change(registry);
    await writeFile(temporary, JSON.stringify(registry, null, 2), {
      flag: 'wx',
      mode: mode && mode & 0o777,
    });
  });
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/**
 * Read the current registry.
 * Safe to call at any time — returns an empty registry on any error.
 */
export async function readRegistry(): Promise<Registry> {
  return readRegistryRaw();
}

/**
 * Register or update a project in the registry.
 *
 * @param projectPath - Absolute path to the project root
 * @param version - oh-my-customcode version installed in the project
 */
export async function registerProject(projectPath: string, version: string): Promise<void> {
  const normalizedPath = resolve(projectPath);

  // #859: reject temp paths unless test isolation is active
  if (!process.env.OMCUSTOM_REGISTRY_DIR && _registryDirOverride === undefined) {
    if (isTempPath(normalizedPath)) return;
  }

  const now = new Date().toISOString();
  await changeRegistry(({ projects }) => {
    const installedAt = projects[normalizedPath]?.installedAt ?? now;
    projects[normalizedPath] = { version, installedAt, updatedAt: now };
  });
}

/**
 * Remove a project from the registry.
 * No-op if the project was not registered.
 *
 * @param projectPath - Absolute path to the project root
 */
export async function unregisterProject(projectPath: string): Promise<void> {
  const normalizedPath = resolve(projectPath);
  if (!(normalizedPath in (await readRegistryRaw()).projects)) return;
  await changeRegistry(({ projects }) => {
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete projects[normalizedPath];
  });
}

/** The registered paths that no longer exist on disk, or are temporary ones. Writes nothing. */
export async function findStaleProjects(): Promise<string[]> {
  const { access: fsAccess } = await import('node:fs/promises');
  const registry = await readRegistryRaw();
  // Only purge temp paths when running in production (not test isolation mode)
  const purgeTempPaths = !process.env.OMCUSTOM_REGISTRY_DIR && _registryDirOverride === undefined;
  const stale: string[] = [];

  for (const projectPath of Object.keys(registry.projects)) {
    // #859: temp paths that slipped in via pre-0.88.0 writes
    const isGone = await fsAccess(projectPath).then(
      () => false,
      () => true
    );
    if (isGone || (purgeTempPaths && isTempPath(projectPath))) stale.push(projectPath);
  }

  return stale;
}

/**
 * Remove registry entries whose project paths no longer exist on disk.
 *
 * @returns Number of stale entries removed
 */
export async function cleanRegistry(): Promise<number> {
  const stale = await findStaleProjects();
  if (stale.length === 0) return 0;

  await changeRegistry(({ projects }) => {
    for (const projectPath of stale) {
      // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
      delete projects[projectPath];
    }
  });
  return stale.length;
}

/** Names of directories to skip when scanning for lock files. */
const SCAN_SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git']);

/**
 * Parse a lock file at the given path into a RegistryEntry.
 * Returns null if the file does not exist or is not valid JSON.
 */
async function parseLockFile(lockPath: string): Promise<RegistryEntry | null> {
  try {
    const content = await readFile(lockPath, 'utf-8');
    const lock = parseJsonWithoutBom(content) as Record<string, unknown>;
    const version =
      typeof lock.version === 'string'
        ? lock.version
        : typeof lock.templateVersion === 'string'
          ? lock.templateVersion
          : '0.0.0';

    const now = new Date().toISOString();
    return {
      version,
      installedAt: typeof lock.installedAt === 'string' ? lock.installedAt : now,
      updatedAt: typeof lock.updatedAt === 'string' ? lock.updatedAt : now,
    };
  } catch {
    return null;
  }
}

/**
 * Scan one or more directories for existing `.omcustom.lock.json` files and
 * register all discovered projects into the registry.
 *
 * This is the migration path for users who installed oh-my-customcode before
 * the registry was introduced.
 *
 * @param searchDirs - Absolute paths of directories to search (non-recursive depth-3)
 * @returns Number of projects imported
 */
export async function migrateFromLockfiles(searchDirs: string[]): Promise<number> {
  const { readdir } = await import('node:fs/promises');

  const MAX_DEPTH = 3;

  /** Collected lock-file data, keyed by absolute project path */
  const discovered = new Map<string, RegistryEntry>();

  async function scan(dir: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH || discovered.has(dir)) return;

    let entries: import('node:fs').Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }

    // Check if this directory has a lock file
    const entry = await parseLockFile(join(dir, '.omcustom.lock.json'));
    if (entry !== null) {
      discovered.set(resolve(dir), entry);
      // Do not recurse into a project
      return;
    }

    if (depth < MAX_DEPTH) {
      const subdirs = entries.filter(
        (e) => e.isDirectory() && !e.name.startsWith('.') && !SCAN_SKIP_DIRS.has(e.name)
      );

      await Promise.all(subdirs.map((sub) => scan(join(dir, sub.name), depth + 1)));
    }
  }

  await Promise.all(searchDirs.map((dir) => scan(dir, 0).catch(() => {})));

  if (discovered.size === 0) return 0;

  const known = (await readRegistryRaw()).projects;
  const added = [...discovered]
    .filter(([projectPath]) => !(projectPath in known))
    .sort(([a], [b]) => (a < b ? -1 : 1));
  if (added.length === 0) return 0;
  await changeRegistry(({ projects }) => {
    for (const [projectPath, entry] of added) projects[projectPath] ??= entry;
  });
  return added.length;
}

/**
 * Convert the registry into a flat list suitable for display.
 * Each entry carries the project path and its stored metadata.
 */
export interface RegistryProjectInfo {
  name: string;
  path: string;
  version: string;
  installedAt: string;
  updatedAt: string;
}

export function registryToList(registry: Registry): RegistryProjectInfo[] {
  return Object.entries(registry.projects).map(([path, entry]) => ({
    name: basename(path),
    path,
    version: entry.version,
    installedAt: entry.installedAt,
    updatedAt: entry.updatedAt,
  }));
}
