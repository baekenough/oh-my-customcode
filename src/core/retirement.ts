/**
 * What happens to files that omcustom shipped once and no longer ships: the retired list
 * (`templates/retired-template-paths.json`), `templates/deprecated-files.json` and the RTK feature.
 * `update`, its dry run and the orphan check of `doctor` decide with {@link planRetirement}, so that
 * the one says what the other does. Nothing is deleted: a unit moves as a whole into the backup of the
 * run, with one rename, or it stays as a whole.
 */

import { type Dirent, constants as fsConstants, type Stats } from 'node:fs';
import { access, lstat, readdir, realpath } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { i18n } from '../i18n/index.js';
import { withoutCompanions } from '../utils/companion-files.js';
import { assertNothingBeside, rename } from '../utils/disk.js';
import { parseJsonText, readTextFile, resolveTemplatePath } from '../utils/fs.js';
import {
  INSTRUCTION_BACKUP_SUFFIX,
  isInstructionFileName,
  type NestedRenameResult,
  renameNestedInstructionFilesDetailed,
} from './backup-layout.js';
import {
  type CallReason,
  type CallSource,
  type Calls,
  type CallView,
  resolveCalls,
  unitOf,
} from './called-files.js';
import { migrateHookCommands } from './hook-command-migration.js';
import { RTK_SCRIPT } from './hook-group-merge.js';
import { convertHooksJson, type RawHooksJson } from './hooks-settings.js';
import {
  computeFileHash,
  isTrustedLockfile,
  type Lockfile,
  lockfileOf,
  readLockfileState,
} from './lockfile.js';
import { assertFolderWritable, lstatOrNull, outsideFolderReason } from './project-path.js';
import type { RunBackup } from './replace-guard.js';
import { type RetiredTemplatePathEntry, templatePathExists } from './retired-template-paths.js';
import { loadShippedContent, registrationHashes } from './shipped-content.js';

export type RetirementKind = 'retired' | 'deprecated' | 'rtk';

const RTK_SKILL = '.claude/skills/rtk-exec';

/** What `update` retires of the RTK feature, whatever components are selected. */
export const RTK_UNITS: readonly string[] = [RTK_SKILL, RTK_SCRIPT];

/** One file of a unit as it was looked at. */
export interface UnitFile {
  /** Relative to the project */
  path: string;
  /** Null for a link, and for a file that cannot be read */
  sha256: string | null;
  isLink: boolean;
  /** To find out whether it is the same later */
  state: string;
}

/** What is on disk at the place of a unit. */
export interface UnitOnDisk {
  kind: RetirementKind;
  /** The folder of a skill or guide that is not shipped any more, else one file */
  path: string;
  /** Every hash that a release shipped, by path */
  shipped: ReadonlyMap<string, readonly string[]>;
  files: UnitFile[];
  isLink: boolean;
  /** Why the place cannot be looked at, or is not the one that omcustom made */
  problem?: string;
  /** The states of the folders in it, in one text */
  folders: string;
}

/** Why a unit stays. */
export type KeepReason =
  /** The preserve settings name it, or the user said no */
  | 'preserved'
  | 'declined'
  /** It holds content of the user's */
  | 'own'
  /** A settings file calls it */
  | 'called'
  | 'place'
  | 'unproven';

export type Decision =
  | { unit: UnitOnDisk; action: 'move' }
  | {
      unit: UnitOnDisk;
      action: 'keep';
      why: KeepReason;
      reason: string;
      /** With `own`: the files that hold it */
      files?: string[];
    };

/** Which records a project has of what was installed. */
export type Ownership =
  /** No lockfile, or one of ours without entries: the content alone has to do */
  | { kind: 'no-records' }
  /** The recorded hash of a path, or null */
  | { kind: 'records'; hashOf: (path: string) => string | null }
  /** A lockfile that is damaged or not ours */
  | { kind: 'unknown' };

export interface RetirementContext {
  units: readonly UnitOnDisk[];
  /** Why the preserve settings keep a unit, or null */
  preserved(path: string): { reason: string; isUnreadable: boolean } | null;
  calls: Pick<Calls, 'reasonsFor'>;
  ownership: Ownership;
}

