/** What `init`, `update`, `doctor --fix` and `sync:hooks` say about the hooks they changed (#2143). */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { HookName } from '../core/hook-group-merge.js';
import type { HookCalls, HookChanges } from '../core/hook-registration.js';
import type { HookSyncResult } from '../core/hooks-settings-sync.js';
import { compareSemver } from '../core/installation.js';
import { settingsPathOf } from '../core/settings-file.js';
import type { UpdateResult } from '../core/updater.js';
import { i18n } from '../i18n/index.js';
import { resolveHomeDir } from '../utils/home.js';

/** From this version on, audit-log.sh writes only with OMCUSTOM_AUDIT_LOG=1 or on. */
const AUDIT_LOG_OPT_IN_VERSION = '2.0.51';

/**
 * Say that the audit log is off now, once for a whole run: the log is the user's, not a project's.
 * Only to those who had one, on the update that brings the changed hook.
 */
export function printAuditLogNotice(results: readonly UpdateResult[]): void {
  const crossed = results.some(
    ({ success, dryRun, previousVersion, updatedComponents, failedComponents }) =>
      success &&
      !dryRun &&
      previousVersion !== '' &&
      compareSemver(previousVersion.replace(/^v/, ''), AUDIT_LOG_OPT_IN_VERSION) < 0 &&
      updatedComponents.includes('hooks') &&
      !failedComponents?.includes('hooks')
  );
  if (!crossed || ['1', 'on'].includes(process.env.OMCUSTOM_AUDIT_LOG ?? '')) return;
  if (!existsSync(join(resolveHomeDir(), '.claude', 'audit.jsonl'))) return;
  console.log(i18n.t('cli.update.auditLogOff'));
}

const isChanged = ({ unregistered, replaced }: HookChanges): boolean =>
  unregistered.length + replaced.length > 0;

/** Name the hooks that omcustom no longer ships in this form, and what became of them. */
export function printHookChanges(changes: HookChanges, dryRun = false): void {
  const { unregistered, replaced, kept } = changes;
  const print = (key: string, hooks: ReadonlyArray<{ event: string; label: string }>): void => {
    const names = [...new Set(hooks.map(({ event, label }) => `${event}: ${label}`))];
    printPathGroup(i18n.t(`cli.update.${key}`, { count: String(names.length) }), names);
  };
  print(dryRun ? 'hooksWouldUnregister' : 'hooksUnregistered', unregistered);
  print(dryRun ? 'hooksWouldReplace' : 'hooksReplaced', replaced);
  // Said when this run changed the hooks, not on every later one
  if (!isChanged(changes)) return;
  const because = (reason: string) => kept.filter((hook) => hook.reason === reason);
  print('hooksKeptEdited', because('edited-script'));
  print('hooksKeptOutdated', because('outdated'));
  const own = because('own');
  print(
    'hooksKeptOwn',
    own.filter((hook) => hook.beside === undefined)
  );
  print(
    'hooksKeptBeside',
    own.flatMap(({ beside, ...hook }) =>
      beside === undefined ? [] : [{ ...hook, label: `${hook.label} -> ${beside}` }]
    )
  );
}

/** The lines without repetitions; one that was there more often says how often. */
function joined(lines: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const line of lines) counts.set(line, (counts.get(line) ?? 0) + 1);
  return [...counts].map(([line, count]) => (count > 1 ? `${line} x${count}` : line));
}

/**
 * Name, in every run, the hooks that still call a retired script, and the called files that are
 * missing. `changes`: what {@link printHookChanges} named already in this run.
 */
export function printHookCalls({ retired, missing }: HookCalls, changes?: HookChanges): void {
  const named = changes !== undefined && isChanged(changes) ? changes.kept : [];
  const left = retired.filter(
    ({ file, event, label }) =>
      !named.some((hook) => hook.file === file && hook.event === event && hook.label === label)
  );
  printPathGroup(
    i18n.t('hooksStillCalling', { count: String(left.length) }),
    joined(left.map(describeCall))
  );
  printPathGroup(
    i18n.t('callMissing', { count: String(missing.length) }),
    missing.map(({ path, copy }) => (copy === undefined ? path : `${path} -> ${copy}`))
  );
}

/** Event, script and settings file of a hook. */
export const describeCall = ({ file, event, label }: HookCalls['retired'][number]): string =>
  `${event}: ${label} (${settingsPathOf(file)})`;

/** For `sync:hooks`, a tool of this repository: English only. */
export function printSyncedHooks(
  { localChanges, leftOut }: Pick<HookSyncResult, 'localChanges' | 'leftOut'>,
  isPreview: boolean
): void {
  const dropped = localChanges?.dropped ?? [];
  const names = (hooks: readonly HookName[]): string[] =>
    joined(hooks.map(({ event, label }) => `${event}: ${label}`));
  printPathGroup(
    `${isPreview ? 'Would remove' : 'Removed'} ${dropped.length} hook(s) from settings.local.json that settings.json registers as well:`,
    names(dropped)
  );
  printPathGroup(
    `${isPreview ? 'Would leave out' : 'Left out'} ${leftOut.length} retired hook(s) that hooks.json still declares:`,
    names(leftOut)
  );
}

/** Print `paths` below a header, or nothing when there are none. */
export function printPathGroup(header: string, paths: readonly string[]): void {
  if (paths.length === 0) return;
  console.log(header);
  for (const path of paths) {
    console.log(`  - ${path}`);
  }
}
