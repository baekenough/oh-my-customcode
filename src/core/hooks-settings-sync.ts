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
 * settings.json. With `local` it goes through {@link registerMissingHooks} like the one of any
 * installed project (`omcustom update` leaves this repository alone), and omcustom hooks that the
 * generated settings.json registers leave it.
 */

import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileExists, readTextFile, writeTextFile } from '../utils/fs.js';
import { parseJson } from '../utils/parse.js';
import { loadConfig } from './config.js';
import { type HookChanges, isSameFile, registerMissingHooks } from './hook-registration.js';
import { mergeHooksIntoSettings } from './hooks-settings.js';
import { ReplaceGuard, RunBackup } from './replace-guard.js';
import { hookOptionsOf } from './updater.js';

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
  /** With `local`: hooks that settings.local.json lost (`check`: would lose) or got replaced */
  localChanges?: HookChanges;
}

interface PlannedSync {
  file: string;
  settingsPath: string;
  original: string;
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
  warnings: string[]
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

  const original = await readTextFile(settingsPath);
  try {
    parseJson(original);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`invalid JSON in ${target.settings}: ${message}`);
  }

  const scratchDir = await mkdtemp(join(tmpdir(), 'omcustom-hooks-sync-'));
  try {
    const scratchPath = join(scratchDir, 'settings.json');
    await writeTextFile(scratchPath, original);
    const merged = await mergeHooksIntoSettings(scratchPath, hooksPath);
    warnings.push(...merged.warnings.map((warning) => `${target.settings}: ${warning}`));
    const generated = await readTextFile(scratchPath);
    return { file: target.settings, settingsPath, original, generated };
  } finally {
    await rm(scratchDir, { recursive: true, force: true });
  }
}

/** Take omcustom's hooks out of the local settings; see the top of this file. */
async function syncLocalSettings(
  rootDir: string,
  generatedShared: unknown,
  dryRun: boolean
): Promise<{ file: HookSyncFileResult; changes: HookChanges }> {
  const { isPreserved } = await hookOptionsOf({ targetDir: rootDir }, await loadConfig(rootDir));
  const outcome = await registerMissingHooks(rootDir, { dryRun, generatedShared, isPreserved });
  const { changedFiles, problem } = outcome;
  if (problem !== undefined) throw new Error(`${LOCAL_SETTINGS_FILE} was not synced: ${problem}`);
  const isChanged = changedFiles.includes(LOCAL_SETTINGS_FILE);
  const status = !isChanged ? 'unchanged' : dryRun ? 'drifted' : 'updated';
  return { file: { file: LOCAL_SETTINGS_FILE, status }, changes: outcome };
}

/**
 * Regenerates (or, with `check`, only verifies) the `hooks` block of every target.
 *
 * All inputs are validated and all outputs computed before the first write, so a missing
 * or invalid input never leaves a half-updated tree. Throws an `Error` with an explicit
 * message on a missing hooks.json / settings file or on invalid settings JSON.
 */
export async function syncHooksSettings(options: SyncHooksOptions): Promise<HookSyncResult> {
  const { rootDir, check = false, local = false } = options;
  const localPath = join(rootDir, LOCAL_SETTINGS_FILE);
  // A link to the generated file has no hooks of its own
  const withLocal =
    local &&
    (await fileExists(localPath)) &&
    !(await isSameFile(localPath, join(rootDir, HOOK_SYNC_TARGETS[0]?.settings ?? '')));
  const warnings: string[] = [];
  const plans: PlannedSync[] = [];
  for (const target of HOOK_SYNC_TARGETS) {
    plans.push(await planTarget(rootDir, target, warnings));
  }

  // What settings.json will hold, written or not. Before the first write: a local file that cannot be
  // used stops everything
  const { hooks } = parseJson(plans[0]?.generated ?? '{}') as { hooks?: unknown };
  if (withLocal) await syncLocalSettings(rootDir, hooks, true);

  // The new text carries every setting of the old one; its hooks block is generated from hooks.json
  const guard = new ReplaceGuard(rootDir, new RunBackup(rootDir, '.omcustom-backup-'));
  const canWrite = !check && warnings.length === 0;
  const files: HookSyncFileResult[] = [];
  for (const plan of plans) {
    if (plan.generated === plan.original) {
      files.push({ file: plan.file, status: 'unchanged' });
    } else if (canWrite) {
      await guard.writeText(plan.settingsPath, plan.generated, { merged: true });
      files.push({ file: plan.file, status: 'updated' });
    } else {
      files.push({ file: plan.file, status: 'drifted' });
    }
  }
  // Last: what it leaves out is in settings.json now
  const synced = withLocal ? await syncLocalSettings(rootDir, hooks, !canWrite) : undefined;
  if (synced) files.push(synced.file);

  return {
    files,
    drifted: files.filter((f) => f.status === 'drifted').map((f) => f.file),
    warnings,
    ...(synced ? { localChanges: synced.changes } : {}),
  };
}
