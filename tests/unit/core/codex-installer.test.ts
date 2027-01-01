/**
 * Unit tests for codex-installer module
 */

import { afterAll, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  getCodexVersion,
  type InstallerDeps,
  installCodex,
  isCodexInstalled,
} from '../../../src/core/codex-installer.js';

// ---------------------------------------------------------------------------
// Mock helpers
// ---------------------------------------------------------------------------

function createMockDeps(overrides: Partial<InstallerDeps> = {}): InstallerDeps {
  return {
    ask: () => '',
    exec: () => Buffer.from(''),
    getPlatform: () => 'darwin',
    ...overrides,
  };
}

/** Deps whose ask answers that codex is not there. */
const notInstalled: InstallerDeps['ask'] = () => {
  throw new Error('not found');
};

/** Deps whose ask answers that codex is not there before the install, and is there after it. */
function installedAfter(): InstallerDeps['ask'] {
  let asked = 0;
  return () => {
    asked++;
    if (asked === 1) {
      throw new Error('not found');
    }
    return '/usr/local/bin/codex';
  };
}

/** Deps that record every command and question and never run anything. */
function createRecordingDeps(): { deps: InstallerDeps; commands: string[] } {
  const commands: string[] = [];
  const refuse = (cmd: string): never => {
    commands.push(cmd);
    throw new Error(`exec must not run in this test: ${cmd}`);
  };
  const deps = createMockDeps({ ask: refuse, exec: refuse });
  return { deps, commands };
}

// #1795: running the real `codex` binary writes under ~/.codex. The integration
// tests below start real programs, but with an explicit PATH holding either a
// stub `codex` or none (plus the system dirs for `which`), so the user's codex
// never runs. The PATH is passed via `env`, whatever a runtime does with later
// changes to process.env.
const STUB_ROOT = mkdtempSync(join(tmpdir(), 'omcc-codex-stub-'));
const WITH_CODEX_BIN = join(STUB_ROOT, 'with-codex');
const WITHOUT_CODEX_BIN = join(STUB_ROOT, 'without-codex');
const SYSTEM_PATH = '/usr/bin:/bin';
const STUB_VERSION = 'codex-cli 0.0.0-stub';

mkdirSync(WITH_CODEX_BIN, { recursive: true });
mkdirSync(WITHOUT_CODEX_BIN, { recursive: true });
writeFileSync(join(WITH_CODEX_BIN, 'codex'), `#!/bin/sh\nprintf '  %s  \\n' '${STUB_VERSION}'\n`, {
  mode: 0o755,
});

afterAll(() => {
  rmSync(STUB_ROOT, { recursive: true, force: true });
});

/** Deps that start real programs with PATH limited to `binDir`. */
function createProgramDeps(binDir: string): InstallerDeps {
  return createMockDeps({
    ask: (command, args, timeout) =>
      execFileSync(command, args, {
        encoding: 'utf-8',
        stdio: 'pipe',
        timeout,
        env: { ...process.env, PATH: `${binDir}:${SYSTEM_PATH}`, HOME: STUB_ROOT },
      }),
  });
}

/**
 * Clear all three env-guard variables and return a restore function.
 * Always call restore() in a finally block.
 */
function clearEnvGuards(): () => void {
  const savedCI = process.env.CI;
  const savedNodeEnv = process.env.NODE_ENV;
  const savedBunEnv = process.env.BUN_ENV;

  delete process.env.CI;
  delete process.env.NODE_ENV;
  delete process.env.BUN_ENV;

  return () => {
    if (savedCI !== undefined) {
      process.env.CI = savedCI;
    } else {
      delete process.env.CI;
    }
    if (savedNodeEnv !== undefined) {
      process.env.NODE_ENV = savedNodeEnv;
    } else {
      delete process.env.NODE_ENV;
    }
    if (savedBunEnv !== undefined) {
      process.env.BUN_ENV = savedBunEnv;
    } else {
      delete process.env.BUN_ENV;
    }
  };
}

// ---------------------------------------------------------------------------
// isCodexInstalled
// ---------------------------------------------------------------------------

