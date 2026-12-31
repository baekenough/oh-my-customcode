/**
 * #2133: claude-md-reinject.sh leaves the CLAUDE.md text out unless OMCUSTOM_CLAUDEMD_REINJECT is
 * exactly `1` or `on`. The task-state restore note (#2048) does not depend on that variable, nor on
 * CLAUDE.md being there or readable.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const HOOK = '.claude/hooks/scripts/claude-md-reinject.sh';
const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPT = join(REPO_ROOT, 'templates', HOOK);
const PRECOMPACT = join(REPO_ROOT, 'templates/.claude/hooks/scripts/task-state-precompact.sh');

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
function run(
  value?: string,
  extra: Record<string, string> = {},
  source = 'compact',
  more: Record<string, unknown> = {}
): Outcome {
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
    stdin: new TextEncoder().encode(
      JSON.stringify({ hook_event_name: 'SessionStart', source, ...more })
    ),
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

describe('claude-md-reinject.sh — the compaction of a subagent', () => {
  // The task state, the herdr list and the CLAUDE.md option belong to the main conversation.
  it('prints nothing, whatever is saved or switched on', () => {
    writeClaudeMd();
    writeState();
    const agent = { session_id: 's', agent_id: 'a3ae6d38ab3666232', agent_type: 'Explore' };
    for (const value of [undefined, '1']) {
      expect(run(value, {}, 'compact', agent)).toEqual(SILENT);
    }
  });

  it.each([null, '', 7, {}])('agent_id %j is no subagent: the note is printed', (agent_id) => {
    writeState();
    expect(run(undefined, {}, 'compact', { agent_id })).toEqual(emits(note(), NOTE_LOG));
  });
});

describe('PreCompact → SessionStart(compact)', () => {
  const stage = () => join(stateDir, `.claude-dev-stage-${process.pid}`);
  const pipeline = (name: string) => join(stateDir, `.claude-pipeline-${name}-${process.pid}.json`);

  function compact(input = '{"trigger":"auto"}'): string {
    const result = Bun.spawnSync(['bash', PRECOMPACT], {
      cwd: project,
      env: { PATH: process.env.PATH, OMCUSTOM_STATE_DIR: stateDir, HOME: root },
      stdin: new TextEncoder().encode(input),
    });
    expect(result.exitCode).toBe(0);
    // Claude Code takes the stdout of a PreCompact hook as instructions for the summary.
    expect(result.stdout.toString()).toBe('');
    return result.stderr.toString();
  }

  for (const [label, input] of [
    ['normal', '{"trigger":"manual","custom_instructions":"keep the plan"}'],
    ['empty', ''],
    ['broken', '{"trigger":'],
  ] as const) {
    it(`prints nothing and saves the state with ${label} input`, () => {
      writeFileSync(stage(), 'review');
      expect(compact(input)).toBe('');
      expect(JSON.parse(readFileSync(stateFile, 'utf8')).dev_stage).toBe('review');
    });
  }

  it('prints nothing and exits 0 without jq and cat, and with stdin closed', () => {
    const bash = Bun.which('bash') ?? '/bin/bash';
    for (const [path, command] of [
      [root, '"$0" "$1"'],
      [process.env.PATH ?? '', '"$0" "$1" <&-'],
    ]) {
      const result = Bun.spawnSync([bash, '-c', command, bash, PRECOMPACT], {
        cwd: project,
        env: { PATH: path, OMCUSTOM_STATE_DIR: stateDir, HOME: root },
      });
      expect([result.exitCode, result.stdout.toString()]).toEqual([0, '']);
    }
  });

  it('reads an input larger than the pipe buffer to its end', () => {
    // pipefail also reports the writer: a hook that leaves early kills it (141).
    const command = 'set -o pipefail; head -c 1000000 /dev/zero | "$0" "$1"';
    const bash = Bun.which('bash') ?? '/bin/bash';
    const result = Bun.spawnSync([bash, '-c', command, bash, PRECOMPACT], {
      cwd: project,
      env: { PATH: process.env.PATH, OMCUSTOM_STATE_DIR: stateDir, HOME: root },
    });
    expect([result.exitCode, result.stdout.length]).toEqual([0, 0]);
  });

  for (const [label, arrange] of [
    ['no state', () => {}],
    [
      'tool count only',
      () => writeFileSync(join(stateDir, `claude-tool-count-${process.pid}`), '4'),
    ],
    [
      'blank dev stage',
      () => {
        writeState();
        writeFileSync(stage(), '  \t\r\n  ');
      },
    ],
    ['empty pipeline', () => writeFileSync(pipeline('a'), '{}')],
    ['non-object pipeline', () => writeFileSync(pipeline('a'), '[1]')],
  ] as const) {
    it(`${label} leaves no snapshot or restore note`, () => {
      arrange();
      compact();
      expect(existsSync(stateFile)).toBe(false);
      expect(run()).toEqual(SILENT);
    });
  }

  /** A state file, last changed `at` seconds after a fixed moment. */
  function pipelineAt(name: string, text: string, at: number): string {
    const file = pipeline(name);
    writeFileSync(file, text);
    utimesSync(file, 1_800_000_000 + at, 1_800_000_000 + at);
    return file;
  }
  /** The value of `step` in the snapshot. */
  function saved(): unknown {
    compact();
    if (!existsSync(stateFile)) return undefined;
    return JSON.parse(readFileSync(stateFile, 'utf8')).pipeline?.step;
  }
  const [RUN_1, RUN_2, RUN_3] = ['20261230T100000Z', '20261231T090000Z', '20261231T100000Z'];

  it.each([
    ['two runs of one pipeline', `auto-dev-${RUN_1}`, `auto-dev-${RUN_2}`],
    ['the older run was changed last', `auto-dev-${RUN_2}`, `auto-dev-${RUN_1}`],
    ['two pipelines', `a-${RUN_2}`, `z-${RUN_1}`],
    ['two pipelines, the other way round', `z-${RUN_1}`, `a-${RUN_2}`],
    ['the old form of the name was changed last', `auto-dev-${RUN_2}`, 'auto-dev'],
    ['the new form was changed last', 'auto-dev', `auto-dev-${RUN_1}`],
    ['two old names', 'my-own-flow', 'a-b-c'],
  ])('saves the run that was changed last: %s', (_label, older, newer) => {
    pipelineAt(older, '{"step":"older"}', 0);
    pipelineAt(newer, '{"step":"newer"}', 5);
    expect(saved()).toBe('newer');
  });

  it('a change within the same second counts more than the start of the run', () => {
    pipelineAt(`p-${RUN_2}`, '{"step":"changed first"}', 0.1);
    pipelineAt(`p-${RUN_1}`, '{"step":"changed last"}', 0.9);
    expect(saved()).toBe('changed last');
  });

  it('three runs, the newest in the middle of the names', () => {
    pipelineAt(`p-${RUN_1}`, '{"step":1}', 1);
    pipelineAt(`p-${RUN_2}`, '{"step":2}', 9);
    pipelineAt(`p-${RUN_3}`, '{"step":3}', 5);
    expect(saved()).toBe(2);
  });

  it('equal times: the run that started last, whatever the pipelines are called', () => {
    pipelineAt(`b-${RUN_2}`, '{"step":"last start"}', 0);
    pipelineAt(`a-${RUN_1}`, '{"step":"first start"}', 0);
    pipelineAt(`z-${RUN_1}`, '{"step":"first start"}', 0);
    pipelineAt('zz', '{"step":"old form"}', 0);
    expect(saved()).toBe('last start');
  });

  it.each([
    ['broken', '{"step":'],
    ['empty', ''],
    ['an empty object', '{}'],
    ['a list', '[1]'],
    ['two documents', '{"step":1} {"step":2}'],
  ])('the newest is %s: the next one is saved', (_label, text) => {
    pipelineAt(`p-${RUN_1}`, '{"step":"oldest"}', 0);
    pipelineAt(`p-${RUN_2}`, '{"step":"next"}', 5);
    pipelineAt(`p-${RUN_3}`, text, 9);
    expect(saved()).toBe('next');
  });

  it('the newest cannot be read, or is a link: the next one is saved', () => {
    pipelineAt(`p-${RUN_2}`, '{"step":"next"}', 5);
    const victim = join(root, 'elsewhere.json');
    writeFileSync(victim, '{"step":"foreign"}');
    symlinkSync(victim, pipeline(`q-${RUN_3}`));
    const locked = pipelineAt(`p-${RUN_3}`, '{"step":"locked"}', 9);
    chmodSync(locked, 0o000);
    if (process.getuid?.() !== 0) expect(saved()).toBe('next');
  });

  it('a run of another session is not looked at', () => {
    pipelineAt(`p-${RUN_1}`, '{"step":"mine"}', 0);
    const other = join(stateDir, `.claude-pipeline-p-${RUN_3}-${process.pid}1.json`);
    writeFileSync(other, '{"step":"foreign"}');
    expect(saved()).toBe('mine');
  });

  it('restores only one nonempty pipeline object and includes only the tool count', () => {
    pipelineAt('a', '{}', 9);
    pipelineAt('b', '{"step":"review"}', 5);
    pipelineAt('c', '{"step":"earlier"}', 0);
    writeFileSync(join(stateDir, `claude-tool-count-${process.pid}`), '8');
    writeFileSync(stage(), '  \t  ');
    compact();
    expect(JSON.parse(readFileSync(stateFile, 'utf8'))).toEqual({
      captured_at: expect.any(String),
      autonomous_mode: false,
      pipeline: { step: 'review' },
      tool_calls: 8,
    });
    const restored = run();
    expect(restored.stderr).toBe(NOTE_LOG);
    expect(JSON.parse(restored.stdout).hookSpecificOutput.additionalContext).toContain(
      'pipeline: {"step":"review"}'
    );
  });

  it('ignores a stale loop counter while saving an active task', () => {
    writeFileSync(stage(), 'review');
    writeFileSync(join(stateDir, `.claude-loop-count-${process.pid}`), '3');
    compact();
    expect(JSON.parse(readFileSync(stateFile, 'utf8'))).not.toHaveProperty('loop_count');
  });

  it('saves the snapshot without announcing its path on stderr', () => {
    writeFileSync(stage(), 'review');
    expect(compact()).toBe('');
    expect(existsSync(stateFile)).toBe(true);
  });

  it('restores autonomous mode alone', () => {
    writeFileSync(join(stateDir, `.claude-autonomous-${process.pid}`), '');
    compact();
    expect(run().stdout).toContain('autonomous mode: on');
  });

  it('restores a stage alone and drops the snapshot after the stage ends', () => {
    writeFileSync(stage(), 'implement\n');
    compact();
    expect(run().stdout).toContain('dev stage: implement');
    rmSync(stage());
    compact();
    expect(existsSync(stateFile)).toBe(false);
    expect(run()).toEqual(SILENT);
  });

  it('leaves a refused snapshot path alone when inactive', () => {
    const victim = join(root, 'victim');
    writeFileSync(victim, 'untouched');
    symlinkSync(victim, stateFile);
    compact();
    expect(lstatSync(stateFile).isSymbolicLink()).toBe(true);
    expect(readFileSync(victim, 'utf8')).toBe('untouched');
    expect(run()).toEqual(SILENT);
  });
});
