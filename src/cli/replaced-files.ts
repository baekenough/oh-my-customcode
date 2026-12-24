/**
 * Tells the user which files a command replaced and where their previous versions are (#2128).
 */

import type { ReplacedFiles } from '../core/replace-guard.js';
import { i18n } from '../i18n/index.js';

const SHOWN = 10;

function printSome(header: string, lines: readonly string[]): void {
  if (lines.length === 0) return;
  console.log(header);
  for (const line of lines.slice(0, SHOWN)) console.log(`  - ${line}`);
  if (lines.length > SHOWN) {
    console.log(`  ${i18n.t('cli.update.andMore', { count: String(lines.length - SHOWN) })}`);
  }
}

/** Prints nothing when nothing was replaced. */
export function printReplacedFiles(replaced: ReplacedFiles | undefined): void {
  if (!replaced) return;
  const { folder, files, links } = replaced;
  printSome(
    i18n.t('cli.replacedFiles.saved', { count: String(files.length), path: folder }),
    files.map(({ path, backup }) => `${path} -> ${backup}`)
  );
  printSome(
    i18n.t('cli.replacedFiles.links', { count: String(links.length) }),
    links.map(({ path, target }) => `${path} -> ${target}`)
  );
}
