/**
 * One command in the current folder, for `reinstall-kill.test.ts`:
 * `init-child.ts <registry> init|rollback|update|doctor|export`. Prints like the CLI.
 */

import { doctorCommand } from '../../src/cli/doctor.js';
import { initAction } from '../../src/cli/init.js';
import { _setRegistryDirForTesting } from '../../src/core/registry.js';
import { exportSnapshot } from '../../src/core/sync.js';
import { update } from '../../src/core/updater.js';
import { initI18n } from '../../src/i18n/index.js';

const [registry = '', command = ''] = process.argv.slice(2);
_setRegistryDirForTesting(registry);
await initI18n('en');
const project = process.cwd();

/** Whether the command succeeded, by its name */
const commands: Record<string, () => Promise<boolean>> = {
  init: async () => !(await initAction({ yes: true, lang: 'en' })).failed,
  rollback: async () => !(await initAction({ rollback: true })).failed,
  update: async () => {
    const { success, error } = await update({ targetDir: project });
    if (error) console.error(error);
    return success;
  },
  doctor: async () => (await doctorCommand({ fix: true })).failCount === 0,
  export: async () => {
    const { success, error } = await exportSnapshot(project, `${project}-export`);
    if (error) console.error(error);
    return success;
  },
};
process.exitCode = (await commands[command]?.()) ? 0 : 1;
