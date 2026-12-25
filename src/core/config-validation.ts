/**
 * What a `.omcustomrc.json` must look like to be used (#2127).
 *
 * Every field that protects user content or holds a choice is checked. A single bad entry makes the
 * whole config unreadable: dropping it, or the list around it, would silently lose protection.
 * Fields that only record state (installedAt, lastUpdated, installedComponents, componentVersions)
 * and unknown fields are not checked: a wrong value there costs a reprocess, not user content.
 */

import { normalize as posixNormalize } from 'node:path/posix';
import { validatePreserveFilePath } from '../utils/fs.js';

/**
 * A preserve-like entry as a plain project-relative prefix: `.` and `..` segments are resolved and
 * trailing `/` (repeated) are removed, so `./.claude/skills/x/` and `.claude/skills/x` mean the
 * same. Non-strings and entries that end up empty (`''`, `/`, `./`) yield null: they must never match
 * (an empty prefix would preserve everything). Backslashes are left alone, as everywhere else
 * these lists are read.
 */
export function normalizePreserveEntry(entry: unknown): string | null {
  if (typeof entry !== 'string' || entry === '') return null;
  const normalized = posixNormalize(entry).replace(/\/$/, '');
  return normalized === '' || normalized === '.' ? null : normalized;
}

/** A field that cannot be used, and why. */
export interface ConfigProblem {
  field: string;
  reason: string;
}

type Check = (value: unknown, field: string, targetDir: string) => ConfigProblem | null;

const problem = (field: string, reason: string): ConfigProblem => ({ field, reason });

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const is =
  (kind: 'string' | 'boolean' | 'number'): Check =>
  (value, field) =>
    typeof value === kind ? null : problem(field, `${field} is not a ${kind}`);

const oneOf =
  (...allowed: string[]): Check =>
  (value, field) =>
    allowed.includes(value as string)
      ? null
      : problem(field, `${field} is not one of ${allowed.join(', ')}`);

const configVersion: Check = (value, field) =>
  Number.isInteger(value) && (value as number) >= 0
    ? null
    : problem(field, `${field} is not a whole number of 0 or more`);

const listOf =
  (entry: Check): Check =>
  (value, field, targetDir) => {
    if (!Array.isArray(value)) return problem(field, `${field} is not a list`);
    for (const [index, item] of value.entries()) {
      const found = entry(item, `${field}[${index}]`, targetDir);
      if (found !== null) return found;
    }
    return null;
  };

/** An object whose named keys, when present, pass their checks; other keys are ignored. */
const objectWith =
  (keys: Record<string, Check>): Check =>
  (value, field, targetDir) => {
    if (!isObject(value)) return problem(field, `${field} is not an object`);
    for (const [key, check] of Object.entries(keys)) {
      if (!Object.hasOwn(value, key)) continue;
      const found = check(value[key], field === '' ? key : `${field}.${key}`, targetDir);
      if (found !== null) return found;
    }
    return null;
  };

/**
 * A path `update` will honour. An entry that names nothing (`''`, `/`, `./`) is accepted and, as
 * {@link normalizePreserveEntry} applies it, ignored; any other entry has to stay inside the
 * project.
 */
const preservePath: Check = (value, field, targetDir) => {
  if (typeof value !== 'string') return problem(field, `${field} is not a path`);
  if (normalizePreserveEntry(value) === null) return null;
  const validation = validatePreserveFilePath(value, targetDir);
  return validation.valid
    ? null
    : problem(field, `${field}: ${validation.reason ?? 'invalid path'}`);
};

const customComponent: Check = (value, field, targetDir) => {
  if (!isObject(value)) return problem(field, `${field} is not an object`);
  if (!Object.hasOwn(value, 'path')) return problem(`${field}.path`, `${field} has no path`);
  return objectWith({
    path: preservePath,
    type: is('string'),
    name: is('string'),
    managed: is('boolean'),
  })(value, field, targetDir);
};

/** Also a number, which older readers accepted; the loader turns it into a string. */
const version: Check = (value, field) =>
  typeof value === 'string' || typeof value === 'number'
    ? null
    : problem(field, `${field} is not a version`);

const CONFIG_FIELDS = objectWith({
  configVersion,
  version,
  language: oneOf('en', 'ko'),
  domain: is('string'),
  sourceRepo: is('string'),
  teamMode: is('boolean'),
  preserveFiles: listOf(preservePath),
  customComponents: listOf(customComponent),
  preferences: objectWith({
    logLevel: oneOf('debug', 'info', 'warn', 'error'),
    colors: is('boolean'),
    showProgress: is('boolean'),
    confirmPrompts: is('boolean'),
    autoBackup: is('boolean'),
    autoRegisterHooks: is('boolean'),
  }),
  autoUpdate: objectWith({
    enabled: is('boolean'),
    checkIntervalHours: is('number'),
    lastCheck: is('string'),
    autoApplyMinor: is('boolean'),
    components: listOf(is('string')),
  }),
  eval: objectWith({
    enabled: is('boolean'),
    dbDriver: is('string'),
    sqlitePath: is('string'),
    autoCollectOnStop: is('boolean'),
  }),
  agents: objectWith({}),
});

/** The first reason `parsed` cannot serve as the config of `targetDir`, or null. */
export function findConfigProblem(parsed: unknown, targetDir: string): ConfigProblem | null {
  if (!isObject(parsed)) return problem('(file)', 'it is not a JSON object');
  return CONFIG_FIELDS(parsed, '', targetDir);
}
