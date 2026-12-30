/** What `init`, `update`, `doctor --fix` and `sync:hooks` say about the hooks they changed (#2143). */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { HookChanges } from '../core/hook-registration.js';
import { compareSemver } from '../core/installation.js';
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

/** Name the hooks that omcustom no longer ships in this form, and what became of them. */
export function printHookChanges(
  { unregistered, replaced, kept }: HookChanges,
  dryRun = false
): void {
  const print = (key: string, hooks: ReadonlyArray<{ event: string; label: string }>): void => {
    const names = [...new Set(hooks.map(({ event, label }) => `${event}: ${label}`))];
    printPathGroup(i18n.t(`cli.update.${key}`, { count: String(names.length) }), names);
  };
  print(dryRun ? 'hooksWouldUnregister' : 'hooksUnregistered', unregistered);
  print(dryRun ? 'hooksWouldReplace' : 'hooksReplaced', replaced);
  // Said when this run changed the hooks, not on every later one
  if (unregistered.length + replaced.length === 0) return;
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

/** Print `paths` below a header, or nothing when there are none. */
export function printPathGroup(header: string, paths: readonly string[]): void {
  if (paths.length === 0) return;
  console.log(header);
  for (const path of paths) {
    console.log(`  - ${path}`);
  }
}
