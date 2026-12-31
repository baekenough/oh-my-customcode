/**
 * Keeps the hook registrations of an installed project in line with what omcustom ships (#2117,
 * #2143). `init`, `update` and `doctor --fix` all go through {@link planHookRegistration}, which
 * changes only the planned content of a settings session:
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
import { parseJsonText, readTextFile, resolveTemplatePath } from '../utils/fs.js';
import { ParseError } from '../utils/parse.js';
import { findBackupCopy } from './backup-layout.js';
import type { CallSource } from './called-files.js';
import type { OmccConfig } from './config.js';
import { migrateHookCommands } from './hook-command-migration.js';
import {
  addUnregisteredHooks,
  dropRetiredDeclarations,
  dropSharedHooks,
  findCalledScripts,
  findOwnHooks,
  findRetiredCalls,
  findScriptsInUse,
  findUnregisteredHooks,
  type HookLabel,
  type HookName,
  type KeptHook,
  type RefreshedHooks,
  refreshHooks,
  type SettingsContent,
  type SettingsHooks,
  type UnregisteredHook,
} from './hook-group-merge.js';
import { convertHooksJson, type RawHooksJson, type SettingsHooksBlock } from './hooks-settings.js';
import { getComponentPath, getProviderLayout } from './layout.js';
import { ReplaceGuard, RunBackup } from './replace-guard.js';
import {
  type HookRetirement,
  type HookRetirementOptions,
  loadHookRetirement,
} from './retired-hooks.js';
import { openSettings, type SettingsName, type SettingsSession } from './settings-file.js';

/** Named like a settings file while the list of the package cannot be read. */
const RETIRED_LIST = 'the list of retired hooks of this package';

/** Where the opt-out lives, for messages. */
export const AUTO_REGISTER_HOOKS_SETTING = 'preferences.autoRegisterHooks';

export interface HookRegistrationOptions extends HookRetirementOptions {
  /** On a dry run: whether the packaged file would take the place of the one at a project path. */
  isCopied?: (path: string) => boolean;
  /** Root directory of the installation relative to the project; defaults to the layout's. */
  rootDir?: string;
  /** False with automatic registration off: only hooks without a successor are taken out. */
  register?: boolean;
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
  /** What stays wrong with the calls of the hooks after a repair */
  calls: HookCalls;
}

