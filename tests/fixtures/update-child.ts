/** Runs `update` for `update-kill.test.ts`: `update-child.ts <project> <registry>`. */

import * as codexInstaller from '../../src/core/codex-installer.js';
import { _setRegistryDirForTesting } from '../../src/core/registry.js';
import { update } from '../../src/core/updater.js';
import { initI18n } from '../../src/i18n/index.js';

const [project = '', registry = ''] = process.argv.slice(2);
if (!codexInstaller.isCodexInstalled()) throw new Error('needs a stub for codex on the PATH');
_setRegistryDirForTesting(registry);
await initI18n('en');
const { success, error, failedRepairs } = await update({ targetDir: project });
if (!success || failedRepairs) {
  console.error(error, failedRepairs);
  process.exitCode = 1;
}