describe('codex-installer', () => {
  describe('isCodexInstalled', () => {
    it('should return true when a codex executable is on PATH (real program)', () => {
      expect(isCodexInstalled(createProgramDeps(WITH_CODEX_BIN))).toBe(true);
    });

    it('should return false when codex is not on PATH (real program)', () => {
      expect(isCodexInstalled(createProgramDeps(WITHOUT_CODEX_BIN))).toBe(false);
    });

    it('should return true when which answers', () => {
      const deps = createMockDeps({
        ask: () => '/usr/local/bin/codex',
      });
      expect(isCodexInstalled(deps)).toBe(true);
    });

    it('should return false when which fails', () => {
      const deps = createMockDeps({ ask: notInstalled });
      expect(isCodexInstalled(deps)).toBe(false);
    });
  });

  // ---------------------------------------------------------------------------
  // getCodexVersion
  // ---------------------------------------------------------------------------

  describe('getCodexVersion', () => {
    it('should return null when codex is not on PATH (real program)', () => {
      expect(getCodexVersion(createProgramDeps(WITHOUT_CODEX_BIN))).toBeNull();
    });

    it('should return the trimmed version output of codex --version (real program)', () => {
      expect(getCodexVersion(createProgramDeps(WITH_CODEX_BIN))).toBe(STUB_VERSION);
    });

    it('should return trimmed version string when codex answers', () => {
      const deps = createMockDeps({
        ask: () => '0.117.0\n',
      });
      expect(getCodexVersion(deps)).toBe('0.117.0');
    });

    it('should return null when codex fails', () => {
      const deps = createMockDeps({
        ask: () => {
          throw new Error('command not found');
        },
      });
      expect(getCodexVersion(deps)).toBeNull();
    });
  });

  // ---------------------------------------------------------------------------
  // installCodex — env-guard branches
  // ---------------------------------------------------------------------------

  describe('installCodex — env guards', () => {
    it('should return false in test environment (BUN_ENV=test)', () => {
      const originalBunEnv = process.env.BUN_ENV;
      process.env.BUN_ENV = 'test';
      try {
        const { deps, commands } = createRecordingDeps();
        expect(installCodex(deps)).toBe(false);
        expect(commands).toEqual([]);
      } finally {
        if (originalBunEnv !== undefined) {
          process.env.BUN_ENV = originalBunEnv;
        } else {
          delete process.env.BUN_ENV;
        }
      }
    });

    it('should return false when NODE_ENV=test', () => {
      const originalBunEnv = process.env.BUN_ENV;
      const originalNodeEnv = process.env.NODE_ENV;
      delete process.env.BUN_ENV;
      process.env.NODE_ENV = 'test';
      try {
        const { deps, commands } = createRecordingDeps();
        expect(installCodex(deps)).toBe(false);
        expect(commands).toEqual([]);
      } finally {
        if (originalBunEnv !== undefined) {
          process.env.BUN_ENV = originalBunEnv;
        }
        if (originalNodeEnv !== undefined) {
          process.env.NODE_ENV = originalNodeEnv;
        } else {
          delete process.env.NODE_ENV;
        }
      }
    });

    it('should return false when CI=true', () => {
      const originalCI = process.env.CI;
      const originalBunEnv = process.env.BUN_ENV;
      const originalNodeEnv = process.env.NODE_ENV;
      delete process.env.BUN_ENV;
      delete process.env.NODE_ENV;
      process.env.CI = 'true';
      try {
        const { deps, commands } = createRecordingDeps();
        expect(installCodex(deps)).toBe(false);
        expect(commands).toEqual([]);
      } finally {
        if (originalCI !== undefined) {
          process.env.CI = originalCI;
        } else {
          delete process.env.CI;
        }
        if (originalBunEnv !== undefined) {
          process.env.BUN_ENV = originalBunEnv;
        }
        if (originalNodeEnv !== undefined) {
          process.env.NODE_ENV = originalNodeEnv;
        }
      }
    });

    it('should return false when CI is set to any truthy value', () => {
      const originalCI = process.env.CI;
      const originalBunEnv = process.env.BUN_ENV;
      const originalNodeEnv = process.env.NODE_ENV;
      delete process.env.BUN_ENV;
      delete process.env.NODE_ENV;
      process.env.CI = '1';
      try {
        const { deps, commands } = createRecordingDeps();
        expect(installCodex(deps)).toBe(false);
        expect(commands).toEqual([]);
      } finally {
        if (originalCI !== undefined) {
          process.env.CI = originalCI;
        } else {
          delete process.env.CI;
        }
        if (originalBunEnv !== undefined) {
          process.env.BUN_ENV = originalBunEnv;
        }
        if (originalNodeEnv !== undefined) {
          process.env.NODE_ENV = originalNodeEnv;
        }
      }
    });

    it('should not run any command under the ambient test environment', () => {
      // bun test sets NODE_ENV=test, so the env guard returns before any command
      const { deps, commands } = createRecordingDeps();
      expect(installCodex(deps)).toBe(false);
      expect(commands).toEqual([]);
    });
  });

  // ---------------------------------------------------------------------------
  // installCodex — mock-based install branches
  // ---------------------------------------------------------------------------

  describe('installCodex — install branches (mock deps)', () => {
    it('should return true immediately when codex is already installed', () => {
      const restore = clearEnvGuards();
      try {
        const questions: string[] = [];
        const commands: string[] = [];
        const deps = createMockDeps({
          ask: (command, args) => {
            questions.push([command, ...args].join(' '));
            return '/usr/local/bin/codex';
          },
          exec: (cmd) => {
            commands.push(cmd);
            return Buffer.from('');
          },
          getPlatform: () => 'darwin',
        });
        expect(installCodex(deps)).toBe(true);
        expect(questions).toEqual(['which codex']);
        expect(commands).toEqual([]);
      } finally {
        restore();
      }
    });

    it('should install via brew on darwin and return true', () => {
      const restore = clearEnvGuards();
      try {
        const commands: string[] = [];
        const deps = createMockDeps({
          ask: installedAfter(),
          exec: (cmd) => {
            commands.push(cmd);
            return Buffer.from('ok');
          },
          getPlatform: () => 'darwin',
        });
        expect(installCodex(deps)).toBe(true);
        expect(commands).toEqual(['brew install openai-codex']);
      } finally {
        restore();
      }
    });

    it('should fall back to npm on darwin when brew fails, and return true', () => {
      const restore = clearEnvGuards();
      try {
        const commands: string[] = [];
        const deps = createMockDeps({
          ask: installedAfter(),
          exec: (cmd) => {
            commands.push(cmd);
            if (cmd.startsWith('brew')) {
              throw new Error('brew failed');
            }
            return Buffer.from('ok');
          },
          getPlatform: () => 'darwin',
        });
        expect(installCodex(deps)).toBe(true);
        expect(commands).toEqual(['brew install openai-codex', 'npm install -g @openai/codex']);
      } finally {
        restore();
      }
    });

    it('should install via npm on linux and return true', () => {
      const restore = clearEnvGuards();
      try {
        const commands: string[] = [];
        const deps = createMockDeps({
          ask: installedAfter(),
          exec: (cmd) => {
            commands.push(cmd);
            return Buffer.from('ok');
          },
          getPlatform: () => 'linux',
        });
        expect(installCodex(deps)).toBe(true);
        expect(commands).toEqual(['npm install -g @openai/codex']);
      } finally {
        restore();
      }
    });

    it('should return false for unsupported OS', () => {
      const restore = clearEnvGuards();
      try {
        const deps = createMockDeps({ ask: notInstalled, getPlatform: () => 'win32' });
        expect(installCodex(deps)).toBe(false);
      } finally {
        restore();
      }
    });

    it('should return false when all install methods fail (outer catch)', () => {
      const restore = clearEnvGuards();
      try {
        // On linux, npm throws → outer catch returns false
        const deps = createMockDeps({
          ask: notInstalled,
          exec: () => {
            throw new Error('install failed');
          },
          getPlatform: () => 'linux',
        });
        expect(installCodex(deps)).toBe(false);
      } finally {
        restore();
      }
    });

    it('should return false when darwin brew AND npm both fail (outer catch)', () => {
      const restore = clearEnvGuards();
      try {
        const deps = createMockDeps({
          ask: notInstalled,
          exec: () => {
            throw new Error('install failed');
          },
          getPlatform: () => 'darwin',
        });
        expect(installCodex(deps)).toBe(false);
      } finally {
        restore();
      }
    });
  });
});
