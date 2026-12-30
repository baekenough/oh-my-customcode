/**
 * Hook registrations omcustom once wrote into a project's settings and no longer ships (#2143).
 *
 * `templates/retired-hooks.json` holds one hash per registration, generated from the release tags by
 * scripts/generate-retired-template-paths.ts. A registration in a settings file is omcustom's own
 * outdated one only when it is equal to a recorded one in every key; anything else is the user's.
 */

import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { resolveTemplatePath } from '../utils/fs.js';
import { parseJson } from '../utils/parse.js';
import { rewriteRelativeHookCommand } from './hook-command-migration.js';
import { RETIRED_RTK_PATHS } from './lockfile.js';
import {
  type RetiredTemplatePathEntry,
  readRetiredTemplatePaths,
} from './retired-template-paths.js';

/** File name under `templates/`. */
export const RETIRED_HOOKS_FILE = 'retired-hooks.json';
export const RETIRED_HOOKS_SCHEMA_VERSION = 1 as const;

/** What is known about one outdated registration. */
export interface RetiredHook {
  event: string;
  /** Description of its group, for messages only. */
  description?: string;
  /** Project path of the script it runs. */
  script?: string;
  /** Identity of the current registration that took its place; absent when none did. */
  replacedBy?: string;
}

/** Entries that differ only in their hash are written together. */
export interface RetiredHookEntry extends RetiredHook {
  hashes: string[];
}

export interface RetiredHooksFile {
  description: string;
  schemaVersion: typeof RETIRED_HOOKS_SCHEMA_VERSION;
  hooks: RetiredHookEntry[];
}

/** What decides about the registrations of one project. */
export interface HookRetirement {
  hooks: ReadonlyMap<string, RetiredHook>;
  /** Every hook script that is no longer shipped, by project path. */
  scripts: readonly string[];
  /** Those of `scripts` whose registrations stay, because the user edited or pinned the file. */
  keptScripts: ReadonlySet<string>;
  /** Those of `scripts` whose plain calls go: not kept, and nothing took their place. */
  goneScripts: readonly string[];
  /** The project directory as given and resolved. */
  projectDirs: readonly string[];
  /** Why nothing is known about outdated registrations; every one stays then. */
  problem?: string;
}

/** The cost cap must not run in any project. */
export const COST_CAP_SCRIPT = '.claude/hooks/scripts/cost-cap-advisor.sh';

/** Their plain calls go even when the user edited or pinned the script. */
const NEVER_KEPT: ReadonlySet<string> = new Set([COST_CAP_SCRIPT, ...RETIRED_RTK_PATHS]);

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries.map(([key, item]) => [key, sortKeys(item)]));
}

/** `a|b` is a set; absent, `''` and `'*'` mean all. */
export function normalizeMatcher(matcher: unknown): string {
  const names = typeof matcher === 'string' ? matcher.split('|').map((name) => name.trim()) : [];
  const set = [...new Set(names)].sort().join('|');
  return set === '*' ? '' : set;
}

/**
 * The identity of a registration: event, matcher and the whole hook object. The group description is
 * no part of it. A cwd-relative call counts as its anchored form, which `update` turns it into.
 *
 * `continueOnBlock: true` counts as absent: in the settings.local.json of this repository (2026-12-30)
 * none of 64 omcustom hooks had it, nor a group description, though omcustom writes both. What
 * dropped them is not known. Any other value of it is the user's.
 */
export function hookIdentity(
  event: string,
  matcher: unknown,
  { continueOnBlock, ...hook }: Record<string, unknown>
): string {
  const isDefault = continueOnBlock === undefined || continueOnBlock === true;
  const known = isDefault ? hook : { ...hook, continueOnBlock };
  const { command } = known;
  const anchored = typeof command === 'string' ? rewriteRelativeHookCommand(command) : null;
  const normalized = anchored === null ? known : { ...known, command: anchored };
  return createHash('sha256')
    .update(JSON.stringify([event, normalizeMatcher(matcher), sortKeys(normalized)]))
    .digest('hex');
}

const isHash = (value: unknown): boolean =>
  typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isOptionalText = (value: unknown): value is string | undefined =>
  value === undefined || (typeof value === 'string' && value !== '');