const CALL_TEXTS: Record<CallReason['kind'], string> = {
  named: 'calls.named',
  unreadable: 'calls.unreadable',
  'no-hook-list': 'calls.noHookList',
};

/** Why something stays, in the language of the user. */
export const callText = (reasons: readonly CallReason[]): string =>
  reasons
    .map(({ kind, way }) => {
      const isReached = way.length > 1 && kind !== 'no-hook-list';
      const key = `${CALL_TEXTS[kind]}${isReached ? 'By' : ''}`;
      return i18n.t(key, { file: way.at(-1) ?? '', way: way.slice(0, -1).join(' → ') });
    })
    .join('; ');

export const UNPROVEN = 'the lockfile does not record it with this content';

export function isProven({ files, kind }: UnitOnDisk, ownership: Ownership): boolean {
  // The hash of a deprecated file is proof enough: no lockfile ever recorded two of them
  if (kind !== 'retired' || ownership.kind === 'no-records') return true;
  if (ownership.kind === 'unknown') return false;
  return files.every(({ path, sha256 }) => ownership.hashOf(path) === sha256);
}

/** The files with content that no release shipped at their path. */
const ownFilesOf = ({ files, shipped }: UnitOnDisk): string[] =>
  files
    .filter(
      ({ path, sha256, isLink }) =>
        !shipped.has(path) || isLink || (sha256 !== null && !shipped.get(path)?.includes(sha256))
    )
    .map(({ path }) => path);

function decide(unit: UnitOnDisk, context: RetirementContext): Decision {
  const keep = (why: KeepReason, reason: string, files?: string[]): Decision => ({
    unit,
    action: 'keep',
    why,
    reason,
    ...(files ? { files } : {}),
  });
  const isRtk = unit.kind === 'rtk';
  const preserved = context.preserved(unit.path);
  if (preserved?.isUnreadable) return keep('place', preserved.reason);
  if (preserved) return keep('preserved', preserved.reason);
  const own = isRtk || unit.isLink ? [] : ownFilesOf(unit);
  if (own.length > 0) return keep('own', 'its content was never shipped', own);
  const reasons = context.calls.reasonsFor(unit.path);
  if (reasons.length > 0) return keep('called', callText(reasons));
  if (unit.problem !== undefined) return keep('place', unit.problem);
  if (unit.isLink && !isRtk) return keep('place', 'it is a link');
  if (!isProven(unit, context.ownership)) {
    return keep('unproven', UNPROVEN);
  }
  return { unit, action: 'move' };
}

/** One decision per unit. Pure: everything it needs was read before. */
export const planRetirement = (context: RetirementContext): Decision[] =>
  context.units.map((unit) => decide(unit, context));

/** The lists of what is not shipped any more. */
export interface RetiredLists {
  retired: readonly RetiredTemplatePathEntry[];
  deprecated: readonly RetiredTemplatePathEntry[];
}

/** Whether the package has something at a path; injected, so that a test needs no package. */
export type IsShippedNow = (path: string) => Promise<boolean>;

const isBelow = (path: string, dir: string): boolean => path === dir || path.startsWith(`${dir}/`);

/** The units that the lists name, with every hash by path. A path in both lists counts once. */
async function listUnits(
  { retired, deprecated }: RetiredLists,
  isShippedNow: IsShippedNow
): Promise<Array<Pick<UnitOnDisk, 'kind' | 'path' | 'shipped'>>> {
  const units = new Map<string, { kind: RetirementKind; shipped: Map<string, string[]> }>();
  const add = (kind: RetirementKind, path: string, entry?: RetiredTemplatePathEntry): void => {
    const unit = units.get(path) ?? { kind, shipped: new Map() };
    if (entry) unit.shipped.set(entry.path, entry.sha256);
    units.set(path, unit);
  };
  for (const path of RTK_UNITS) add('rtk', path);
  for (const entry of deprecated) {
    if (!(await isShippedNow(entry.path))) add('deprecated', entry.path, entry);
  }
  for (const entry of retired) {
    if (RTK_UNITS.some((unit) => isBelow(entry.path, unit))) continue;
    if (units.get(entry.path)?.kind === 'deprecated' || (await isShippedNow(entry.path))) continue;
    const folder = unitOf(entry.path);
    add('retired', (await isShippedNow(folder)) ? entry.path : folder, entry);
  }
  return [...units].map(([path, unit]) => ({ path, ...unit }));
}

