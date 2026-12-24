/**
 * Finds and repairs missing hook registrations of an installed project (#2117).
 *
 * `omcustom init` registers the hooks of `.claude/hooks/hooks.json` in
 * `.claude/settings.local.json`. When that registration is lost (a fresh clone without the
 * gitignored settings.local.json, a removed `hooks` key), the scripts are on disk but Claude Code
 * never runs them. `omcustom update` and `omcustom doctor --fix` add what is missing. They only
 * add: unlike the merge of `init`, they never remove, replace or reorder anything in the file.
 *
 * Only the project's own settings.json and settings.local.json are consulted, as in `init`. The
 * user-level `~/.claude/settings.json` is neither read nor written: it applies to every project,
 * and what one machine's home directory contains must not decide a project's wiring.
 */

import { lstat, realpath } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import {
  type JsonTextFormat,
  parseJsonText,
  readTextFile,
  stringifyJson,
  writeTextFile,
} from '../utils/fs.js';
import type { OmccConfig } from './config.js';
import { migrateHookCommands } from './hook-command-migration.js';
import {
  addUnregisteredHooks,
  findUnregisteredHooks,
  stripRtkInterceptHooks,
  type UnregisteredHook,
} from './hook-group-merge.js';
import { convertHooksJson, type RawHooksJson, type SettingsHooksBlock } from './hooks-settings.js';
import { getComponentPath, getProviderLayout } from './layout.js';

/** Where the opt-out lives, for messages. */
export const AUTO_REGISTER_HOOKS_SETTING = 'preferences.autoRegisterHooks';

export interface HookRegistrationOptions {
  /** hooks.json to compare with; defaults to the installed one. */
  hooksJsonPath?: string;
  /** Root directory of the installation relative to the project; defaults to the layout's. */
  rootDir?: string;
}

export interface HookRegistrationState {
  /** Number of hooks hooks.json declares; 0 when it is absent or empty. */
  expected: number;
  /** Declared hooks that neither project settings file registers. */
  missing: UnregisteredHook[];
  /** Why the state could not be determined; `missing` is empty then. */
  problem?: string;
}

export interface HookRegistrationResult extends HookRegistrationState {
  /** Hooks registered by this call (on a dry run: that would be registered). */
  registered: number;
}

interface SettingsFile {
  settings: Record<string, unknown>;
  format: JsonTextFormat;
}

interface Inspection {
  state: HookRegistrationState;
  generated: SettingsHooksBlock;
  shared: SettingsFile;
  local: SettingsFile;
  localPath: string;
}

/** Whether the project turned automatic hook registration off. */
export function isHookRegistrationDisabled(config: OmccConfig): boolean {
  return config.preferences?.autoRegisterHooks === false;
}

