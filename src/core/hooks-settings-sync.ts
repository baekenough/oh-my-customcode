/**
 * Regenerates the `hooks` block of tracked settings files from their hooks.json source
 * (#1767). Claude Code only loads `settings*.json`, never hooks.json (see R021 "hook
 * wiring"), so editing hooks.json without running this leaves the change inert.
 *
 * The conversion itself is the existing {@link mergeHooksIntoSettings}; this module only
 * orchestrates it per file pair, adds a no-write `check` mode, and guards inputs. Logic
 * lives here (not in `scripts/`) because `scripts/` is outside the tsconfig `include`.
 *
 * settings.local.json is not generated: it is the user's, and Claude Code loads it next to
 * settings.json. With `local` it goes through {@link planHookRegistration} like the one of any
 * installed project (`omcustom update` leaves this repository alone), and omcustom hooks that the
 * generated settings.json registers leave it.
 *
 * Retired hooks that a hooks.json still declares are in no settings file; they are named.
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileExists, readTextFile } from '../utils/fs.js';
import { parseJson } from '../utils/parse.js';
import { loadConfig } from './config.js';
import type { HookName } from './hook-group-merge.js';
import {
  convertCurrentHooks,
  type HookPlan,
  type HookRegistrationResult,
  hookOutcome,
  planHookRegistration,
  projectDirsOf,
} from './hook-registration.js';
import { mergeHooksIntoSettings } from './hooks-settings.js';
import { assertOwnFilesSeparate } from './own-files.js';
import { lockProject } from './project-lock-message.js';
import type { FilePlace } from './project-path.js';
import { type ReplacedFiles, ReplaceGuard, RunBackup } from './replace-guard.js';
import { type HookRetirement, loadHookRetirement } from './retired-hooks.js';
import { openSettings, parseSettings, type SettingsSession } from './settings-file.js';
import { hookOptionsOf } from './updater.js';
import { readUserFile } from './user-file.js';

export interface HookSyncTarget {
  /** Settings file to regenerate, relative to the root directory. */
  settings: string;
  /** hooks.json source, relative to the root directory. */
  hooks: string;
}

/** Tracked pairs, always processed. */
export const HOOK_SYNC_TARGETS: readonly HookSyncTarget[] = [
  { settings: '.claude/settings.json', hooks: '.claude/hooks/hooks.json' },
  { settings: 'templates/.claude/settings.json', hooks: 'templates/.claude/hooks/hooks.json' },
];

/** Gitignored local settings; only processed with `local: true` and only if it exists. */
export const LOCAL_SETTINGS_FILE = '.claude/settings.local.json';

export interface SyncHooksOptions {
  /** Project root all target paths are resolved against. */
  rootDir: string;
  /** Compute and report drift without writing anything. */
  check?: boolean;
  /** Also bring `.claude/settings.local.json` in line if (and only if) it exists. */
  local?: boolean;
}

export type HookSyncStatus = 'unchanged' | 'updated' | 'drifted';

export interface HookSyncFileResult {
  file: string;
  /**
   * `unchanged`: already in sync. `updated`: file was written. `drifted`: out of sync and
   * NOT written (check mode, or write blocked by converter warnings).
   */
  status: HookSyncStatus;
}

export interface HookSyncResult {
  files: HookSyncFileResult[];
  /** Files with status `drifted` (convenience for check mode). */
  drifted: string[];
  /** Converter warnings; when non-empty nothing is written. */
  warnings: string[];
  /** The previous versions of the files with status `updated` */
  replacedFiles?: ReplacedFiles;
  /** With `local`: hooks that settings.local.json lost (`check`: would lose) or got replaced */
  localChanges?: HookRegistrationResult;
  /** Retired hooks that a hooks.json still declares; no settings file gets them */
  leftOut: HookName[];
}

interface PlannedSync {
  file: string;
  settingsPath: string;
  original: Buffer;
  /** The way to it when it was read */
  place: FilePlace;
  generated: string;
}

/**
 * Computes the regenerated content of one settings file without touching it: the real
 * `mergeHooksIntoSettings` runs against a scratch copy so check and write modes share a
 * single code path and the target is only written when its bytes actually change.
 */
