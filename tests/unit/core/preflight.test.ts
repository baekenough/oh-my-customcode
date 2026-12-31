import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  formatPreflightWarnings,
  isCI,
  type PreflightResult,
  runPreflightCheck,
} from '../../../src/core/preflight.js';

describe('preflight', () => {
  // Save original environment
  const originalEnv = { ...process.env };

  beforeEach(() => {
    // Reset environment before each test
    process.env = { ...originalEnv };
    delete process.env.CI;
    delete process.env.GITHUB_ACTIONS;
    delete process.env.TF_BUILD;
    delete process.env.OMCUSTOM_SKIP_PREFLIGHT;
  });

  describe('isCI', () => {
    it('should return true when CI env var is set', () => {
      process.env.CI = 'true';
      expect(isCI()).toBe(true);
    });

    it('should return true when GITHUB_ACTIONS env var is set', () => {
      process.env.GITHUB_ACTIONS = 'true';
      expect(isCI()).toBe(true);
    });

    it('should return true when OMCUSTOM_SKIP_PREFLIGHT env var is set', () => {
      process.env.OMCUSTOM_SKIP_PREFLIGHT = 'true';
      expect(isCI()).toBe(true);
    });

    it('treats CI=1 and TF_BUILD=True as CI (same predicate as the self-update)', async () => {
      process.env.CI = '1';
      expect(isCI()).toBe(true);
      const result = await runPreflightCheck();
      expect(result.skipped).toBe(true);
      expect(result.skipReason).toBe('CI environment detected');

      delete process.env.CI;
      process.env.TF_BUILD = 'True';
      expect(isCI()).toBe(true);
    });

    it('should return false when no CI env vars are set', () => {
      expect(isCI()).toBe(false);
    });

    it('should return false when CI env vars are not "true"', () => {
      process.env.CI = 'false';
      process.env.GITHUB_ACTIONS = '0';
      expect(isCI()).toBe(false);
    });
  });

  describe('runPreflightCheck', () => {
    it('should return skipped result when skip option is true', async () => {
      const result = await runPreflightCheck({ skip: true });

      expect(result.skipped).toBe(true);
      expect(result.skipReason).toBe('Skipped by --skip-version-check flag');
      expect(result.hasUpdates).toBe(false);
      expect(result.tools.length).toBe(0);
    });

    it('should return skipped result in CI environment', async () => {
      process.env.CI = 'true';

      const result = await runPreflightCheck();

      expect(result.skipped).toBe(true);
      expect(result.skipReason).toBe('CI environment detected');
      expect(result.hasUpdates).toBe(false);
    });

    // Note: Testing timeout (lines 302-308) and error handling (lines 335-343) paths
    // would require mocking execSync, which is read-only in Node.js and not easily
    // mockable in Bun's test environment. These paths are defensive error handling
    // and can be validated through integration tests or manual testing.
    // The core logic (CI detection, skip flags, formatting) is tested above.
  });

  describe('the process afterwards', () => {
    const MODULE = join(import.meta.dir, '../../../src/core/preflight.ts');
    let bin: string;

    beforeAll(async () => {
      bin = await mkdtemp(join(tmpdir(), 'omcustom-preflight-'));
      await writeFile(join(bin, 'brew'), '#!/bin/sh\necho "{}"\n');
      await chmod(join(bin, 'brew'), 0o755);
    });
    afterAll(() => rm(bin, { recursive: true, force: true }));

    // With a limit of ten minutes, a run that waits for the timer is killed here
    it.each([
      ['a result', '{ timeout: 600_000 }', undefined],
      [
        'an error',
        '{ timeout: 600_000, _collectFn: () => { throw new Error("no") } }',
        'Error during check',
      ],
      ['the timeout', '{ timeout: 1, _collectFn: () => new Promise(() => {}) }', 'Timeout'],
    ])('ends after %s', (_name, options, reason) => {
      const script = `import { runPreflightCheck } from ${JSON.stringify(MODULE)};
        console.log(JSON.stringify(await runPreflightCheck(${options})));`;
      const run = Bun.spawnSync([process.execPath, '-e', script], {
        env: { PATH: `${bin}:/usr/bin:/bin`, HOME: bin },
        timeout: 20_000,
      });
      expect(JSON.parse(run.stdout.toString()).skipReason).toBe(reason);
      expect([run.signalCode, run.exitCode]).toEqual([undefined, 0]);
    });
  });

  describe('formatPreflightWarnings', () => {
    it('should return empty string when no updates available', () => {
      const result: PreflightResult = {
        tools: [
          {
            name: 'claude-code',
            installed: true,
            currentVersion: '1.0.0',
            latestVersion: '1.0.0',
            updateAvailable: false,
            installMethod: 'homebrew',
          },
        ],
        hasUpdates: false,
        warnings: [],
        skipped: false,
      };

      const formatted = formatPreflightWarnings(result);
      expect(formatted).toBe('');
    });

    it('should format single tool update correctly', () => {
      const result: PreflightResult = {
        tools: [
          {
            name: 'claude-code',
            installed: true,
            currentVersion: '1.0.0',
            latestVersion: '2.0.0',
            updateAvailable: true,
            installMethod: 'homebrew',
          },
        ],
        hasUpdates: true,
        warnings: [],
        skipped: false,
      };

      const formatted = formatPreflightWarnings(result);

      expect(formatted).toContain('claude-code');
      expect(formatted).toContain('2.0.0');
      expect(formatted).toContain('current: 1.0.0');
      expect(formatted).toContain('brew upgrade claude-code');
      expect(formatted).toContain('--skip-version-check');
    });

    it('should format multiple tool updates correctly', () => {
      const result: PreflightResult = {
        tools: [
          {
            name: 'claude-code',
            installed: true,
            currentVersion: '1.0.0',
            latestVersion: '2.0.0',
            updateAvailable: true,
            installMethod: 'homebrew',
          },
          {
            name: 'some-tool',
            installed: true,
            currentVersion: '0.5.0',
            latestVersion: '1.0.0',
            updateAvailable: true,
            installMethod: 'homebrew',
          },
        ],
        hasUpdates: true,
        warnings: [],
        skipped: false,
      };

      const formatted = formatPreflightWarnings(result);

      expect(formatted).toContain('Run the following to upgrade:');
      expect(formatted).toContain('brew upgrade claude-code');
      expect(formatted).toContain('brew upgrade some-tool');
      expect(formatted).toContain('2.0.0');
      expect(formatted).toContain('1.0.0');
      expect(formatted).toContain('--skip-version-check');
    });

    it('should only show tools with updates available', () => {
      const result: PreflightResult = {
        tools: [
          {
            name: 'claude-code',
            installed: true,
            currentVersion: '1.0.0',
            latestVersion: '2.0.0',
            updateAvailable: true,
            installMethod: 'homebrew',
          },
          {
            name: 'some-tool',
            installed: true,
            currentVersion: '1.0.0',
            latestVersion: '1.0.0',
            updateAvailable: false,
            installMethod: 'homebrew',
          },
        ],
        hasUpdates: true,
        warnings: [],
        skipped: false,
      };

      const formatted = formatPreflightWarnings(result);

      expect(formatted).toContain('claude-code');
      expect(formatted).not.toContain('some-tool');
      // Should use single-tool format
      expect(formatted).toContain('⚠ claude-code 2.0.0 is available');
    });
  });
});
