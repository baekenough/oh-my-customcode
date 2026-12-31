/**
 * Tells the user which files a command replaced and where their previous versions are (#2128).
 */

import { join } from 'node:path';
import type { ReplacedFiles } from '../core/replace-guard.js';
import { i18n } from '../i18n/index.js';

const SHOWN = 10;

/** Print `lines` below a header, at most `limit` of them; nothing when there are none. */
export function printSome(header: string, lines: readonly string[], limit = SHOWN): void {
  if (lines.length === 0) return;
  console.log(header);
  for (const line of lines.slice(0, limit)) console.log(`  - ${line}`);
  if (lines.length > limit) {
    console.log(`  ${i18n.t('cli.update.andMore', { count: String(lines.length - limit) })}`);
  }
}

/** Prints nothing when nothing was replaced. `dryRun`: everything that the command would replace. */
export function printReplacedFiles(replaced: ReplacedFiles | undefined, dryRun = false): void {
  if (!replaced) return;
  const { folder, files, links, edited = [], unread = [] } = replaced;
  const limit = dryRun ? Number.POSITIVE_INFINITY : undefined;
  printSome(
    dryRun
      ? i18n.t('cli.replacedFiles.wouldSave', { count: String(files.length) })
      : i18n.t('cli.replacedFiles.saved', { count: String(files.length), path: folder }),
    files.map(({ path, backup }) => `${path} -> ${backup}`),
    limit
  );
  printSome(
    i18n.t(dryRun ? 'cli.replacedFiles.wouldReplaceLinks' : 'cli.replacedFiles.links', {
      count: String(links.length),
    }),
    links.map(({ path, target }) => `${path} -> ${target}`),
    limit
  );
  for (const { path, backup } of edited) {
    console.warn(i18n.t('editedMeanwhile', { path, kept: join(folder, backup) }));
  }
  for (const { path, backup } of unread) {
    console.warn(i18n.t('originalUnread', { path, kept: join(folder, backup) }));
  }
}
