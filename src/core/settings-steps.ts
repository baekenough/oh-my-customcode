/** Steps of `init` and `update` that change the planned content of a settings file. */

import { migrateHookCommands, NEW_STATUSLINE_COMMAND } from './hook-command-migration.js';
import type { SettingsFile } from './settings-file.js';

/** Seconds between two refreshes of the status line. */
const REFRESH_INTERVAL = 10;

const DEFAULT_STATUSLINE = {
  type: 'command',
  command: NEW_STATUSLINE_COMMAND,
  padding: 0,
  refreshInterval: REFRESH_INTERVAL,
};

/** Turn cwd-relative commands of omcustom into the anchored form (#1767, #1769); returns how many. */
export function reanchorCommands(file: SettingsFile): number {
  const { settings, rewritten } = migrateHookCommands(file.planned);
  file.planned = settings;
  return rewritten;
}

/** Add `refreshInterval` to a status line of a release that did not have it yet. */
export function backfillRefreshInterval(file: SettingsFile): void {
  const { statusLine } = file.planned;
  if (typeof statusLine !== 'object' || statusLine === null || Array.isArray(statusLine)) return;
  if ('refreshInterval' in statusLine) return;
  const complete = { ...statusLine, refreshInterval: REFRESH_INTERVAL };
  file.planned = { ...file.planned, statusLine: complete };
}

/** Give the project the status line of omcustom, unless it has one. */
export function ensureStatusLine(file: SettingsFile): void {
  if (file.planned.statusLine) backfillRefreshInterval(file);
  else file.planned = { ...file.planned, statusLine: DEFAULT_STATUSLINE };
}
