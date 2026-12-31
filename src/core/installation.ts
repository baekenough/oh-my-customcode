/**
 * Is this folder the installation we think it is, and at which version? Every command that writes
 * into a project asks here before its first write (#2127).
 */

import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileExists, readJsonFile, resolveTemplatePath } from '../utils/fs.js';
import { ConfigUnreadableError, getConfigPath, readUserConfig } from './config.js';
import { getProviderLayout } from './layout.js';
import { LOCKFILE_NAME } from './lockfile.js';
import { readRegistry } from './registry.js';

/** `version` is the highest valid one of all records: config, lockfile and registry entry. */
export type Installation =
  /** Neither a config nor a lockfile: a registry entry alone is no evidence */
  | { kind: 'none' }
  /**
   * A config or lockfile is there but cannot be read, or holds no version where one is expected.
   * `version` is then the highest of the usable records: an unusable one never hides them.
   */
  | { kind: 'unknown'; file: 'config'; version: string | null; error: ConfigUnreadableError }
  /** The config can be read; only its version string is not a version */
  | { kind: 'unknown'; file: 'version'; version: string | null }
  | { kind: 'unknown'; file: 'lockfile'; version: string | null; reason: string }
  | { kind: 'installed'; version: string };

/** The commands that write into a project: `update --all`, `update`, `init` (snapshot too). */
export type WritingEntry = 'batch' | 'update' | 'init';

export type Situation =
  | 'none'
  | 'config-unreadable'
  /** A readable config whose version string is not a version */
  | 'unusable-version'
  /** The lockfile is unusable and no other record gives a version */
  | 'lockfile-unusable-alone'
  | 'lockfile-unusable'
  | 'installed'
  /** A usable record is newer than this CLI, whatever else is unusable */
  | 'newer';

export type WriteAction = 'write' | 'not-installed' | 'stop' | 'refuse-newer';

/** What each command does in each situation. `init --force` overrides `refuse-newer`. */
export const WRITE_POLICY: Readonly<
  Record<WritingEntry, Readonly<Record<Situation, WriteAction>>>
> = {
  batch: {
    none: 'not-installed',
    'config-unreadable': 'stop',
    // Nobody is looking at the folder: the message says how to repair it there
    'unusable-version': 'stop',
    'lockfile-unusable-alone': 'stop',
    'lockfile-unusable': 'stop',
    installed: 'write',
    newer: 'refuse-newer',
  },
  update: {
    none: 'write',
    'config-unreadable': 'stop',
    // The user's lists and choices are known: go on and write a valid version
    'unusable-version': 'write',
    'lockfile-unusable-alone': 'stop',
    'lockfile-unusable': 'write',
    installed: 'write',
    newer: 'refuse-newer',
  },
  init: {
    none: 'write',
    // init stops through its own loader, before it asks
    'config-unreadable': 'stop',
    'unusable-version': 'write',
    'lockfile-unusable-alone': 'write',
    'lockfile-unusable': 'write',
    installed: 'write',
    newer: 'refuse-newer',
  },
};

/** A version, without a leading `v` and any pre-release or build suffix. */
const VERSION_PATTERN = /^v?(\d+\.\d+\.\d+)(?:[-+][0-9A-Za-z.+-]*)?$/;

function versionOf(value: unknown): string | null {
  return typeof value === 'string' ? (VERSION_PATTERN.exec(value)?.[1] ?? null) : null;
}

/**
 * Compare two semver strings numerically.
 * Returns a positive number if a > b, negative if a < b, 0 if equal.
 * Not the one of self-update.ts: records are read without pre-release, so an rc CLI would refuse its own project.
 */
export function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const diff = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function highest(values: readonly unknown[]): string | null {
  let found: string | null = null;
  for (const value of values) {
    const version = versionOf(value);
    if (version !== null && (found === null || compareSemver(version, found) > 0)) found = version;
  }
  return found;
}

interface ConfigRecord {
  present: boolean;
  versions: unknown[];
  error?: ConfigUnreadableError;
  unusableVersion?: true;
}

async function readConfigRecord(targetDir: string): Promise<ConfigRecord> {
  try {
    const user = await readUserConfig(targetDir);
    if (user === null) return { present: false, versions: [] };
    const versions = [user.version, ...Object.values(user.componentVersions ?? {})];
    return user.version === undefined || versionOf(user.version) !== null
      ? { present: true, versions }
      : { present: true, versions, unusableVersion: true };
  } catch (err) {
    if (!(err instanceof ConfigUnreadableError)) throw err;
    return { present: true, versions: [], error: err };
  }
}

interface LockfileRecord {
  present: boolean;
  versions: unknown[];
  reason?: string;
}

/** The lockfile as it is on disk: a snapshot install writes one without a format version. */
async function readLockfileRecord(targetDir: string): Promise<LockfileRecord> {
  const path = join(targetDir, LOCKFILE_NAME);
  try {
    await lstat(path);
    const raw = await readJsonFile<Record<string, unknown> | null>(path);
    const versions = [raw?.version, raw?.templateVersion, raw?.generatorVersion];
    return highest(versions) === null
      ? { present: true, versions: [], reason: 'it holds no version' }
      : { present: true, versions };
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { present: false, versions: [] };
    const reason = err instanceof Error ? err.message : String(err);
    return { present: true, versions: [], reason };
  }
}