function isMissingFile(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * Reads a settings file; a missing or blank one is an empty object. Throws a message that never
 * quotes the file (a parser message can contain a part of it, and settings can hold secrets).
 */
async function readSettingsFile(path: string, label: string): Promise<SettingsFile> {
  const empty: SettingsFile = { settings: {}, format: { bom: false, trailingNewline: true } };
  let raw: string;
  try {
    raw = await readTextFile(path);
  } catch (err) {
    if (isMissingFile(err)) return empty;
    throw new Error(`${label} cannot be read`);
  }
  const bom = raw.startsWith('\uFEFF');
  if ((bom ? raw.slice(1) : raw).trim() === '') {
    return { settings: {}, format: { bom, trailingNewline: true } };
  }
  let parsed: { data: unknown; format: JsonTextFormat };
  try {
    parsed = parseJsonText<unknown>(raw);
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  const { data, format } = parsed;
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new Error(`${label} is not a JSON object`);
  }
  return { settings: data as Record<string, unknown>, format };
}

/**
 * The hooks hooks.json declares, in settings form. A stale hooks.json of an older release can
 * still hold the retired RTK hook and cwd-relative commands; both are normalized here, so the
 * result never disagrees with the RTK and re-anchoring steps of `update`.
 */
async function readGeneratedHooks(path: string, label: string): Promise<SettingsHooksBlock> {
  let raw: string;
  try {
    raw = await readTextFile(path);
  } catch (err) {
    if (isMissingFile(err)) return {};
    throw new Error(`${label} cannot be read`);
  }
  if (raw.trim() === '') return {};
  try {
    const { hooks } = convertHooksJson(parseJsonText<RawHooksJson>(raw).data);
    const current = stripRtkInterceptHooks(hooks) as SettingsHooksBlock;
    return migrateHookCommands({ hooks: current }).settings.hooks;
  } catch {
    throw new Error(`${label} is not a valid hooks file`);
  }
}

/**
 * Refuses a `hooks` value that additions cannot be made to without replacing something the user
 * wrote: not an object, or a declared event that is not an array.
 */
function assertHooksShape(hooks: unknown, generated: SettingsHooksBlock, label: string): void {
  if (hooks === undefined) return;
  if (typeof hooks !== 'object' || hooks === null || Array.isArray(hooks)) {
    throw new Error(`"hooks" in ${label} is not a JSON object`);
  }
  const events = hooks as Record<string, unknown>;
  const odd = Object.keys(generated).find(
    (event) => Object.hasOwn(events, event) && !Array.isArray(events[event])
  );
  if (odd !== undefined) {
    throw new Error(`"hooks.${odd}" in ${label} is not an array`);
  }
}

function countHooks(hooks: SettingsHooksBlock): number {
  return Object.values(hooks)
    .flat()
    .reduce((count, group) => count + group.hooks.length, 0);
}

async function inspect(targetDir: string, options: HookRegistrationOptions): Promise<Inspection> {
  const rootDir = options.rootDir ?? getProviderLayout().rootDir;
  const hooksDir = options.rootDir ? `${rootDir}/hooks` : getComponentPath('hooks');
  const localPath = join(targetDir, rootDir, 'settings.local.json');
  const generated = await readGeneratedHooks(
    options.hooksJsonPath ?? join(targetDir, hooksDir, 'hooks.json'),
    `${hooksDir}/hooks.json`
  );
  const expected = countHooks(generated);
  const empty: SettingsFile = { settings: {}, format: { bom: false, trailingNewline: true } };
  if (expected === 0) {
    return {
      state: { expected, missing: [] },
      generated,
      shared: empty,
      local: empty,
      localPath,
    };
  }
  const sharedLabel = `${rootDir}/settings.json`;
  const localLabel = `${rootDir}/settings.local.json`;
  const shared = await readSettingsFile(join(targetDir, rootDir, 'settings.json'), sharedLabel);
  assertHooksShape(shared.settings.hooks, generated, sharedLabel);
  const local = await readSettingsFile(localPath, localLabel);
  assertHooksShape(local.settings.hooks, generated, localLabel);
  const missing = findUnregisteredHooks(generated, local.settings.hooks, shared.settings.hooks);
  return { state: { expected, missing }, generated, shared, local, localPath };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Compares hooks.json with the hooks the project's settings files register. Never writes. */
export async function inspectHookRegistration(
  targetDir: string,
  options: HookRegistrationOptions = {}
): Promise<HookRegistrationState> {
  try {
    return (await inspect(targetDir, options)).state;
  } catch (err) {
    return { expected: 0, missing: [], problem: errorText(err) };
  }
}

/** Refuses a symlink, a non-regular file and a parent directory outside the project. */
async function assertWritableTarget(targetDir: string, path: string, label: string): Promise<void> {
  const root = await realpath(targetDir);
  const directory = dirname(path);
  // A dry run can come before the directory exists. A dangling symlink is not "missing".
  const isAbsent = await lstat(directory).then(
    () => false,
    (err: unknown) => isMissingFile(err)
  );
  if (isAbsent) return;
  const parent = await realpath(directory).catch(() => undefined);
  if (parent === undefined || (parent !== root && !parent.startsWith(root + sep))) {
    throw new Error(`${label} is outside the project`);
  }
  try {
    if (!(await lstat(path)).isFile()) {
      throw new Error(`${label} is a symlink or not a regular file`);
    }
  } catch (err) {
    if (!isMissingFile(err)) throw err;
  }
}

/**
 * Registers in settings.local.json every hook of hooks.json that neither project settings file
 * registers. The file is written only when a hook is missing, so a second call changes nothing.
 * A settings file that cannot be read or parsed is left alone and reported as `problem`; that
 * includes settings.json, because whether it registers a hook is then unknown.
 */
export async function registerMissingHooks(
  targetDir: string,
  options: HookRegistrationOptions & { dryRun?: boolean } = {}
): Promise<HookRegistrationResult> {
  let state: HookRegistrationState = { expected: 0, missing: [] };
  try {
    const {
      state: current,
      generated,
      shared,
      local,
      localPath,
    } = await inspect(targetDir, options);
    state = current;
    if (state.missing.length === 0) {
      return { ...state, registered: 0 };
    }
    const label = `${options.rootDir ?? getProviderLayout().rootDir}/settings.local.json`;
    await assertWritableTarget(targetDir, localPath, label);
    if (!options.dryRun) {
      const hooks = addUnregisteredHooks(local.settings.hooks, generated, shared.settings.hooks);
      await writeTextFile(localPath, stringifyJson({ ...local.settings, hooks }, local.format));
    }
    return { ...state, registered: state.missing.length };
  } catch (err) {
    return { ...state, registered: 0, problem: errorText(err) };
  }
}
