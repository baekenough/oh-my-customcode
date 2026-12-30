/**
 * Keeps the hook registrations of an installed project in line with what omcustom ships (#2117,
 * #2143). `init`, `update` and `doctor --fix` all go through {@link registerMissingHooks}:
 *
 * 1. omcustom's own outdated registrations leave `.claude/settings.json` and `settings.local.json`,
 *    each replaced in the same file by its successor (hook-group-merge.ts, retired-hooks.ts);
 * 2. hooks of `.claude/hooks/hooks.json` that neither file registers are added to
 *    settings.local.json (a fresh clone lacks that gitignored file);
 * 3. the result names every retired script a settings file still names, so that the caller, which
 *    moves files only afterwards, leaves those in place.
 *
 * Nothing the user wrote is removed, replaced or reordered. Each file is judged on its own: one that
 * cannot be read or parsed is left alone, and then nothing is added or replaced in the other either.
 *
 * Only the project's own settings files are consulted. The user-level `~/.claude/settings.json` is
 * neither read nor written: what one machine's home directory contains must not decide a project's
 * wiring.
 */

import { realpath, stat } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type JsonTextFormat,
  parseJsonText,
  readTextFile,
  resolveTemplatePath,
  stringifyJson,
} from '../utils/fs.js';
import { ParseError } from '../utils/parse.js';
import type { OmccConfig } from './config.js';
import { migrateHookCommands } from './hook-command-migration.js';
import {
  addUnregisteredHooks,
  dropRetiredDeclarations,
  dropSharedHooks,
  findCalledScripts,
  findOwnHooks,
  findScriptsInUse,
  findUnregisteredHooks,
  type HookLabel,
  type KeptHook,
  refreshHooks,
  type SettingsContent,
  type UnregisteredHook,
} from './hook-group-merge.js';
import { convertHooksJson, type RawHooksJson, type SettingsHooksBlock } from './hooks-settings.js';
import { getComponentPath, getProviderLayout } from './layout.js';
import { writeProjectFile } from './project-path.js';
import {
  type HookRetirement,
  type HookRetirementOptions,
  loadHookRetirement,
} from './retired-hooks.js';

/** Where the opt-out lives, for messages. */
export const AUTO_REGISTER_HOOKS_SETTING = 'preferences.autoRegisterHooks';

export interface HookRegistrationOptions extends HookRetirementOptions {
  /** On a dry run: whether the packaged file would take the place of the one at a project path. */
  isCopied?: (path: string) => boolean;
  /** Root directory of the installation relative to the project; defaults to the layout's. */
  rootDir?: string;
  /** False with automatic registration off: only hooks without a successor are taken out. */
  register?: boolean;
  /**
   * The hooks settings.json is generated with, for this repository. They stand for its own ones, the
   * file is not written, and what it registers leaves settings.local.json.
   */
  generatedShared?: unknown;
  /** Hooks a dry run takes a settings file to hold after the steps before this one, by file */
  previewedHooks?: ReadonlyMap<string, unknown>;
  /** Files besides the retired scripts to look for in the settings: what `init` moved away */
  formerFiles?: readonly string[];
}

export interface HookRegistrationState {
  /** Number of hooks hooks.json declares; 0 when it is absent or empty. */
  expected: number;
  /** Declared hooks that neither project settings file registers. */
  missing: UnregisteredHook[];
  /** Why the state could not be determined; `missing` is empty then. */
  problem?: string;
  /** Outdated registrations that `registerMissingHooks` would take out or replace. */
  outdated: HookLabel[];
  /** Project scripts that a registered hook, or one to register, calls and that are not there. */
  broken: string[];
}

/** What became of hooks that omcustom no longer ships in this form (dry run: what would). */
export interface HookChanges {
  unregistered: HookLabel[];
  replaced: HookLabel[];
  /** Left alone: the user's, or pinned by the user's settings */
  kept: KeptHook[];
}

