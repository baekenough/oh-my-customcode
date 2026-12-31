/** The lockfile of a test project, written as an earlier run left it. */

import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LOCKFILE_NAME, type Lockfile } from '../../src/core/lockfile.js';

export async function putLockfile(project: string, lockfile: Lockfile): Promise<void> {
  await writeFile(join(project, LOCKFILE_NAME), JSON.stringify(lockfile, null, 2));
}
