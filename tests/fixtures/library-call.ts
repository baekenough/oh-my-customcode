/** Calls the package as a library does, without loading translations: `<project> <other>`. */

import { applyUpdates, update } from '../../src/index.js';

const [project = '', interrupted = ''] = process.argv.slice(2);
const said = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => 'no error',
    (err: Error) => `${err.name}: ${err.message}`
  );
const updates = [{ path: 'a.md', content: 'x' }];
console.log(
  JSON.stringify([
    (await update({ targetDir: project })).error,
    await said(applyUpdates(project, updates)),
    await said(applyUpdates(interrupted, updates)),
  ])
);