/** What makes a file or folder the same one, later. */
const stateOf = ({ ino, size, mtimeMs, mode }: Stats): string =>
  [ino, size, mtimeMs, mode].join(' ');

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function lookAtFile(targetDir: string, path: string): Promise<UnitFile> {
  const place = join(targetDir, path);
  const found = await lstat(place);
  const isLink = found.isSymbolicLink();
  const sha256 = found.isFile() ? await computeFileHash(place).catch(() => null) : null;
  return { path, sha256, isLink: isLink || !found.isFile(), state: stateOf(found) };
}

/** Why nothing is moved away from this place: a link on the way, or another spelling. */
async function placeProblem(
  targetDir: string,
  unit: string,
  isRtk: boolean
): Promise<string | null> {
  const place = join(targetDir, unit);
  const reason = await outsideFolderReason(targetDir, dirname(place));
  if (reason !== null) return 'its parent directory resolves outside the project';
  if (isRtk) return null;
  const expected = join(await realpath(targetDir), dirname(unit));
  const real = await realpath(dirname(place));
  // Listed, because the real path of a hard link can be any of its names
  const isSpelledSo = real === expected && (await readdir(real)).includes(basename(unit));
  if (isSpelledSo) return null;
  return real.toLowerCase() === expected.toLowerCase()
    ? 'its name has other upper and lower case letters'
    : 'path goes through a symlinked directory';
}

/** Look at one unit; null when nothing is there. */
async function lookAt(
  targetDir: string,
  { kind, path, shipped }: Pick<UnitOnDisk, 'kind' | 'path' | 'shipped'>
): Promise<UnitOnDisk | null> {
  const unit: UnitOnDisk = { kind, path, shipped, files: [], isLink: false, folders: '' };
  const place = join(targetDir, path);
  let found: Stats | null;
  try {
    found = await lstatOrNull(place);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOTDIR') return null;
    return { ...unit, problem: reasonOf(err) };
  }
  if (found === null) return null;
  unit.isLink = found.isSymbolicLink();
  const problem = await placeProblem(targetDir, path, kind === 'rtk').catch(reasonOf);
  if (problem !== null) unit.problem = problem;
  unit.problem ??= await assertNothingBeside(place).then(() => undefined, reasonOf);
  if (!found.isDirectory()) {
    unit.files = [await lookAtFile(targetDir, path)];
    unit.isLink ||= !found.isFile();
    if (found.isFile() && unit.files[0]?.sha256 === null) unit.problem ??= 'it cannot be read';
    return unit;
  }
  // A folder where a file was shipped is nobody's but the user's
  if (shipped.has(path)) return { ...unit, problem: 'not a regular owned file' };
  const folders = [`${path} ${stateOf(found)}`];
  const list = async (dir: string): Promise<void> => {
    const all: Dirent[] = await readdir(join(targetDir, dir), { withFileTypes: true });
    // Elsewhere nobody takes them along, and the folder in the backup would stay for them
    const isMacos = process.platform === 'darwin';
    const entries = isMacos ? await withoutCompanions(join(targetDir, dir), all) : all;
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const child = `${dir}/${entry.name}`;
      if (!entry.isDirectory()) unit.files.push(await lookAtFile(targetDir, child));
      else {
        folders.push(`${child} ${stateOf(await lstat(join(targetDir, child)))}`);
        await list(child);
      }
    }
  };
  try {
    await list(path);
  } catch (err) {
    unit.problem ??= reasonOf(err);
  }
  unit.folders = folders.join('\n');
  if (unit.files.some(({ sha256, isLink }) => sha256 === null && !isLink)) {
    unit.problem ??= 'a file in it cannot be read';
  }
  // An empty folder is nothing that omcustom shipped
  const isEmpty = unit.files.length === 0 && unit.problem === undefined;
  return isEmpty && kind !== 'rtk' ? null : unit;
}