/**
 * Whether the lockfile is there but states no usable version: the judgement the commands are
 * gated by, so `update` repairs exactly what `update --all` refuses.
 */
export async function lockfileNeedsRewrite(targetDir: string): Promise<boolean> {
  return (await readLockfileRecord(targetDir)).reason !== undefined;
}

export async function inspectInstallation(targetDir: string): Promise<Installation> {
  const config = await readConfigRecord(targetDir);
  const lockfile = await readLockfileRecord(targetDir);
  if (!config.present && !lockfile.present) return { kind: 'none' };

  const entry = (await readRegistry()).projects[resolve(targetDir)];
  const version = highest([...config.versions, ...lockfile.versions, entry?.version]);
  if (config.error) return { kind: 'unknown', file: 'config', version, error: config.error };
  if (config.unusableVersion) return { kind: 'unknown', file: 'version', version };
  if (lockfile.reason !== undefined) {
    return { kind: 'unknown', file: 'lockfile', version, reason: lockfile.reason };
  }
  // A config without a version key is evidence enough (an older install, or written by hand)
  return { kind: 'installed', version: version ?? '0.0.0' };
}

/**
 * Keep the ordinary downgrade comparison, allowing correction of 2.0.0 only to a stable
 * 1.1 patch from 107 onward, with an existing manifest matching this CLI.
 * This checks release versions, not the contents of every template file.
 */
async function getUpdateVersionDecision(
  installedVersion: string,
  cliVersion: string
): Promise<'standard' | 'blocked' | 'correction'> {
  if (!(installedVersion !== '0.0.0' && compareSemver(installedVersion, cliVersion) > 0)) {
    return 'standard';
  }

  if (installedVersion !== '2.0.0') {
    return 'blocked';
  }

  const match = /^1\.1\.(0|[1-9]\d*)$/.exec(cliVersion);
  if (!match) {
    return 'blocked';
  }

  const patch = Number(match[1]);
  if (!Number.isSafeInteger(patch) || patch < 107) {
    return 'blocked';
  }

  const manifestPath = resolveTemplatePath(getProviderLayout().manifestFile);
  if (!(await fileExists(manifestPath))) {
    return 'blocked';
  }

  const manifest = await readJsonFile<unknown>(manifestPath);
  const correctionAllowed =
    typeof manifest === 'object' &&
    manifest !== null &&
    !Array.isArray(manifest) &&
    'version' in manifest &&
    manifest.version === cliVersion;
  return correctionAllowed ? 'correction' : 'blocked';
}

type VersionDecision = Awaited<ReturnType<typeof getUpdateVersionDecision>>;

function situationOf(installation: Installation, decision: VersionDecision): Situation {
  if (installation.kind === 'none') return 'none';
  if (installation.kind === 'unknown' && installation.file === 'config') return 'config-unreadable';
  // An unusable record never hides a usable one
  if (decision === 'blocked') return 'newer';
  if (installation.kind === 'installed') return 'installed';
  if (installation.file === 'version') return 'unusable-version';
  return installation.version === null ? 'lockfile-unusable-alone' : 'lockfile-unusable';
}

/**
 * Ask before the first write: what the folder is, and what `entry` may do with it. `decision` is
 * the one comparison with this CLI, so the manifest it may read is read once.
 */
export async function assessWrite(
  targetDir: string,
  entry: WritingEntry,
  cliVersion: string
): Promise<{ installation: Installation; action: WriteAction; decision: VersionDecision }> {
  const installation = await inspectInstallation(targetDir);
  const version = installation.kind === 'none' ? null : installation.version;
  const decision = await getUpdateVersionDecision(version ?? '0.0.0', cliVersion);
  const action = WRITE_POLICY[entry][situationOf(installation, decision)];
  return { installation, action, decision };
}

/** The message of a refused downgrade, the same for every command. */
export function downgradeMessage(installation: Installation, cliVersion: string): string {
  const version = installation.kind === 'none' ? null : installation.version;
  return `Downgrade prevented: project has v${version} but CLI is v${cliVersion}. Update the CLI first: npm install -g oh-my-customcode@latest`;
}

/** The refusal `init` gives a folder that is newer than this CLI, or null when it may write. */
export async function initRefusal(targetDir: string, cliVersion: string): Promise<string | null> {
  const { installation, action } = await assessWrite(targetDir, 'init', cliVersion);
  return action === 'refuse-newer' ? downgradeMessage(installation, cliVersion) : null;
}

/** Why `update --all` leaves a folder whose config states no usable version. */
export function unusableVersionMessage(targetDir: string): string {
  return `${getConfigPath(targetDir)}: version is not a version. Nothing was written; run 'omcustom update' in ${targetDir} to repair it`;
}

/** Why a command stops on a lockfile it cannot take a version from. */
export function unusableLockfileMessage(targetDir: string, reason: string): string {
  return `Cannot tell which version is installed: ${join(targetDir, LOCKFILE_NAME)} cannot be used (${reason}). Nothing was written; fix or delete the file and run 'omcustom update' again`;
}
