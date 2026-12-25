// claude-md-reinject.test.ts — SessionStart: CLAUDE.md re-injection hook (#1617)
//
// The re-injection is opt-in since #2133: runHookScript sets OMCUSTOM_CLAUDEMD_REINJECT=1 unless a
// test overrides it. The default (off) is covered by claude-md-reinject-default-2133.test.ts.
//
// Verifies claude-md-reinject.sh with the body opted in:
//   - re-injects project CLAUDE.md via hookSpecificOutput.additionalContext on SessionStart
//     (the script itself does not filter by source)
//   - stays silent (R023 Conditional-Output Verification positive/negative pair):
//       negative 1: OMCUSTOM_CLAUDEMD_REINJECT=off
//       negative 2: CLAUDE.md absent
//       negative 3: CLAUDE.md exceeds the size guard
//   - always emits valid JSON (R021 v2.1.248 — invalid hook JSON is now surfaced as a hook error)
//
// Each test uses its own unique temp directory (mkdtemp) — no shared fixture path, no
// repository tracked-file manipulation (R009 File-Disjoint / shared-$TMPDIR discipline).

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { envWithoutGit } from '../../helpers/git-env.js';

const SCRIPT = resolve(
  import.meta.dir,
  '../../../templates/.claude/hooks/scripts/claude-md-reinject.sh'
);

interface ScriptResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Copy of process.env without any GIT_-prefixed variable (#1983). Hook scripts call git (for
 * example `git rev-parse --show-toplevel`), so an inherited GIT_DIR or GIT_INDEX_FILE from a
 * parent git context would redirect them to another repository. The strip itself is the shared
 * helper tests/helpers/git-env.ts (`envWithoutGit()`).
 * OMCUSTOM_CLAUDEMD_* is dropped too: an inherited size limit would silence the body.
 */
function inheritedEnvWithoutGit(): NodeJS.ProcessEnv {
  return envWithoutGit({ dropPrefixes: ['OMCUSTOM_CLAUDEMD_'] });
}

/** Run the hook script with a given stdin payload, env, and working directory. */
function runHookScript(
  scriptPath: string,
  stdinInput: string,
  env?: Record<string, string>,
  cwd?: string
): Promise<ScriptResult> {
  return new Promise((resolve_) => {
    // #1770: the script anchors to ${CLAUDE_PROJECT_DIR:-<git toplevel || pwd>}. Scrub the
    // inherited value (set when `bun test` runs inside a Claude Code session or CI) so the
    // fixture cwd is used; a test that wants it passes it explicitly via `env`.
    const { CLAUDE_PROJECT_DIR: _inheritedProjectDir, ...inheritedEnv } = inheritedEnvWithoutGit();
    const childEnv: NodeJS.ProcessEnv = {
      ...inheritedEnv,
      OMCUSTOM_CLAUDEMD_REINJECT: '1',
      ...env,
    };
    const child = spawn('bash', [scriptPath], {
      env: childEnv,
      cwd: cwd ?? tmpdir(),
    });

    let stdout = '';
    let stderr = '';

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });

    child.on('close', (code: number | null) => {
      resolve_({ stdout, stderr, exitCode: code ?? -1 });
    });

    child.stdin.write(stdinInput);
    child.stdin.end();
  });
}

/** Run bash syntax check on the script file. */
function bashSyntaxCheck(scriptPath: string): Promise<{ exitCode: number; stderr: string }> {
  return new Promise((res) => {
    const child = spawn('bash', ['-n', scriptPath]);
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d: string) => {
      stderr += d;
    });
    child.on('close', (code: number | null) => res({ exitCode: code ?? -1, stderr }));
  });
}

function makeSessionStartInput(source: string): string {
  return JSON.stringify({ hook_event_name: 'SessionStart', session_id: 'sess-A', source });
}

/** Extract the additionalContext string, or '' when the hook stayed silent. */
function additionalContextOf(stdout: string): string {
  if (stdout.trim().length === 0) return '';
  const parsed = JSON.parse(stdout) as {
    hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
  };
  return parsed.hookSpecificOutput?.additionalContext ?? '';
}

