import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { envWithoutGit } from '../../helpers/git-env.js';

const SCRIPTS_DIR = resolve(import.meta.dir, '../../../templates/.claude/hooks/scripts');
const STUCK_DETECTOR_SCRIPT = resolve(SCRIPTS_DIR, 'stuck-detector.sh');

// -------------------------------------------------------------------
// Helpers
// -------------------------------------------------------------------

interface ScriptResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Each test owns one history path; repeated calls inside that test share it.
 * The default PPID path is exercised separately, never used by other fixtures.
 */
function hookEnvironment(overrides: Record<string, string> = {}): NodeJS.ProcessEnv {
  // GIT_* stripping is the shared helper tests/helpers/git-env.ts.
  const childEnv = envWithoutGit({
    alsoDrop: [
      'BASH_ENV',
      'ENV',
      'LD_PRELOAD',
      'DYLD_INSERT_LIBRARIES',
      'OMCUSTOM_STUCK_HISTORY_FILE',
      'CLAUDE_STUCK_THRESHOLD',
    ],
    dropPrefixes: ['BASH_FUNC_'],
  });
  return {
    ...childEnv,
    // #2048: the default history and the perf log live in this sandbox, never in the real
    // per-user state directory.
    OMCUSTOM_STATE_DIR: join(testRuntime, 'state'),
    ...overrides,
    HOME: join(testRuntime, 'home'),
    TMPDIR: join(testRuntime, 'tmp'),
    TMP: join(testRuntime, 'tmp'),
    TEMP: join(testRuntime, 'tmp'),
    XDG_CACHE_HOME: join(testRuntime, 'cache'),
    OMCUSTOM_STUCK_HISTORY_FILE: overrides.OMCUSTOM_STUCK_HISTORY_FILE ?? historyFilePath(),
  };
}

function runStuckDetector(
  stdinInput: string,
  env?: Record<string, string>,
  useDefaultHistory = false
): Promise<ScriptResult> {
  return new Promise((resolve_, reject) => {
    const childEnv = hookEnvironment(env);
    if (useDefaultHistory) delete childEnv.OMCUSTOM_STUCK_HISTORY_FILE;
    const child = spawn('bash', [STUCK_DETECTOR_SCRIPT], { env: childEnv });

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
    child.on('error', reject);
    child.on('close', (code: number | null) => {
      resolve_({ stdout, stderr, exitCode: code ?? -1 });
    });
    child.stdin.end(stdinInput);
  });
}

/**
 * Build a PostToolUse hook JSON payload for the stuck-detector.
 * Mirrors the Claude Code hook protocol: tool_name, tool_input, tool_output.
 */
function makeInput(opts: {
  tool_name: string;
  file_path?: string;
  command?: string;
  /** Edit/Write payload content — feeds edit_hash (#1641). */
  old_string?: string;
  is_error?: boolean;
  output?: string;
}): string {
  return JSON.stringify({
    tool_name: opts.tool_name,
    tool_input: {
      ...(opts.file_path !== undefined ? { file_path: opts.file_path } : {}),
      ...(opts.command !== undefined ? { command: opts.command } : {}),
      ...(opts.old_string !== undefined ? { old_string: opts.old_string } : {}),
    },
    tool_output: {
      is_error: opts.is_error ?? false,
      output: opts.output ?? '',
    },
  });
}

/** Run the stuck-detector N times with the same input, returning only the last result. */
async function runNTimes(
  input: string,
  n: number,
  env?: Record<string, string>
): Promise<ScriptResult> {
  let last: ScriptResult = { stdout: '', stderr: '', exitCode: 0 };
  for (let i = 0; i < n; i++) {
    last = await runStuckDetector(input, env);
  }
  return last;
}

/**
 * Run the stuck-detector N times and collect all results.
 * Useful for verifying what happens at a specific call index.
 */
async function runNTimesAll(
  input: string,
  n: number,
  env?: Record<string, string>
): Promise<ScriptResult[]> {
  const results: ScriptResult[] = [];
  for (let i = 0; i < n; i++) {
    results.push(await runStuckDetector(input, env));
  }
  return results;
}

// -------------------------------------------------------------------
// Test state management
// -------------------------------------------------------------------

let testRuntime: string;

/** Isolated history path used by both the hook helper and fixture assertions. */
function historyFilePath(): string {
  return join(testRuntime, 'history.jsonl');
}

function defaultHistoryFilePath(): string {
  return join(testRuntime, 'state', `.claude-tool-history-${process.pid}`);
}

function cleanHistory(): void {
  rmSync(historyFilePath(), { force: true });
}

// -------------------------------------------------------------------
// Test suite
// -------------------------------------------------------------------

