/**
 * The last step of `init` and `update`. Codex belongs to the machine and not to a project, so this runs
 * once per command, with no project locked. It never changes the exit code.
 */

import {
  codexInstallObstacle,
  defaultDeps,
  type InstallerDeps,
  installCodex,
  isCodexInstalled,
} from '../core/codex-installer.js';
import { i18n } from '../i18n/index.js';

/** Install Codex where it is missing, and say what becomes of it. Silent in CI and in tests. */
export function installMissingCodex(deps: InstallerDeps = defaultDeps): void {
  const obstacle = codexInstallObstacle(deps);
  if (obstacle === 'automated' || isCodexInstalled(deps)) return;
  if (obstacle === 'unsupported') {
    console.log(i18n.t('cli.codex.unsupported', { os: deps.getPlatform() }));
    return;
  }
  console.log(i18n.t('cli.codex.installing'));
  const outcome = installCodex(deps);
  const ending = outcome === 'stopped' ? 'stopped' : outcome ? 'installed' : 'notInstalled';
  console.log(i18n.t(`cli.codex.${ending}`));
}
