/**
 * Codex CLI auto-installer
 */

// All programs are started without a shell, so that a signal to the child meets the program itself: dash,
// the sh of Debian and Ubuntu, does not pass on a SIGTERM.
import { type ExecFileSyncOptions, execFileSync } from 'node:child_process';
import { platform } from 'node:os';
import { isCiEnvironment } from '../utils/ci.js';
import { warn } from '../utils/logger.js';
import { askProgram } from '../utils/run-program.js';
import { endedBySigint, withSigintIgnored } from './self-update.js';

export interface InstallerDeps {
  ask: typeof askProgram;
  exec: (command: string, args: readonly string[], options: ExecFileSyncOptions) => unknown;
  getPlatform: () => NodeJS.Platform;
}

export const defaultDeps: InstallerDeps = {
  ask: askProgram,
  exec: execFileSync,
  getPlatform: platform,
};

/**
 * Check if Codex CLI is installed
 */
export function isCodexInstalled(deps: InstallerDeps = defaultDeps): boolean {
  try {
    deps.ask('which', ['codex'], 3000);
    return true;
  } catch {
    return false;
  }
}

/**
 * Get Codex CLI version if installed
 */
export function getCodexVersion(deps: InstallerDeps = defaultDeps): string | null {
  try {
    return deps.ask('codex', ['--version'], 3000).trim();
  } catch {
    return null;
  }
}

/** Why omcustom never installs Codex here: a CI or test run, or a system that it does not support. */
export function codexInstallObstacle({
  getPlatform,
}: InstallerDeps): 'automated' | 'unsupported' | null {
  const { NODE_ENV, BUN_ENV } = process.env;
  if (isCiEnvironment() || NODE_ENV === 'test' || BUN_ENV === 'test') return 'automated';
  return ['darwin', 'linux'].includes(getPlatform()) ? null : 'unsupported';
}

/**
 * Install Codex CLI where there is none, and wait until npm is done however long it takes: a time limit
 * would cut off a slow download of about 150 MB. Ctrl+C ends npm; this process goes on when npm has
 * cleaned up. SIGTERM and SIGHUP end this process at once, as in the self-update: npm may go on alone,
 * and no project is locked or half written at that moment.
 * @returns whether codex is there now, or `stopped` after Ctrl+C
 */
export function installCodex(deps: InstallerDeps = defaultDeps): boolean | 'stopped' {
  if (codexInstallObstacle(deps) !== null) return false;
  try {
    withSigintIgnored(() =>
      deps.exec('npm', ['install', '-g', '@openai/codex'], { stdio: 'inherit' })
    );
  } catch (err) {
    if (endedBySigint(err)) return 'stopped';
    warn('codex.install_failed', { error: err instanceof Error ? err.message : String(err) });
    return false;
  }
  return isCodexInstalled(deps);
}