/** @throws when the shape or a hash is invalid, or a hash is listed twice */
export function parseRetiredHooks(data: unknown): Map<string, RetiredHook> {
  const { schemaVersion, hooks } = (data ?? {}) as Record<string, unknown>;
  if (schemaVersion !== RETIRED_HOOKS_SCHEMA_VERSION) {
    throw new Error(`unsupported retired hooks schemaVersion: ${String(schemaVersion)}`);
  }
  if (!Array.isArray(hooks)) throw new Error('retired hooks "hooks" must be an array');
  const found = new Map<string, RetiredHook>();
  for (const [index, entry] of hooks.entries()) {
    const { event, description, script, replacedBy, hashes } = (entry ?? {}) as RetiredHookEntry;
    const isValid =
      typeof event === 'string' &&
      event !== '' &&
      isOptionalText(description) &&
      isOptionalText(script) &&
      (replacedBy === undefined || isHash(replacedBy)) &&
      Array.isArray(hashes) &&
      hashes.length > 0 &&
      hashes.every(isHash);
    if (!isValid) throw new Error(`hooks[${index}] is not a retired hook entry`);
    for (const hash of hashes) {
      if (found.has(hash)) throw new Error(`retired hook listed twice: ${hash}`);
      found.set(hash, { event, description, script, replacedBy });
    }
  }
  return found;
}

/** @throws when the file is missing or invalid: without it nothing may be taken for outdated */
export async function loadRetiredHooks(
  filePath: string = resolveTemplatePath(RETIRED_HOOKS_FILE)
): Promise<Map<string, RetiredHook>> {
  return parseRetiredHooks(parseJson(await readFile(filePath, 'utf-8'), basename(filePath)));
}

/** Whether the file is the user's: a link, not a regular file, unreadable or not a shipped version. */
async function isEditedScript(place: string, shipped: readonly string[]): Promise<boolean | null> {
  try {
    if (!(await lstat(place)).isFile()) return true;
    const hash = createHash('sha256')
      .update(await readFile(place))
      .digest('hex');
    return !shipped.includes(hash);
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'ENOENT' ? null : true;
  }
}

export interface HookRetirementOptions {
  /** Whether the preserve settings cover a path */
  isPreserved?: (path: string) => boolean;
  /** Where a script is when it is not in the project: the backup of `init` */
  formerPlace?: (path: string) => string;
}

/** Read what is retired and look at the retired scripts this project still has. */
export async function loadHookRetirement(
  targetDir: string,
  projectDirs: readonly string[],
  { isPreserved, formerPlace }: HookRetirementOptions = {}
): Promise<HookRetirement> {
  let hooks: Map<string, RetiredHook>;
  let scripts: RetiredTemplatePathEntry[] = [];
  try {
    scripts = (await readRetiredTemplatePaths()).filter(({ path }) =>
      /^\.claude\/hooks\/.*\.sh$/.test(path)
    );
    hooks = await loadRetiredHooks();
  } catch (err) {
    // Which hooks are outdated, or whose scripts the user edited, is not known: every one stays
    const paths = scripts.map(({ path }) => path);
    return {
      hooks: new Map(),
      scripts: paths,
      keptScripts: new Set(paths),
      goneScripts: [],
      projectDirs,
      problem: `the list of retired hooks in this package cannot be read: ${(err as Error).message}`,
    };
  }
  const paths = scripts.map(({ path }) => path);
  const keptScripts = new Set<string>();
  for (const { path, sha256 } of scripts) {
    if (NEVER_KEPT.has(path)) continue;
    const here = await isEditedScript(join(targetDir, path), sha256);
    const isEdited = here ?? (formerPlace ? await isEditedScript(formerPlace(path), sha256) : null);
    if (isEdited || (isEdited === false && isPreserved?.(path))) keptScripts.add(path);
  }
  const replaced = new Set(
    [...hooks.values()].flatMap(({ script, replacedBy }) => (replacedBy ? [script] : []))
  );
  const goneScripts = paths.filter((path) => !keptScripts.has(path) && !replaced.has(path));
  return { hooks, scripts: paths, keptScripts, goneScripts, projectDirs };
}
