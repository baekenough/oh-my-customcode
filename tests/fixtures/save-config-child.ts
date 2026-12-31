/**
 * Changes the language in the config of a project that is on a file system without hard links, for
 * the kills of `open-files.test.ts`: `save-config-child.ts <project> [--other-volume]`. With the
 * option, the backup folders are on another volume.
 */

import { createRequire } from 'node:module';

const [project = '', option] = process.argv.slice(2);
// An import would fix the functions of the module as they are now
const fsp = createRequire(import.meta.url)('node:fs/promises');
const failure = (code: string): Error => Object.assign(new Error(code), { code });

const link = fsp.link;
fsp.link = async (from: string, to: string) => {
  // The lock has a way of its own without hard links
  if (to.includes('.omcustom-lock')) return link(from, to);
  throw failure('ENOTSUP');
};
if (option === '--other-volume') {
  const rename = fsp.rename;
  fsp.rename = async (from: string, to: string) => {
    if (from.includes('-backup-') !== to.includes('-backup-')) throw failure('EXDEV');
    return rename(from, to);
  };
}
const { loadConfig, saveConfig } = await import('../../src/core/config.js');
const config = await loadConfig(project);
config.language = 'ko';
await saveConfig(project, config);