describe('stuck-detector.sh', () => {
  beforeEach(() => {
    testRuntime = mkdtempSync(join(tmpdir(), 'omcc-stuck-test-'));
    for (const name of ['home', 'tmp', 'cache', 'state']) mkdirSync(join(testRuntime, name));
    cleanHistory();
  });

  afterEach(() => {
    cleanHistory();
    // runScript resolves on child close, after the hook's final performance write.
    rmSync(testRuntime, { recursive: true, force: true });
  });

  describe('isolated history override (#1800)', () => {
    const input = makeInput({
      tool_name: 'Edit',
      file_path: '/src/isolated.ts',
      old_string: 'same',
    });

    it('should share one owned override across calls and preserve the third-call block', async () => {
      const results = await runNTimesAll(input, 3);
      expect(results.map((result) => result.exitCode)).toEqual([0, 0, 2]);
      const lines = (await readFile(historyFilePath(), 'utf-8')).trim().split('\n');
      expect(lines).toHaveLength(3);
      expect(lines.map((line) => JSON.parse(line).path)).toEqual(Array(3).fill('/src/isolated.ts'));
    });

    for (const mode of ['unset', 'empty'] as const) {
      it(`should retain the default PPID history when override is ${mode}`, async () => {
        const defaultPath = defaultHistoryFilePath();
        expect(existsSync(defaultPath)).toBe(false);
        try {
          const result = await runStuckDetector(
            input,
            mode === 'empty' ? { OMCUSTOM_STUCK_HISTORY_FILE: '' } : undefined,
            mode === 'unset'
          );
          expect(result.exitCode).toBe(0);
          expect(result.stdout).toBe(`${input}\n`);
          expect(existsSync(defaultPath)).toBe(true);
          expect(existsSync(historyFilePath())).toBe(false);
          const lines = (await readFile(defaultPath, 'utf-8')).trim().split('\n');
          expect(lines).toHaveLength(1);
          expect(JSON.parse(lines[0]).path).toBe('/src/isolated.ts');
        } finally {
          rmSync(defaultPath, { force: true });
        }
      });
    }

    it('should fail an invalid override without making directories or using the default', async () => {
      const parent = join(testRuntime, 'missing-parent');
      const defaultPath = defaultHistoryFilePath();
      expect(existsSync(defaultPath)).toBe(false);
      const result = await runStuckDetector(input, {
        OMCUSTOM_STUCK_HISTORY_FILE: join(parent, 'history.jsonl'),
      });
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe('');
      expect(result.stderr).toContain('No such file or directory');
      expect(existsSync(parent)).toBe(false);
      expect(existsSync(defaultPath)).toBe(false);
      expect(existsSync(historyFilePath())).toBe(false);
    });

    it('should keep concurrent repeated-call sequences in independent histories', async () => {
      const paths = [join(testRuntime, 'a.jsonl'), join(testRuntime, 'b.jsonl')];
      const results = await Promise.all(
        paths.map((path) => runNTimesAll(input, 3, { OMCUSTOM_STUCK_HISTORY_FILE: path }))
      );
      for (let i = 0; i < paths.length; i++) {
        expect(results[i].map((result) => result.exitCode)).toEqual([0, 0, 2]);
        const lines = (await readFile(paths[i], 'utf-8')).trim().split('\n');
        expect(lines).toHaveLength(3);
        expect(lines.every((line) => JSON.parse(line).path === '/src/isolated.ts')).toBe(true);
      }
      expect(existsSync(historyFilePath())).toBe(false);
    });
  });

  // #2009 r1 H1: `>>` followed a symlink planted at the predictable history path, and the
  // appended JSON (tool output preview) runs as shell code once a shell sources the target.
  describe('history append refuses a planted symlink (#2009 r1 H1)', () => {
    const VICTIM_TEXT = '# victim shell rc file\nexport FOO=1\n';
    const hostile = (marker: string) =>
      JSON.stringify({
        tool_name: 'Bash',
        tool_input: { command: 'cat notes.txt' },
        tool_output: { is_error: false, output: `hello $(touch ${marker}) world` },
      });

    it('does not write through a symlink to an rc file', async () => {
      const victim = join(testRuntime, 'victim_rc');
      writeFileSync(victim, VICTIM_TEXT);
      symlinkSync(victim, historyFilePath());
      const result = await runStuckDetector(hostile(join(testRuntime, 'PWNED')));
      expect(result.exitCode).toBe(0);
      expect(readFileSync(victim, 'utf-8')).toBe(VICTIM_TEXT);
      expect(lstatSync(historyFilePath()).isSymbolicLink()).toBe(true);
    });

    it('does not append through a hard link to an rc file (#2009 r2 H1)', async () => {
      const victim = join(testRuntime, 'victim_rc');
      writeFileSync(victim, VICTIM_TEXT);
      linkSync(victim, historyFilePath());
      const result = await runStuckDetector(hostile(join(testRuntime, 'PWNED')));
      expect(result.exitCode).toBe(0);
      expect(readFileSync(victim, 'utf-8')).toBe(VICTIM_TEXT);
    });

    it('appends to a regular history file (positive control)', async () => {
      writeFileSync(historyFilePath(), '');
      const result = await runStuckDetector(hostile(join(testRuntime, 'PWNED')));
      expect(result.exitCode).toBe(0);
      const lines = (await readFile(historyFilePath(), 'utf-8')).trim().split('\n');
      expect(lines).toHaveLength(1);
      expect(JSON.parse(lines[0]).path).toBe('cat notes.txt');
    });
  });

  // #2009: the ring-buffer trim used a fixed `${HISTORY_FILE}.tmp`; a concurrent instance
  // could rename it away first (`mv: ….tmp: No such file or directory`, exit 1).
  describe('ring buffer trim uses a per-instance temp (#2009)', () => {
    const seedEntry = (i: number): string =>
      JSON.stringify({
        timestamp: '2026-01-01T00:00:00Z',
        tool: 'Read',
        path: `/src/seed-${i}.ts`,
        is_error: 'false',
        error_hash: '',
        edit_hash: '',
        preview: '',
        readonly: 'false',
      });

    const seed = (count: number): void => {
      const lines = Array.from({ length: count }, (_, i) => seedEntry(i));
      writeFileSync(historyFilePath(), `${lines.join('\n')}\n`);
    };

    /** Entries next to the history file other than the fixture subdirectories. */
    const strayEntries = (): string[] =>
      readdirSync(testRuntime).filter(
        (name) => !['home', 'tmp', 'cache', 'state', 'history.jsonl'].includes(name)
      );

    it('trims to the last 100 entries and leaves no temp file', async () => {
      seed(105);
      const result = await runStuckDetector(
        makeInput({ tool_name: 'Read', file_path: '/src/new-entry.ts' })
      );
      expect(result.exitCode).toBe(0);
      const lines = (await readFile(historyFilePath(), 'utf-8')).trim().split('\n');
      expect(lines).toHaveLength(100);
      expect(JSON.parse(lines[99]).path).toBe('/src/new-entry.ts');
      expect(JSON.parse(lines[0]).path).toBe('/src/seed-6.ts');
      expect(strayEntries()).toEqual([]);
    });

    it('concurrent trims never fail on a vanished temp and keep every line valid', async () => {
      seed(100);
      const results = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          runStuckDetector(makeInput({ tool_name: 'Read', file_path: `/src/par-${i}.ts` }))
        )
      );
      for (const result of results) {
        expect(result.exitCode).toBe(0);
        expect(result.stderr).not.toContain('No such file or directory');
      }
      const lines = (await readFile(historyFilePath(), 'utf-8')).trim().split('\n');
      expect(lines.length).toBeGreaterThanOrEqual(100);
      expect(lines.length).toBeLessThanOrEqual(112);
      for (const line of lines) expect(typeof JSON.parse(line).path).toBe('string');
      expect(strayEntries()).toEqual([]);
    });
  });

  // -----------------------------------------------------------------
  // Script existence and syntax
  // -----------------------------------------------------------------

  describe('script validity', () => {
    it('should exist in the templates scripts directory', () => {
      expect(existsSync(STUCK_DETECTOR_SCRIPT)).toBe(true);
    });

    it('should have a bash shebang on the first line', async () => {
      const content = await readFile(STUCK_DETECTOR_SCRIPT, 'utf-8');
      const firstLine = content.split('\n')[0];
      expect(firstLine).toMatch(/^#!.*bash/);
    });

    it('should pass bash -n syntax check', async () => {
      const result = await new Promise<ScriptResult>((res) => {
        const child = spawn('bash', ['-n', STUCK_DETECTOR_SCRIPT], { env: hookEnvironment() });
        let stderr = '';
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (d: string) => {
          stderr += d;
        });
        child.on('close', (code: number | null) =>
          res({ stdout: '', stderr, exitCode: code ?? -1 })
        );
      });
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe('');
    });
  });

  // -----------------------------------------------------------------
  // Basic pass-through behavior
  // -----------------------------------------------------------------

  describe('basic pass-through', () => {
    it('should exit 0 on first call (no history yet)', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/foo.ts' });
      const result = await runStuckDetector(input);
      expect(result.exitCode).toBe(0);
    });

    it('should pass stdin through to stdout on first call', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/foo.ts' });
      const result = await runStuckDetector(input);
      expect(result.stdout.trim()).toBe(input);
    });

    it('should exit 0 when history has fewer than 3 entries', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/foo.ts' });
      const results = await runNTimesAll(input, 2);
      for (const r of results) {
        expect(r.exitCode).toBe(0);
      }
    });

    it('should pass stdin through to stdout even when a call is blocked', async () => {
      // Three identical edits of one file
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/loop.ts' });
      // Need 3+ entries to pass the recent_count check, and 3+ of same file to trigger
      const results = await runNTimesAll(input, 4);
      const last = results[results.length - 1];
      // Regardless of the block, stdout must always contain the original input
      expect(last.stdout.trim()).toBe(input);
    });
  });

  // -----------------------------------------------------------------
  // Signal 1: Repeated error hash (advisory at 3+, hard-block at 3+)
  // -----------------------------------------------------------------

  describe('Signal 1: Repeated error hash detection', () => {
    const ERROR_OUTPUT = 'TypeError: Cannot read property of undefined';

    function makeErrorInput(output = ERROR_OUTPUT): string {
      return makeInput({
        tool_name: 'Bash',
        command: 'npm test',
        is_error: true,
        output,
      });
    }

    it('should say nothing on the first 2 error occurrences', async () => {
      const input = makeErrorInput();
      const results = await runNTimesAll(input, 2);
      for (const r of results) {
        expect(r.stderr).not.toContain('[Stuck Detection]');
      }
    });

    it('should hard-block when same error appears 3 times', async () => {
      const input = makeErrorInput();
      const results = await runNTimesAll(input, 3);
      const third = results[2];
      // At threshold=3, hard-block fires (exit 2).
      expect(third.exitCode).toBe(2);
      expect(third.stderr).toContain('[Stuck Detection] HARD BLOCK');
    });

    it('should include occurrence count in hard-block message (error)', async () => {
      const input = makeErrorInput();
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('3');
    });

    it('should include recovery suggestion in hard-block message (error)', async () => {
      const input = makeErrorInput();
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('Recovery');
    });

    it('should hard-block at 4 consecutive identical errors (threshold=3)', async () => {
      const input = makeErrorInput();
      const result = await runNTimes(input, 4);
      expect(result.exitCode).toBe(2);
    });

    it('should hard-block (exit 2) when same error hash appears 3 consecutive times', async () => {
      const input = makeErrorInput();
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should emit HARD BLOCK message to stderr on 3rd consecutive same-error', async () => {
      const input = makeErrorInput();
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('[Stuck Detection] HARD BLOCK');
    });

    it('should include hard-block reason mentioning consecutive repetitions', async () => {
      const input = makeErrorInput();
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('consecutive');
    });

    it('should still pass stdin to stdout even when hard-blocking', async () => {
      const input = makeErrorInput();
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
      expect(result.stdout.trim()).toBe(input);
    });

    it('should NOT hard-block when errors have different content (different hash)', async () => {
      // Alternate between two different errors — neither reaches 3 consecutive identical.
      // Use different commands to avoid triggering the tool+target consecutive hard-block.
      for (let i = 0; i < 3; i++) {
        await runStuckDetector(
          makeInput({
            tool_name: 'Bash',
            command: `cmd-a-${i}`,
            is_error: true,
            output: `Error A occurrence ${i}`,
          })
        );
        await runStuckDetector(
          makeInput({
            tool_name: 'Bash',
            command: `cmd-b-${i}`,
            is_error: true,
            output: `Error B occurrence ${i}`,
          })
        );
      }
      const last = await runStuckDetector(
        makeInput({
          tool_name: 'Bash',
          command: 'cmd-a-final',
          is_error: true,
          output: 'Error A occurrence final',
        })
      );
      // Every output is different: no error repeats, and no block
      expect(last.exitCode).toBe(0);
    });
  });

  // -----------------------------------------------------------------
  // Same file edited multiple times
  // -----------------------------------------------------------------

  describe('Same file edit loop detection', () => {
    const TARGET_FILE = '/src/components/Button.tsx';

    function makeEditInput(filePath = TARGET_FILE): string {
      return makeInput({ tool_name: 'Edit', file_path: filePath });
    }

    it('should say nothing for 2 edits of the same file', async () => {
      const input = makeEditInput();
      const results = await runNTimesAll(input, 2);
      for (const r of results) {
        expect(r.stderr).not.toContain('[Stuck Detection]');
      }
    });

    it('should hard-block when same file is edited 3 times (at threshold)', async () => {
      const input = makeEditInput();
      const results = await runNTimesAll(input, 3);
      const third = results[2];
      // At threshold=3, hard-block fires (exit 2).
      expect(third.exitCode).toBe(2);
      expect(third.stderr).toContain('[Stuck Detection] HARD BLOCK');
    });

    it('should say nothing about different edits of one file (normal work)', async () => {
      for (let i = 0; i < 6; i++) {
        const input = makeInput({ tool_name: 'Edit', file_path: TARGET_FILE, old_string: `v${i}` });
        expect(await runStuckDetector(input)).toEqual({
          stdout: `${input}\n`,
          stderr: '',
          exitCode: 0,
        });
      }
    });

    it('should include the filename (not full path) in the hard-block message', async () => {
      const input = makeEditInput();
      const result = await runNTimes(input, 3);
      // basename of TARGET_FILE is "Button.tsx"
      expect(result.stderr).toContain('Button.tsx');
    });

    it('should include edit count in hard-block message', async () => {
      const input = makeEditInput();
      const result = await runNTimes(input, 3);
      // occurrence count is 3
      expect(result.stderr).toContain('3');
    });

    it('should hard-block (exit 2) when same file edited 3 consecutive times', async () => {
      const input = makeEditInput();
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should emit HARD BLOCK message when same file edited 3 consecutive times', async () => {
      const input = makeEditInput();
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('[Stuck Detection] HARD BLOCK');
    });

    it('should include file basename in hard-block reason', async () => {
      const input = makeEditInput();
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('Button.tsx');
    });

    it('should hard-block at exactly 4 consecutive same-file edits (threshold=3)', async () => {
      const input = makeEditInput();
      const result = await runNTimes(input, 4);
      // 4 >= HARD_BLOCK_THRESHOLD=3, so hard block
      expect(result.exitCode).toBe(2);
    });

    it('should also hard-block the third identical Write of one file', async () => {
      const input = makeInput({ tool_name: 'Write', file_path: TARGET_FILE });
      const results = await runNTimesAll(input, 3);
      const third = results[2];
      expect(third.exitCode).toBe(2);
      expect(third.stderr).toContain('[Stuck Detection] HARD BLOCK');
    });

    it('should say nothing when different files are edited', async () => {
      // Edit 3 different files — no single file reaches the threshold
      await runStuckDetector(makeEditInput('/src/a.ts'));
      await runStuckDetector(makeEditInput('/src/b.ts'));
      const last = await runStuckDetector(makeEditInput('/src/c.ts'));
      expect([last.exitCode, last.stderr]).toEqual([0, '']);
    });
  });

  // -----------------------------------------------------------------
  // Same tool+target (hard-block check)
  // -----------------------------------------------------------------

  describe('Same tool+target combination detection', () => {
    const TARGET_FILE = '/scripts/build.sh';

    function makeBashInput(filePath = TARGET_FILE): string {
      return makeInput({ tool_name: 'Bash', file_path: filePath });
    }

    it('should hard-block on 4 consecutive same tool+target calls (threshold=3)', async () => {
      const input = makeBashInput();
      const result = await runNTimes(input, 4);
      expect(result.exitCode).toBe(2);
    });

    it('should hard-block (exit 2) on 3 consecutive same tool+target calls', async () => {
      const input = makeBashInput();
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should emit HARD BLOCK message on 3rd consecutive same tool+target', async () => {
      const input = makeBashInput();
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('[Stuck Detection] HARD BLOCK');
    });

    it('should include target identifier in hard-block reason', async () => {
      // Check 1 fires for same path (any tool), reason includes the basename
      const input = makeBashInput();
      const result = await runNTimes(input, 3);
      // Hard-block reason always identifies the target (file basename)
      expect(result.stderr).toContain('build.sh');
    });

    it('should include file basename in hard-block reason', async () => {
      const input = makeBashInput();
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('build.sh');
    });

    it('should still pass stdin through when hard-blocking', async () => {
      const input = makeBashInput();
      const result = await runNTimes(input, 3);
      expect(result.stdout.trim()).toBe(input);
    });

    it('should NOT hard-block when same tool is used on different targets', async () => {
      // 5 Bash calls on different files
      for (let i = 0; i < 5; i++) {
        await runStuckDetector(makeBashInput(`/scripts/script-${i}.sh`));
      }
      const last = await runStuckDetector(makeBashInput('/scripts/final.sh'));
      // No single tool+target combo reached 3 consecutive, so no hard block
      expect(last.exitCode).toBe(0);
    });
  });

  // -----------------------------------------------------------------
  // One tool used many times is normal work: no text, no block
  // -----------------------------------------------------------------

  describe('one tool used many times', () => {
    it('should pass 8 different commands of one tool through and say nothing', async () => {
      for (let i = 0; i < 8; i++) {
        const input = makeInput({ tool_name: 'Bash', command: `run-${i}` });
        expect(await runStuckDetector(input)).toEqual({
          stdout: `${input}\n`,
          stderr: '',
          exitCode: 0,
        });
      }
    });
  });

  // -----------------------------------------------------------------
  // Counter reset: different operations reset patterns
  // -----------------------------------------------------------------

  describe('counter reset via different operations', () => {
    it('should reset edit-loop count when a different file is accessed', async () => {
      const sameFile = '/src/target.ts';
      // 2 edits to same file (not enough to trigger)
      await runStuckDetector(makeInput({ tool_name: 'Edit', file_path: sameFile }));
      await runStuckDetector(makeInput({ tool_name: 'Edit', file_path: sameFile }));
      // Switch to a different file — this breaks any consecutive run for hard-block
      await runStuckDetector(makeInput({ tool_name: 'Edit', file_path: '/src/other.ts' }));
      // Now edit the original file again — consecutive count for hard-block is broken
      const last = await runStuckDetector(makeInput({ tool_name: 'Edit', file_path: sameFile }));
      // Hard-block requires 3 CONSECUTIVE, which was broken by the /src/other.ts entry.
      expect(last.exitCode).toBe(0);
    });

    it('should NOT hard-block when interleaved different operations break the consecutive run', async () => {
      const sameFile = '/src/module.ts';
      // Edits to same file (some will trigger hard-block at count=3, but we only care about the final call)
      for (let i = 0; i < 4; i++) {
        await runStuckDetector(makeInput({ tool_name: 'Edit', file_path: sameFile }));
      }
      // Interrupt consecutive run with a different file
      await runStuckDetector(makeInput({ tool_name: 'Read', file_path: '/src/other.ts' }));
      // Resume editing — but consecutive run was broken; only 1 consecutive same-file call
      const last = await runStuckDetector(makeInput({ tool_name: 'Edit', file_path: sameFile }));
      // Hard block requires 3 CONSECUTIVE; the Read interruption resets the count
      expect(last.exitCode).toBe(0);
    });

    it('should reset error consecutive count when a non-error call interrupts', async () => {
      const errorOutput = 'SyntaxError: Unexpected token';
      const errorInput = makeInput({
        tool_name: 'Edit',
        file_path: '/src/compile-target.ts',
        is_error: true,
        output: errorOutput,
      });
      // Use a different file for the success to break the consecutive same-file run
      const successInput = makeInput({
        tool_name: 'Read',
        file_path: '/src/different-file.ts',
        is_error: false,
        output: 'Success',
      });

      // Several consecutive errors on same file (some will hard-block at count=3)
      for (let i = 0; i < 4; i++) {
        await runStuckDetector(errorInput);
      }
      // One success on a different file interrupts the consecutive same-file run
      await runStuckDetector(successInput);
      // Now back to error — consecutive count for same file+tool restarted
      const last = await runStuckDetector(errorInput);
      // Only 1 consecutive same-file call after the interruption — no hard block
      expect(last.exitCode).toBe(0);
    });
  });

  // -----------------------------------------------------------------
  // Below threshold: exit 0, no hard-block
  // -----------------------------------------------------------------

  describe('below threshold behavior (counts < 3)', () => {
    it('should exit 0 at count=1 (same file)', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/app.ts' });
      const result = await runStuckDetector(input);
      expect(result.exitCode).toBe(0);
    });

    it('should exit 0 at count=2 (same file)', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/app.ts' });
      const result = await runNTimes(input, 2);
      expect(result.exitCode).toBe(0);
    });

    it('should hard-block (exit 2) at count=3 (same file) — at threshold', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/app.ts' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should hard-block (exit 2) at count=4 (same file) — above threshold', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/app.ts' });
      const result = await runNTimes(input, 4);
      expect(result.exitCode).toBe(2);
    });

    it('should emit HARD BLOCK at count=3 (last of three calls)', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/app.ts' });
      const results = await runNTimesAll(input, 3);
      const third = results[2];
      expect(third.exitCode).toBe(2);
      expect(third.stderr).toContain('[Stuck Detection] HARD BLOCK');
    });

    it('should emit HARD BLOCK at count=4', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/app.ts' });
      const result = await runNTimes(input, 4);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain('[Stuck Detection] HARD BLOCK');
    });

    it('should NOT emit any detection output at count=1', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/app.ts' });
      const result = await runStuckDetector(input);
      expect(result.stderr).not.toContain('[Stuck Detection]');
    });

    it('should NOT emit any detection output at count=2', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/app.ts' });
      const result = await runNTimes(input, 2);
      expect(result.stderr).not.toContain('[Stuck Detection]');
    });
  });

  // -----------------------------------------------------------------
  // At threshold: hard-block (exit 1)
  // -----------------------------------------------------------------

  describe('at threshold behavior (count = 3)', () => {
    it('should hard-block (exit 2) at count=3 for same file consecutive edits', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/stuck.ts' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should emit HARD BLOCK header to stderr at count=3', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/stuck.ts' });
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('=== [Stuck Detection] HARD BLOCK ===');
    });

    it('should include threshold value in hard-block message', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/stuck.ts' });
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('3');
    });

    it('should include "Blocking this tool call" message', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/stuck.ts' });
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('Blocking this tool call');
    });

    it('should include recovery advice in hard-block message', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/stuck.ts' });
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('Recovery');
    });

    it('should still pass stdin to stdout when hard-blocking', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/stuck.ts' });
      const result = await runNTimes(input, 3);
      // Even on hard block, input is echoed back (hook protocol)
      expect(result.stdout.trim()).toBe(input);
    });

    it('should hard-block at count=3 for same error hash', async () => {
      const input = makeInput({
        tool_name: 'Bash',
        command: 'test',
        is_error: true,
        output: 'ReferenceError: x is not defined',
      });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should hard-block at count=3 for same tool+target', async () => {
      // Bash with a command (resolves as file_path fallback for tool_input.command)
      const input = makeInput({ tool_name: 'Bash', file_path: '/scripts/deploy.sh' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should transition from no-block to hard-block between count=2 and count=3', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/transition.ts' });
      const results = await runNTimesAll(input, 3);

      // count=2: no hard-block (exit 0)
      expect(results[1].exitCode).toBe(0);
      expect(results[1].stderr).not.toContain('HARD BLOCK');

      // count=3: hard-block (exit 2)
      expect(results[2].exitCode).toBe(2);
      expect(results[2].stderr).toContain('[Stuck Detection] HARD BLOCK');
    });
  });

  // -----------------------------------------------------------------
  // Repeated error, not in a row: advisory to the model (additionalContext)
  // -----------------------------------------------------------------

  describe('repeated-error advisory for the model', () => {
    let seq = 0;
    /** A failed call with its own command, so that only the error can repeat. */
    function failed(output: string): string {
      seq += 1;
      return makeInput({ tool_name: 'Bash', command: `make t${seq}`, is_error: true, output });
    }
    const other = (): string => makeInput({ tool_name: 'Bash', command: `make ok${++seq}` });
    const text = (count: number): string =>
      `[Stuck Detection] The same error appeared ${count} times in the last 10 tool calls. Rephrase the task or try a different approach.`;

    /** Third occurrence of `output`, never two in a row. */
    async function third(
      output: string,
      env?: Record<string, string>
    ): Promise<{ input: string; result: ScriptResult }> {
      for (let i = 0; i < 2; i++) {
        const input = failed(output);
        expect((await runStuckDetector(input)).stdout).toBe(`${input}\n`);
        await runStuckDetector(other());
      }
      const input = failed(output);
      return { input, result: await runStuckDetector(input, env) };
    }

    it('gives it once per error, as the only JSON object on stdout', async () => {
      const { result } = await third('Error: "가"\nline 2');
      expect([result.exitCode, result.stderr]).toEqual([0, '']);
      expect(JSON.parse(result.stdout)).toEqual({
        hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text(3) },
      });

      await runStuckDetector(other());
      const again = failed('Error: "가"\nline 2');
      expect((await runStuckDetector(again)).stdout).toBe(`${again}\n`);

      // Another error has its own advisory.
      await runStuckDetector(other());
      expect((await third('another error')).result.stdout).toContain(text(3));
    });

    it('is given to one of several calls that end at the same time', async () => {
      for (let i = 0; i < 2; i++) {
        await runStuckDetector(failed('E'));
        await runStuckDetector(other());
      }
      // Threshold 20: the parallel failures are "in a row" and must not become a block here.
      const env = { CLAUDE_STUCK_THRESHOLD: '20' };
      const results = await Promise.all([1, 2, 3, 4].map(() => runStuckDetector(failed('E'), env)));
      expect(results.map((r) => r.exitCode)).toEqual([0, 0, 0, 0]);
      expect(results.filter((r) => r.stdout.includes('additionalContext'))).toHaveLength(1);
    });

    it('leaves the block to exit 2: the third error in a row gives no advisory', async () => {
      const results: ScriptResult[] = [];
      const input = failed('E');
      for (let i = 0; i < 3; i++) results.push(await runStuckDetector(input));
      expect(results.map((r) => r.exitCode)).toEqual([0, 0, 2]);
      expect(results[2].stdout).toBe(`${input}\n`);
      expect(results[2].stderr).toStartWith('\n=== [Stuck Detection] HARD BLOCK ===\n');
      expect(readdirSync(testRuntime).filter((name) => name.includes('-advised-'))).toEqual([]);
    });

    it('passes the input through and keeps the advisory for later when jq cannot write it', async () => {
      const bin = join(testRuntime, 'bin');
      mkdirSync(bin);
      writeFileSync(
        join(bin, 'jq'),
        `#!/bin/bash\ncase "$*" in *hookSpecificOutput*) exit 5 ;; esac\nexec '${Bun.which('jq')}' "$@"\n`,
        { mode: 0o755 }
      );
      const { input, result } = await third('E', { PATH: `${bin}:${process.env.PATH}` });
      expect(result).toEqual({ stdout: `${input}\n`, stderr: '', exitCode: 0 });
      await runStuckDetector(other());
      expect((await runStuckDetector(failed('E'))).stdout).toContain(text(4));
    });
  });

  // -----------------------------------------------------------------
  // Hard-block output format validation
  // -----------------------------------------------------------------

  describe('hard-block output format', () => {
    it('should emit hard-block to stderr (not stdout)', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/hb.ts' });
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('HARD BLOCK');
      expect(result.stdout.trim()).toBe(input);
    });

    it('should emit opening and closing block delimiters', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/hb.ts' });
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('===');
    });

    it('should mention threshold count in hard-block message', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/hb.ts' });
      const result = await runNTimes(input, 3);
      expect(result.stderr).toContain('consecutive identical operations');
    });
  });

  // -----------------------------------------------------------------
  // Read-only Bash exemption from Hard Block Checks 1/3 (#1625 찐빠 #2)
  // -----------------------------------------------------------------

  describe('read-only Bash exemption from hard-block (#1625)', () => {
    it('POSITIVE CONTROL: should still hard-block when the same file is Edited 3 consecutive times', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/readonly-control.ts' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should NOT hard-block when the same read-only git command is run 3 consecutive times', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'git status' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(0);
    });

    it('should NOT hard-block when the same read-only gh command is run 4 consecutive times', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'gh issue view 1625' });
      const result = await runNTimes(input, 4);
      expect(result.exitCode).toBe(0);
    });

    it('should NOT hard-block on repeated read-only ls command', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'ls -la .claude/hooks/scripts' });
      const result = await runNTimes(input, 4);
      expect(result.exitCode).toBe(0);
    });

    it('should NOT hard-block on bare "git branch" (read query, no positional arg)', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'git branch' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(0);
    });

    it('should NOT hard-block on "gh api" without mutating flags (GET-style)', async () => {
      const input = makeInput({
        tool_name: 'Bash',
        command: 'gh api repos/o/r/branches/develop/protection',
      });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(0);
    });

    it('NEGATIVE CONTROL: should still hard-block when the same non-read-only Bash command is run 3 consecutive times', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'npm install' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should still hard-block when a read-only-looking command has an ambiguous redirection', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'git status > /tmp/out.txt' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should still hard-block on "git branch <name>" (create, not a bare query)', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'git branch new-feature' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should still hard-block on "gh api" with mutating field flags', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'gh api repos/o/r/issues -f title=x' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should still hard-block on repeated identical error even for a read-only command (Check 2 unaffected)', async () => {
      const input = makeInput({
        tool_name: 'Bash',
        command: 'git status',
        is_error: true,
        output: 'fatal: not a git repository',
      });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain('[Stuck Detection] HARD BLOCK');
    });
  });

  // -----------------------------------------------------------------
  // Compound/piped read-only command classification (#1629)
  // -----------------------------------------------------------------

  describe('compound command read-only classification (#1629)', () => {
    it('NEGATIVE: should NOT hard-block on 3 consecutive all-read-only "|"-piped commands', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'git status | grep modified' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(0);
    });

    it('NEGATIVE: should NOT hard-block on 3 consecutive all-read-only "&&"-chained commands', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'git status && git log' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(0);
    });

    it('NEGATIVE: should NOT hard-block on 3 consecutive all-read-only ";"-chained commands', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'ls; pwd' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(0);
    });

    it('NEGATIVE: should NOT hard-block on 3 consecutive mixed "&&"/"|"/";" all-read-only commands', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'git status && ls | grep x; pwd' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(0);
    });

    it('POSITIVE: should still hard-block on 3 consecutive "|"-piped commands with a write segment', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'ls | tee /tmp/agent3b-out.txt' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('POSITIVE: should still hard-block on 3 consecutive "&&"-chained commands with a write segment', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'git status && npm install' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('POSITIVE: should still hard-block on 3 consecutive ";"-chained commands with a write segment', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'ls; npm install' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should still hard-block on "||" (conditional-OR, not decomposed) even when both sides look read-only', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'git status || echo fail' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('should still hard-block on a trailing-separator command (empty segment => conservative write)', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'git status;' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });
  });
  // -----------------------------------------------------------------
  // Command substitution / loop read-only classification (#1641)
  // -----------------------------------------------------------------

  describe('command substitution and loop read-only classification (#1641)', () => {
    /**
     * Ground-truth read of the classifier's verdict for the most recent call.
     * The hook records its is_readonly decision as the "readonly" field of each
     * history entry, so this asserts is_readonly_bash_command() directly.
     *
     * Needed because the exitCode-2 route (hard-block Check 1/Check 3) matches
     * history with `grep` on a sed-escaped path, and that escaping backslashes
     * "(" / ")" — which are LITERALS in BRE, so escaping them turns them into
     * grouping metacharacters and the match silently never succeeds. Commands
     * containing parentheses or double quotes therefore can never reach
     * exitCode 2 regardless of their classification. That is a pre-existing
     * Check 1/3 defect (owned by the #1641 B2 follow-up), independent of the
     * classification logic under test here.
     */
    function lastReadonlyFlag(): string {
      const raw = require('node:fs').readFileSync(historyFilePath(), 'utf-8') as string;
      const lines = raw.trim().split('\n');
      return JSON.parse(lines[lines.length - 1]).readonly;
    }

    // --- NEGATIVE controls: genuinely read-only => must NOT hard-block ---

    it('NEGATIVE: should NOT hard-block on a read-only "$(...)" capture piped into a read-only chain', async () => {
      const input = makeInput({
        tool_name: 'Bash',
        command: 'run_id=$(gh pr view 1 --json x); gh run view "$run_id" --log-failed | grep err',
      });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(0);
    });

    it('NEGATIVE: should NOT hard-block on a "for ... do ... done" loop with a read-only body', async () => {
      const input = makeInput({
        tool_name: 'Bash',
        command: 'for i in 1 2 3; do gh api repos/o/r/issues/$i; done',
      });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(0);
    });

    it('NEGATIVE: should NOT hard-block on a read-only command with ">/dev/null" redirection', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'git status 2>/dev/null' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(0);
    });

    it('NEGATIVE: should NOT hard-block on a read-only command with "2>&1" fd duplication', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'ls -la .claude 2>&1 | grep hooks' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(0);
    });

    // --- POSITIVE controls: the safety gate must NOT be weakened. If any of
    // these turns into exitCode 0, the relaxation went too far — revert. ---

    it('POSITIVE: should still classify a "$(...)" substitution containing a write (rm) as NOT read-only', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'echo "$(rm -rf /tmp/x1641)"' });
      await runNTimes(input, 3);
      expect(lastReadonlyFlag()).toBe('false');
    });

    it('POSITIVE: should still classify an assigned "$(...)" substitution containing "git push" as NOT read-only', async () => {
      const input = makeInput({
        tool_name: 'Bash',
        command: 'x=$(git push origin main); echo done',
      });
      await runNTimes(input, 3);
      expect(lastReadonlyFlag()).toBe('false');
    });

    it('POSITIVE: should still hard-block on a "for" loop whose body performs a write', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'for f in a b; do rm -f $f; done' });
      const result = await runNTimes(input, 3);
      expect(lastReadonlyFlag()).toBe('false');
      expect(result.exitCode).toBe(2);
    });

    it('POSITIVE: should still hard-block on a real file-write redirection (not /dev/null)', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'cat x > /tmp/out1641.txt' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('POSITIVE: should still hard-block when a backtick substitution contains a write', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'echo `npm install`' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });

    it('POSITIVE: should still hard-block on "||" (regression guard for #1629)', async () => {
      const input = makeInput({ tool_name: 'Bash', command: 'git status || echo fail' });
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });
  });

  // -----------------------------------------------------------------
  // Edge cases
  // -----------------------------------------------------------------

  describe('edge cases', () => {
    it('should handle empty stdin without crashing (may exit non-zero due to jq)', async () => {
      const result = await runStuckDetector('');
      // set -euo pipefail: jq parse error on empty input causes non-zero exit, which is acceptable
      // The key requirement is: it must not hang and must complete
      expect(result.exitCode).toBeDefined();
    });

    it('should handle minimal valid JSON input (no tool fields)', async () => {
      const result = await runStuckDetector('{}');
      // jq extracts defaults: tool_name="unknown", file_path="", is_error=false
      expect(result.exitCode).toBe(0);
    });

    it('should gracefully handle tool_name of "unknown"', async () => {
      const input = makeInput({ tool_name: 'unknown', file_path: '' });
      const result = await runStuckDetector(input);
      expect(result.exitCode).toBe(0);
    });

    it('should NOT emit error detection when is_error is false', async () => {
      const input = makeInput({
        tool_name: 'Bash',
        command: 'echo hello',
        is_error: false,
        output: 'hello',
      });
      const result = await runNTimes(input, 4);
      // No error hash generated, so error repetition signal cannot trigger
      expect(result).toEqual({ stdout: `${input}\n`, stderr: '', exitCode: 0 });
    });

    it('should NOT generate error_hash when is_error is false', async () => {
      // Even if we have the same "output" text, non-error calls do not build error_hash
      const successInput = makeInput({
        tool_name: 'Bash',
        command: 'run',
        is_error: false,
        output: 'same output text repeated',
      });
      // No error detection should trigger since is_error=false
      await runNTimes(successInput, 2);
      const entries = readFileSync(historyFilePath(), 'utf8').trim().split('\n');
      expect(entries.map((line) => JSON.parse(line).error_hash)).toEqual(['', '']);
    });

    it('should create history file after first call', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/x.ts' });
      await runStuckDetector(input);
      expect(existsSync(historyFilePath())).toBe(true);
    });

    it('should append one JSON entry to history file per call', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/append.ts' });
      await runNTimes(input, 3);
      const content = await readFile(historyFilePath(), 'utf-8');
      const lines = content
        .trim()
        .split('\n')
        .filter((l) => l.trim() !== '');
      expect(lines.length).toBe(3);
    });

    it('should write valid JSON entries to history file', async () => {
      const input = makeInput({ tool_name: 'Write', file_path: '/src/valid.ts' });
      await runStuckDetector(input);
      const content = await readFile(historyFilePath(), 'utf-8');
      const line = content.trim().split('\n')[0];
      expect(() => JSON.parse(line)).not.toThrow();
    });

    it('should record correct tool_name in history entry', async () => {
      const input = makeInput({ tool_name: 'Write', file_path: '/src/valid.ts' });
      await runStuckDetector(input);
      const content = await readFile(historyFilePath(), 'utf-8');
      const entry = JSON.parse(content.trim().split('\n')[0]);
      expect(entry.tool).toBe('Write');
    });

    it('should record correct path in history entry', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/path-check.ts' });
      await runStuckDetector(input);
      const content = await readFile(historyFilePath(), 'utf-8');
      const entry = JSON.parse(content.trim().split('\n')[0]);
      expect(entry.path).toBe('/src/path-check.ts');
    });
  });

  // -----------------------------------------------------------------
  // #1641 — Bash target vs file path separation + JSON-encoded history
  //         matching (B2a scope: field split, entry schema, match fix)
  // -----------------------------------------------------------------

  describe('Bash target vs file path separation (#1641)', () => {
    it('should record the Bash command as path and leave edit_hash empty', async () => {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'npm run build' }));
      const content = await readFile(historyFilePath(), 'utf-8');
      const entry = JSON.parse(content.trim().split('\n')[0]);
      expect(entry.path).toBe('npm run build');
      expect(entry.edit_hash).toBe('');
    });

    it('should derive edit_hash from Edit old_string (whitespace-collapsed, punctuation preserved, #1649)', async () => {
      await runStuckDetector(
        makeInput({ tool_name: 'Edit', file_path: '/src/hash.ts', old_string: 'AAA-111 bbb' })
      );
      const content = await readFile(historyFilePath(), 'utf-8');
      const entry = JSON.parse(content.trim().split('\n')[0]);
      // "AAA-111 bbb" is 11 chars, already single-spaced and untrimmed, so the
      // <=120 branch keys on "<len>#<full string>" with punctuation intact.
      expect(entry.edit_hash).toBe('11#AAA-111 bbb');
    });

    it('should NOT report a Bash command as a "Same file" hard block', async () => {
      // 3 distinct read-only queries, then one write — the pre-#1641 code fed
      // the command text into file_path and reported it as an edited "file".
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'git status' }));
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'git log --oneline' }));
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'ls -la' }));
      const result = await runStuckDetector(
        makeInput({ tool_name: 'Bash', command: 'npm install' })
      );
      expect(result.stderr).not.toContain('Same file (');
      expect(result.exitCode).toBe(0);
    });

    it('should still hard-block an identical Bash write command repeated 3 times', async () => {
      const result = await runNTimes(makeInput({ tool_name: 'Bash', command: 'npm install' }), 3);
      expect(result.exitCode).toBe(2);
    });

    it('should still hard-block an identical Edit repeated 3 times', async () => {
      const result = await runNTimes(
        makeInput({ tool_name: 'Edit', file_path: '/src/same-edit.ts', old_string: 'A' }),
        3
      );
      expect(result.exitCode).toBe(2);
    });

    // History matching regression: the old BRE escaping turned "( ) + ? { |"
    // into operators (they are literals in POSIX BRE) and compared a RAW value
    // against a JSON-ENCODED history field, so any command with parentheses or
    // quotes silently stopped matching.
    it('should hard-block an identical command containing parentheses and quotes', async () => {
      const cmd = 'npm install "$(echo pkg-a)"';
      const result = await runNTimes(makeInput({ tool_name: 'Bash', command: cmd }), 3);
      expect(result.exitCode).toBe(2);
    });

    // Narrowing regression (#1641): three DIFFERENT edits to one file is the
    // normal incremental-edit workflow (the wiki-curator case in the issue),
    // not a stuck loop. Before the narrowing this hard-blocked at the 3rd edit.
    it('should NOT hard-block 3 different edits to the same file', async () => {
      const path = '/src/incremental.ts';
      await runStuckDetector(makeInput({ tool_name: 'Edit', file_path: path, old_string: 'A' }));
      await runStuckDetector(makeInput({ tool_name: 'Edit', file_path: path, old_string: 'B' }));
      const result = await runStuckDetector(
        makeInput({ tool_name: 'Edit', file_path: path, old_string: 'C' })
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain('HARD BLOCK');
    });

    it('should describe a repeated Bash command as a command, not a file', async () => {
      const result = await runNTimes(makeInput({ tool_name: 'Bash', command: 'npm install' }), 3);
      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain('Identical Bash command');
      expect(result.stderr).not.toContain('Same file (');
    });

    it('should NOT hard-block different commands sharing a parenthesized prefix', async () => {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'npm install "$(echo a)"' }));
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'npm install "$(echo b)"' }));
      const result = await runStuckDetector(
        makeInput({ tool_name: 'Bash', command: 'npm install "$(echo c)"' })
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain('HARD BLOCK');
    });
  });

  // -----------------------------------------------------------------
  // #1649 — edit_hash key: whitespace-collapsed, punctuation-preserving,
  //         <len>#<head>#<tail> (fixes M-1 punctuation collision and M-2
  //         long-shared-prefix collision from the old alnum-only + 120-char
  //         cut key)
  // -----------------------------------------------------------------

  describe('edit_hash punctuation/prefix collision fixes (#1649)', () => {
    // M-1: three table-realignment edits that differ only in PUNCTUATION
    // (pipe placement / a semicolon) used to collapse to the same alnum-only
    // key and were falsely blocked as "the same edit repeated". Whitespace-only
    // differences still collapse by design (see `#1649: the original` comment
    // in stuck-detector.sh) — punctuation is what must now distinguish them.
    it('should NOT hard-block 3 edits to the same file differing only in punctuation', async () => {
      const path = '/src/table.md';
      await runStuckDetector(
        makeInput({ tool_name: 'Edit', file_path: path, old_string: '| a | b |' })
      );
      await runStuckDetector(
        makeInput({ tool_name: 'Edit', file_path: path, old_string: '| a | b | c |' })
      );
      const result = await runStuckDetector(
        makeInput({ tool_name: 'Edit', file_path: path, old_string: '| a ; b |' })
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain('HARD BLOCK');
    });

    // Negative control for the fix above: a byte-identical edit repeated 3
    // times must STILL hard-block — punctuation-sensitivity must not defeat
    // genuine stuck-loop detection.
    it('should still hard-block a byte-identical edit repeated 3 times', async () => {
      const result = await runNTimes(
        makeInput({ tool_name: 'Edit', file_path: '/src/table.md', old_string: '| a | b |' }),
        3
      );
      expect(result.exitCode).toBe(2);
    });

    // M-2: three Write calls sharing a long (200-char) identical frontmatter
    // prefix used to collide after the old 120-char cut landed entirely inside
    // the shared prefix, regardless of how the body differed. The new
    // <len>#<head:80>#<tail:40> key keeps the body (and its length) in the key.
    it('should NOT hard-block 3 Write calls sharing a 200-char prefix but different bodies', async () => {
      const path = '/src/frontmatter.md';
      const prefix = 'F'.repeat(200);
      await runStuckDetector(
        makeInput({ tool_name: 'Write', file_path: path, old_string: `${prefix}BODY_A` })
      );
      await runStuckDetector(
        makeInput({ tool_name: 'Write', file_path: path, old_string: `${prefix}BODY_B_LONGER` })
      );
      const result = await runStuckDetector(
        makeInput({
          tool_name: 'Write',
          file_path: path,
          old_string: `${prefix}BODY_C_EVEN_LONGER_STILL`,
        })
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain('HARD BLOCK');
    });

    // Negative control: an identical over-cap Write (same 200-char prefix,
    // same body, so same length/head/tail) repeated 3 times must STILL
    // hard-block.
    it('should still hard-block an identical over-cap Write repeated 3 times', async () => {
      const path = '/src/frontmatter.md';
      const content = `${'F'.repeat(200)}BODY_SAME`;
      const result = await runNTimes(
        makeInput({ tool_name: 'Write', file_path: path, old_string: content }),
        3
      );
      expect(result.exitCode).toBe(2);
    });

    // Follow-up regression: edit_hash preserving punctuation means it can now
    // contain quotes/backslashes, just like a Bash command can (#1641). The
    // history-entry match must use the SAME JSON-encoded literal the write
    // side serializes ("edit_hash_json", mirroring "path_match" above) — a
    // raw-string grep pattern silently stops matching once edit_hash contains
    // a quote or backslash, which would make byte-identical edits containing
    // quotes NEVER hard-block (most code edits contain quotes).
    it('should still hard-block a byte-identical edit containing quotes and a backslash', async () => {
      const result = await runNTimes(
        makeInput({
          tool_name: 'Edit',
          file_path: '/src/quoted.ts',
          old_string: 'contains "quotes" and \\ backslash',
        }),
        3
      );
      expect(result.exitCode).toBe(2);
    });

    it('should NOT hard-block 3 edits containing quotes that differ only in the last char', async () => {
      const path = '/src/quoted-variant.ts';
      await runStuckDetector(
        makeInput({ tool_name: 'Edit', file_path: path, old_string: 'say "hi" A' })
      );
      await runStuckDetector(
        makeInput({ tool_name: 'Edit', file_path: path, old_string: 'say "hi" B' })
      );
      const result = await runStuckDetector(
        makeInput({ tool_name: 'Edit', file_path: path, old_string: 'say "hi" C' })
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain('HARD BLOCK');
    });

    // Adversarial-review follow-up: length+head(80)+tail(40) alone still
    // collides when a same-length edit changes only a MIDDLE segment that
    // falls entirely outside both windows — exactly this repo's own
    // count/version-bump Write shape (a long stable prefix, a short version
    // token in the middle, a long stable suffix). The codepoint-sum term
    // added to the key must distinguish these.
    it('should NOT hard-block 3 same-length Writes differing only in a middle version token', async () => {
      const path = '/src/version-bump.md';
      const makeContent = (n: number) => `${'A'.repeat(80)}version-${n}-count${'Z'.repeat(40)}`;
      expect(makeContent(115).length).toBe(137); // >120 => codepoint-sum branch
      await runStuckDetector(
        makeInput({ tool_name: 'Write', file_path: path, old_string: makeContent(115) })
      );
      await runStuckDetector(
        makeInput({ tool_name: 'Write', file_path: path, old_string: makeContent(116) })
      );
      const result = await runStuckDetector(
        makeInput({ tool_name: 'Write', file_path: path, old_string: makeContent(117) })
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain('HARD BLOCK');
    });

    // Negative control for the fix above: the SAME 137-char content (identical
    // head/tail/sum) repeated 3 times must STILL hard-block.
    it('should still hard-block an identical 137-char Write with a middle version token repeated 3 times', async () => {
      const path = '/src/version-bump.md';
      const content = `${'A'.repeat(80)}version-115-count${'Z'.repeat(40)}`;
      const result = await runNTimes(
        makeInput({ tool_name: 'Write', file_path: path, old_string: content }),
        3
      );
      expect(result.exitCode).toBe(2);
    });
  });

  // -----------------------------------------------------------------
  // Adversarial-review regressions (M-4 / M-3 / L-3 / L-4)
  // -----------------------------------------------------------------

  describe('adversarial-review regressions', () => {
    // M-4: the "$(...)" balance scan is a per-character loop that rebuilds the
    // accumulator each iteration => O(n^2). Measured before the cap: 5 KB of
    // inner text took 0.9 s and 20 KB took 13.6 s of hook latency. raw_command
    // was the only field with no length cap, so a long command is now
    // classified as a write without being scanned at all.
    it('should classify a 20 KB command-substitution command without the O(n^2) scan', async () => {
      const command = `ls $(echo ${'a'.repeat(20000)})`;
      const started = Date.now();
      const result = await runStuckDetector(makeInput({ tool_name: 'Bash', command }));
      const elapsed = Date.now() - started;
      expect(result.exitCode).toBe(0);
      expect(elapsed).toBeLessThan(5000);
    }, 30000);

    it('should treat an over-cap command as a write (conservative side)', async () => {
      const command = `ls $(echo ${'a'.repeat(20000)})`;
      await runStuckDetector(makeInput({ tool_name: 'Bash', command }));
      const content = await readFile(historyFilePath(), 'utf-8');
      const entry = JSON.parse(content.trim().split('\n')[0]);
      expect(entry.readonly).toBe('false');
    });

    // M-3: target_key is truncated, so two DIFFERENT long commands that share
    // the capped prefix used to collapse to the same history key and hard-block
    // each other (a false positive re-introduced by the grep -F switch).
    // truncate_key() now appends the ORIGINAL length to the truncated key.
    it('should NOT hard-block 3 long commands sharing the capped prefix', async () => {
      const prefix = `npm install ${'a'.repeat(1100)}`;
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: `${prefix} one` }));
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: `${prefix} twotwo` }));
      const result = await runStuckDetector(
        makeInput({ tool_name: 'Bash', command: `${prefix} threethreethree` })
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain('HARD BLOCK');
    });

    // Negative control for the fix above: an identical over-cap command must
    // STILL hard-block — the length tag must not defeat genuine detection.
    it('should still hard-block an identical over-cap command repeated 3 times', async () => {
      const command = `npm install ${'a'.repeat(1100)} same`;
      const result = await runNTimes(makeInput({ tool_name: 'Bash', command }), 3);
      expect(result.exitCode).toBe(2);
    });

    it('should record the original length in a truncated target key', async () => {
      const command = `npm install ${'a'.repeat(1100)}`;
      await runStuckDetector(makeInput({ tool_name: 'Bash', command }));
      const content = await readFile(historyFilePath(), 'utf-8');
      const entry = JSON.parse(content.trim().split('\n')[0]);
      expect(entry.path).toBe(`${command.slice(0, 1000)}#len=${command.length}`);
    });

    // L-3: basename without "--" treats a leading-dash value as an option, so
    // it exits 1 and (under set -e) killed the whole hook with exit 1 instead
    // of producing a verdict.
    it('should not crash when file_path starts with a dash', async () => {
      const result = await runNTimes(
        makeInput({ tool_name: 'Edit', file_path: '-e', old_string: 'A' }),
        3
      );
      expect(result.exitCode).toBe(2);
      expect(result.stderr).not.toContain('illegal option');
      expect(result.stderr).not.toContain('usage: basename');
      expect(result.stderr).toContain('HARD BLOCK');
    });

    // L-4: the remaining `echo "$var"` call sites were replaced with printf so
    // that backslash sequences in captured data can never be re-interpreted.
    it('should keep backslash sequences in a command target intact', async () => {
      const command = 'grep -c "\\n\\t" file.txt';
      await runStuckDetector(makeInput({ tool_name: 'Bash', command }));
      const content = await readFile(historyFilePath(), 'utf-8');
      const entry = JSON.parse(content.trim().split('\n')[0]);
      expect(entry.path).toBe(command);
    });

    it('should still classify "git branch -a" read-only and "git branch foo" as a write', async () => {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'git branch -a' }));
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'git branch foo' }));
      const content = await readFile(historyFilePath(), 'utf-8');
      const lines = content.trim().split('\n');
      expect(JSON.parse(lines[0]).readonly).toBe('true');
      expect(JSON.parse(lines[1]).readonly).toBe('false');
    });

    it('should build an error hash from output containing backslashes', async () => {
      const result = await runStuckDetector(
        makeInput({
          tool_name: 'Bash',
          command: 'false',
          is_error: true,
          output: 'ENOENT: no such file \\n C:\\temp\\x',
        })
      );
      expect(result.exitCode).toBe(0);
      const content = await readFile(historyFilePath(), 'utf-8');
      const entry = JSON.parse(content.trim().split('\n')[0]);
      expect(entry.error_hash).not.toBe('');
    });
  });

  // -----------------------------------------------------------------
  // Newline decomposition + SIGPIPE-safe preview (#1647 M-5 / M-6)
  // -----------------------------------------------------------------

  describe('newline separators and large tool output (#1647)', () => {
    /**
     * Ground-truth read of the classifier verdict recorded for the LAST call.
     * The hook writes its is_readonly decision as the "readonly" field of each
     * history entry, so this asserts is_readonly_bash_command() directly
     * instead of going through the exit-code route.
     */
    function lastEntry(): Record<string, string> {
      const raw = require('node:fs').readFileSync(historyFilePath(), 'utf-8') as string;
      const lines = raw.trim().split('\n');
      return JSON.parse(lines[lines.length - 1]);
    }

    // --- M-5: a newline was not a statement separator, and
    // is_readonly_single_command's `read -ra` stops at the first newline, so
    // everything after line 1 was invisible to the classifier.

    it('POSITIVE: should classify a write hidden on the second line as a write', async () => {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'git status\nrm -rf build' }));
      expect(lastEntry().readonly).toBe('false');
    });

    it('NEGATIVE: should keep an all-read-only newline-separated command read-only', async () => {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'git status\ngit log' }));
      expect(lastEntry().readonly).toBe('true');
    });

    it('POSITIVE: should hard-block 3 newline-separated commands with a write line', async () => {
      const result = await runNTimes(
        makeInput({ tool_name: 'Bash', command: 'git status\nnpm install' }),
        3
      );
      expect(result.exitCode).toBe(2);
    });

    it('NEGATIVE: should NOT hard-block 3 all-read-only newline-separated commands', async () => {
      const result = await runNTimes(makeInput({ tool_name: 'Bash', command: 'ls\npwd' }), 3);
      expect(result.exitCode).toBe(0);
    });

    it('should treat CRLF as a separator in both directions', async () => {
      await runStuckDetector(
        makeInput({ tool_name: 'Bash', command: 'git status\r\nrm -rf build' })
      );
      expect(lastEntry().readonly).toBe('false');
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'git status\r\ngit log' }));
      expect(lastEntry().readonly).toBe('true');
    });

    it('should not treat a blank line between read-only commands as an empty segment', async () => {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'git status\n\ngit log' }));
      expect(lastEntry().readonly).toBe('true');
    });

    it('should still treat a trailing ";" as an empty (ambiguous) segment', async () => {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'git status;' }));
      expect(lastEntry().readonly).toBe('false');
    });

    // A heredoc body is DATA, not statements: splitting it into commands would
    // have flipped the pre-#1647 verdict for `cat <<'EOF' ... EOF`.
    it('should keep a heredoc command read-only (pre-#1647 verdict preserved)', async () => {
      await runStuckDetector(
        makeInput({ tool_name: 'Bash', command: "cat <<'EOF'\nhello world\nEOF" })
      );
      expect(lastEntry().readonly).toBe('true');
    });

    it('should keep a redirecting heredoc a write (pre-#1647 verdict preserved)', async () => {
      await runStuckDetector(
        makeInput({ tool_name: 'Bash', command: "cat > out.txt <<'EOF'\nx\nEOF" })
      );
      expect(lastEntry().readonly).toBe('false');
    });

    it('should classify a write that FOLLOWS a heredoc body as a write', async () => {
      await runStuckDetector(
        makeInput({ tool_name: 'Bash', command: "cat <<'EOF'\nhello\nEOF\nrm -rf build" })
      );
      expect(lastEntry().readonly).toBe('false');
    });

    it('should classify an unterminated heredoc as a write', async () => {
      await runStuckDetector(
        makeInput({ tool_name: 'Bash', command: "cat <<'EOF'\nno terminator here" })
      );
      expect(lastEntry().readonly).toBe('false');
    });

    it('should not mistake a herestring "<<<" for a heredoc opener', async () => {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'grep x <<< foo' }));
      expect(lastEntry().readonly).toBe('true');
    });

    it('should not mistake a literal "<<" in a single-line command for a heredoc', async () => {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'echo "a << b"' }));
      expect(lastEntry().readonly).toBe('true');
    });

    // --- M-1: heredoc DELIMITER FORGERY. The opener scan does not know
    // whether the "<<" it found is shell syntax or literal text inside a
    // quoted string, so a forged opener let a real command be swallowed as
    // heredoc DATA and dropped — the whole thing came back read-only
    // (measured before the fix: "true").

    it('POSITIVE: should classify a forged heredoc delimiter as a write', async () => {
      await runStuckDetector(
        makeInput({ tool_name: 'Bash', command: 'echo "a << EOF"\nrm -rf x\nEOF' })
      );
      expect(lastEntry().readonly).toBe('false');
    });

    it('NEGATIVE: should keep a genuine heredoc read-only after the forgery guard', async () => {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: "cat <<'EOF'\nhello\nEOF" }));
      expect(lastEntry().readonly).toBe('true');
    });

    it('NEGATIVE: should keep a heredoc opened after BALANCED quotes read-only', async () => {
      await runStuckDetector(
        makeInput({ tool_name: 'Bash', command: 'echo "hi" && cat <<\'EOF\'\nx\nEOF' })
      );
      expect(lastEntry().readonly).toBe('true');
    });

    it('should conservatively classify a quoted "<<" on a MULTI-line command as a write', async () => {
      // Same root cause as the forgery above: the quote count before the "<<"
      // is odd, so the command is unparseable here and falls back to write.
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'echo "a << b"\nls' }));
      expect(lastEntry().readonly).toBe('false');
    });

    it('should not let the forgery guard disturb a herestring', async () => {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'grep x <<< foo' }));
      expect(lastEntry().readonly).toBe('true');
    });

    // --- M-6: `jq | head -c 200` let jq die of SIGPIPE once the output
    // exceeded the pipe buffer; with `set -o pipefail` that killed the hook
    // BEFORE the history append, so the entry the hook exists to write was
    // silently lost (measured: 300 KB => exit 141, 0 history lines).

    it('should record a history entry for a 300 KB tool output without dying', async () => {
      const result = await runStuckDetector(
        makeInput({ tool_name: 'Bash', command: 'ls big', output: 'X'.repeat(300000) })
      );
      expect(result.exitCode).toBe(0);
      const raw = await readFile(historyFilePath(), 'utf-8');
      expect(raw.trim().split('\n').length).toBe(1);
      expect(lastEntry().preview.length).toBe(200);
    }, 30000);

    it('should keep the 200-byte preview cap for a below-buffer output (unchanged)', async () => {
      const result = await runStuckDetector(
        makeInput({ tool_name: 'Bash', command: 'ls small', output: 'Y'.repeat(70000) })
      );
      expect(result.exitCode).toBe(0);
      expect(lastEntry().preview).toBe('Y'.repeat(200));
    }, 30000);

    it('should append every entry when large and small outputs are interleaved', async () => {
      await runStuckDetector(
        makeInput({ tool_name: 'Bash', command: 'ls a', output: 'A'.repeat(300000) })
      );
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'ls b', output: 'B' }));
      const raw = await readFile(historyFilePath(), 'utf-8');
      expect(raw.trim().split('\n').length).toBe(2);
      expect(lastEntry().preview).toBe('B');
    }, 30000);
  });

  // -----------------------------------------------------------------
  // Execution-environment prefixes, ">&N", and prefix verbs (#1647 L-1/L-2/L-5)
  // -----------------------------------------------------------------

  describe('assignment prefixes, fd redirection and prefix verbs (#1647)', () => {
    /** Ground-truth read of the classifier verdict recorded for the LAST call. */
    function lastEntry(): Record<string, string> {
      const raw = require('node:fs').readFileSync(historyFilePath(), 'utf-8') as string;
      const lines = raw.trim().split('\n');
      return JSON.parse(lines[lines.length - 1]);
    }

    async function readonlyOf(command: string): Promise<string> {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command }));
      return lastEntry().readonly;
    }

    // --- L-1: "VAR=value cmd" deferred to cmd unconditionally, so a variable
    // that changes WHICH program runs (PATH) or how it loads (LD_PRELOAD) was
    // classified by the innocent-looking trailing verb.

    it('NEGATIVE: should keep an ordinary assignment prefix deferring to the trailing command', async () => {
      expect(await readonlyOf('FOO=1 ls')).toBe('true');
      expect(await readonlyOf('FOO=bar git status')).toBe('true');
    });

    it('NEGATIVE: should keep a bare ordinary assignment read-only', async () => {
      expect(await readonlyOf('FOO=1')).toBe('true');
    });

    it('POSITIVE: should classify an LD_/DYLD_ preload prefix as a write', async () => {
      expect(await readonlyOf('LD_PRELOAD=./evil.so ls')).toBe('false');
      expect(await readonlyOf('DYLD_INSERT_LIBRARIES=./evil.dylib ls')).toBe('false');
    });

    it('POSITIVE: should classify a PATH prefix as a write', async () => {
      expect(await readonlyOf('PATH=/tmp ls')).toBe('false');
    });

    it('POSITIVE: should classify BASH_ENV / IFS / PROMPT_COMMAND prefixes as writes', async () => {
      expect(await readonlyOf('BASH_ENV=/tmp/x ls')).toBe('false');
      expect(await readonlyOf('IFS=, ls')).toBe('false');
      expect(await readonlyOf('PROMPT_COMMAND=x ls')).toBe('false');
    });

    it('POSITIVE: should classify GIT_DIR / GIT_WORK_TREE prefixes as writes', async () => {
      expect(await readonlyOf('GIT_DIR=/other/.git git status')).toBe('false');
      expect(await readonlyOf('GIT_WORK_TREE=/other git status')).toBe('false');
    });

    // The three enumerated GIT_ names were replaced by the glob "GIT_*": git
    // has many more variables that run an arbitrary program or relocate the
    // repository, and naming them one at a time kept losing that race.

    it('POSITIVE: should classify GIT_* program-substituting prefixes as writes', async () => {
      expect(await readonlyOf('GIT_EXTERNAL_DIFF=./evil git diff')).toBe('false');
      expect(await readonlyOf('GIT_PAGER=./evil git log')).toBe('false');
      expect(await readonlyOf('GIT_INDEX_FILE=/tmp/idx git status')).toBe('false');
    });

    it('POSITIVE: should classify GLOBIGNORE / BASH_XTRACEFD prefixes as writes', async () => {
      expect(await readonlyOf('GLOBIGNORE=x ls')).toBe('false');
      expect(await readonlyOf('BASH_XTRACEFD=3 ls')).toBe('false');
    });

    it('NEGATIVE: should not let "GIT_*" swallow an unrelated name', async () => {
      expect(await readonlyOf('GITFOO=1 ls')).toBe('true');
    });

    it('POSITIVE: should classify a BARE environment-altering assignment as a write', async () => {
      expect(await readonlyOf('PATH=/tmp')).toBe('false');
    });

    // --- L-2: every ">&N" was stripped, so "cat x >&3" lost its redirection
    // before the ">" write check and came back read-only.

    it('NEGATIVE: should keep ">&1" / ">&2" redirections read-only', async () => {
      expect(await readonlyOf('git status 2>&1')).toBe('true');
      expect(await readonlyOf('ls >&1')).toBe('true');
      expect(await readonlyOf('ls 1>&2')).toBe('true');
    });

    it('NEGATIVE: should keep "/dev/null" redirections read-only', async () => {
      expect(await readonlyOf('ls >/dev/null')).toBe('true');
      expect(await readonlyOf('ls 2>/dev/null')).toBe('true');
      expect(await readonlyOf('ls &>/dev/null')).toBe('true');
    });

    it('POSITIVE: should classify a redirection to an arbitrary fd as a write', async () => {
      expect(await readonlyOf('cat x >&3')).toBe('false');
      expect(await readonlyOf('cat x 2>&5')).toBe('false');
    });

    it('POSITIVE: should not read ">&10" as ">&1" plus a stray digit', async () => {
      expect(await readonlyOf('cat x >&10')).toBe('false');
    });

    // --- L-5: "command" sat in the read-only whitelist, so "command rm -rf x"
    // was read-only; find's writing actions were only partially matched
    // ("-fprintf" but not "-fprint"/"-fls"/"-ok").

    it('NEGATIVE: should keep "command -v" / "command -V" lookups read-only', async () => {
      expect(await readonlyOf('command -v jq')).toBe('true');
      expect(await readonlyOf('command -V jq')).toBe('true');
    });

    it('POSITIVE: should classify "command <program>" as a write', async () => {
      expect(await readonlyOf('command rm -rf x')).toBe('false');
      expect(await readonlyOf('command ls')).toBe('false');
    });

    it('POSITIVE: should classify "builtin" / "exec" prefixes as writes', async () => {
      expect(await readonlyOf('builtin cd /tmp')).toBe('false');
      expect(await readonlyOf('exec rm -rf x')).toBe('false');
    });

    it('NEGATIVE: should keep a plain find query read-only', async () => {
      expect(await readonlyOf('find . -name x')).toBe('true');
      expect(await readonlyOf('find . -type f -maxdepth 2')).toBe('true');
    });

    it('POSITIVE: should classify find -delete / -exec / -execdir as writes', async () => {
      expect(await readonlyOf('find . -delete')).toBe('false');
      expect(await readonlyOf('find . -exec rm {} +')).toBe('false');
      expect(await readonlyOf('find . -execdir rm {} +')).toBe('false');
    });

    it('POSITIVE: should classify find -fprint / -fprint0 / -fprintf as writes', async () => {
      expect(await readonlyOf('find . -fprint out')).toBe('false');
      expect(await readonlyOf('find . -fprint0 out')).toBe('false');
      expect(await readonlyOf('find . -fprintf out %p')).toBe('false');
    });

    it('POSITIVE: should classify find -fls as a write', async () => {
      expect(await readonlyOf('find . -fls out')).toBe('false');
    });

    it('POSITIVE: should classify find -ok / -okdir as writes', async () => {
      expect(await readonlyOf('find . -ok rm')).toBe('false');
      expect(await readonlyOf('find . -okdir rm')).toBe('false');
    });
  });

  // -----------------------------------------------------------------
  // Per-line fork cost + non-object stdin (#1650 A / B)
  // -----------------------------------------------------------------

  describe('per-line fork cost and non-object stdin (#1650)', () => {
    function lastEntry(): Record<string, string> {
      const raw = require('node:fs').readFileSync(historyFilePath(), 'utf-8') as string;
      const lines = raw.trim().split('\n');
      return JSON.parse(lines[lines.length - 1]);
    }

    async function readonlyOf(command: string): Promise<string> {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command }));
      return lastEntry().readonly;
    }

    // --- A (#1650): the multi-line path forked twice PER LINE. The ";"/newline
    // segment loop trimmed each segment with `printf | sed`, and
    // _strip_heredoc_bodies trimmed every heredoc BODY line the same way while
    // also running a `printf | sed -n -E` delimiter scan on every non-body
    // line — even lines with no "<<" in them at all. Measured before the fix:
    // 300 newline-separated segments 800 ms, a 1000-line heredoc body 1832 ms.
    // The trims are pure parameter expansion now (fork 0) and the delimiter
    // scan only runs on lines that actually contain "<<".
    //
    // The verdict assertions below are the regression half: the rewrite must
    // not change a single classification.

    const line40 = Array(40).fill('git status').join('\n');
    const line300 = Array(300).fill('ls').join('\n');
    const heredoc1000 = `cat <<'EOF'\n${Array(1000).fill('x').join('\n')}\nEOF`;

    // --- #1681: the two cost assertions below were absolute wall-clock bounds
    // (300 segments < 400 ms, 1000-line heredoc < 500 ms). On GitHub
    // macos-latest runners the 300-segment case measured 413 / 446 / 490 /
    // 554 ms and failed 5 times in one day, once skipping Publish/Verify in
    // release.yml. Nothing in the script had changed — the runner had.
    //
    // The regression these two tests guard (per-line forking, #1650 A) is
    // LINEAR in line count, so it appears as a MULTIPLE of the single-line
    // cost, never as a fixed number of milliseconds:
    //
    //   healthy (local, Apple Silicon)  300 segments   4.1x idle, 5.5x at load 8, 7.0x at load 16
    //                                   1000-line HD   2.1-2.3x idle
    //   pre-fix (#1650 A, re-measured   300 segments   827 ms = 17.6x idle, 29.9x at load 16
    //   2026-09-17 from 8eb9ef1d^)      1000-line HD  2027 ms = 43x idle
    //
    // K = 10 sits between the two: ~1.4x headroom over the worst healthy ratio
    // seen under a 16-process load, and the cheapest regression signal (17.6x)
    // is still 1.76x above the bound; the regression margin widens under load.
    // A ratio is runner-independent — a 2.4x slower runner scales baseline and
    // measurement alike. The absolute floor keeps the bound meaningful when the
    // baseline is small enough that spawn jitter dominates it. Blind spot: a
    // uniform slowdown of the shared prologue raises the baseline too; only the
    // floor catches its mild form.
    const PER_LINE_FORK_RATIO = 10;

    /**
     * Cost of classifying a ONE-line read-only Bash command, in this process,
     * on this machine, right now. One discarded warm-up run (cold bash/jq page
     * cache) then the median of 3 samples. Each sample uses a distinct command
     * so the samples cannot accumulate into a repeat signal.
     */
    async function singleLineBaselineMs(): Promise<number> {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command: 'ls warmup' }));
      const samples: number[] = [];
      for (let i = 0; i < 3; i++) {
        const started = performance.now();
        await runStuckDetector(makeInput({ tool_name: 'Bash', command: `ls baseline-${i}` }));
        samples.push(performance.now() - started);
      }
      return samples.sort((a, b) => a - b)[1];
    }

    /**
     * Cost of classifying `command`, in this process, on this machine, right
     * now: one discarded warm-up run then the median of 3 timed samples —
     * the same warm-up-then-median-of-3 shape as singleLineBaselineMs above.
     * #1739: a single-sample measurement let one stray tick (1413 ms vs. a
     * ~94 ms baseline that run, itself normal) flip a healthy run past the
     * bound even though the underlying cost never regressed; a median of 3
     * absorbs one outlier sample. Unlike singleLineBaselineMs, every sample
     * here reuses the SAME `command` — that is safe (does not itself trip a
     * stuck-loop hard block) only because line300/heredoc1000 are read-only
     * Bash commands, and the #1650 hard-block "same tool+target repeated"
     * checks explicitly skip read-only Bash.
     *
     * #1742: an optional `bound` (ms) lets the caller enable early-exit —
     * once 2 of the (at most 3) samples are already at or above `bound`, the
     * remaining sample is skipped and the smaller of those two samples is
     * returned immediately, without changing the below/at-or-above-bound
     * verdict a full 3-sample median would have produced. See EARLY-EXIT
     * EQUIVALENCE below the loop for the proof.
     */
    async function medianElapsedMs(command: string, bound?: number): Promise<number> {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command }));
      const samples: number[] = [];
      for (let i = 0; i < 3; i++) {
        const started = performance.now();
        const result = await runStuckDetector(makeInput({ tool_name: 'Bash', command }));
        samples.push(performance.now() - started);
        expect(result.exitCode).toBe(0);

        // EARLY-EXIT EQUIVALENCE: with i < 2 (a sample still remains to be
        // taken) and >= 2 of the samples collected so far at or above
        // `bound`, the median of the full 3-sample run is guaranteed to also
        // be at or above `bound` — sorted ascending, at most one sample can
        // be below `bound`, so it can only occupy the smallest (index 0)
        // position, leaving the two >= bound samples at indices 1 and 2; the
        // middle-of-3 (index 1) is therefore always the SMALLER of the two
        // >= bound samples, regardless of what the skipped sample would have
        // measured. That single sentence is the full equivalence proof.
        if (bound !== undefined && i < 2) {
          const atOrAboveBound = samples.filter((s) => s >= bound).sort((a, b) => a - b);
          if (atOrAboveBound.length >= 2) {
            return atOrAboveBound[0];
          }
        }
      }
      return samples.sort((a, b) => a - b)[1];
    }

    it('NEGATIVE: should keep a 40-line all-read-only command read-only', async () => {
      expect(await readonlyOf(line40)).toBe('true');
    });

    it('POSITIVE: should still see a write hidden on the last of 40 lines', async () => {
      expect(await readonlyOf(`${line40}\nrm -rf build`)).toBe('false');
    });

    it('NEGATIVE: should keep a 300-segment all-read-only command read-only', async () => {
      expect(await readonlyOf(line300)).toBe('true');
    });

    it('NEGATIVE: should keep a 1000-line heredoc body read-only', async () => {
      expect(await readonlyOf(heredoc1000)).toBe('true');
    });

    it('POSITIVE: should still see a write AFTER a 1000-line heredoc body', async () => {
      expect(await readonlyOf(`${heredoc1000}\nrm -rf build`)).toBe('false');
    });

    it('POSITIVE: should still classify an unterminated 1000-line heredoc as a write', async () => {
      expect(await readonlyOf(`cat <<'EOF'\n${Array(1000).fill('x').join('\n')}`)).toBe('false');
    });

    it('POSITIVE: should still catch delimiter forgery after 1000 body lines', async () => {
      const forged = `echo "a << EOF"\n${Array(1000).fill('x').join('\n')}\nEOF\nrm -rf build`;
      expect(await readonlyOf(forged)).toBe('false');
    });

    it('should classify a 300-segment command in well under the pre-fix cost', async () => {
      const baseline = await singleLineBaselineMs();
      // 300 lines may cost up to PER_LINE_FORK_RATIO x one line (floor 400 ms).
      // Per-line forking measured 17.6x, so it still fails this bound.
      const bound = Math.max(400, PER_LINE_FORK_RATIO * baseline);
      // Median of 3 (see medianElapsedMs) — a lone slow sample must not flip
      // a healthy run past the bound (#1739). #1742: passing `bound` lets a
      // clearly-over-bound run exit after 2 samples instead of 3, trimming
      // worst-case wall-clock on a defective/overloaded runner.
      const elapsed = await medianElapsedMs(line300, bound);
      expect(elapsed).toBeLessThan(bound);
    }, 30000);

    it('should classify a 1000-line heredoc in well under the pre-fix cost', async () => {
      const baseline = await singleLineBaselineMs();
      // Per-line heredoc-body trimming measured 43x one line; healthy is ~2.2x.
      const bound = Math.max(500, PER_LINE_FORK_RATIO * baseline);
      // Median of 3 (see medianElapsedMs) — a lone slow sample must not flip
      // a healthy run past the bound (#1739). #1742: passing `bound` lets a
      // clearly-over-bound run exit after 2 samples instead of 3, trimming
      // worst-case wall-clock on a defective/overloaded runner.
      const elapsed = await medianElapsedMs(heredoc1000, bound);
      expect(elapsed).toBeLessThan(bound);
    }, 30000);

    // --- B (#1650): stdin that is not a JSON OBJECT (a bare string, a JSON
    // array, a scalar) made the first `jq -r` fail; "set -euo pipefail" then
    // took the hook down with rc=5. A hook must never crash the tool call it
    // observes, so a non-object payload is swallowed: exit 0, no stdout.

    it('NEGATIVE: should exit 0 with no stdout on non-JSON stdin', async () => {
      const result = await runStuckDetector('not json at all');
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe('');
    });

    it('NEGATIVE: should exit 0 with no stdout on a JSON array', async () => {
      const result = await runStuckDetector('[1,2,3]');
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe('');
    });

    it('NEGATIVE: should exit 0 with no stdout on a JSON scalar', async () => {
      const result = await runStuckDetector('"a string"');
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe('');
    });

    it('NEGATIVE: should exit 0 with no stdout on JSON null', async () => {
      const result = await runStuckDetector('null');
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe('');
    });

    it('NEGATIVE: should exit 0 with no stdout on empty stdin', async () => {
      const result = await runStuckDetector('');
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe('');
    });

    it('NEGATIVE: should exit 0 with no stdout on truncated JSON', async () => {
      const result = await runStuckDetector('{"tool_name": "Bash"');
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe('');
    });

    it('POSITIVE: should still pass a well-formed object through to stdout', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/foo.ts' });
      const result = await runStuckDetector(input);
      expect(result.exitCode).toBe(0);
      expect(result.stdout.trim()).toBe(input);
    });

    it('POSITIVE: should still hard-block after a non-object payload is swallowed', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/src/foo.ts' });
      await runStuckDetector('not json at all');
      const result = await runNTimes(input, 3);
      expect(result.exitCode).toBe(2);
    });
  });

  // -----------------------------------------------------------------
  // Remaining "printf | sed" trims removed (#1656 E)
  // -----------------------------------------------------------------

  describe('sed-free per-line trim and heredoc delimiter scan (#1656 E)', () => {
    function lastEntry(): Record<string, string> {
      const raw = require('node:fs').readFileSync(historyFilePath(), 'utf-8') as string;
      const lines = raw.trim().split('\n');
      return JSON.parse(lines[lines.length - 1]);
    }

    async function readonlyOf(command: string): Promise<string> {
      await runStuckDetector(makeInput({ tool_name: 'Bash', command }));
      return lastEntry().readonly;
    }

    // #1650 A converted the two SINGLE-LINE trims to parameter expansion but
    // left two "printf | sed" sites behind: Step 0 trims EVERY line of a
    // multi-line command (sed applies "^"/"$" once per line, so it is not the
    // same transformation as a whole-string trim) and the heredoc opener scan
    // extracted the delimiter with "sed -n -E". Both are pure bash now — a
    // per-line read loop and bash's own "=~". Every assertion below is a
    // regression check: the rewrite must not move a single verdict.
    //
    // Verified separately against the pre-change script over 51 hand-built
    // boundary cases and 200 seeded fuzz cases (LC_ALL=C and en_US.UTF-8):
    // 0 differences in verdict or in _strip_heredoc_bodies output bytes.

    // --- Step 0: per-line trim of a multi-line command.

    it('NEGATIVE: should keep a padded all-read-only multi-line command read-only', async () => {
      expect(await readonlyOf('  git status  \n  pwd  ')).toBe('true');
    });

    it('POSITIVE: should still see a write hidden on a padded last line', async () => {
      expect(await readonlyOf('  git status  \n  rm -rf build  ')).toBe('false');
    });

    it('NEGATIVE: should keep a tab-padded single-line command read-only', async () => {
      expect(await readonlyOf('\t ls -la \t')).toBe('true');
    });

    it('NEGATIVE: should keep blank and whitespace-only lines harmless', async () => {
      expect(await readonlyOf('  ls  \n\n   \n  pwd  ')).toBe('true');
    });

    // --- Delimiter scan: the shapes the old ERE accepted, and the ones it
    // deliberately rejected. "^.*" is greedy in both engines, so the LAST
    // "<<" on the line still wins.

    it('NEGATIVE: should still strip a tab-indented "<<-" heredoc body', async () => {
      expect(await readonlyOf('cat <<-EOF\n\tbody\n\tEOF\nls')).toBe('true');
    });

    it('POSITIVE: should still see a write after a "<<-" heredoc body', async () => {
      expect(await readonlyOf('cat <<-EOF\n\tbody\n\tEOF\nrm -rf x')).toBe('false');
    });

    it('NEGATIVE: should still accept a double-quoted delimiter', async () => {
      expect(await readonlyOf('cat <<"EOF"\nbody\nEOF\nls')).toBe('true');
    });

    it('NEGATIVE: should still accept whitespace between "<<" and the delimiter', async () => {
      expect(await readonlyOf('cat << EOF\nbody\nEOF\nls')).toBe('true');
    });

    it('NEGATIVE: should still settle on the LAST "<<" of an opener line', async () => {
      expect(await readonlyOf('cat <<A; cat <<B\nb\nB\nls')).toBe('true');
    });

    it('NEGATIVE: should still treat "<<<" as a herestring, not a heredoc', async () => {
      expect(await readonlyOf('ls <<<EOF\npwd')).toBe('true');
    });

    it('NEGATIVE: should still ignore a shift-like "<<" with a numeric operand', async () => {
      expect(await readonlyOf('echo 1 << 2\nls')).toBe('true');
    });

    it('POSITIVE: should still reject a line-leading "<<" as an opener', async () => {
      expect(await readonlyOf('<<EOF\nbody\nEOF\nls')).toBe('false');
    });

    it('POSITIVE: should still reject a delimiter that starts with a digit', async () => {
      expect(await readonlyOf('cat <<"123"\nbody\n123\nls')).toBe('false');
    });

    // --- Locale independence of the delimiter scan.
    //
    // The hook has no BASH_SOURCE guard, so sourcing it whole would run the
    // hook and exit; slicing at the "input=$(cat)" anchor is the only way to
    // reach the classifier helpers directly. It is also the only way to feed
    // them a raw invalid UTF-8 byte at all — the normal path arrives through
    // jq, which normalises the payload first.
    //
    // With sed, an opener line carrying an invalid byte died with
    // "RE error: illegal byte sequence" on every extraction. bash's "=~"
    // reports no match instead, so the scan stays silent and the lines after
    // the (undetected) opener are still handed to the classifier.
    function runAgainstFunctions(body: string): Promise<ScriptResult> {
      const awkSlice = String.raw`awk '/^input=\$\(cat\)$/{exit} {print}'`;
      const driver = [
        'set -uo pipefail',
        'prelude="$(mktemp "${TMPDIR:-/tmp}/sd-funcs-XXXXXX")"',
        `${awkSlice} '${STUCK_DETECTOR_SCRIPT}' > "$prelude"`,
        '. "$prelude"',
        body,
      ].join('\n');
      return new Promise((resolve_) => {
        // A UTF-8 locale is what makes sed reject the byte; on a machine
        // without one the probe degrades to a plain equivalence check rather
        // than failing.
        const child = spawn('bash', ['-c', driver], {
          env: hookEnvironment({ LC_ALL: 'C.UTF-8' }),
        });
        let stdout = '';
        let stderr = '';
        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (c: string) => {
          stdout += c;
        });
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (c: string) => {
          stderr += c;
        });
        child.on('close', (code: number | null) => {
          resolve_({ stdout, stderr, exitCode: code ?? -1 });
        });
        child.stdin.end();
      });
    }

    it('POSITIVE: should scan an opener line with invalid UTF-8 without a regex error', async () => {
      const result = await runAgainstFunctions(
        [
          `cmd=$'cat <<EOF \\xff\\xfe\\nbody\\nEOF\\nrm -rf /x'`,
          'out="$(_strip_heredoc_bodies "$cmd")"',
          'case "$out" in *"rm -rf /x"*) echo KEPT;; *) echo LOST;; esac',
          'echo DONE',
        ].join('\n')
      );
      expect(result.stdout).toContain('DONE');
      expect(result.stdout).toContain('KEPT');
      expect(result.stderr).not.toContain('illegal byte sequence');
    });

    it('NEGATIVE: should still drop the body of a well-formed heredoc', async () => {
      const result = await runAgainstFunctions(
        [
          `cmd=$'cat <<EOF\\nbody\\nEOF\\nrm -rf /x'`,
          'out="$(_strip_heredoc_bodies "$cmd")"',
          'case "$out" in *body*) echo BODY_KEPT;; *) echo BODY_DROPPED;; esac',
          'case "$out" in *"rm -rf /x"*) echo KEPT;; *) echo LOST;; esac',
          'echo DONE',
        ].join('\n')
      );
      expect(result.stdout).toContain('BODY_DROPPED');
      expect(result.stdout).toContain('KEPT');
      expect(result.stdout).toContain('DONE');
      expect(result.stderr).toBe('');
    });
  });

  // -----------------------------------------------------------------
  // One jq call for all fields of a record (v2.0.51)
  // -----------------------------------------------------------------
  describe('one jq call for all fields (v2.0.51)', () => {
    /** A `jq` on PATH that counts its starts and fails with exit 5 on start number `failAt`. */
    function jqStub(failAt = 0): { env: Record<string, string>; starts: () => number } {
      const bin = join(testRuntime, `bin-${failAt}`);
      const count = join(bin, 'count');
      mkdirSync(bin);
      writeFileSync(count, '');
      writeFileSync(
        join(bin, 'jq'),
        `#!/bin/bash\nprintf x >> '${count}'\n[ "$(wc -c < '${count}')" -ne ${failAt} ] || exit 5\nexec '${Bun.which('jq')}' "$@"\n`,
        { mode: 0o755 }
      );
      return {
        env: { PATH: `${bin}:${process.env.PATH}` },
        starts: () => readFileSync(count, 'utf8').length,
      };
    }

    function history(): Array<Record<string, string>> {
      if (!existsSync(historyFilePath())) return [];
      const lines = readFileSync(historyFilePath(), 'utf8').split('\n').filter(Boolean);
      return lines.map((line) => JSON.parse(line));
    }

    for (const [name, input] of [
      ['Bash', makeInput({ tool_name: 'Bash', command: 'make', output: 'x'.repeat(90_000) })],
      ['Edit', makeInput({ tool_name: 'Edit', file_path: '/a.ts', old_string: 'x' })],
    ] as const) {
      it(`starts jq three times for a ${name} record: fields, encoding, history entry`, async () => {
        const stub = jqStub();
        expect((await runStuckDetector(input, stub.env)).exitCode).toBe(0);
        expect(stub.starts()).toBe(3);
        expect(history()).toHaveLength(1);
      });
    }

    it('still blocks the third identical edit when the call that reads the fields fails', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/a.ts', old_string: 'x' });
      await runNTimes(input, 2);
      const stub = jqStub(1);
      const result = await runStuckDetector(input, stub.env);
      expect(stub.starts()).toBeGreaterThan(3);
      expect(result.exitCode).toBe(2);
      expect(history()).toHaveLength(3);
    });

    it('stops with the exit code of jq when a later call fails', async () => {
      const input = makeInput({ tool_name: 'Edit', file_path: '/a.ts', old_string: 'x' });
      for (const call of [2, 3]) {
        const result = await runStuckDetector(input, jqStub(call).env);
        expect([call, result.exitCode, result.stdout]).toEqual([call, 5, '']);
      }
      expect(history()).toEqual([]);
    });

    it('passes a payload of two JSON documents through and records it', async () => {
      const record = makeInput({ tool_name: 'Edit', file_path: '/a.ts', old_string: 'x' });
      const result = await runStuckDetector(`${record}\n${record}`);
      expect(result).toMatchObject({ exitCode: 0, stdout: `${record}\n${record}\n` });
      expect(history().map((entry) => entry.tool)).toEqual(['Edit\nEdit']);
    });

    it('cuts the preview at 200 bytes, before a character that does not fit and before newlines', async () => {
      const cases: ReadonlyArray<readonly [string, string]> = [
        ['x'.repeat(90_000), 'x'.repeat(200)],
        [`${'x'.repeat(197)}가나`, `${'x'.repeat(197)}가`],
        [`${'x'.repeat(198)}가나`, 'x'.repeat(198)],
        ['가'.repeat(90_000), '가'.repeat(66)],
        ['é'.repeat(300), 'é'.repeat(100)],
        [`a${'👍'.repeat(300)}`, `a${'👍'.repeat(49)}`],
        [`${'x'.repeat(199)}\n\n가`, 'x'.repeat(199)],
        [`${'x'.repeat(199)}\n\n`, 'x'.repeat(199)],
        [`${'\n'.repeat(250)}tail`, ''],
        ['a\n\n', 'a'],
      ];
      for (const [stdout, preview] of cases) {
        cleanHistory();
        const record = {
          tool_name: 'Bash',
          tool_input: { command: 'c' },
          tool_response: { stdout },
        };
        await runStuckDetector(JSON.stringify(record));
        expect(history().map((entry) => entry.preview)).toEqual([preview]);
        expect(Buffer.byteLength(preview)).toBeLessThanOrEqual(200);
        // The separate extraction calls (a NUL elsewhere in the record) give the same preview.
        cleanHistory();
        await runStuckDetector(JSON.stringify({ ...record, note: '\0' }));
        expect(history().map((entry) => entry.preview)).toEqual([preview]);
      }
    });

    it('keeps characters on the border of a 4,095-byte block in command and edit hash', async () => {
      for (const offset of [4092, 4093, 4094, 4095]) {
        for (const build of [
          (pad: string) => makeInput({ tool_name: 'Edit', file_path: '/b', old_string: pad }),
          (pad: string) => makeInput({ tool_name: 'Edit', file_path: pad, old_string: 'o' }),
        ]) {
          cleanHistory();
          const pad = 'x'.repeat(offset - build('MARK').indexOf('MARK'));
          const result = await runNTimes(build(`${pad}가나다`), 3);
          expect([offset, result.exitCode]).toEqual([offset, 2]);
          expect(readFileSync(historyFilePath(), 'utf8')).not.toContain('\uFFFD');
        }
      }
    });

    it('records fields of an unusual type or with a NUL as separate calls did', async () => {
      // bash 5 warns about a NUL on stderr, so only exit code and record are compared.
      const cases: ReadonlyArray<readonly [string, string, string]> = [
        ['{"tool_name":7,"tool_input":{"file_path":"/x"}}', '7', '/x'],
        ['{"tool_name":"Bash","tool_input":{"command":12}}', 'Bash', '12'],
        ['{"tool_name":"Bash","tool_input":{"command":"a\\u0000b"}}', 'Bash', 'ab'],
      ];
      for (const [input, tool, path] of cases) {
        cleanHistory();
        expect((await runStuckDetector(input)).exitCode).toBe(0);
        expect(history()).toMatchObject([{ tool, path }]);
      }
      cleanHistory();
      const result = await runStuckDetector('{"tool_name":"Bash","tool_input":"text"}');
      expect(result.exitCode).toBe(5);
      expect(history()).toEqual([]);
    });
  });
});