/** Calls of the registered hooks that the user has to look at. */
export interface HookCalls {
  /** Hooks that call a retired script, which stays as long as they do */
  retired: HookLabel[];
  /** Project scripts that are not there; `copy` is where a backup folder has one */
  missing: Array<{ path: string; copy?: string }>;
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
    Omit<HookRegistrationState, 'outdated'> {
  /** Hooks registered by this run because they were missing (dry run: that would be). */
  registered: number;
  /** Retired scripts that a settings file names after this run, with those files. */
  inUse: Map<string, string[]>;
  /** Retired hooks that the installed hooks.json still declares; they are never registered. */
  declaredRetired: number;
  /** What of hooks.json could not be converted for the settings */
  warnings: string[];
  /** Hooks that left settings.local.json because the generated settings.json registers them too */
  dropped: HookName[];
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
  retirement: HookRetirement;
}

/** What {@link planHookRegistration} found and planned, for {@link hookOutcome}. */
export interface HookPlan {
  /** What was in the way, apart from what is wrong with a settings file */
  problem?: string;
  inspection: Inspection;
  options: HookRegistrationOptions;
  missing: UnregisteredHook[];
  refreshed: RefreshedHooks;
  dropped: HookName[];
}

/** Whether the project turned automatic hook registration off. */
export function isHookRegistrationDisabled(config: OmccConfig): boolean {
  return config.preferences?.autoRegisterHooks === false;
}

function isMissingFile(err: unknown): boolean {
  return (err as NodeJS.ErrnoException).code === 'ENOENT';
}

/**
 * What a hooks.json has for the settings: without its retired hooks, and without the warnings about
 * groups that hold nothing else.
 */
export function convertCurrentHooks(
  { hooks: raw = {} }: RawHooksJson,
  retirement: HookRetirement
): { hooks: SettingsHooksBlock; warnings: string[]; dropped: HookName[] } {
  const parts = Object.entries(raw).flatMap(([event, entries]) =>
    entries.map((entry) => ({ event, ...convertHooksJson({ hooks: { [event]: [entry] } }) }))
  );
  const hooks: SettingsHooksBlock = {};
  for (const { event, hooks: converted } of parts) {
    const groups = converted[event] ?? [];
    if (groups.length > 0) hooks[event] = [...(hooks[event] ?? []), ...groups];
  }
  const dropped: HookName[] = [];
  const gone = new Set<unknown>();
  const current = dropRetiredDeclarations(hooks, retirement, (name, hook) => {
    dropped.push(name);
    gone.add(hook);
  }) as SettingsHooksBlock;
  const isGone = (converted: SettingsHooksBlock): boolean => {
    const own = Object.values(converted).flatMap((groups) =>
      groups.flatMap((group) => group.hooks)
    );
    return own.length > 0 && own.every((hook) => gone.has(hook));
  };
  const warnings = parts.flatMap((part) => (isGone(part.hooks) ? [] : part.warnings));
  return { hooks: current, warnings, dropped };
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
    const { data } = parseJsonText<RawHooksJson>(raw, label);
    const { hooks, warnings, dropped } = convertCurrentHooks(data, retirement);
    return {
      generated: migrateHookCommands({ hooks }).settings.hooks,
      declaredRetired: dropped.length,
      warnings,
    };
  } catch (err) {
    if (err instanceof ParseError) throw err;
    throw new Error(`${label} is not a valid hooks file`);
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

const isFile = async (path: string): Promise<boolean> =>
  (await stat(path).catch(() => null))?.isFile() === true;

/** Scripts that the hooks call and that are neither in the project nor copied there by this run. */
async function findAbsentScripts(
  targetDir: string,
  hooks: SettingsHooks,
  projectDirs: readonly string[],
  { isCopied }: HookRegistrationOptions
): Promise<string[]> {
  const absent: string[] = [];
  for (const script of findCalledScripts(hooks, projectDirs)) {
    if (await isFile(join(targetDir, script))) continue;
    if (!isCopied?.(script) || !(await isFile(resolveTemplatePath(script)))) absent.push(script);
  }
  return absent;
}

const withCopies = (targetDir: string, paths: readonly string[]): Promise<HookCalls['missing']> =>
  Promise.all(
    paths.map(async (path) => {
      const copy = await findBackupCopy(targetDir, path);
      return { path, ...(copy === null ? {} : { copy }) };
    })
  );

async function inspect(
  { targetDir, isGenerated }: SettingsSession,
  options: HookRegistrationOptions
): Promise<Inspection> {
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
  const absent = isGenerated
    ? []
    : await findAbsentScripts(
        targetDir,
        { shared: declared.generated, local: undefined },
        projectDirs,
        options
      );
  const withoutScript = { ...retirement, hooks: new Map(), goneScripts: absent };
  const generated = dropRetiredDeclarations(
    declared.generated,
    withoutScript
  ) as SettingsHooksBlock;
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
    retirement,
  };
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** The planned `hooks` of both files. One file counts as the local one. */
const plannedHooks = (session: SettingsSession): SettingsHooks => ({
  shared: session.isOneFile ? undefined : session.file('shared').planned.hooks,
  local: session.file('local').planned.hooks,
});

/** Put `hooks` into the plan of a file, unless they are there already. */
function planHooks(session: SettingsSession, name: SettingsName, hooks: unknown): void {
  const file = session.file(name);
  if (file.planned.hooks !== hooks) file.planned = { ...file.planned, hooks };
}

/**
 * Bring the planned content of both settings files in line with hooks.json, see the top of this
 * file. A settings file that is refused stays out of it; what can be done without it is done.
 */
export async function planHookRegistration(
  session: SettingsSession,
  options: HookRegistrationOptions = {}
): Promise<HookPlan> {
  const { register = true } = options;
  const inspection = await inspect(session, options);
  const { generated, retirement, expected, problem } = inspection;
  const usable = expected > 0 && problem === undefined && session.refused.length === 0;
  const refreshed = refreshHooks(plannedHooks(session), generated, retirement, {
    replace: register && usable,
  });
  const { shared, local } = refreshed;
  const missing = usable ? findUnregisteredHooks(generated, local, shared, retirement) : [];
  const { hooks: kept, dropped } = session.isGenerated
    ? dropSharedHooks(refreshed, generated)
    : { hooks: local, dropped: [] };
  const isAdding = register && missing.length > 0;
  if (!session.isOneFile && !session.isGenerated) planHooks(session, 'shared', shared);
  planHooks(
    session,
    'local',
    isAdding ? addUnregisteredHooks(kept, generated, shared, retirement) : kept
  );
  return { problem, inspection, options, missing, refreshed, dropped };
}

/** Everything that is in the way, hooks.json or the list of the package first. */
export const settingsProblem = (session: SettingsSession, plan?: HookPlan): string | undefined =>
  [
    ...(plan?.problem ? [plan.problem] : []),
    ...session.problems.map(({ problem }) => problem),
  ].join('; ') || undefined;

/** What {@link resolveCalls} looks at after a commit; without the list, every hook script counts. */
export function callSourcesOf(session: SettingsSession, plan: HookPlan | null): CallSource[] {
  if (plan?.inspection.retirement.problem === undefined) return session.sources;
  const content: SettingsContent = { path: RETIRED_LIST, text: null, scope: 'hooks' };
  return [...session.sources, { content, places: [] }];
}

/** Compares hooks.json with the hooks the project's settings files register. Never writes. */
export async function inspectHookRegistration(
  targetDir: string,
  options: HookRegistrationOptions = {}
): Promise<HookRegistrationState> {
  const session = await openSettings(targetDir);
  const registered = plannedHooks(session);
  const plan = await planHookRegistration(session, options);
  const { inspection, missing, refreshed } = plan;
  const problem = settingsProblem(session, plan);
  const { projectDirs } = inspection.retirement;
  // Registered now, and not one that is outdated anyway
  const staying = new Set(findCalledScripts(refreshed, projectDirs));
  const broken = new Set(options.register === false ? [] : inspection.absent);
  for (const script of await findAbsentScripts(targetDir, registered, projectDirs, options)) {
    if (staying.has(script)) broken.add(script);
  }
  return {
    expected: problem === undefined ? inspection.expected : 0,
    missing: problem === undefined ? missing : [],
    problem,
    outdated: [...refreshed.unregistered, ...refreshed.replaced],
    calls: {
      retired: findRetiredCalls(refreshed, inspection.retirement),
      missing: await withCopies(targetDir, [...broken]),
    },
  };
}

/** The `hooks` that both settings files hold now. */
const currentHooks = (session: SettingsSession): SettingsHooks => ({
  shared: session.currentHooks('shared'),
  local: session.currentHooks('local'),
});

/** What is to be said about the calls of the hooks that the settings files hold now. */
export async function inspectCalls(
  session: SettingsSession,
  plan: HookPlan | null
): Promise<HookCalls> {
  const { targetDir } = session;
  const retirement =
    plan?.inspection.retirement ??
    (await loadHookRetirement(targetDir, await projectDirsOf(targetDir)));
  const { projectDirs } = retirement;
  const hooks = currentHooks(session);
  const missing = await findAbsentScripts(targetDir, hooks, projectDirs, plan?.options ?? {});
  return {
    retired: findRetiredCalls(hooks, retirement),
    missing: await withCopies(targetDir, missing),
  };
}

/** What this package ships, whatever hooks.json the project keeps; empty when it cannot be read. */
async function readShippedHooks(retirement: HookRetirement): Promise<SettingsHooksBlock> {
  const path = resolveTemplatePath('.claude/hooks/hooks.json');
  const declared = await readGeneratedHooks(path, 'hooks.json', retirement).catch(() => null);
  return declared?.generated ?? {};
}

/**
 * What became of the plan, after the session wrote its files: only what is on disk is reported as
 * done. `problem` holds everything that was in the way; whatever could be done without it is done.
 */
export async function hookOutcome(
  session: SettingsSession,
  plan: HookPlan
): Promise<HookRegistrationResult> {
  const { inspection, missing, refreshed, options } = plan;
  const { retirement } = inspection;
  const contents = session.current();
  // Without the list nothing is known to be unused
  if (retirement.problem !== undefined) {
    contents.push({ path: RETIRED_LIST, text: null });
  }
  const isWritten = (name: SettingsName): boolean => session.file(name).result === 'written';
  const isChanged = ({ file }: HookLabel): boolean => isWritten(file);
  const now = currentHooks(session);
  const own = findOwnHooks(now, await readShippedHooks(retirement), retirement);
  // Without the list, why a hook stayed is not known either. Generated hooks are nobody's
  const kept = (retirement.problem === undefined ? [...refreshed.kept, ...own] : []).filter(
    ({ file }) => file === 'local' || !session.isGenerated
  );
  return {
    expected: inspection.expected,
    missing,
    problem: settingsProblem(session, plan),
    registered: options.register !== false && isWritten('local') ? missing.length : 0,
    unregistered: refreshed.unregistered.filter(isChanged),
    replaced: refreshed.replaced.filter(isChanged),
    kept,
    inUse: findScriptsInUse(contents, retirement.scripts),
    declaredRetired: inspection.declaredRetired,
    warnings: inspection.warnings,
    dropped: isWritten('local') ? plan.dropped : [],
    calls: await inspectCalls(session, plan),
  };
}

export interface RegisterOptions extends HookRegistrationOptions {
  dryRun?: boolean;
  /** The guard of the run, which knows what was replaced afterwards */
  guard?: ReplaceGuard;
}

/**
 * The whole repair for a command that changes nothing else in the settings: read, plan, write. A
 * file is written only when its hooks change, so a second call changes nothing.
 */
export async function registerMissingHooks(
  targetDir: string,
  { dryRun = false, guard, ...options }: RegisterOptions = {}
): Promise<HookRegistrationResult> {
  const session = await openSettings(targetDir);
  const plan = await planHookRegistration(session, options);
  const backup = new RunBackup(targetDir, '.omcustom-backup-');
  const own = new ReplaceGuard(targetDir, backup, { preview: dryRun });
  await session.commit(guard ?? own);
  own.tellCaller();
  return hookOutcome(session, plan);
}