export interface HookRegistrationResult
  extends HookChanges,
    Omit<HookRegistrationState, 'outdated' | 'broken'> {
  /** Hooks registered by this call because they were missing (dry run: that would be). */
  registered: number;
  /** Settings files that were (dry run: would be) written, relative to the project. */
  changedFiles: string[];
  /** Retired scripts and `formerFiles` that a settings file names after this call, with those files. */
  inUse: Map<string, string[]>;
  /** Retired hooks that the installed hooks.json still declares; they are never registered. */
  declaredRetired: number;
  /** What of hooks.json could not be converted for the settings */
  warnings: string[];
}

interface SettingsFile {
  /** Relative to the project */
  label: string;
  path: string;
  settings: Record<string, unknown>;
  format: JsonTextFormat;
  problem?: string;
  /** The text, when it is not usable; null when it cannot be read */
  text?: string | null;
}

/** The usable part of a hooks.json. */
interface Declared {
  generated: SettingsHooksBlock;
  declaredRetired: number;
  warnings: string[];
}

interface Inspection extends Declared {
  expected: number;
  /** Why hooks.json cannot be used */
  problem?: string;
  /** Scripts that hooks.json has a hook for, but that are not there; `generated` leaves it out */
  absent: string[];
  shared: SettingsFile;
  local: SettingsFile;
  retirement: HookRetirement;
}

/** Whether the project turned automatic hook registration off. */
export function isHookRegistrationDisabled(config: OmccConfig): boolean {
  return config.preferences?.autoRegisterHooks === false;
}