describe('claude-md-reinject.sh', () => {
  let workDir: string;

  beforeEach(async () => {
    // Unique per-test temp dir — never a shared fixed path (R009 $TMPDIR discipline).
    workDir = await mkdtemp(join(tmpdir(), 'omcc-claude-md-reinject-'));
  });

  afterEach(async () => {
    await rm(workDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it('should pass bash syntax check', async () => {
    const { exitCode, stderr } = await bashSyntaxCheck(SCRIPT);
    expect(exitCode).toBe(0);
    expect(stderr).toBe('');
  });

  // --- POSITIVE ---

  it('should re-inject CLAUDE.md content via hookSpecificOutput.additionalContext on startup', async () => {
    await writeFile(join(workDir, 'CLAUDE.md'), '# Project Rules\n\nSome rule text.\n');
    const result = await runHookScript(SCRIPT, makeSessionStartInput('startup'), {}, workDir);
    expect(result.exitCode).toBe(0);
    const ctx = additionalContextOf(result.stdout);
    expect(ctx).toContain('# Project Rules');
    expect(ctx).toContain('Some rule text.');
  });

  it('should deliver via hookSpecificOutput.additionalContext with hookEventName SessionStart', async () => {
    await writeFile(join(workDir, 'CLAUDE.md'), '# Rules\n');
    const result = await runHookScript(SCRIPT, makeSessionStartInput('startup'), {}, workDir);
    const parsed = JSON.parse(result.stdout) as {
      hookSpecificOutput: { hookEventName: string; additionalContext: string };
    };
    expect(parsed.hookSpecificOutput.hookEventName).toBe('SessionStart');
    expect(parsed.hookSpecificOutput.additionalContext.length).toBeGreaterThan(0);
  });

  it('should fire for every SessionStart source (startup/resume/clear/compact)', async () => {
    await writeFile(join(workDir, 'CLAUDE.md'), '# Rules\n');
    for (const source of ['startup', 'resume', 'clear', 'compact']) {
      const result = await runHookScript(SCRIPT, makeSessionStartInput(source), {}, workDir);
      const ctx = additionalContextOf(result.stdout);
      expect(ctx).toContain('# Rules');
      expect(ctx).toContain(`source: ${source}`);
    }
  });

  it('should never emit a decision field (advisory-only, must not block session start)', async () => {
    await writeFile(join(workDir, 'CLAUDE.md'), '# Rules\n');
    const result = await runHookScript(SCRIPT, makeSessionStartInput('startup'), {}, workDir);
    const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
    expect(parsed.decision).toBeUndefined();
  });

  // --- NEGATIVE CONTROLS (silence is the correct answer) ---

  it('should stay silent when opted out via OMCUSTOM_CLAUDEMD_REINJECT=off', async () => {
    await writeFile(join(workDir, 'CLAUDE.md'), '# Rules\n');
    const result = await runHookScript(
      SCRIPT,
      makeSessionStartInput('startup'),
      { OMCUSTOM_CLAUDEMD_REINJECT: 'off' },
      workDir
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe('');
  });

  it('should stay silent (exit 0, no output) when CLAUDE.md does not exist', async () => {
    // workDir has no CLAUDE.md and is not itself a git repo, so the script's
    // `git rev-parse --show-toplevel || pwd` fallback resolves to workDir.
    const result = await runHookScript(SCRIPT, makeSessionStartInput('startup'), {}, workDir);
    expect(result.exitCode).toBe(0);
    expect(additionalContextOf(result.stdout)).toBe('');
  });

  it('should stay silent when CLAUDE.md exceeds the size guard', async () => {
    const big = 'x'.repeat(2000);
    await writeFile(join(workDir, 'CLAUDE.md'), big);
    const result = await runHookScript(
      SCRIPT,
      makeSessionStartInput('startup'),
      { OMCUSTOM_CLAUDEMD_REINJECT_MAX_BYTES: '1000' },
      workDir
    );
    expect(result.exitCode).toBe(0);
    expect(additionalContextOf(result.stdout)).toBe('');
  });

  it('should still fire when CLAUDE.md is under the size guard boundary', async () => {
    const small = 'y'.repeat(500);
    await writeFile(join(workDir, 'CLAUDE.md'), small);
    const result = await runHookScript(
      SCRIPT,
      makeSessionStartInput('startup'),
      { OMCUSTOM_CLAUDEMD_REINJECT_MAX_BYTES: '1000' },
      workDir
    );
    expect(additionalContextOf(result.stdout)).toContain('y'.repeat(500));
  });

  // --- CLAUDE_PROJECT_DIR root anchoring (#1770, positive/negative pair) ---

  it('should follow CLAUDE_PROJECT_DIR to a different fixture dir than the spawn cwd (positive)', async () => {
    const otherDir = await mkdtemp(join(tmpdir(), 'omcc-claude-md-reinject-other-'));
    try {
      await writeFile(join(workDir, 'CLAUDE.md'), '# Anchored Root Rules\n');
      const result = await runHookScript(
        SCRIPT,
        makeSessionStartInput('startup'),
        { CLAUDE_PROJECT_DIR: workDir },
        otherDir
      );
      expect(result.exitCode).toBe(0);
      expect(additionalContextOf(result.stdout)).toContain('# Anchored Root Rules');
    } finally {
      await rm(otherDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('should ignore a CLAUDE.md in cwd when CLAUDE_PROJECT_DIR points at a dir without one (positive)', async () => {
    const emptyRoot = await mkdtemp(join(tmpdir(), 'omcc-claude-md-reinject-empty-'));
    try {
      await writeFile(join(workDir, 'CLAUDE.md'), '# Cwd Rules\n');
      const result = await runHookScript(
        SCRIPT,
        makeSessionStartInput('startup'),
        { CLAUDE_PROJECT_DIR: emptyRoot },
        workDir
      );
      expect(result.exitCode).toBe(0);
      expect(additionalContextOf(result.stdout)).toBe('');
    } finally {
      await rm(emptyRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('should fall back to cwd (not an inherited CLAUDE_PROJECT_DIR) when the var is unset (negative)', async () => {
    const otherDir = await mkdtemp(join(tmpdir(), 'omcc-claude-md-reinject-other-'));
    const previous = process.env.CLAUDE_PROJECT_DIR;
    process.env.CLAUDE_PROJECT_DIR = workDir; // ambient value the scrub must drop
    try {
      await writeFile(join(workDir, 'CLAUDE.md'), '# Ambient Rules\n');
      const result = await runHookScript(SCRIPT, makeSessionStartInput('startup'), {}, otherDir);
      expect(result.exitCode).toBe(0);
      // otherDir has no CLAUDE.md and is not a git repo -> pwd fallback -> silent.
      expect(additionalContextOf(result.stdout)).toBe('');
    } finally {
      if (previous === undefined) {
        delete process.env.CLAUDE_PROJECT_DIR;
      } else {
        process.env.CLAUDE_PROJECT_DIR = previous;
      }
      await rm(otherDir, { recursive: true, force: true }).catch(() => undefined);
    }
  });

  it('documents manual monorepo anchoring with a Git-root stub control (B-L1)', async () => {
    const packageDir = join(workDir, 'packages', 'fixture');
    const binDir = join(workDir, 'bin');
    const ownedScript = join(workDir, 'claude-md-reinject.sh');
    await mkdir(packageDir, { recursive: true });
    await mkdir(binDir);
    await copyFile(SCRIPT, ownedScript);
    await writeFile(join(workDir, 'CLAUDE.md'), '# Repository Root Rules\n');
    await writeFile(join(packageDir, 'CLAUDE.md'), '# Package Rules\n');
    const gitStub = join(binDir, 'git');
    await writeFile(
      gitStub,
      `${[
        '#!/bin/bash',
        'if [ "$#" -eq 2 ] && [ "$1" = rev-parse ] && [ "$2" = --show-toplevel ]; then',
        '  printf "%s\\n" "$OMCC_GIT_FIXTURE_ROOT"',
        'else',
        '  exit 9',
        'fi',
      ].join('\n')}\n`
    );
    await chmod(gitStub, 0o700);
    const stubEnv = {
      PATH: `${binDir}:${process.env.PATH ?? ''}`,
      OMCC_GIT_FIXTURE_ROOT: workDir,
    };
    // This deterministic stub exercises branch selection, not real Git discovery.
    const cases: Array<{
      cwd: string;
      env: Record<string, string>;
      expected: string;
      excluded: string;
    }> = [
      {
        cwd: workDir,
        env: {},
        expected: '# Repository Root Rules',
        excluded: '# Package Rules',
      },
      {
        cwd: packageDir,
        env: {},
        expected: '# Repository Root Rules',
        excluded: '# Package Rules',
      },
      {
        cwd: packageDir,
        env: { CLAUDE_PROJECT_DIR: '' },
        expected: '# Repository Root Rules',
        excluded: '# Package Rules',
      },
      {
        cwd: packageDir,
        env: { CLAUDE_PROJECT_DIR: packageDir },
        expected: '# Package Rules',
        excluded: '# Repository Root Rules',
      },
    ];
    for (const fixture of cases) {
      const result = await runHookScript(
        ownedScript,
        makeSessionStartInput('compact'),
        { ...stubEnv, ...fixture.env },
        fixture.cwd
      );
      expect(result.exitCode).toBe(0);
      expect(additionalContextOf(result.stdout)).toContain(fixture.expected);
      expect(additionalContextOf(result.stdout)).not.toContain(fixture.excluded);
    }
  });

  it('keeps invalid nonempty anchors authoritative against a valid root control (B-L2)', async () => {
    const ownedScript = join(workDir, 'claude-md-reinject.sh');
    const fileAnchor = join(workDir, 'anchor-file');
    await copyFile(SCRIPT, ownedScript);
    await writeFile(join(workDir, 'CLAUDE.md'), '# Valid Cwd Rules\n');
    await writeFile(fileAnchor, 'owned file, not a directory\n');
    for (const invalidAnchor of [join(workDir, 'missing-directory'), fileAnchor]) {
      const result = await runHookScript(
        ownedScript,
        makeSessionStartInput('compact'),
        { CLAUDE_PROJECT_DIR: invalidAnchor },
        workDir
      );
      // A valid cwd cannot override a nonempty invalid anchor: no fallback.
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('');
    }
    const validRoot = await runHookScript(
      ownedScript,
      makeSessionStartInput('compact'),
      { CLAUDE_PROJECT_DIR: workDir },
      workDir
    );
    expect(validRoot.exitCode).toBe(0);
    expect(additionalContextOf(validRoot.stdout)).toContain('# Valid Cwd Rules');
  });

  // --- JSON validity (R021 v2.1.248 — invalid hook JSON now surfaces as a hook error) ---

  it('should always emit valid JSON when it fires', async () => {
    await writeFile(join(workDir, 'CLAUDE.md'), '# Rules with "quotes" and \\backslashes\\\n');
    const result = await runHookScript(SCRIPT, makeSessionStartInput('startup'), {}, workDir);
    expect(() => JSON.parse(result.stdout)).not.toThrow();
  });

  it('should produce valid JSON output even with special characters in CLAUDE.md', async () => {
    const tricky = '# Rules\n\n`code` and $vars and \n newlines \t tabs and 한국어 텍스트\n';
    await writeFile(join(workDir, 'CLAUDE.md'), tricky);
    const result = await runHookScript(SCRIPT, makeSessionStartInput('compact'), {}, workDir);
    const parsed = JSON.parse(result.stdout) as {
      hookSpecificOutput: { additionalContext: string };
    };
    expect(parsed.hookSpecificOutput.additionalContext).toContain('한국어 텍스트');
  });
});
