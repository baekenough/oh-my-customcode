/** A worker thread that tries to write into a project, for `project-lock.test.ts`. */

import { parentPort, workerData } from 'node:worker_threads';
import { applyUpdates } from '../../src/core/updater.js';

const updates = [{ path: 'doc.md', content: 'worker' }];
const said = await applyUpdates(workerData as string, updates).then(
  () => 'written',
  (err: Error) => err.message
);
parentPort?.postMessage(said);
