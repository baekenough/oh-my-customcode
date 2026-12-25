/**
 * Error and rarely taken paths of the sync command, snapshot export and the hook matcher
 * converter (#2115).
 *
 * Bun 1.4.5 reports never-executed catch bodies and throws that 1.4.2 counted as hit; these tests
 * run them. Spies only (restored after each test), no mock.module.
 */

import { afterEach, beforeAll, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Command } from 'commander';
import { syncCommand } from '../../../src/cli/sync.js';
import {
  analyzeMatcher,
  convertHooksEntry,
  fieldNodeToJq,
  parseMatcherExpr,
} from '../../../src/core/hooks-settings.js';
import { LOCKFILE_NAME } from '../../../src/core/lockfile.js';
import * as syncCore from '../../../src/core/sync.js';
import { initI18n } from '../../../src/i18n/index.js';
import * as fsUtils from '../../../src/utils/fs.js';

// chmod does not restrict root, so the unreadable-directory case cannot be built as root.
const isRoot = process.getuid?.() === 0;

let dir: string;
const spies: Array<{ mockRestore: () => void }> = [];

beforeAll(async () => {
  await initI18n('en');
});

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'omcc-error-paths-'));
});

afterEach(async () => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  await rm(dir, { recursive: true, force: true });
});

describe('syncCommand: export and removed files', () => {
  async function run(args: string[]): Promise<{ out: string; codes: unknown[] }> {
    const lines: string[] = [];
    const codes: unknown[] = [];
    const record = (...parts: unknown[]) => {
      lines.push(parts.join(' '));
    };
    spies.push(spyOn(console, 'log').mockImplementation(record));
    spies.push(spyOn(console, 'error').mockImplementation(record));
    spies.push(
      spyOn(process, 'exit').mockImplementation(((code?: number) => {
        codes.push(code);
        throw new Error('exit');
      }) as never)
    );
    const program = new Command();
    program.exitOverride();
    syncCommand(program);
    await program.parseAsync(['node', 'omcustom', 'sync', ...args]).catch((error: Error) => {
      if (error.message !== 'exit') throw error;
    });
    return { out: lines.join('\n'), codes };
  }

  it('reports the exported snapshot', async () => {
    spies.push(
      spyOn(syncCore, 'exportSnapshot').mockResolvedValue({
        success: true,
        exportPath: '/snap',
        fileCount: 3,
      })
    );
    const { out, codes } = await run(['--export', 'snap']);
    expect(out).toContain('Snapshot exported: /snap (3 files)');
    expect(out).toContain('omcustom init --from-snapshot /snap');
    expect(codes).toEqual([]);
  });

  it('exits 1 when there is nothing to export', async () => {
    spies.push(
      spyOn(syncCore, 'exportSnapshot').mockResolvedValue({
        success: false,
        exportPath: '/snap',
        fileCount: 0,
      })
    );
    const { out, codes } = await run(['--export', 'snap']);
    expect(out).toContain('Export failed');
    expect(codes).toEqual([1]);
  });

  it('lists removed files', async () => {
    spies.push(
      spyOn(syncCore, 'syncCheck').mockResolvedValue({
        inSync: false,
        added: [],
        removed: ['.claude/rules/gone.md'],
        modified: [],
        unchanged: 0,
        referenceVersion: '1.0.0',
        currentVersion: '1.0.0',
        totalTracked: 0,
      })
    );
    const { out, codes } = await run([]);
    expect(out).toContain('1 files removed');
    expect(out).toContain('removed: .claude/rules/gone.md');
    expect(codes).toEqual([1]);
  });
});

