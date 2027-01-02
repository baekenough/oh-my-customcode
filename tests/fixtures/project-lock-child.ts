/**
 * A process that takes the lock of a project, for `project-lock.test.ts`:
 * `project-lock-child.ts <project> <signals>`. It starts when `<signals>/go` exists, says `held` or
 * the reason why not, and keeps the lock until `<signals>/stop` exists.
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ProjectBusyError, withProjectLock } from '../../src/core/project-lock.js';

const [project = '', signals = ''] = process.argv.slice(2);

/** No child outlives a test that failed. Below the limit of the test, which can need most of it */
const deadline = Date.now() + 110_000;

async function waitFor(name: string): Promise<void> {
  while (!existsSync(join(signals, name))) {
    if (Date.now() > deadline) throw new Error(`no signal ${name}`);
    await Bun.sleep(1);
  }
}

await waitFor('go');
try {
  await withProjectLock(project, 'test', async () => {
    console.log('held');
    await waitFor('stop');
  });
} catch (err) {
  if (!(err instanceof ProjectBusyError)) throw err;
  console.log(err.reason);
}