async function planTarget(
  rootDir: string,
  target: HookSyncTarget,
  retirement: HookRetirement,
  { warnings, leftOut }: Pick<SyncPlan, 'warnings' | 'leftOut'>
): Promise<PlannedSync> {
  const hooksPath = join(rootDir, target.hooks);
  const settingsPath = join(rootDir, target.settings);

  if (!(await fileExists(hooksPath))) {
    throw new Error(`hooks source not found: ${target.hooks} (resolved against ${rootDir})`);
  }
  if (!(await fileExists(settingsPath))) {
    throw new Error(
      `settings file not found: ${target.settings} (resolved against ${rootDir}); refusing to create it`
    );
  }

  const { bytes: original, place } = await readUserFile(settingsPath);
  if (original === null || place === undefined) throw new Error(`${target.settings} is gone`);
  parseSettings(original.toString('utf-8'), target.settings);

  const scratchDir = await mkdtemp(join(tmpdir(), 'omcustom-hooks-sync-'));
  try {
    // Written like a settings file, whose project is the folder above
    const scratchPath = join(scratchDir, '.claude/settings.json');
    await mkdir(dirname(scratchPath));
    await writeFile(scratchPath, original);
    const merged = await mergeHooksIntoSettings(scratchPath, hooksPath, (hooksJson) => {
      const converted = convertCurrentHooks(hooksJson, retirement);
      for (const hook of converted.dropped) {
        // The files of the repository and of the package declare the same hooks
        if (!leftOut.some((known) => isDeepStrictEqual(known, hook))) leftOut.push(hook);
      }
      return converted;
    });
    warnings.push(...merged.warnings.map((warning) => `${target.settings}: ${warning}`));
    const generated = await readTextFile(scratchPath);
    return { file: target.settings, settingsPath, original, place, generated };
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

/**
 * Throws when a target cannot be generated: its place holds another file of this run, or the list
 * of retired hooks is missing, which decides what is generated.
 */
async function assertSeparate(session: SettingsSession): Promise<void> {
  await assertOwnFilesSeparate(session.targetDir, {
    written: [...HOOK_SYNC_TARGETS.map(({ settings }) => settings), LOCAL_SETTINGS_FILE],
    read: HOOK_SYNC_TARGETS.map(({ hooks }) => hooks),
  });
  const shared = session.file('shared');
  if (shared.state === 'refused') throw new Error(shared.advice);
}

/** Take omcustom's hooks out of the local settings; see the top of this file. */
async function planLocalSettings(
  session: SettingsSession,
  isPreserved: (path: string) => boolean
): Promise<HookPlan> {
  const plan = await planHookRegistration(session, { isPreserved });
  const problem = plan.problem ?? session.file('local').problem;
  if (problem !== undefined) throw new Error(`${LOCAL_SETTINGS_FILE} was not synced: ${problem}`);
  return plan;
}

async function writeLocalSettings(
  session: SettingsSession,
  plan: HookPlan,
  guard: ReplaceGuard
): Promise<{ file: HookSyncFileResult; changes: HookRegistrationResult }> {
  await session.commit(guard);
  const changes = await hookOutcome(session, plan);
  if (changes.problem !== undefined) {
    throw new Error(`${LOCAL_SETTINGS_FILE} was not synced: ${changes.problem}`);
  }
  const isChanged = session.file('local').result === 'written';
  const status = !isChanged ? 'unchanged' : guard.isPreview ? 'drifted' : 'updated';
  return { file: { file: LOCAL_SETTINGS_FILE, status }, changes };
}

/**
 * Regenerates (or, with `check`, only verifies) the `hooks` block of every target.
 *
 * All inputs are validated and all outputs computed before the first write, so a missing
 * or invalid input never leaves a half-updated tree. Throws an `Error` with an explicit
 * message on a missing hooks.json / settings file or on invalid settings JSON.
 */
export async function syncHooksSettings(options: SyncHooksOptions): Promise<HookSyncResult> {
  const run = (): Promise<HookSyncResult> => syncTargets(options);
  return options.check ? run() : lockProject(options.rootDir, 'sync:hooks', run);
}

/** Write one planned file; with a guard that only previews, compare it. */
async function carryOut(
  { settingsPath, original, place, generated }: PlannedSync,
  guard: ReplaceGuard
): Promise<HookSyncStatus> {
  if (generated === original.toString('utf-8')) return 'unchanged';
  if (guard.isPreview) return 'drifted';
  await guard.replaceText(settingsPath, { read: original, place, next: generated });
  return 'updated';
}

/** Throws when one of the files that change cannot be written: then none is. */
async function assertAllWritable(
  rootDir: string,
  { targets, session }: SyncPlan,
  preview: ReplaceGuard
): Promise<void> {
  for (const { settingsPath, original: read, place, generated: next } of targets) {
    await preview.replaceText(settingsPath, { read, place, next });
  }
  const local = session.file('local');
  if (!session.isChanged(local)) return;
  const next = session.nextText(local);
  await preview.replaceText(join(rootDir, LOCAL_SETTINGS_FILE), { read: local.bytes, next });
}

/** A sync that failed when some of the files were written already. */
export class HooksSyncError extends Error {
  constructor(
    cause: unknown,
    /** Where the originals of the files are that were written */
    readonly replacedFiles: ReplacedFiles
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'HooksSyncError';
  }
}

/** Everything that a run writes, found out before the first write. */
interface SyncPlan {
  targets: PlannedSync[];
  session: SettingsSession;
  local: HookPlan | null;
  warnings: string[];
  leftOut: HookName[];
}

async function planSync({ rootDir, local = false }: SyncHooksOptions): Promise<SyncPlan> {
  const warnings: string[] = [];
  const leftOut: HookName[] = [];
  const { isPreserved } = await hookOptionsOf({ targetDir: rootDir }, await loadConfig(rootDir));
  const projectDirs = await projectDirsOf(rootDir);
  const retirement = await loadHookRetirement(rootDir, projectDirs, { isPreserved });
  const targets: PlannedSync[] = [];
  for (const target of HOOK_SYNC_TARGETS) {
    targets.push(await planTarget(rootDir, target, retirement, { warnings, leftOut }));
  }

  // What cannot be used stops everything
  const { hooks } = parseJson(targets[0]?.generated ?? '{}') as { hooks?: unknown };
  const session = await openSettings(rootDir, { generatedShared: hooks });
  await assertSeparate(session);
  if (retirement.problem !== undefined) throw new Error(retirement.problem);
  const withLocal = local && session.file('local').state !== 'absent';
  return {
    targets,
    session,
    local: withLocal ? await planLocalSettings(session, isPreserved) : null,
    warnings,
    leftOut,
  };
}

async function carryOutAll(
  { targets, session, local }: SyncPlan,
  guard: ReplaceGuard
): Promise<{ files: HookSyncFileResult[]; localChanges?: HookRegistrationResult }> {
  const files: HookSyncFileResult[] = [];
  try {
    for (const plan of targets) {
      files.push({ file: plan.file, status: await carryOut(plan, guard) });
    }
    if (local === null) return { files };
    // Last: what it leaves out is in settings.json now
    const synced = await writeLocalSettings(session, local, guard);
    return { files: [...files, synced.file], localChanges: synced.changes };
  } catch (err) {
    throw guard.replaced && !guard.isPreview ? new HooksSyncError(err, guard.replaced) : err;
  }
}

async function syncTargets(options: SyncHooksOptions): Promise<HookSyncResult> {
  const { rootDir, check = false } = options;
  const plan = await planSync(options);
  const { warnings, leftOut } = plan;
  // The hooks block is generated: what else was in there is only in the backup afterwards
  const guardOf = (preview: boolean): ReplaceGuard =>
    new ReplaceGuard(rootDir, new RunBackup(rootDir, '.omcustom-backup-'), { preview });
  const guard = guardOf(check || warnings.length > 0);
  if (!guard.isPreview) await assertAllWritable(rootDir, plan, guardOf(true));
  const { files, localChanges } = await carryOutAll(plan, guard);

  return {
    files,
    drifted: files.filter((f) => f.status === 'drifted').map((f) => f.file),
    warnings,
    leftOut,
    ...(guard.replaced && !guard.isPreview ? { replacedFiles: guard.replaced } : {}),
    ...(localChanges ? { localChanges } : {}),
  };
}