/** Everything on disk that the lists name and `isCovered` lets through. */
export async function findRetiredUnits(
  targetDir: string,
  lists: RetiredLists,
  isShippedNow: IsShippedNow,
  isCovered: (path: string, kind: RetirementKind) => boolean = () => true
): Promise<UnitOnDisk[]> {
  const found: UnitOnDisk[] = [];
  for (const unit of await listUnits(lists, isShippedNow)) {
    if (!isCovered(unit.path, unit.kind)) continue;
    const onDisk = await lookAt(targetDir, unit);
    if (onDisk !== null) found.push(onDisk);
  }
  return found.sort((a, b) => (a.path < b.path ? -1 : 1));
}

/**
 * Every hook that this version or an earlier one writes into settings, by hash: what the package
 * has, never the hooks.json of the project. Empty when one of the two lists is missing or damaged: then
 * no hook is taken for omcustom's, and all of its words count.
 */
async function ownRegistrations(): Promise<ReadonlySet<string>> {
  const path = '.claude/hooks/hooks.json';
  try {
    const { registrations } = await loadShippedContent();
    const text = await readTextFile(resolveTemplatePath(path));
    const { hooks } = convertHooksJson(parseJsonText<RawHooksJson>(text, path).data);
    // Relative commands are written anchored
    const written = [hooks, migrateHookCommands({ hooks }).settings.hooks].flatMap(Object.entries);
    const current = written.flatMap(([event, groups]) =>
      groups.flatMap((group: object) => registrationHashes(event, { ...group }))
    );
    return new Set([...registrations, ...current]);
  } catch {
    return new Set();
  }
}

/**
 * What the calls of a project are judged with. `isReplaced`: whether this run will put the packaged file
 * in the place of the one that is at a path now.
 */
export function callViewOf(
  targetDir: string,
  lockfile: Lockfile | null,
  isReplaced: (path: string) => Promise<boolean> = async () => false
): CallView {
  return {
    targetDir,
    registrations: ownRegistrations,
    async isShipped(path, sha256) {
      const template = await computeFileHash(resolveTemplatePath(path)).catch(() => null);
      if (template === null) return false;
      const isRecorded =
        isTrustedLockfile(lockfile) && lockfile.files[path]?.templateHash === sha256;
      return template === sha256 || isRecorded || isReplaced(path);
    },
  };
}

/** What the lockfile of a project proves about retired files. */
export async function ownershipOf(
  targetDir: string,
  lockfile: Lockfile | null
): Promise<Ownership> {
  const state = await readLockfileState(targetDir);
  if (state.kind === 'absent') return { kind: 'no-records' };
  if (state.kind === 'present' && state.isOurs) {
    const { files } = (state.data ?? {}) as { files?: object };
    if (Object.keys(files ?? {}).length === 0) return { kind: 'no-records' };
  }
  if (lockfile === null) return { kind: 'unknown' };
  return {
    kind: 'records',
    hashOf(path) {
      const hash = Object.hasOwn(lockfile.files, path) ? lockfile.files[path]?.templateHash : null;
      return typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) ? hash : null;
    },
  };
}

/** What the lockfile on disk says at this moment, for a last look. Says nothing about a bad one. */
export async function readOwnership(
  targetDir: string
): Promise<{ ownership: Ownership; lockfile: Lockfile | null }> {
  const lockfile = lockfileOf(await readLockfileState(targetDir));
  return { ownership: await ownershipOf(targetDir, lockfile), lockfile };
}

/** What `update` and `doctor` decide with. */
export interface RetirementInput {
  targetDir: string;
  lists: RetiredLists;
  /** What the settings files will hold */
  sources: readonly CallSource[];
  lockfile: Lockfile | null;
  preserved: RetirementContext['preserved'];
  /** Whether the selected components cover a unit */
  isCovered?: (path: string, kind: RetirementKind) => boolean;
  /** Whether the packaged file will take the place of the one at a path */
  isReplaced?: (path: string) => Promise<boolean>;
}

