/**
 * E2E tests for `omcustom doctor` command
 * Tests the actual CLI command execution end-to-end
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { spawn } from 'bun';
import { copyPackage } from '../helpers/package-copy.js';

// Bun's describe() has no timeout parameter: the previous `{ timeout: 30000 }` second argument was
// not typed and, measured on bun 1.3.14, never applied to the tests inside (a 400ms test passed
// under a 50ms describe-level value). Tests here run under the default per-test timeout.
describe('E2E: omcustom doctor', () => {
  let tempDir: string;
  // The CLI's HOME, not the one of whoever runs the tests; outside tempDir, which is the project
  let homeDir: string;
  let cliPath: string;
  // #1795: doctor's Codex check runs `codex --version`; the user's real codex
  // writes under ~/.codex. A stub `codex` placed first on the CLI's PATH answers
  // instead, so the real binary never runs.
  let codexStubDir: string;
  const CODEX_STUB_VERSION = 'codex-cli 0.0.0-e2e-stub';
  const originalCwd = process.cwd();

  beforeAll(async () => {
    // Path to the CLI entry point (run with bun)
    // Using dirname to get the project root from the test file location
    const projectRoot = join(import.meta.dir, '../..');
    cliPath = join(projectRoot, 'src/cli/index.ts');

    codexStubDir = await mkdtemp(join(tmpdir(), 'omcustom-e2e-codex-stub-'));
    await writeFile(join(codexStubDir, 'codex'), `#!/bin/sh\necho "${CODEX_STUB_VERSION}"\n`, {
      mode: 0o755,
    });
  });

  afterAll(async () => {
    await rm(codexStubDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), 'omcustom-e2e-doctor-'));
    homeDir = await mkdtemp(join(tmpdir(), 'omcustom-e2e-doctor-home-'));
    // Change to temp directory for the test
    process.chdir(tempDir);
  });

  afterEach(async () => {
    // Reset to a safe directory before cleanup
    process.chdir(tmpdir());
    await rm(tempDir, { recursive: true, force: true });
    await rm(homeDir, { recursive: true, force: true });
    // Restore the original working directory so downstream coverage/tests
    // (and any later test file) don't inherit a leaked cwd.
    process.chdir(originalCwd);
  });

  /**
   * Helper to run CLI command using Bun.spawn with timeout
   */
  async function runCli(
    ...args: string[]
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    const proc = spawn({
      cmd: ['bun', 'run', cliPath, '--skip-version-check', ...args],
      cwd: tempDir,
      stdout: 'pipe',
      stderr: 'pipe',
      env: {
        ...process.env,
        HOME: homeDir,
        PATH: `${codexStubDir}${delimiter}${process.env.PATH ?? ''}`,
        OMCUSTOM_REGISTRY_DIR: join(tempDir, '.omcustom-registry'),
      },
    });

    // Add timeout to prevent hanging in CI
    // Increased from 10s to 30s for slower CI environments
    const timeout = 30000; // 30 seconds
    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => {
        proc.kill();
        reject(new Error(`CLI command timed out after ${timeout}ms`));
      }, timeout);
    });

    try {
      const [stdout, stderr, exitCode] = await Promise.race([
        Promise.all([
          new Response(proc.stdout).text(),
          new Response(proc.stderr).text(),
          proc.exited,
        ]),
        timeoutPromise,
      ]);

      return { exitCode, stdout, stderr };
    } catch (error) {
      // Ensure process is killed on error
      try {
        proc.kill();
      } catch {
        // Ignore kill errors
      }
      throw error;
    }
  }

  /**
   * Helper to initialize a project first
   */
  async function initProject(): Promise<void> {
    await runCli('init');
  }

  /**
   * Helper to check if path exists
   */
  async function pathExists(path: string): Promise<boolean> {
    try {
      await access(path);
      return true;
    } catch {
      return false;
    }
  }

  describe('on healthy installation', () => {
    beforeEach(async () => {
      await initProject();
    });

    it('should report all checks pass on healthy installation', async () => {
      const result = await runCli('doctor');

      expect(result.exitCode).toBe(0);
      const output = result.stdout + result.stderr;

      // Should indicate success
      expect(
        output.includes('pass') ||
          output.includes('PASS') ||
          output.includes('healthy') ||
          output.includes('All checks')
      ).toBe(true);
    });

    it('answers the Codex check from the PATH stub, never the real codex (#1795)', async () => {
      const result = await runCli('doctor');

      expect(result.exitCode).toBe(0);
      // checkCodex reports the `codex --version` output. The stub's version string shows up only
      // when the CLI resolved `codex` to the stub. Without the stub, a machine
      // with no codex (CI) reports "not installed" and a machine with codex reports the real
      // version (after running it against the real ~/.codex); both fail this assertion.
      expect(result.stdout).toContain(CODEX_STUB_VERSION);
    });

    it('should show checking message at start', async () => {
      const result = await runCli('doctor');

      expect(result.exitCode).toBe(0);
      const output = result.stdout + result.stderr;

      // Should show checking message (Korean: "진단 검사 실행 중" or English: "check"/"diagnos")
      expect(
        output.includes('진단') ||
          output.includes('검사') ||
          output.toLowerCase().includes('check') ||
          output.toLowerCase().includes('diagnos')
      ).toBe(true);
    });

    it('should check CLAUDE.md exists', async () => {
      const result = await runCli('doctor');

      expect(result.exitCode).toBe(0);
      const output = result.stdout;

      // Should mention CLAUDE.md check
      expect(output).toContain('CLAUDE.md');
      expect(output.includes('[PASS]') || output.includes('✓') || output.includes('pass')).toBe(
        true
      );
    });

    it('should check rules directory', async () => {
      const result = await runCli('doctor');

      expect(result.exitCode).toBe(0);
      const output = result.stdout;

      // Should check rules
      expect(output.toLowerCase()).toContain('rule');
    });

    it('should check agents directory', async () => {
      const result = await runCli('doctor');

      expect(result.exitCode).toBe(0);
      const output = result.stdout;

      // Should check agents
      expect(output.toLowerCase()).toContain('agent');
    });

    it('should check skills directory', async () => {
      const result = await runCli('doctor');

      expect(result.exitCode).toBe(0);
      const output = result.stdout;

      // Should check skills
      expect(output.toLowerCase()).toContain('skill');
    });

    it('should show summary at the end', async () => {
      const result = await runCli('doctor');

      expect(result.exitCode).toBe(0);
      const output = result.stdout;

      // Should show summary with counts
      expect(output.match(/\d+/)).not.toBeNull();
    });
  });

  describe('detecting issues', () => {
    it('should detect missing CLAUDE.md', async () => {
      // Create partial structure without CLAUDE.md (official Claude Code format paths)
      await mkdir(join(tempDir, '.claude', 'rules'), { recursive: true });
      await mkdir(join(tempDir, '.claude', 'agents'), { recursive: true });
      await mkdir(join(tempDir, '.claude', 'skills'), { recursive: true });

      const result = await runCli('doctor');

      // Should fail or warn
      const output = result.stdout + result.stderr;
      expect(output).toContain('CLAUDE.md');
      expect(
        output.includes('[FAIL]') || output.includes('fail') || output.includes('missing')
      ).toBe(true);
    });

    it('should detect missing rules directory', async () => {
      // Create structure without .claude/rules (official Claude Code format paths)
      await writeFile(join(tempDir, 'CLAUDE.md'), '# Test');
      await mkdir(join(tempDir, '.claude'), { recursive: true });
      // No rules directory
      await mkdir(join(tempDir, '.claude', 'agents'), { recursive: true });
      await mkdir(join(tempDir, '.claude', 'skills'), { recursive: true });

      const result = await runCli('doctor');

      const output = result.stdout;
      // Should detect missing rules
      expect(output.toLowerCase()).toContain('rule');
      expect(
        output.includes('[FAIL]') || output.includes('fail') || output.includes('missing')
      ).toBe(true);
    });

    it('should detect missing agents directory', async () => {
      // Create structure without agents (official Claude Code format: .claude/agents)
      await writeFile(join(tempDir, 'CLAUDE.md'), '# Test');
      await mkdir(join(tempDir, '.claude', 'rules'), { recursive: true });
      await writeFile(join(tempDir, '.claude', 'rules', 'MUST-test.md'), '# Test Rule');
      await mkdir(join(tempDir, '.claude', 'skills'), { recursive: true });

      const result = await runCli('doctor');

      const output = result.stdout;
      // Should detect missing agents
      expect(output.toLowerCase()).toContain('agent');
      expect(
        output.includes('[FAIL]') || output.includes('fail') || output.includes('missing')
      ).toBe(true);
    });

    it('should detect missing skills directory', async () => {
      // Create structure without skills (official Claude Code format: .claude/skills)
      await writeFile(join(tempDir, 'CLAUDE.md'), '# Test');
      await mkdir(join(tempDir, '.claude', 'rules'), { recursive: true });
      await writeFile(join(tempDir, '.claude', 'rules', 'MUST-test.md'), '# Test Rule');
      await mkdir(join(tempDir, '.claude', 'agents'), { recursive: true });

      const result = await runCli('doctor');

      const output = result.stdout;
      // Should detect missing skills
      expect(output.toLowerCase()).toContain('skill');
      expect(
        output.includes('[FAIL]') || output.includes('fail') || output.includes('missing')
      ).toBe(true);
    });

    it('should detect broken symlinks', async () => {
      await initProject();

      // Create a broken symlink in skills (agents are now flat .md files in .claude/agents)
      const skillDir = join(tempDir, '.claude', 'skills', 'development', 'test-skill');
      const refsDir = join(skillDir, 'refs');
      await mkdir(refsDir, { recursive: true });
      await writeFile(join(skillDir, 'SKILL.md'), '# Test Skill');

      // Create broken symlink
      const brokenSymlink = join(refsDir, 'broken-link');
      await symlink('/non/existent/path', brokenSymlink);

      const result = await runCli('doctor');

      const output = result.stdout;
      expect(result.exitCode).toBe(0);
      // The language is that of the machine
      expect(output).toContain('[WARN] Symlinks: ');
      expect(output).toContain('.claude/skills/development/test-skill/refs/broken-link: ');
    }, 60_000);

    it('should detect invalid frontmatter in agent files', async () => {
      await initProject();

      // Create an agent with invalid frontmatter (agents are now flat .md files with frontmatter)
      const agentFile = join(tempDir, '.claude', 'agents', 'broken-agent.md');
      await writeFile(
        agentFile,
        `---
invalid yaml content:
  - broken: [[[
  not valid syntax here
---
# Broken Agent`
      );

      const result = await runCli('doctor');

      const output = result.stdout;
      // Should detect invalid agent files (contains agent reference in Korean or English)
      expect(output.toLowerCase().includes('agent') || output.includes('에이전트')).toBe(true);
      expect(
        output.includes('[FAIL]') ||
          output.includes('fail') ||
          output.includes('invalid') ||
          output.includes('실패') ||
          output.includes('잘못')
      ).toBe(true);
    });

    it('should report multiple issues when multiple things are wrong', async () => {
      // Create empty directory - many checks will fail
      const result = await runCli('doctor');

      const output = result.stdout;

      // Should have multiple failures
      const failCount = (output.match(/\[FAIL\]/gi) || []).length;
      expect(failCount).toBeGreaterThan(1);
    });
  });

  describe('--fix option', () => {
    it('should create missing rules directory with --fix', async () => {
      // Create structure without rules
      await writeFile(join(tempDir, 'CLAUDE.md'), '# Test');
      await mkdir(join(tempDir, '.claude'), { recursive: true });
      await mkdir(join(tempDir, 'agents'), { recursive: true });
      await mkdir(join(tempDir, 'skills'), { recursive: true });

      // Verify rules directory doesn't exist
      expect(await pathExists(join(tempDir, '.claude', 'rules'))).toBe(false);

      const result = await runCli('doctor', '--fix');

      const output = result.stdout + result.stderr;

      // Should indicate fixing
      expect(output.toLowerCase().includes('fix') || output.toLowerCase().includes('creat')).toBe(
        true
      );

      // Rules directory should now exist
      expect(await pathExists(join(tempDir, '.claude', 'rules'))).toBe(true);
    });

    it('should create missing agents directory with --fix', async () => {
      // Create structure without agents (official Claude Code format: .claude/agents)
      await writeFile(join(tempDir, 'CLAUDE.md'), '# Test');
      await mkdir(join(tempDir, '.claude', 'rules'), { recursive: true });
      await mkdir(join(tempDir, '.claude', 'skills'), { recursive: true });

      // Verify agents directory doesn't exist
      expect(await pathExists(join(tempDir, '.claude', 'agents'))).toBe(false);

      const _result = await runCli('doctor', '--fix');

      // Agents directory should now exist
      expect(await pathExists(join(tempDir, '.claude', 'agents'))).toBe(true);
    });

    it('should create missing skills directory with --fix', async () => {
      // Create structure without skills (official Claude Code format: .claude/skills)
      await writeFile(join(tempDir, 'CLAUDE.md'), '# Test');
      await mkdir(join(tempDir, '.claude', 'rules'), { recursive: true });
      await mkdir(join(tempDir, '.claude', 'agents'), { recursive: true });

      // Verify skills directory doesn't exist
      expect(await pathExists(join(tempDir, '.claude', 'skills'))).toBe(false);

      const _result = await runCli('doctor', '--fix');

      // Skills directory should now exist
      expect(await pathExists(join(tempDir, '.claude', 'skills'))).toBe(true);
    });

    it('should register hooks that are in no settings file with --fix (#2117)', async () => {
      await initProject();
      const settingsPath = join(tempDir, '.claude', 'settings.local.json');
      const installed = JSON.parse(await readFile(settingsPath, 'utf-8'));
      const { hooks, ...withoutHooks } = installed;
      await writeFile(settingsPath, JSON.stringify(withoutHooks, null, 2));

      const broken = await runCli('doctor');
      expect(broken.stdout).toContain('[FAIL] Hooks:');

      const fixed = await runCli('doctor', '--fix');
      expect(fixed.exitCode).toBe(0);
      expect(fixed.stdout).toContain('[PASS] Hooks:');
      expect(fixed.stdout).not.toContain('[FAIL]');
      expect(JSON.parse(await readFile(settingsPath, 'utf-8'))).toEqual({ ...withoutHooks, hooks });
      expect((await runCli('doctor')).stdout).toContain('[PASS] Hooks:');
    });

    // Every other test here runs as the user; root may write into any file
    it.skipIf(process.getuid?.() === 0)(
      'exits with 1 while --fix cannot write the settings, names the file, and with 0 afterwards',
      async () => {
        const copy = await copyPackage();
        try {
          const project = join(copy.home, 'project');
          await mkdir(project);
          expect((await copy.omcustom(project, 'init', '--yes', '--lang', 'en')).exitCode).toBe(0);
          const local = join(project, '.claude/settings.local.json');
          const { hooks, ...rest } = JSON.parse(await readFile(local, 'utf-8'));
          const without = JSON.stringify(rest, null, 2);
          await writeFile(local, without);
          await chmod(local, 0o444);

          const refused = await copy.omcustom(project, 'doctor', '--fix');
          expect(refused.exitCode).toBe(1);
          expect(refused.output).toContain('[FAIL] Hooks:');
          expect(refused.output).toContain('.claude/settings.local.json cannot be written');
          expect(await readFile(local, 'utf-8')).toBe(without);

          await chmod(local, 0o644);
          const repaired = await copy.omcustom(project, 'doctor', '--fix');
          expect(repaired.exitCode).toBe(0);
          expect(repaired.output).toContain('[PASS] Hooks:');
          expect(JSON.parse(await readFile(local, 'utf-8'))).toEqual({ ...rest, hooks });
        } finally {
          await copy.dispose();
        }
      },
      60_000
    );

    it('keeps a link without a target with --fix, and names it', async () => {
      await initProject();
      const refsDir = join(tempDir, '.claude', 'skills', 'own', 'refs');
      await mkdir(refsDir, { recursive: true });
      await symlink('/non/existent/path', join(refsDir, 'broken-link'));

      const result = await runCli('doctor', '--fix');

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toContain('.claude/skills/own/refs/broken-link: ');
      expect(await readdir(refsDir)).toEqual(['broken-link']);
    });

    it('should report fixed issues in output', async () => {
      // Create structure with missing directories
      await writeFile(join(tempDir, 'CLAUDE.md'), '# Test');
      await mkdir(join(tempDir, '.claude'), { recursive: true });

      const result = await runCli('doctor', '--fix');

      const output = result.stdout;

      // Should show fixed indicator
      expect(
        output.includes('fixed') ||
          output.includes('Fixed') ||
          output.includes('(fixed)') ||
          output.includes('created')
      ).toBe(true);
    });

    it('should pass subsequent doctor check after fix', async () => {
      // Create structure with missing directories (agents, skills)
      await writeFile(join(tempDir, 'CLAUDE.md'), '# Test');
      await mkdir(join(tempDir, '.claude', 'rules'), { recursive: true });
      await writeFile(join(tempDir, '.claude', 'rules', 'MUST-test.md'), '# Test Rule');
      // agents and skills directories are missing

      // Run fix
      await runCli('doctor', '--fix');

      // Run doctor again without fix
      const _result = await runCli('doctor');

      // After fixing, directories should exist (official Claude Code format)
      expect(await pathExists(join(tempDir, '.claude', 'agents'))).toBe(true);
      expect(await pathExists(join(tempDir, '.claude', 'skills'))).toBe(true);
    });

    it('should not try to fix non-fixable issues', async () => {
      await initProject();

      // Create an agent with invalid frontmatter (not fixable by doctor)
      const agentFile = join(tempDir, '.claude', 'agents', 'broken-agent.md');
      const invalidContent = `---
invalid: [[[
---
# Broken Agent`;
      await writeFile(agentFile, invalidContent);

      const result = await runCli('doctor', '--fix');

      // Invalid frontmatter is not fixable, should still be reported
      const output = result.stdout;
      expect(output.toLowerCase()).toContain('agent');

      // The invalid content should still be invalid
      const fileContent = await readFile(agentFile, 'utf-8');
      expect(fileContent).toBe(invalidContent);
    });
  });

  describe('exit codes', () => {
    it('should exit with 0 on healthy installation', async () => {
      await initProject();

      const result = await runCli('doctor');

      expect(result.exitCode).toBe(0);
    });

    it('should exit with 0 after successful fix', async () => {
      // Create structure with fixable issues
      await writeFile(join(tempDir, 'CLAUDE.md'), '# Test');
      await mkdir(join(tempDir, '.claude', 'rules'), { recursive: true });
      await writeFile(join(tempDir, '.claude', 'rules', 'MUST-test.md'), '# Test');
      // Missing agents and skills directories

      const result = await runCli('doctor', '--fix');

      // After fix, should succeed
      expect(result.exitCode).toBe(0);
    });

    it('should report failures in output even if exit code is 0', async () => {
      // Note: The current doctor implementation exits with 0 even when there are failures
      // This test verifies that failures are still reported in the output
      // Empty directory with no CLAUDE.md (not auto-fixable)
      const result = await runCli('doctor');

      const output = result.stdout + result.stderr;

      // Should show failures in output
      expect(
        output.includes('[FAIL]') || output.includes('fail') || output.includes('failed')
      ).toBe(true);
    });
  });

  describe('fix suggestions', () => {
    it('should suggest running with --fix when fixable issues exist', async () => {
      // Create structure with fixable issues only
      await writeFile(join(tempDir, 'CLAUDE.md'), '# Test');
      await mkdir(join(tempDir, '.claude', 'rules'), { recursive: true });
      await writeFile(join(tempDir, '.claude', 'rules', 'MUST-test.md'), '# Test');
      // Missing agents and skills

      const result = await runCli('doctor');

      const output = result.stdout + result.stderr;

      // Should suggest --fix
      expect(output.includes('--fix') || output.includes('fix')).toBe(true);
    });
  });

  describe('integration with init', () => {
    it('should pass all checks immediately after init', async () => {
      // Run init
      const initResult = await runCli('init');
      expect(initResult.exitCode).toBe(0);

      // Run doctor
      const doctorResult = await runCli('doctor');

      expect(doctorResult.exitCode).toBe(0);

      const output = doctorResult.stdout;
      // Should not have any failures
      const failCount = (output.match(/\[FAIL\]/gi) || []).length;
      expect(failCount).toBe(0);
    });
  });
});