describe('exportSnapshot: unreadable input', () => {
  async function project(): Promise<string> {
    const target = join(dir, 'project');
    await mkdir(join(target, '.claude', 'rules'), { recursive: true });
    await writeFile(join(target, '.claude', 'rules', 'a.md'), 'a');
    return target;
  }

  it('records version 0.0.0 when the package versions cannot be read', async () => {
    const target = await project();
    spies.push(spyOn(fsUtils, 'readJsonFile').mockRejectedValue(new Error('unreadable')));
    const out = join(dir, 'out');

    const result = await syncCore.exportSnapshot(target, out);

    expect(result.success).toBe(true);
    const lock = JSON.parse(await readFile(join(out, LOCKFILE_NAME), 'utf8'));
    expect(lock.generatorVersion).toBe('0.0.0');
    expect(lock.templateVersion).toBe('0.0.0');
  });

  it('does not count a dangling link already in the output', async () => {
    const target = await project();
    const out = join(dir, 'out');
    await mkdir(out);
    await symlink(join(dir, 'missing'), join(out, 'dangling'));

    const result = await syncCore.exportSnapshot(target, out, { force: true });

    // the rule file and the lockfile
    expect(result.fileCount).toBe(2);
  });

  it.skipIf(isRoot)('does not count the content of an unreadable output directory', async () => {
    const target = await project();
    const out = join(dir, 'out');
    const locked = join(out, 'locked');
    await mkdir(locked, { recursive: true });
    await writeFile(join(locked, 'x'), 'x');
    await chmod(locked, 0o000);
    try {
      const result = await syncCore.exportSnapshot(target, out, { force: true });
      expect(result.fileCount).toBe(2);
    } finally {
      await chmod(locked, 0o700);
    }
  });
});

describe('hook matcher parser: rejected expressions', () => {
  const rejected: Array<[string, string]> = [
    ['', 'empty matcher expression'],
    ['tool == "a', 'unterminated string literal'],
    ['tool == "a" )', 'trailing tokens'],
    ['(tool == "a" tool', "expected ')'"],
    ['tool', 'unexpected end of matcher expression'],
    ['== "a"', 'expected identifier'],
    ['tool "a"', "expected '==' or 'matches'"],
    ['tool == other', 'expected string literal'],
    ['file == "a"', 'only'],
    ['tool == "a" # x', 'unexpected character'],
  ];
  for (const [input, message] of rejected) {
    it(`rejects ${JSON.stringify(input)}`, () => {
      expect(() => parseMatcherExpr(input)).toThrow(message);
    });
  }

  it('treats a negated tool test as tool-only', () => {
    expect(analyzeMatcher('!(tool == "A") && tool == "B"')).toEqual({
      toolRegex: 'B',
      fieldNode: null,
    });
  });

  it('falls back to the tool name when no top-level clause names one', () => {
    const analysis = analyzeMatcher(
      'tool_input.a matches "x" && (tool == "A" || tool_input.b matches "y")'
    );
    expect(analysis).toEqual({ toolRegex: 'A', fieldNode: null });
  });

  it('refuses a field condition with no tool name at all', () => {
    expect(() => analyzeMatcher('tool_input.a matches "x"')).toThrow('cannot extract a tool');
  });

  it('compiles "or" and "not" conditions to jq', () => {
    const jq = fieldNodeToJq(
      parseMatcherExpr('!(tool_input.a matches "x" || tool_input.b matches "y")')
    );
    expect(jq).toBe(
      '((((.tool_input.a // "") | test("x")) or ((.tool_input.b // "") | test("y"))) | not)'
    );
    const run = (input: object) =>
      Bun.spawnSync(['jq', '-c', jq], { stdin: Buffer.from(JSON.stringify(input)) })
        .stdout.toString()
        .trim();
    expect(run({ tool_input: { a: 'n', b: 'y' } })).toBe('false');
    expect(run({ tool_input: { a: 'n', b: 'n' } })).toBe('true');
  });
});

describe('convertHooksEntry: unclassified and empty entries', () => {
  it('wraps a guard around an unclassified condition and warns', () => {
    const warnings: string[] = [];
    const entry = convertHooksEntry(
      'PreToolUse',
      {
        matcher: 'tool == "Bash" && tool_input.command matches "zzz"',
        description: 'not in the classification table',
        hooks: [{ type: 'command', command: 'echo hi' }],
      },
      warnings
    );
    expect(entry?.matcher).toBe('Bash');
    expect(entry?.hooks[0]?.command).toContain('zzz');
    expect(warnings.join('\n')).toContain('defaulted to wrap-guard');
  });

  it('drops an entry that has no hooks', () => {
    expect(convertHooksEntry('Stop', { matcher: '*', hooks: [] }, [] as string[])).toBeNull();
  });
});
