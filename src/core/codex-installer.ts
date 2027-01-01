/**
 * Codex CLI auto-installer
 */

// The two questions (`which codex`, `codex --version`) have a time limit and go to the program
// without a shell, see askProgram. The installs run through execSync, with fully hardcoded command
// strings (no user input), so there is no shell injection risk.
import { type ExecSyncOptions, execSync } from 'node:child_process';
import { platform } from 'node:os';
import { info, warn } from '../utils/logger.js';
import { askProgram } from '../utils/run-program.js';

export interface InstallerDeps {
  ask: typeof askProgram;
  exec: (cmd: string, opts?: ExecSyncOptions) => string | Buffer;
  getPlatform: () => NodeJS.Platform;
}

const defaultDeps: InstallerDeps = {
  ask: askProgram,
  exec: execSync as InstallerDeps['exec'],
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

/**
 * Install Codex CLI
 * @returns true if installation succeeded
 */
export function installCodex(deps: InstallerDeps = defaultDeps): boolean {
  // Skip in CI/test environments
  if (process.env.CI || process.env.NODE_ENV === 'test' || process.env.BUN_ENV === 'test') {
    return false;
  }

  if (isCodexInstalled(deps)) {
    info('codex.already_installed');
    return true;
  }

  const os = deps.getPlatform();

  // These keep the default signal: a killed install leaves a broken package behind
  try {
    if (os === 'darwin') {
      // macOS: try brew first, fall back to npm
      try {
        info('codex.installing_brew');
        deps.exec('brew install openai-codex', {
          stdio: 'inherit',
          timeout: 120000,
        });
        return isCodexInstalled(deps);
      } catch {
        // brew failed, try npm
        info('codex.installing_npm');
        deps.exec('npm install -g @openai/codex', {
          stdio: 'inherit',
          timeout: 120000,
        });
        return isCodexInstalled(deps);
      }
    } else if (os === 'linux') {
      info('codex.installing_npm');
      deps.exec('npm install -g @openai/codex', {
        stdio: 'inherit',
        timeout: 120000,
      });
      return isCodexInstalled(deps);
    } else {
      warn('codex.unsupported_os', { os });
      return false;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    warn('codex.install_failed', { error: message });
    return false;
  }
}