/** Look at the project and decide about every unit in it. Writes nothing. */
export async function decideRetirement(input: RetirementInput): Promise<Decision[]> {
  const { targetDir, lists, sources, lockfile, preserved, isCovered, isReplaced } = input;
  const units = await findRetiredUnits(targetDir, lists, templatePathExists, isCovered);
  if (units.length === 0) return [];
  const calls = await resolveCalls(sources, callViewOf(targetDir, lockfile, isReplaced));
  return planRetirement({
    units,
    preserved,
    calls,
    ownership: await ownershipOf(targetDir, lockfile),
  });
}

/** The unit changed since the plan was made. */
export class UnitChangedError extends Error {
  constructor() {
    super('it changed during this run. Run the command again');
    this.name = 'UnitChangedError';
  }
}

const fingerprint = (unit: UnitOnDisk | null): string =>
  unit === null
    ? ''
    : [unit.folders, ...unit.files.map(({ path, state }) => `${path} ${state}`)].join('\n');

/** Throws when the unit is not what was looked at any more. */
export async function assertUnchanged(targetDir: string, unit: UnitOnDisk): Promise<void> {
  if (fingerprint(await lookAt(targetDir, unit)) !== fingerprint(unit))
    throw new UnitChangedError();
}

/** Throws when the unit could not be moved into the backup folder of the project. */
export async function assertMovable(targetDir: string, unit: UnitOnDisk): Promise<void> {
  const place = join(targetDir, unit.path);
  await assertFolderWritable(dirname(place));
  // Renaming a folder changes the `..` in it
  const found = await lstat(place);
  if (found.isDirectory()) await access(place, fsConstants.W_OK);
  await assertFolderWritable(targetDir);
}

/** Something speaks against the move that the plan did not know. The unit is where it was. */
export class UnitStaysError extends Error {
  constructor(
    readonly why: KeepReason,
    readonly reason: string
  ) {
    super(reason);
    this.name = 'UnitStaysError';
  }
}

/** The name that a file of a moved folder has after its instruction files were renamed. */
function finalName(path: string, renames: NestedRenameResult | null): string {
  if (renames === null || !isInstructionFileName(basename(path))) return path;
  if (renames.unchanged.includes(path)) return path;
  const collided = renames.collided.find(({ original }) => original === path);
  return collided?.stored ?? `${path}${INSTRUCTION_BACKUP_SUFFIX}`;
}

/**
 * Move a unit into the backup with one rename. First its place there is made, then `lastLook` reads once
 * more what decided about the unit, then the unit itself is looked at, and the rename comes next.
 * Throws when it stayed where it is. Instruction files in it lose their loadable name afterwards,
 * when it is a real folder. Returns where it is, and where each of its regular files is.
 *
 * Limit: what somebody writes between the last look and the rename is not seen. The unit is in the
 * backup then, and `doctor` names the missing script of a hook, and where the copy is.
 */
export async function moveUnit(
  targetDir: string,
  unit: UnitOnDisk,
  backup: RunBackup,
  lastLook: () => Promise<{ why: KeepReason; reason: string } | null> = async () => null
): Promise<{ destination: string; files: { path: string; place: string }[] }> {
  try {
    const destination = await backup.place(unit.path);
    if ((await lstatOrNull(destination)) !== null) {
      throw new Error('a file already exists at the backup location');
    }
    const kept = await lastLook();
    if (kept !== null) throw new UnitStaysError(kept.why, kept.reason);
    await assertUnchanged(targetDir, unit);
    await rename(join(targetDir, unit.path), destination);
    const renames = (await lstat(destination)).isDirectory()
      ? await renameNestedInstructionFilesDetailed(destination)
      : null;
    const files = unit.files
      .filter(({ isLink }) => !isLink)
      .map(({ path }) => ({
        path,
        place: join(destination, finalName(relative(unit.path, path), renames)),
      }));
    return { destination, files };
  } catch (err) {
    await backup.removeEmpty();
    throw err;
  }
}
