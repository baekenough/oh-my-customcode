/**
 * Unit tests for codex-installer module
 */

import { afterAll, describe, expect, it, spyOn } from 'bun:test';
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

/** Deps that record every command and question and never run anything. */
function createRecordingDeps(): { deps: InstallerDeps; commands: string[] } {
  const commands: string[] = [];
  const refuse = (command: string): never => {
    commands.push(command);
    throw new Error(`exec must not run in this test: ${command}`);
  };
  const deps = createMockDeps({ ask: refuse, exec: refuse });
  return { deps, commands };
}

/** Where npm leaves a codex on the PATH. */
const isThere: InstallerDeps['ask'] = () => '/usr/local/bin/codex';

/** Deps where codex does not come; each call of `exec` is recorded, and then does what `run` does. */
function createInstallDeps(
  run: () => void,
  overrides: Partial<InstallerDeps> = {}
): { deps: InstallerDeps; calls: unknown[] } {
  const calls: unknown[] = [];
  const exec = (...call: unknown[]): string => {
    calls.push(call);
    run();
    return '';
  };
  return { deps: createMockDeps({ ask: notInstalled, exec, ...overrides }), calls };
}

/** The whole call: a time limit or a shell would be one more entry. */
const NPM_CALL = ['npm', ['install', '-g', '@openai/codex'], { stdio: 'inherit' }];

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

const GUARDS = ['CI', 'GITHUB_ACTIONS', 'TF_BUILD', 'NODE_ENV', 'BUN_ENV'] as const;

/** Run `test` with only these of the variables that mark a CI or test run. */
function withGuards<T>(env: Partial<Record<(typeof GUARDS)[number], string>>, test: () => T): T {
  const saved = GUARDS.map((name) => [name, process.env[name]] as const);
  for (const name of GUARDS) delete process.env[name];
  Object.assign(process.env, env);
  try {
    return test();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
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

  describe('installCodex', () => {
    it.each([
      { CI: 'true' },
      { CI: '1' },
      { GITHUB_ACTIONS: 'true' },
      { TF_BUILD: 'True' },
      { NODE_ENV: 'test' },
      { BUN_ENV: 'test' },
    ])('runs nothing in a CI or test run: %o', (env) => {
      const { deps, commands } = createRecordingDeps();
      expect(withGuards(env, () => installCodex(deps))).toBe(false);
      expect(commands).toEqual([]);
    });

    it('runs nothing under the environment of this test run', () => {
      const { deps, commands } = createRecordingDeps();
      expect(installCodex(deps)).toBe(false);
      expect(commands).toEqual([]);
    });

    it.each(['false', '0'])('CI=%s is no CI run', (CI) => {
      const { deps, calls } = createInstallDeps(() => undefined, { ask: isThere });
      expect(withGuards({ CI }, () => installCodex(deps))).toBe(true);
      expect(calls).toEqual([NPM_CALL]);
    });

    it.each([
      'darwin',
      'linux',
    ] as const)('on %s: npm alone, started without a shell and without a time limit', (system) => {
      const { deps, calls } = createInstallDeps(() => undefined, {
        ask: isThere,
        getPlatform: () => system,
      });
      expect(withGuards({}, () => installCodex(deps))).toBe(true);
      expect(calls).toEqual([NPM_CALL]);
    });

    it('runs nothing on another system', () => {
      const { deps, calls } = createInstallDeps(() => undefined, { getPlatform: () => 'win32' });
      expect(withGuards({}, () => installCodex(deps))).toBe(false);
      expect(calls).toEqual([]);
    });

    it('false when npm ends well and there is still no codex', () => {
      const { deps } = createInstallDeps(() => undefined);
      expect(withGuards({}, () => installCodex(deps))).toBe(false);
    });

    it.each<[string, object, boolean | 'stopped', number]>([
      ['npm fails', { status: 1, signal: null }, false, 1],
      ['npm is ended by another signal', { status: null, signal: 'SIGTERM' }, false, 1],
      ['Ctrl+C ends npm', { status: null, signal: 'SIGINT' }, 'stopped', 0],
      ['npm handles Ctrl+C and exits', { status: 130, signal: null }, 'stopped', 0],
    ])('%s: one try, and a failure is only said when it is one', (_case, how, outcome, said) => {
      const warnSpy = spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const { deps, calls } = createInstallDeps(() => {
          throw Object.assign(new Error('npm ended'), how);
        });
        expect(withGuards({}, () => installCodex(deps))).toBe(outcome);
        expect(calls).toHaveLength(1);
        expect(warnSpy).toHaveBeenCalledTimes(said);
      } finally {
        warnSpy.mockRestore();
      }
    });
  });
});