function isMissingFile(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * Reads a settings file; a missing or blank one is an empty object. A `problem` never quotes the
 * file: settings can hold secrets.
 */
async function readSettingsFile(
  targetDir: string,
  label: string,
  generated: SettingsHooksBlock
): Promise<SettingsFile> {
  const path = join(targetDir, label);
  const file: SettingsFile = {
    label,
    path,
    settings: {},
    format: { bom: false, trailingNewline: true },
  };
  let raw: string;
  try {
    raw = await readTextFile(path);
  } catch (err) {
    if (isMissingFile(err)) return file;
    return { ...file, problem: `${label} cannot be read`, text: null };
  }
  const bom = raw.startsWith('\uFEFF');
  if ((bom ? raw.slice(1) : raw).trim() === '') {
    return { ...file, format: { bom, trailingNewline: true } };
  }
  try {
    const { data, format } = parseJsonText<unknown>(raw, label);
    if (typeof data !== 'object' || data === null || Array.isArray(data)) {
      throw new Error(`${label} is not a JSON object`);
    }
    const settings = data as Record<string, unknown>;
    assertHooksShape(settings.hooks, generated, label);
    return { ...file, settings, format };
  } catch (err) {
    return { ...file, problem: errorText(err), text: raw };
  }
}

/**
 * The hooks hooks.json declares, in settings form. A stale hooks.json of an older release can still
 * hold retired hooks and cwd-relative commands; both are normalized here, so the result never
 * disagrees with what is taken out of the settings.
 */
async function readGeneratedHooks(
  path: string,
  label: string,
  retirement: HookRetirement
): Promise<Declared> {
  const nothing: Declared = { generated: {}, declaredRetired: 0, warnings: [] };
  let raw: string;
  try {
    raw = await readTextFile(path);
  } catch (err) {
    if (isMissingFile(err)) return nothing;
    throw new Error(`${label} cannot be read`);
  }
  if (raw.trim() === '') return nothing;
  try {
    const { hooks, warnings } = convertHooksJson(parseJsonText<RawHooksJson>(raw, label).data);
    const current = dropRetiredDeclarations(hooks, retirement) as SettingsHooksBlock;
    return {
      generated: migrateHookCommands({ hooks: current }).settings.hooks,
      declaredRetired: countHooks(hooks) - countHooks(current),
      warnings,
    };
  } catch (err) {
    if (err instanceof ParseError) throw err;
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

/** The project directory as given and resolved, for absolute script paths. */
export async function projectDirsOf(targetDir: string): Promise<string[]> {
  return [...new Set([targetDir, await realpath(targetDir).catch(() => targetDir)])];
}

/** Whether links make one file of the two. */
export async function isSameFile(one: string, other: string): Promise<boolean> {
  const real = (path: string): Promise<string | null> => realpath(path).catch(() => null);
  const place = await real(one);
  return place !== null && place === (await real(other));
}

const isFile = async (path: string): Promise<boolean> =>
  (await stat(path).catch(() => null))?.isFile() === true;

/** Scripts that the hooks call and that are not in the project, nor would be copied by the update. */
async function findAbsentScripts(
  targetDir: string,
  hooks: SettingsHooksBlock,
  projectDirs: readonly string[],
  { isCopied, generatedShared }: HookRegistrationOptions
): Promise<string[]> {
  if (generatedShared !== undefined) return [];
  const absent: string[] = [];
  for (const script of findCalledScripts({ shared: hooks, local: undefined }, projectDirs)) {
    if (await isFile(join(targetDir, script))) continue;
    if (!isCopied?.(script) || !(await isFile(resolveTemplatePath(script)))) absent.push(script);
  }
  return absent;
}

async function inspect(targetDir: string, options: HookRegistrationOptions): Promise<Inspection> {
  const rootDir = options.rootDir ?? getProviderLayout().rootDir;
  const hooksDir = options.rootDir ? `${rootDir}/hooks` : getComponentPath('hooks');
  const retirement = await loadHookRetirement(targetDir, await projectDirsOf(targetDir), options);
  let declared: Declared = { generated: {}, declaredRetired: 0, warnings: [] };
  let { problem } = retirement;
  const label = `${hooksDir}/hooks.json`;
  const hooksJson = options.isCopied?.(label) ? resolveTemplatePath(label) : join(targetDir, label);
  try {
    declared = await readGeneratedHooks(hooksJson, label, retirement);
  } catch (err) {
    problem = errorText(err);
  }
  // No hook may take the place of another, or be registered, without its script
  const { projectDirs } = retirement;
  const absent = await findAbsentScripts(targetDir, declared.generated, projectDirs, options);
  const withoutScript = { ...retirement, hooks: new Map(), goneScripts: absent };
  const generated = dropRetiredDeclarations(
    declared.generated,
    withoutScript
  ) as SettingsHooksBlock;
  const read = async (name: string): Promise<SettingsFile> => {
    const file = await readSettingsFile(targetDir, `${rootDir}/${name}`, generated);
    const hooks = options.previewedHooks?.get(file.label);
    return hooks === undefined ? file : { ...file, settings: { ...file.settings, hooks } };
  };
  const local = await read('settings.local.json');
  let shared = await read('settings.json');
  // One file is planned and written once
  if (await isSameFile(shared.path, local.path)) shared = { ...shared, settings: {} };
  if (options.generatedShared !== undefined) {
    shared.settings = { ...shared.settings, hooks: options.generatedShared };
  }
  return {
    ...declared,
    generated,
    absent,
    warnings: [
      ...declared.warnings,
      ...absent.map((path) => `${path} is not there, so its hook is not registered`),
    ],
    expected: countHooks(generated),
    problem,
    shared,
    local,
    retirement,
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** What both settings files hold after this run; nothing is written here. */
function plan(
  inspection: Inspection,
  { register = true, generatedShared }: HookRegistrationOptions
) {
  const { generated, shared, local, retirement, expected } = inspection;
  const unusable = shared.problem ?? local.problem;
  const problem = inspection.problem ?? unusable;
  const usable = expected > 0 && inspection.problem === undefined && unusable === undefined;
  const refreshed = refreshHooks(
    { shared: shared.settings.hooks, local: local.settings.hooks },
    generated,
    retirement,
    { replace: register && usable }
  );
  const missing = usable
    ? findUnregisteredHooks(generated, refreshed.local, refreshed.shared, retirement)
    : [];
  const { shared: sharedHooks } = refreshed;
  const kept =
    generatedShared === undefined ? refreshed.local : dropSharedHooks(refreshed, generated);
  const localHooks =
    register && missing.length > 0
      ? addUnregisteredHooks(kept, generated, sharedHooks, retirement)
      : kept;
  return { problem, missing, refreshed, hooks: { shared: sharedHooks, local: localHooks } };
}

/** Compares hooks.json with the hooks the project's settings files register. Never writes. */
export async function inspectHookRegistration(
  targetDir: string,
  options: HookRegistrationOptions = {}
): Promise<HookRegistrationState> {
  const inspection = await inspect(targetDir, options);
  const { problem, missing, refreshed } = plan(inspection, options);
  const { shared, local, retirement } = inspection;
  const { projectDirs } = retirement;
  const registered = { shared: shared.settings.hooks, local: local.settings.hooks };
  // Registered now, and not one that is outdated anyway
  const staying = new Set(findCalledScripts(refreshed, projectDirs));
  const broken = new Set(options.register === false ? [] : inspection.absent);
  for (const script of findCalledScripts(registered, projectDirs)) {
    if (staying.has(script) && !(await isFile(join(targetDir, script)))) broken.add(script);
  }
  return {
    expected: problem === undefined ? inspection.expected : 0,
    missing: problem === undefined ? missing : [],
    problem,
    outdated: [...refreshed.unregistered, ...refreshed.replaced],
    broken: [...broken],
  };
}

/** Write the new `hooks` of a settings file; throws the reason when that fails. */
async function writeHooks(
  targetDir: string,
  { path, settings, format }: SettingsFile,
  hooks: unknown,
  preview: boolean | undefined
): Promise<void> {
  await writeProjectFile(targetDir, path, stringifyJson({ ...settings, hooks }, format), {
    preview,
  });
}

/** What this package ships, whatever hooks.json the project keeps; empty when it cannot be read. */
async function readShippedHooks(retirement: HookRetirement): Promise<SettingsHooksBlock> {
  const path = resolveTemplatePath('.claude/hooks/hooks.json');
  const declared = await readGeneratedHooks(path, 'hooks.json', retirement).catch(() => null);
  return declared?.generated ?? {};
}

/**
 * Bring both settings files in line with hooks.json, see the top of this file. A file is written
 * only when its hooks change, so a second call changes nothing. `problem` is the first thing that
 * was in the way; whatever could be done without it is done.
 *
 * The files are planned together: a hook leaves settings.local.json because settings.json gets its
 * successor. So nothing is written after a failure, and the result tells what is on disk.
 */
export async function registerMissingHooks(
  targetDir: string,
  options: HookRegistrationOptions & { dryRun?: boolean } = {}
): Promise<HookRegistrationResult> {
  const inspection = await inspect(targetDir, options);
  const planned = plan(inspection, options);
  const { refreshed, missing } = planned;
  const { shared, local, retirement } = inspection;
  let { problem } = planned;
  const onDisk = { shared: shared.settings.hooks, local: local.settings.hooks };
  const changedFiles: string[] = [];
  for (const name of ['shared', 'local'] as const) {
    const [file, hooks] = [inspection[name], planned.hooks[name]];
    const isGenerated = name === 'shared' && options.generatedShared !== undefined;
    if (isGenerated || hooks === onDisk[name]) continue;
    try {
      await writeHooks(targetDir, file, hooks, options.dryRun);
    } catch (err) {
      problem ??= `${file.label} cannot be written: ${errorText(err)}`;
      break;
    }
    changedFiles.push(file.label);
    onDisk[name] = hooks;
  }

  const contents = (['shared', 'local'] as const).map((name): SettingsContent => {
    const { label: path, settings, text } = inspection[name];
    return text === undefined
      ? { path, settings: { ...settings, hooks: onDisk[name] } }
      : { path, text };
  });
  // Without the list nothing is known to be unused
  if (retirement.problem !== undefined) {
    contents.push({ path: 'the list of retired hooks of this package', text: null });
  }
  const files = [...new Set([...retirement.scripts, ...(options.formerFiles ?? [])])];
  const isChanged = ({ file }: HookLabel) => changedFiles.includes(inspection[file].label);
  const isWritten = changedFiles.includes(local.label);
  const own = findOwnHooks(onDisk, await readShippedHooks(retirement), retirement);
  // Without the list, why a hook stayed is not known either
  const kept = retirement.problem === undefined ? [...refreshed.kept, ...own] : [];
  return {
    expected: inspection.expected,
    missing,
    problem,
    registered: options.register !== false && isWritten ? missing.length : 0,
    unregistered: refreshed.unregistered.filter(isChanged),
    replaced: refreshed.replaced.filter(isChanged),
    kept,
    changedFiles,
    inUse: findScriptsInUse(contents, files),
    declaredRetired: inspection.declaredRetired,
    warnings: inspection.warnings,
  };
}
