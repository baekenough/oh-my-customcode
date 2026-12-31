/**
 * Replaces one file of a project with the text of the user in it, for the kills of
 * `user-file.test.ts`: `user-file-child.ts <project> <file> <next> [no-links]`. It repairs first, as
 * every command does that locks the project; `no-links` is a file system without hard links.
 */

import { createRequire } from 'node:module';
import { join } from 'node:path';

const [project = '', file = '', next = '', links] = process.argv.slice(2);
// An import would fix the functions of the module as they are now
const fsp = createRequire(import.meta.url)('node:fs/promises');
if (links === 'no-links') {
  fsp.link = async () => {
    throw Object.assign(new Error('ENOTSUP'), { code: 'ENOTSUP' });
  };
}
const { RunBackup } = await import('../../src/core/run-backup.js');
const { putBackOriginals, replaceUserFile } = await import('../../src/core/user-file.js');
const path = join(project, file);
await putBackOriginals(project);
const read = await fsp.readFile(path).catch(() => null);
const backup = new RunBackup(project, '.omcustom-backup-');
await replaceUserFile(project, path, { read, next }, backup);
