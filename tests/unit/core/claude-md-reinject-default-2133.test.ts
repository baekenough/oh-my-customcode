/**
 * #2133: claude-md-reinject.sh leaves the CLAUDE.md text out unless OMCUSTOM_CLAUDEMD_REINJECT is
 * exactly `1` or `on`. The task-state restore note (#2048) does not depend on that variable, nor on
 * CLAUDE.md being there or readable.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const HOOK = '.claude/hooks/scripts/claude-md-reinject.sh';
const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPT = join(REPO_ROOT, 'templates', HOOK);

const CLAUDE_MD = '# Rules\n\n<!-- hidden -->\n\nR2133-BODY\n';
const BODY =
  '[claude-md-reinject] CLAUDE.md re-injection (source: compact)\n\n# Rules\n\n\n\nR2133-BODY';
const BODY_LOG = '[claude-md-reinject] CLAUDE.md re-injection (source: compact)\n';
const NOTE_LOG = '[claude-md-reinject] task-state restore note (source: compact)\n';

interface Outcome {
  exitCode: number;
  stdout: string;
  stderr: string;
}

const SILENT: Outcome = { exitCode: 0, stdout: '', stderr: '' };

let root: string;
let project: string;
let stateDir: string;
let stateFile: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'omcc-reinject-2133-'));
  project = join(root, 'project');
  stateDir = join(root, 'state');
  mkdirSync(project);
  mkdirSync(stateDir, { mode: 0o700 });
  // The hook reads the file of its parent process, which is this test process.
  stateFile = join(stateDir, `.claude-task-state-${process.pid}.json`);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function writeClaudeMd(): void {
  writeFileSync(join(project, 'CLAUDE.md'), CLAUDE_MD);
}

function writeState(): void {
  writeFileSync(stateFile, JSON.stringify({ dev_stage: 'implement', autonomous_mode: true }));
}

function note(): string {
  // The hook shell-quotes the command's path with %q, so a TMPDIR with a space changes it.
  const quoted = Bun.spawnSync(['bash', '-c', 'printf %q "$1"', 'q', stateFile]).stdout.toString();
  return `[task-state-restore] The PreCompact hook saved task state at ${stateFile}. Read that file to restore the active pipeline, dev stage and autonomous mode before continuing: cat ${quoted}\nSaved summary: dev stage: implement; autonomous mode: on`;
}

/** Runs the hook; `value` is OMCUSTOM_CLAUDEMD_REINJECT, `undefined` leaves it unset. */
function run(value?: string, extra: Record<string, string> = {}, source = 'compact'): Outcome {
  const env: Record<string, string> = {};
  for (const [key, inherited] of Object.entries(process.env)) {
    if (inherited === undefined || /^(OMCUSTOM_|HC_|GIT_|CLAUDE_)/.test(key)) continue;
    env[key] = inherited;
  }
  const result = Bun.spawnSync({
    cmd: ['bash', SCRIPT],
    cwd: project,
    env: {
      ...env,
      CLAUDE_PROJECT_DIR: project,
      OMCUSTOM_STATE_DIR: stateDir,
      ...(value === undefined ? {} : { OMCUSTOM_CLAUDEMD_REINJECT: value }),
      ...extra,
    },
    stdin: new TextEncoder().encode(JSON.stringify({ hook_event_name: 'SessionStart', source })),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
}

/** The complete outcome of a run that emits `context` and logs `log`. */
function emits(context: string, log: string): Outcome {
  const hookSpecificOutput = { hookEventName: 'SessionStart', additionalContext: context };
  return { exitCode: 0, stdout: `${JSON.stringify({ hookSpecificOutput })}\n`, stderr: log };
}

describe('claude-md-reinject.sh — CLAUDE.md is opt-in (#2133)', () => {
  it('the deployed template is the same file', () => {
    expect(readFileSync(SCRIPT, 'utf-8')).toBe(readFileSync(join(REPO_ROOT, HOOK), 'utf-8'));
  });

  it('default, no saved state: no output', () => {
    writeClaudeMd();
    expect(run()).toEqual(SILENT);
  });

  it('default, saved state: the restore note and nothing else', () => {
    writeClaudeMd();
    writeState();
    expect(run()).toEqual(emits(note(), NOTE_LOG));
  });

  it('default: a saved state that fails the ownership checks is not announced', () => {
    writeClaudeMd();
    const victim = join(root, 'victim.json');
    writeFileSync(victim, '{"dev_stage":"implement"}');
    symlinkSync(victim, stateFile);
    expect(run()).toEqual(SILENT);
  });

  it.each([
    '',
    '0',
    'off',
    'ON',
    'On',
    'true',
    'yes',
    '11',
    '1 ',
    ' 1',
    'on ',
    'one',
  ])('OMCUSTOM_CLAUDEMD_REINJECT=%p counts as off', (value) => {
    writeClaudeMd();
    expect(run(value)).toEqual(SILENT);
    writeState();
    expect(run(value)).toEqual(emits(note(), NOTE_LOG));
  });

  // `on` was the documented name of the old default, so an explicit `on` keeps its meaning.
  it.each([
    '1',
    'on',
  ])('OMCUSTOM_CLAUDEMD_REINJECT=%p: CLAUDE.md, then the note, as before #2133', (value) => {
    writeClaudeMd();
    expect(run(value)).toEqual(emits(BODY, BODY_LOG));
    writeState();
    expect(run(value)).toEqual(emits(`${BODY}\n\n${note()}`, BODY_LOG));
  });
});

// One argument of a program may hold 128 KiB on Linux, all of them together 1 MiB on macOS.
describe('claude-md-reinject.sh — long texts', () => {
  it.each([undefined, '1', 'on'])('a source of 1.2 million characters is cut (%p)', (value) => {
    writeClaudeMd();
    writeState();
    const cut = (text: string) => text.replace('source: compact', `source: ${'s'.repeat(64)}`);
    expect(run(value, {}, 's'.repeat(1_200_000))).toEqual(
      value === undefined
        ? emits(note(), cut(NOTE_LOG))
        : emits(cut(`${BODY}\n\n${note()}`), cut(BODY_LOG))
    );
  });

  // Lines longer than 64 KiB of three-byte characters: a reader that cuts there breaks some.
  it.each([
    ['one argument on Linux', 50_000],
    ['all arguments', 500_000],
  ])('a CLAUDE.md beyond the limit of %s arrives whole, with the note', (_label, length) => {
    const text = `a${'가'.repeat(length)}\nend`;
    writeFileSync(join(project, 'CLAUDE.md'), `${text}\n`);
    writeState();
    const header = BODY_LOG.trimEnd();
    expect(run('1', { OMCUSTOM_CLAUDEMD_REINJECT_MAX_BYTES: '9000000' })).toEqual(
      emits(`${header}\n\n${text}\n\n${note()}`, BODY_LOG)
    );
  });
});

describe('claude-md-reinject.sh — CLAUDE.md problems do not suppress the note (#2133)', () => {
  const PROBLEMS: Array<[string, () => void]> = [
    ['missing', () => undefined],
    ['a directory', () => mkdirSync(join(project, 'CLAUDE.md'))],
    ['a dangling link', () => symlinkSync(join(root, 'nowhere'), join(project, 'CLAUDE.md'))],
    ['empty', () => writeFileSync(join(project, 'CLAUDE.md'), '')],
    ['oversized', () => writeFileSync(join(project, 'CLAUDE.md'), 'x'.repeat(102_401))],
  ];

  for (const value of [undefined, '1']) {
    const mode = value === undefined ? 'default' : 'opted in';
    for (const [label, arrange] of PROBLEMS) {
      it(`${mode}, CLAUDE.md ${label}: silent without state, the note with it`, () => {
        arrange();
        expect(run(value)).toEqual(SILENT);
        writeState();
        expect(run(value)).toEqual(emits(note(), NOTE_LOG));
      });
    }

    // Root reads a mode 000 file, so the case cannot be set up there.
    it.skipIf(process.getuid?.() === 0)(`${mode}, CLAUDE.md unreadable: exit 0, the note`, () => {
      writeClaudeMd();
      chmodSync(join(project, 'CLAUDE.md'), 0o000);
      const silent = run(value);
      expect({ exitCode: silent.exitCode, stdout: silent.stdout }).toEqual({
        exitCode: 0,
        stdout: '',
      });
      writeState();
      const { exitCode, stdout } = run(value);
      expect({ exitCode, stdout }).toEqual({ exitCode: 0, stdout: emits(note(), '').stdout });
    });
  }

  it('a project directory that does not exist does not fail the hook', () => {
    writeState();
    const gone = { CLAUDE_PROJECT_DIR: join(root, 'gone') };
    expect(run(undefined, gone)).toEqual(emits(note(), NOTE_LOG));
    expect(run('1', gone)).toEqual(emits(note(), NOTE_LOG));
  });
});
