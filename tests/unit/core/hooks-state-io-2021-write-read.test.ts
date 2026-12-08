import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

/**
 * #2021 lane A1b: the predictable state files that the A1b hooks and .claude/statusline.sh
 * overwrite or read go through the omcustom-state-io block (state_write, state_ok, state_read,
 * state_dir_ok).
 *
 * Isolation: every case runs in its own mkdtemp sandbox. OMCUSTOM_STATE_DIR and the per-file
 * envs (OMCUSTOM_TASK_COUNT_FILE, OMCUSTOM_TASK_OUTCOMES_FILE, OMCUSTOM_FAIL_MARKER_DIR,
 * OMCUSTOM_R007_MARKER_DIR, OMCUSTOM_COMPACT_COUNTER_FILE, OMCUSTOM_LOOP_COUNT_FILE) put every
 * state path there, so planted nodes never touch /tmp. A hook spawned directly by this process
 * sees process.pid as $PPID. Since #2040 the advisory marker dirs of agent-teams-advisor and
 * model-escalation-advisor, the StrategicCompact counter and the statusline debug log also sit
 * under OMCUSTOM_STATE_DIR. A mutated script that ignores the state dir would create their
 * default /tmp names for this $PPID instead; those exact names are removed before and after
 * each test (TMP_SIDE_EFFECTS).
 *
 * Each W/R point is driven with five planted nodes: a symlink to a victim file, a hard link to
 * it (link count 2), a FIFO, a directory and an own mode-000 file. The hook must exit 0 without
 * being killed (5 s spawn timeout), leave the victim's bytes unchanged and act as if the state
 * were absent. A positive control with an own regular file keeps the previous behaviour.
 */

const REPO = resolve(import.meta.dir, '../../..');
const HOOK_DIR = join(REPO, '.claude/hooks/scripts');
const TEMPLATE_HOOK_DIR = join(REPO, 'templates/.claude/hooks/scripts');
const STATUSLINE = join(REPO, '.claude/statusline.sh');
const TEMPLATE_STATUSLINE = join(REPO, 'templates/.claude/statusline.sh');

/** sha256 of the FROZEN block text, BEGIN through END lines, each ending in a newline. */
const BLOCK_SHA256 = '064698bb9fa39a36629e4a7711c2e7736b916d1c9850887147a75884cdbbd545';

const A1B_HOOKS = [
  'agent-teams-advisor.sh',
  'session-env-check.sh',
  'session-autofix.sh',
  'session-autofix-prompt.sh',
  'skill-extractor-analyzer.sh',
  'task-state-precompact.sh',
  'fail-axis-cause-advisor.sh',
  'r007-r008-drift-advisor.sh',
  'stage-blocker.sh',
  'model-escalation-advisor.sh',
  'eval-core-batch-save.sh',
  'content-hash-validator.sh',
  'cost-cap-advisor.sh',
] as const;

const PID = process.pid;
const SPAWN_TIMEOUT_MS = 5000;
const CASE_TIMEOUT_MS = 30000;

const PLANTS = ['symlink', 'hardlink', 'fifo', 'directory', 'mode000'] as const;
type Plant = (typeof PLANTS)[number];
/** What lstat must still see after a reader-only hook ran on each planted node. */
const PLANT_KIND: Record<Plant, string> = {
  symlink: 'symlink',
  hardlink: 'hardlink',
  fifo: 'fifo',
  directory: 'directory',
  mode000: 'file',
};

/**
 * Default /tmp names (exact, this $PPID only) that a hook ignoring OMCUSTOM_STATE_DIR would
 * create, e.g. a mutated copy in a mutation run (#2040). The unmutated hooks create none of them.
 */
const TMP_SIDE_EFFECTS = [
  `/tmp/.claude-teams-advisory-shown-${PID}.d`,
  `/tmp/.claude-model-advisory-shown-${PID}.d`,
  `/tmp/claude-tool-count-${PID}`,
  `/tmp/.claude-statusline-debug-${PID}.jsonl`,
];

interface Box {
  root: string;
  state: string;
  bin: string;
  home: string;
  proj: string;
  work: string;
  fifos: string[];
  lockedDirs: string[];
}

interface Run {
  status: number | null;
  signal: string | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
}

let box: Box;

function removeTmpSideEffects(): void {
  for (const name of TMP_SIDE_EFFECTS) rmSync(name, { recursive: true, force: true });
}

/** Opens a FIFO non-blocking for read+write and closes it, so a stuck opener can finish. */
function releaseFifo(path: string): void {
  try {
    if (lstatSync(path).isFIFO())
      closeSync(openSync(path, constants.O_RDWR | constants.O_NONBLOCK));
  } catch {
    // gone or replaced by a regular file
  }
}

beforeEach(() => {
  removeTmpSideEffects();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'omcustom-state-io-wr-')));
  box = {
    root,
    state: join(root, 'state'),
    bin: join(root, 'bin'),
    home: join(root, 'home'),
    proj: join(root, 'proj'),
    work: join(root, 'work'),
    fifos: [],
    lockedDirs: [],
  };
  for (const dir of [box.state, box.bin, box.home, box.proj, box.work, join(root, 'tmp')]) {
    mkdirSync(dir, { mode: 0o700 });
  }
  // Tools outside /usr/bin:/bin on some hosts (e.g. Homebrew jq); links live in the sandbox.
  for (const tool of ['jq', 'git']) {
    const found = Bun.which(tool);
    if (found) symlinkSync(found, join(box.bin, tool));
  }
});

afterEach(() => {
  for (const fifo of box.fifos) releaseFifo(fifo);
  for (const dir of box.lockedDirs) {
    try {
      chmodSync(dir, 0o700);
    } catch {
      // already gone
    }
  }
  rmSync(box.root, { recursive: true, force: true });
  removeTmpSideEffects();
});

/** Inherited env without GIT_/OMCUSTOM_/CLAUDE_/STATUSLINE_ keys, pointed at the sandbox. */
function hookEnv(extra: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (/^(GIT_|OMCUSTOM_|CLAUDE_|STATUSLINE_)/.test(key) || key === 'BASH_ENV' || key === 'ENV') {
      continue;
    }
    env[key] = value;
  }
  return {
    ...env,
    HOME: box.home,
    TMPDIR: join(box.root, 'tmp'),
    PATH: `${box.bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
    OMCUSTOM_STATE_DIR: box.state,
    NO_COLOR: '1',
    ...extra,
  };
}

function runHook(
  script: string,
  input: string,
  extra: Record<string, string> = {},
  cwd: string = box.root
): Run {
  const r = spawnSync('bash', [script], {
    input,
    env: hookEnv(extra),
    cwd,
    encoding: 'utf8',
    timeout: SPAWN_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  const code = (r.error as NodeJS.ErrnoException | undefined)?.code;
  return {
    status: r.status,
    signal: r.signal,
    timedOut: code === 'ETIMEDOUT',
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
  };
}

/** Not killed by the spawn timeout, exited with `status`. */
function expectExit(r: Run, status: number): void {
  expect({ signal: r.signal, timedOut: r.timedOut, status: r.status }).toEqual({
    signal: null,
    timedOut: false,
    status,
  });
}

function writeVictim(name: string, text: string): string {
  const path = join(box.root, `victim-${name}`);
  writeFileSync(path, text);
  return path;
}

function plant(kind: Plant, path: string, victim: string): void {
  if (kind === 'symlink') symlinkSync(victim, path);
  else if (kind === 'hardlink') linkSync(victim, path);
  else if (kind === 'directory') mkdirSync(path);
  else if (kind === 'mode000') {
    writeFileSync(path, '');
    chmodSync(path, 0o000);
  } else {
    expect(spawnSync('mkfifo', [path]).status).toBe(0);
    box.fifos.push(path);
  }
}

function nodeKind(path: string): string {
  let st: ReturnType<typeof lstatSync>;
  try {
    st = lstatSync(path);
  } catch {
    return 'absent';
  }
  if (st.isSymbolicLink()) return 'symlink';
  if (st.isFIFO()) return 'fifo';
  if (st.isDirectory()) return 'directory';
  if (st.isFile()) return st.nlink > 1 ? 'hardlink' : 'file';
  return 'other';
}

/** mktemp siblings `<name>.XXXXXX` left next to `path`. */
function strays(path: string): string[] {
  const base = basename(path);
  return readdirSync(dirname(path)).filter((name) => name.startsWith(`${base}.`));
}

function hook(name: string): string {
  return join(HOOK_DIR, name);
}

function agentInput(subagentType = 'general-purpose', model?: string): string {
  const toolInput: Record<string, string> = { subagent_type: subagentType, description: 'x' };
  if (model) toolInput.model = model;
  return JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: 'Agent',
    tool_input: toolInput,
  });
}

function jsonl(entries: Array<Record<string, unknown>>): string {
  return entries.map((entry) => `${JSON.stringify(entry)}\n`).join('');
}

function cksumOf(text: string): string {
  const r = spawnSync('bash', ['-c', 'printf "%s" "$1" | cksum | cut -d" " -f1', '_', text], {
    encoding: 'utf8',
  });
  return r.stdout.trim();
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

const BLOCK_END = '# END omcustom-state-io';

function blockBounds(lines: string[]): [number, number] {
  return [
    lines.findIndex((line) => line.startsWith('# BEGIN omcustom-state-io')),
    lines.indexOf(BLOCK_END),
  ];
}

function extractBlock(source: string): string {
  const lines = source.split('\n');
  const [begin, end] = blockBounds(lines);
  return `${lines.slice(begin, end + 1).join('\n')}\n`;
}

function setupFakeTools(): void {
  const gh = '#!/bin/bash\nprintf \'%s\\n\' "$*" >> "$FAKE_GH_LOG"\nprintf \'77\\n\'\n';
  writeFileSync(join(box.bin, 'gh'), gh, { mode: 0o755 });
  writeFileSync(join(box.bin, 'timeout'), '#!/bin/bash\nshift\nexec "$@"\n', { mode: 0o755 });
  const evalCore = [
    '#!/bin/bash',
    'state_dir=$(printenv OMCUSTOM_STATE_DIR)',
    'outcomes=$(printenv OMCUSTOM_TASK_OUTCOMES_FILE)',
    'printf \'%s|%s|%s\\n\' "$*" "$state_dir" "$outcomes" > "$EVAL_FAKE_LOG"',
    '',
  ].join('\n');
  writeFileSync(join(box.bin, 'eval-core'), evalCore, { mode: 0o755 });
}

function statuslineInput(dir: string): string {
  return JSON.stringify({
    model: { display_name: 'claude-sonnet-5-5' },
    workspace: { current_dir: dir },
    cost: { total_cost_usd: 0 },
    context_window: { used_percentage: 33 },
  });
}

function makeGitProject(): void {
  mkdirSync(join(box.proj, '.git'));
  writeFileSync(join(box.proj, '.git', 'HEAD'), 'ref: refs/heads/feat-x\n');
}

const SUCCESS3 = () => jsonl([1, 2, 3].map(() => ({ agent_type: 'a', outcome: 'success' })));
const FAILURE3 = () =>
  jsonl([1, 2, 3].map(() => ({ agent_type: 'qa-engineer', outcome: 'failure' })));

// ---------------------------------------------------------------------------
// Static: the frozen block, its mirrors, and no raw state redirects outside it
// ---------------------------------------------------------------------------

/** #2040: the StrategicCompact counter script and the reflection hook (block moved). */
const HOOKS_2040 = ['strategic-compact-advisor.sh', 'session-reflection.sh'] as const;

const FILE_PAIRS: Array<[string, string]> = [
  ...[...A1B_HOOKS, ...HOOKS_2040].map((name): [string, string] => [
    hook(name),
    join(TEMPLATE_HOOK_DIR, name),
  ]),
  [STATUSLINE, TEMPLATE_STATUSLINE],
];

/** Predictable state-path variables per file (session-env-check's STATE_FILE lives under HOME). */
const STATE_VARS: Record<string, string[]> = {
  'agent-teams-advisor.sh': ['COUNTER_FILE', 'ENV_STATUS', 'WORKFLOW_FILE', 'RELEASE_PLAN'],
  'session-env-check.sh': ['STATUS_FILE'],
  'session-autofix.sh': ['FIXES_FILE'],
  'session-autofix-prompt.sh': ['FIXES_FILE'],
  'skill-extractor-analyzer.sh': ['OUTCOMES_FILE', 'PROPOSALS_FILE'],
  'task-state-precompact.sh': ['STATE_FILE'],
  'fail-axis-cause-advisor.sh': ['MARKER_FILE'],
  'r007-r008-drift-advisor.sh': ['MARKER_FILE'],
  'stage-blocker.sh': ['STAGE_FILE'],
  'eval-core-batch-save.sh': ['PPID_FILE'],
  'cost-cap-advisor.sh': ['COST_FILE', 'ADVISORY_FILE'],
  'statusline.sh': ['COST_BRIDGE_FILE', 'cache_file'],
  'strategic-compact-advisor.sh': ['COUNTER_FILE'],
};

/** #2040: files whose code (outside the block) must not redirect into a literal /tmp path. */
const NO_LITERAL_TMP_REDIRECT = [
  STATUSLINE,
  hook('strategic-compact-advisor.sh'),
  hook('agent-teams-advisor.sh'),
  hook('model-escalation-advisor.sh'),
  hook('task-state-precompact.sh'),
  hook('session-reflection.sh'),
];
const LITERAL_TMP_REDIRECT = /(^|[^0-9&>])>>?\s*"?\/tmp\//;

function outsideBlock(source: string): string[] {
  const lines = source.split('\n');
  const [begin, end] = blockBounds(lines);
  return [...lines.slice(0, begin), ...lines.slice(end + 1)].filter(
    (line) => !line.trimStart().startsWith('#')
  );
}

function rawStateIo(line: string, variable: string): boolean {
  const ref = `"?\\$\\{?${variable}\\}?"?`;
  const patterns = [
    new RegExp(`(^|[^0-9&>])>>?\\s*${ref}`),
    new RegExp(`<\\s*${ref}`),
    new RegExp(`\\bcat\\s+${ref}`),
    new RegExp(`\\[\\[? -f ${ref}`),
  ];
  return patterns.some((pattern) => pattern.test(line));
}

describe('#2021 A1b static: frozen block, mirrors, no raw state I/O outside the block', () => {
  for (const [canonical, mirror] of FILE_PAIRS) {
    test(`${basename(canonical)} carries the frozen block once and equals its mirror`, () => {
      const source = readFileSync(canonical, 'utf8');
      const begins = source.split('\n').filter((l) => l.startsWith('# BEGIN omcustom-state-io'));
      expect(begins).toHaveLength(1);
      expect(sha256(extractBlock(source))).toBe(BLOCK_SHA256);
      expect(readFileSync(mirror, 'utf8')).toBe(source);
    });
  }

  for (const [name, variables] of Object.entries(STATE_VARS)) {
    test(`${name}: no raw redirect, cat, < or [ -f ] on its state paths`, () => {
      const path = name === 'statusline.sh' ? STATUSLINE : hook(name);
      const offenders = outsideBlock(readFileSync(path, 'utf8')).filter((line) =>
        variables.some((variable) => rawStateIo(line, variable))
      );
      expect(offenders).toEqual([]);
    });
  }

  test('the raw-I/O pattern matches the pre-#2021 shapes (positive control)', () => {
    expect(
      rawStateIo('{ echo "$COUNT" > "$COUNTER_FILE"; } 2>/dev/null || true', 'COUNTER_FILE')
    ).toBe(true);
    expect(rawStateIo('  IFS=$\'\\t\' read -r a b < "$cache_file"', 'cache_file')).toBe(true);
    expect(rawStateIo('  prev=$(cat "$MARKER_FILE" 2>/dev/null)', 'MARKER_FILE')).toBe(true);
    expect(rawStateIo('if [ -f "$STAGE_FILE" ]; then', 'STAGE_FILE')).toBe(true);
    expect(rawStateIo('state_write "$COUNTER_FILE" "$COUNT"', 'COUNTER_FILE')).toBe(false);
  });

  for (const path of NO_LITERAL_TMP_REDIRECT) {
    test(`${basename(path)}: no > or >> into a literal /tmp path outside the block (#2040)`, () => {
      const offenders = outsideBlock(readFileSync(path, 'utf8')).filter((line) =>
        LITERAL_TMP_REDIRECT.test(line)
      );
      expect(offenders).toEqual([]);
    });
  }

  test('the literal-/tmp redirect pattern matches the pre-#2040 debug-log line (positive control)', () => {
    const old = '    printf \'%s\\n\' "$json" >> "/tmp/.claude-statusline-debug-123.jsonl"';
    expect(LITERAL_TMP_REDIRECT.test(old)).toBe(true);
    expect(LITERAL_TMP_REDIRECT.test('cmd 2>/dev/null')).toBe(false);
  });

  for (const name of ['agent-teams-advisor.sh', 'model-escalation-advisor.sh']) {
    test(`${name}: the marker dir is a 0700 dir under the state dir, checked by state_dir_ok (#2040)`, () => {
      const code = outsideBlock(readFileSync(hook(name), 'utf8')).join('\n');
      expect(code).toMatch(/^SHOWN_DIR="\$\{OMCUSTOM_STATE_DIR:-\/tmp\}\/\.claude-/m);
      expect(code).toContain('{ mkdir -m 700 "$SHOWN_DIR"; } 2>/dev/null || true');
      expect(code).toContain('state_dir_ok "$SHOWN_DIR" || return 0');
      expect(code).not.toContain('mkdir -p "$SHOWN_DIR"');
      expect(code).not.toContain('_omc_parent_ok');
    });
  }
});

// ---------------------------------------------------------------------------
// Writers (state_write): counters, status files, markers, caches
// ---------------------------------------------------------------------------

interface WriterPoint {
  id: string;
  script: () => string;
  target: () => string;
  /** Content a reader of the same file would act on if a planted link were followed. */
  victimText: () => string;
  setup?: () => void;
  input: () => string;
  env?: () => Record<string, string>;
  cwd?: () => string;
  status?: number;
  /** Asserts the content published by state_write. */
  written: (text: string) => void;
  /** Asserts the run's own output; for a planted node it must match the "state absent" path. */
  output: (r: Run) => void;
}

const WRITERS: WriterPoint[] = [
  {
    id: 'W1 agent-teams-advisor task counter',
    script: () => hook('agent-teams-advisor.sh'),
    target: () => join(box.state, `.claude-task-count-${PID}`),
    victimText: () => '5\n',
    input: () => agentInput(),
    written: (text) => expect(text).toBe('1\n'),
    output: (r) => expect(r.stdout).toBe(''),
  },
  {
    id: 'W8 session-env-check env status',
    script: () => hook('session-env-check.sh'),
    target: () => join(box.state, `.claude-env-status-${PID}`),
    victimText: () => 'agent_teams=enabled\n',
    input: () => '{}',
    env: () => ({ CLAUDE_PROJECT_DIR: box.proj }),
    cwd: () => box.proj,
    written: (text) => {
      const lines = text.split('\n');
      expect(lines).toHaveLength(9);
      expect(lines[0]).toStartWith('codex=');
      expect(lines[2]).toBe('agent_teams=disabled');
      expect(lines[8]).toBe('');
    },
    output: (r) => expect(r.stdout).toBe('{}\n'),
  },
  {
    id: 'W9 session-autofix findings',
    script: () => hook('session-autofix.sh'),
    target: () => join(box.state, `.claude-session-fixes-${PID}`),
    victimText: () => '{"issue_count":9}\n',
    input: () => '{}',
    env: () => ({ CLAUDE_PROJECT_DIR: box.proj }),
    cwd: () => box.proj,
    written: (text) => {
      expect(text.endsWith('}\n')).toBe(true);
      expect(typeof JSON.parse(text).issue_count).toBe('number');
    },
    output: (r) => expect(r.stdout).toBe('{}\n'),
  },
  {
    id: 'W10 skill-extractor-analyzer proposals',
    script: () => hook('skill-extractor-analyzer.sh'),
    target: () => join(box.state, `.claude-skill-proposals-${PID}`),
    victimText: () => 'VICTIM\n',
    setup: () => writeFileSync(join(box.state, `.claude-task-outcomes-${PID}`), SUCCESS3()),
    input: () => '{"stop":true}',
    written: (text) => expect(JSON.parse(text).candidates).toBe(1),
    output: (r) => {
      expect(r.stdout).toBe('{"stop":true}\n');
      expect(r.stderr).toContain('1 skill candidate(s)');
    },
  },
  {
    id: 'W11 task-state-precompact task state',
    script: () => hook('task-state-precompact.sh'),
    target: () => join(box.state, `.claude-task-state-${PID}.json`),
    victimText: () => 'VICTIM\n',
    input: () => '{"trigger":"auto"}',
    env: () => ({
      OMCUSTOM_COMPACT_COUNTER_FILE: join(box.root, 'no-tool-count'),
      OMCUSTOM_LOOP_COUNT_FILE: join(box.root, 'no-loop-count'),
    }),
    written: (text) => {
      expect(text.endsWith('}\n')).toBe(true);
      expect(typeof JSON.parse(text).captured_at).toBe('string');
    },
    output: (r) => expect(r.stdout).toBe('{"trigger":"auto"}'),
  },
  {
    id: 'W14 fail-axis-cause-advisor dedup marker',
    script: () => hook('fail-axis-cause-advisor.sh'),
    target: () => join(box.state, '.omcustom-fail-advisor-S1'),
    // A followed link reading "1" would dedup the advisory away.
    victimText: () => '1\n',
    setup: () =>
      writeFileSync(join(box.root, 'ledger.jsonl'), jsonl([{ session: 'S1', tool: 'Bash' }])),
    input: () => JSON.stringify({ prompt: '계속', session_id: 'S1' }),
    env: () => ({
      OMCUSTOM_ERROR_LEDGER: join(box.root, 'ledger.jsonl'),
      OMCUSTOM_FAIL_MARKER_DIR: box.state,
    }),
    written: (text) => expect(text).toBe('1\n'),
    output: (r) => expect(r.stdout).toContain('[FAIL Advisory]'),
  },
  {
    id: 'W14 r007-r008-drift-advisor dedup marker',
    script: () => hook('r007-r008-drift-advisor.sh'),
    target: () => join(box.state, '.omcustom-r007-advisor-sess-r007'),
    // A followed link holding the turn uuid would dedup the advisory away.
    victimText: () => 'turn-x\n',
    setup: writeR007Transcript,
    input: () => JSON.stringify({ session_id: 'sess-r007', hook_event_name: 'PostToolUse' }),
    env: () => ({
      OMCUSTOM_TRANSCRIPT_BASE: join(box.root, 'transcripts'),
      OMCUSTOM_R007_MARKER_DIR: box.state,
    }),
    written: (text) => expect(text).toBe('turn-x\n'),
    output: (r) => expect(r.stdout).toContain('[R007/R008 Advisory]'),
  },
  {
    id: 'W15 statusline cost bridge',
    script: () => STATUSLINE,
    target: () => join(box.state, `.claude-cost-${PID}`),
    victimText: () => 'VICTIM\n',
    input: () => statuslineInput(box.work),
    written: (text) => {
      expect(text.endsWith('\n')).toBe(true);
      const fields = text.slice(0, -1).split('\t');
      expect(fields).toHaveLength(7);
      expect(fields[1]).toBe('33');
    },
    output: (r) => expect(r.stdout).toContain('CTX:33%'),
  },
  {
    id: 'W17/R17 statusline PR cache',
    script: () => STATUSLINE,
    target: () => join(box.state, 'statusline-pr-proj'),
    // A followed link would report PR #13 from the victim instead of asking gh (PR #77).
    victimText: () => 'feat-x\t13\n',
    setup: () => {
      setupFakeTools();
      makeGitProject();
    },
    input: () => statuslineInput(box.proj),
    env: () => ({ FAKE_GH_LOG: join(box.root, 'gh.log') }),
    written: (text) => expect(text).toBe('feat-x\t77\n'),
    output: (r) => {
      expect(r.stdout).toContain('PR #77');
      expect(r.stdout).not.toContain('PR #13');
    },
  },
  {
    // #2040: the former inline counter in hooks.json, now strategic-compact-advisor.sh. The
    // default path (no OMCUSTOM_COMPACT_COUNTER_FILE) is <state dir>/claude-tool-count-<ppid>.
    id: 'W18 strategic-compact-advisor tool counter',
    script: () => hook('strategic-compact-advisor.sh'),
    target: () => join(box.state, `claude-tool-count-${PID}`),
    // A followed link reading 49 would make this call announce the threshold on stdout (#2053).
    victimText: () => '49\n',
    input: () => editInput(join(box.work, 'a.ts')),
    written: (text) => expect(text).toBe('1\n'),
    output: (r) => {
      expect(r.stdout).toBe('');
      expect(r.stderr).toBe('');
    },
  },
];

function writeR007Transcript(): void {
  const dir = join(box.root, 'transcripts');
  mkdirSync(dir);
  const lines = [
    { type: 'user', uuid: 'u-1', isSidechain: false, message: { role: 'user', content: 'Do it' } },
    {
      type: 'assistant',
      uuid: 'turn-x',
      parentUuid: null,
      isSidechain: false,
      message: { role: 'assistant', content: [{ type: 'text', text: 'No header here.' }] },
    },
  ];
  writeFileSync(join(dir, 'sess-r007.jsonl'), jsonl(lines));
}

function runWriter(point: WriterPoint): Run {
  return runHook(point.script(), point.input(), point.env?.() ?? {}, point.cwd?.() ?? box.root);
}

function checkPlantedWriter(point: WriterPoint, kind: Plant): void {
  point.setup?.();
  const target = point.target();
  const victimText = point.victimText();
  const victim = writeVictim('w', victimText);
  plant(kind, target, victim);
  const r = runWriter(point);
  expectExit(r, point.status ?? 0);
  expect(readFileSync(victim, 'utf8')).toBe(victimText);
  if (kind === 'directory') {
    expect(nodeKind(target)).toBe('directory');
    expect(readdirSync(target)).toEqual([]);
  } else {
    // The planted node was replaced by rename(2) (never opened or followed).
    expect(nodeKind(target)).toBe('file');
    point.written(readFileSync(target, 'utf8'));
  }
  expect(strays(target)).toEqual([]);
  point.output(r);
}

for (const point of WRITERS) {
  describe(`#2021 ${point.id}`, () => {
    test(
      'positive control: no node -> written as before',
      () => {
        point.setup?.();
        const r = runWriter(point);
        expectExit(r, point.status ?? 0);
        expect(nodeKind(point.target())).toBe('file');
        point.written(readFileSync(point.target(), 'utf8'));
        expect(strays(point.target())).toEqual([]);
        point.output(r);
      },
      CASE_TIMEOUT_MS
    );

    for (const kind of PLANTS) {
      test(
        `planted ${kind}: exit 0, victim unchanged, read as absent`,
        () => {
          checkPlantedWriter(point, kind);
        },
        CASE_TIMEOUT_MS
      );
    }
  });
}

describe('#2021 writer/reader pairs keep their previous semantics', () => {
  test(
    'W1/R11: an own counter is read and incremented (5 -> 6)',
    () => {
      const target = join(box.state, `.claude-task-count-${PID}`);
      writeFileSync(target, '5\n');
      const r = runHook(hook('agent-teams-advisor.sh'), agentInput());
      expectExit(r, 0);
      expect(readFileSync(target, 'utf8')).toBe('6\n');
      expect(r.stdout).toContain('Agent/Task tool call #6');
    },
    CASE_TIMEOUT_MS
  );

  test(
    'W1: OMCUSTOM_TASK_COUNT_FILE wins over OMCUSTOM_STATE_DIR',
    () => {
      const custom = join(box.work, 'task-count');
      writeFileSync(custom, '2\n');
      const r = runHook(hook('agent-teams-advisor.sh'), agentInput(), {
        OMCUSTOM_TASK_COUNT_FILE: custom,
      });
      expectExit(r, 0);
      expect(readFileSync(custom, 'utf8')).toBe('3\n');
      expect(existsSync(join(box.state, `.claude-task-count-${PID}`))).toBe(false);
    },
    CASE_TIMEOUT_MS
  );

  test(
    'W14 fail-axis: the marker written with a trailing newline still dedups the next call',
    () => {
      const point = WRITERS.find((p) => p.id.startsWith('W14 fail-axis')) as WriterPoint;
      point.setup?.();
      const first = runWriter(point);
      expectExit(first, 0);
      expect(first.stdout).toContain('[FAIL Advisory]');
      expect(readFileSync(point.target(), 'utf8')).toBe('1\n');
      const second = runWriter(point);
      expectExit(second, 0);
      expect(second.stdout).toBe('');
    },
    CASE_TIMEOUT_MS
  );

  test(
    'W14 r007: the marker written with a trailing newline still dedups the same turn',
    () => {
      const point = WRITERS.find((p) => p.id.startsWith('W14 r007')) as WriterPoint;
      point.setup?.();
      const first = runWriter(point);
      expectExit(first, 0);
      expect(first.stdout).toContain('[R007/R008 Advisory]');
      expect(readFileSync(point.target(), 'utf8')).toBe('turn-x\n');
      const second = runWriter(point);
      expectExit(second, 0);
      expect(second.stdout).toBe('');
    },
    CASE_TIMEOUT_MS
  );

  test(
    'R17: an own PR cache for the branch is used and gh is not called',
    () => {
      setupFakeTools();
      makeGitProject();
      writeFileSync(join(box.state, 'statusline-pr-proj'), 'feat-x\t42\n');
      const ghLog = join(box.root, 'gh.log');
      const r = runHook(STATUSLINE, statuslineInput(box.proj), { FAKE_GH_LOG: ghLog });
      expectExit(r, 0);
      expect(r.stdout).toContain('PR #42');
      expect(existsSync(ghLog)).toBe(false);
    },
    CASE_TIMEOUT_MS
  );
});

// ---------------------------------------------------------------------------
// Readers (state_ok / state_read): a planted node reads as absent
// ---------------------------------------------------------------------------

interface ReaderPoint {
  id: string;
  script: () => string;
  target: () => string;
  /** Content that changes the hook's behaviour when it is honoured. */
  victimText: () => string;
  setup?: () => void;
  input: () => string;
  env?: () => Record<string, string>;
  /** Behaviour with no state file (also expected for every planted node). */
  absent: (r: Run) => void;
  /** Behaviour with an own regular file holding victimText. */
  honoured: (r: Run) => void;
}

const COST_INPUT = '{"tool_name":"Bash"}';

const READERS: ReaderPoint[] = [
  {
    id: 'R1 stage-blocker stage file',
    script: () => hook('stage-blocker.sh'),
    target: () => join(box.state, `.claude-dev-stage-${PID}`),
    victimText: () => 'plan\n',
    input: () => '{}',
    absent: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toBe('');
    },
    honoured: (r) => {
      expectExit(r, 2);
      expect(r.stdout).toContain("BLOCKED: Write/Edit disabled in 'plan' stage");
    },
  },
  {
    id: 'R14 session-autofix-prompt findings',
    script: () => hook('session-autofix-prompt.sh'),
    target: () => join(box.state, `.claude-session-fixes-${PID}`),
    victimText: () => '{"issue_count":2,"fix_count":0,"issues":["a:one","b:two"],"fixes":[]}\n',
    input: () => '{}',
    absent: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toBe('');
    },
    honoured: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toContain('Previous session left 2 issue(s)');
      expect(existsSync(join(box.state, `.claude-session-fixes-${PID}`))).toBe(false);
    },
  },
  {
    id: 'R10 skill-extractor-analyzer outcomes',
    script: () => hook('skill-extractor-analyzer.sh'),
    target: () => join(box.state, `.claude-task-outcomes-${PID}`),
    victimText: SUCCESS3,
    input: () => '{"stop":true}',
    absent: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toBe('{"stop":true}\n');
      expect(r.stderr).not.toContain('[skill-extractor]');
      expect(existsSync(join(box.state, `.claude-skill-proposals-${PID}`))).toBe(false);
    },
    honoured: (r) => {
      expectExit(r, 0);
      expect(r.stderr).toContain('1 skill candidate(s)');
    },
  },
  {
    id: 'R7 model-escalation-advisor outcomes',
    script: () => hook('model-escalation-advisor.sh'),
    target: () => join(box.state, `.claude-task-outcomes-${PID}`),
    victimText: FAILURE3,
    input: () => agentInput('qa-engineer', 'sonnet'),
    absent: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toBe('');
    },
    honoured: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toContain('Model Escalation Advisory');
    },
  },
  {
    id: 'R9 eval-core-batch-save outcomes',
    script: () => hook('eval-core-batch-save.sh'),
    target: () => join(box.state, `.claude-task-outcomes-${PID}`),
    victimText: SUCCESS3,
    setup: setupFakeTools,
    input: () => '{"stop":true}',
    env: () => ({ EVAL_FAKE_LOG: join(box.root, 'eval-core.log') }),
    absent: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toBe('{"stop":true}\n');
      expect(existsSync(join(box.root, 'eval-core.log'))).toBe(false);
    },
    honoured: (r) => {
      expectExit(r, 0);
      // eval-core inherits OMCUSTOM_STATE_DIR, so it reads the same ledger (#2021).
      const log = readFileSync(join(box.root, 'eval-core.log'), 'utf8');
      expect(log).toBe(`collect --ppid ${PID}|${box.state}|\n`);
    },
  },
  {
    id: 'R11 agent-teams-advisor env status gate',
    script: () => hook('agent-teams-advisor.sh'),
    target: () => join(box.state, `.claude-env-status-${PID}`),
    victimText: () => 'agent_teams=disabled\n',
    input: () => agentInput(),
    absent: (r) => {
      expectExit(r, 0);
      expect(readFileSync(join(box.state, `.claude-task-count-${PID}`), 'utf8')).toBe('1\n');
    },
    honoured: (r) => {
      expectExit(r, 0);
      expect(existsSync(join(box.state, `.claude-task-count-${PID}`))).toBe(false);
    },
  },
  {
    id: 'R11 agent-teams-advisor workflow glob',
    script: () => hook('agent-teams-advisor.sh'),
    target: () => join(box.state, `.claude-workflow-a-${PID}.json`),
    victimText: () => '{"issue_count":5}\n',
    input: () => agentInput(),
    absent: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toBe('');
    },
    honoured: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toContain('Batch context detected (5 issues)');
    },
  },
  {
    id: 'R11 agent-teams-advisor release plan',
    script: () => hook('agent-teams-advisor.sh'),
    target: () => join(box.state, `.claude-release-plan-${PID}`),
    victimText: () => 'plan\n',
    input: () => agentInput(),
    absent: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toBe('');
    },
    honoured: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toContain('Batch context detected (3 issues)');
    },
  },
  {
    id: 'R12 cost-cap-advisor cost bridge',
    script: () => hook('cost-cap-advisor.sh'),
    target: () => join(box.state, `.claude-cost-${PID}`),
    victimText: () => `5\t25\t${Math.floor(Date.now() / 1000)}\t0\t0\t0\t0\n`,
    input: () => COST_INPUT,
    env: () => ({ CLAUDE_COST_CAP: '5' }),
    absent: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toBe(`${COST_INPUT}\n`);
      expect(r.stderr).not.toContain('[Cost Cap]');
      expect(existsSync(join(box.state, `.claude-cost-advisory-${PID}`))).toBe(false);
    },
    honoured: (r) => {
      expectExit(r, 2);
      expect(r.stderr).toContain('[Cost Cap] Session cost $5 has reached cap $5');
    },
  },
  {
    id: 'R15 content-hash-validator hash entry',
    script: () => hook('content-hash-validator.sh'),
    target: () =>
      join(box.state, `.claude-content-hashes-${PID}.d`, cksumOf(join(box.work, 'file.txt'))),
    // A followed entry would carry a stale hash for this path and raise the warning.
    victimText: () => `deadbeef\n${join(box.work, 'file.txt')}\n`,
    setup: () => {
      mkdirSync(join(box.state, `.claude-content-hashes-${PID}.d`), { mode: 0o700 });
      writeFileSync(join(box.work, 'file.txt'), 'current\n');
    },
    input: () => editInput(join(box.work, 'file.txt')),
    absent: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toBe('');
    },
    honoured: (r) => {
      expectExit(r, 0);
      expect(r.stdout).toContain('[Content-Hash] WARNING: file.txt may have changed');
    },
  },
];

function editInput(file: string): string {
  return JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: 'Edit',
    tool_input: { file_path: file },
  });
}

function readInput(file: string): string {
  return JSON.stringify({
    hook_event_name: 'PostToolUse',
    tool_name: 'Read',
    tool_input: { file_path: file },
  });
}

function runReader(point: ReaderPoint): Run {
  return runHook(point.script(), point.input(), point.env?.() ?? {});
}

for (const point of READERS) {
  describe(`#2021 ${point.id}`, () => {
    test(
      'baseline: no state file',
      () => {
        point.setup?.();
        point.absent(runReader(point));
      },
      CASE_TIMEOUT_MS
    );

    test(
      'positive control: an own regular file is honoured',
      () => {
        point.setup?.();
        writeFileSync(point.target(), point.victimText());
        point.honoured(runReader(point));
      },
      CASE_TIMEOUT_MS
    );

    for (const kind of PLANTS.filter((k) => k !== 'mode000')) {
      test(
        `planted ${kind}: exit 0, no hang, victim unchanged, read as absent`,
        () => {
          point.setup?.();
          const victimText = point.victimText();
          const victim = writeVictim('r', victimText);
          plant(kind, point.target(), victim);
          const r = runReader(point);
          point.absent(r);
          expect(readFileSync(victim, 'utf8')).toBe(victimText);
          expect(nodeKind(point.target())).toBe(PLANT_KIND[kind]);
        },
        CASE_TIMEOUT_MS
      );
    }

    // An own mode-000 file is this uid's own file: it is not refused, only unreadable, so the
    // hook sees it as present but empty. The contract is exit 0 without a hang.
    test(
      'own mode-000 file: exit 0, no hang',
      () => {
        point.setup?.();
        plant('mode000', point.target(), '');
        expectExit(runReader(point), 0);
      },
      CASE_TIMEOUT_MS
    );
  });
}

// F1 (review r1): cost-cap-advisor's advisory state is read only through the block. A planted or
// unreadable state reads as "no advisory shown yet", so the 100% gate is fail-closed.
describe('#2021 R12 cost-cap-advisor advisory state cannot suppress the 100% gate', () => {
  const advisory = (): string => join(box.state, `.claude-cost-advisory-${PID}`);

  function bridgeAt100(): void {
    const now = Math.floor(Date.now() / 1000);
    writeFileSync(join(box.state, `.claude-cost-${PID}`), `5\t25\t${now}\t0\t0\t0\t0\n`);
  }

  function runCostCap(): Run {
    return runHook(hook('cost-cap-advisor.sh'), COST_INPUT, { CLAUDE_COST_CAP: '5' });
  }

  function expectGate(r: Run): void {
    expectExit(r, 2);
    expect(r.stderr).toContain('[Cost Cap] Session cost $5 has reached cap $5 (100%)');
    expect(r.stdout).toBe(`${COST_INPUT}\n`);
  }

  test(
    'positive control: an own advisory state at level 100 still dedupes the gate',
    () => {
      bridgeAt100();
      expectGate(runCostCap());
      expect(readFileSync(advisory(), 'utf8')).toBe('5\t100\n');
      const again = runCostCap();
      expectExit(again, 0);
      expect(again.stderr).toBe('');
    },
    CASE_TIMEOUT_MS
  );

  for (const kind of PLANTS) {
    test(
      `planted ${kind}: the gate still exits 2 with the cap message, no hang, victim unchanged`,
      () => {
        bridgeAt100();
        // Followed, this state would match cap 5 at level 100 and dedupe the gate away.
        const victim = writeVictim('advisory', '5.0\t100\n');
        plant(kind, advisory(), victim);
        expectGate(runCostCap());
        expect(readFileSync(victim, 'utf8')).toBe('5.0\t100\n');
        if (kind === 'directory') {
          // Nothing is published into a directory; the warning repeats on the next call.
          expect(readdirSync(advisory())).toEqual([]);
          expectGate(runCostCap());
        } else {
          // The planted node was replaced by our own state, which dedupes from now on.
          expect(nodeKind(advisory())).toBe('file');
          expect(readFileSync(advisory(), 'utf8')).toBe('5\t100\n');
          expectExit(runCostCap(), 0);
        }
      },
      CASE_TIMEOUT_MS
    );
  }
});

describe('#2021 R1 stage-blocker gate', () => {
  test(
    'a stage file planted as a link to a "plan" file does not block; an own one does',
    () => {
      const target = join(box.state, `.claude-dev-stage-${PID}`);
      const victim = writeVictim('stage', 'plan\n');
      symlinkSync(victim, target);
      expectExit(runHook(hook('stage-blocker.sh'), '{}'), 0);
      rmSync(target);
      writeFileSync(target, 'plan\n');
      expectExit(runHook(hook('stage-blocker.sh'), '{}'), 2);
      writeFileSync(target, 'implement\n');
      expectExit(runHook(hook('stage-blocker.sh'), '{}'), 0);
    },
    CASE_TIMEOUT_MS
  );
});

describe('#2021 R7/R9/R10 readers honour OMCUSTOM_TASK_OUTCOMES_FILE like their writer', () => {
  test(
    'model-escalation-advisor reads the override, not the state dir',
    () => {
      const custom = join(box.work, 'outcomes.jsonl');
      writeFileSync(custom, FAILURE3());
      const r = runHook(hook('model-escalation-advisor.sh'), agentInput('qa-engineer', 'sonnet'), {
        OMCUSTOM_TASK_OUTCOMES_FILE: custom,
      });
      expectExit(r, 0);
      expect(r.stdout).toContain('Model Escalation Advisory');
    },
    CASE_TIMEOUT_MS
  );

  test(
    'skill-extractor-analyzer reads the override',
    () => {
      const custom = join(box.work, 'outcomes.jsonl');
      writeFileSync(custom, SUCCESS3());
      const r = runHook(hook('skill-extractor-analyzer.sh'), '{}', {
        OMCUSTOM_TASK_OUTCOMES_FILE: custom,
      });
      expectExit(r, 0);
      expect(r.stderr).toContain('1 skill candidate(s)');
    },
    CASE_TIMEOUT_MS
  );

  test(
    'eval-core-batch-save gates on the override and passes it to eval-core',
    () => {
      setupFakeTools();
      const custom = join(box.work, 'outcomes.jsonl');
      writeFileSync(custom, SUCCESS3());
      const log = join(box.root, 'eval-core.log');
      const r = runHook(hook('eval-core-batch-save.sh'), '{}', {
        OMCUSTOM_TASK_OUTCOMES_FILE: custom,
        EVAL_FAKE_LOG: log,
      });
      expectExit(r, 0);
      expect(readFileSync(log, 'utf8')).toBe(`collect --ppid ${PID}|${box.state}|${custom}\n`);
    },
    CASE_TIMEOUT_MS
  );
});

describe('#2021 glob readers skip planted names that sort first', () => {
  test(
    'R11 workflow: a FIFO sorting first is skipped, the own file is used',
    () => {
      const fifo = join(box.state, `.claude-workflow-0-${PID}.json`);
      plant('fifo', fifo, '');
      writeFileSync(join(box.state, `.claude-workflow-z-${PID}.json`), '{"issue_count":4}\n');
      const r = runHook(hook('agent-teams-advisor.sh'), agentInput());
      expectExit(r, 0);
      expect(r.stdout).toContain('Batch context detected (4 issues)');
      expect(nodeKind(fifo)).toBe('fifo');
    },
    CASE_TIMEOUT_MS
  );

  test(
    'R16 pipeline: a symlink sorting first is skipped, the own file is used',
    () => {
      const victim = writeVictim('pipe', '{"step":"victim"}\n');
      symlinkSync(victim, join(box.state, `.claude-pipeline-0-${PID}.json`));
      writeFileSync(join(box.state, `.claude-pipeline-z-${PID}.json`), '{"step":"own"}\n');
      const r = runPrecompact();
      expectExit(r, 0);
      expect(precompactState().pipeline).toEqual({ step: 'own' });
    },
    CASE_TIMEOUT_MS
  );
});

// ---------------------------------------------------------------------------
// R16 task-state-precompact: five reader paths in one run
// ---------------------------------------------------------------------------

interface PrecompactPath {
  path: () => string;
  text: string;
}

const PRECOMPACT_PATHS: Record<string, PrecompactPath> = {
  pipeline: {
    path: () => join(box.state, `.claude-pipeline-x-${PID}.json`),
    text: '{"step":"x"}\n',
  },
  autonomous: { path: () => join(box.state, `.claude-autonomous-${PID}`), text: 'on\n' },
  stage: { path: () => join(box.state, `.claude-dev-stage-${PID}`), text: 'plan\n' },
  tools: { path: () => join(box.state, 'tool-count'), text: '42\n' },
  loops: { path: () => join(box.state, 'loop-count'), text: '7\n' },
};

function runPrecompact(): Run {
  return runHook(hook('task-state-precompact.sh'), '{"trigger":"auto"}', {
    OMCUSTOM_COMPACT_COUNTER_FILE: PRECOMPACT_PATHS.tools.path(),
    OMCUSTOM_LOOP_COUNT_FILE: PRECOMPACT_PATHS.loops.path(),
  });
}

function precompactState(): Record<string, unknown> {
  return JSON.parse(readFileSync(join(box.state, `.claude-task-state-${PID}.json`), 'utf8'));
}

describe('#2021 R16 task-state-precompact readers', () => {
  test(
    'positive control: own files are all read',
    () => {
      for (const entry of Object.values(PRECOMPACT_PATHS)) writeFileSync(entry.path(), entry.text);
      expectExit(runPrecompact(), 0);
      const state = precompactState();
      expect(state.pipeline).toEqual({ step: 'x' });
      expect(state.autonomous_mode).toBe(true);
      expect(state.dev_stage).toBe('plan');
      expect(state.tool_calls).toBe(42);
      expect(state.loop_count).toBe(7);
    },
    CASE_TIMEOUT_MS
  );

  // The reader uses its writer's expression (auto-continue-guard.sh):
  // ${OMCUSTOM_LOOP_COUNT_FILE:-${OMCUSTOM_STATE_DIR:-/tmp}/.claude-loop-count-${PPID}}.
  test(
    'loop count: with only OMCUSTOM_STATE_DIR set, <dir>/.claude-loop-count-<ppid> is read',
    () => {
      const counter = join(box.state, `.claude-loop-count-${PID}`);
      const precompact = (): Run =>
        runHook(hook('task-state-precompact.sh'), '{"trigger":"auto"}', {
          OMCUSTOM_COMPACT_COUNTER_FILE: PRECOMPACT_PATHS.tools.path(),
        });
      writeFileSync(counter, '9\n');
      expectExit(precompact(), 0);
      expect(precompactState().loop_count).toBe(9);
      // The same default path planted as a link is refused like every other state file.
      rmSync(counter);
      symlinkSync(writeVictim('loop', '9\n'), counter);
      expectExit(precompact(), 0);
      expect(precompactState().loop_count).toBeUndefined();
    },
    CASE_TIMEOUT_MS
  );

  for (const kind of PLANTS) {
    test(
      `planted ${kind} at all five paths: exit 0, no hang, victims unchanged, absent`,
      () => {
        const victims: Array<[string, string]> = [];
        for (const [name, entry] of Object.entries(PRECOMPACT_PATHS)) {
          const victim = writeVictim(`pc-${name}`, entry.text);
          victims.push([victim, entry.text]);
          plant(kind, entry.path(), victim);
        }
        expectExit(runPrecompact(), 0);
        const state = precompactState();
        expect(Object.keys(state).sort()).toEqual(['autonomous_mode', 'captured_at']);
        // An own (unreadable) autonomous marker still exists, which is all that flag checks.
        expect(state.autonomous_mode).toBe(kind === 'mode000');
        for (const [victim, text] of victims) expect(readFileSync(victim, 'utf8')).toBe(text);
      },
      CASE_TIMEOUT_MS
    );
  }
});

// ---------------------------------------------------------------------------
// R15 content-hash-validator store directory (state_dir_ok)
// ---------------------------------------------------------------------------

const STORE_PLANTS = ['symlink-to-dir', 'fifo', 'file', 'world-writable-dir', 'mode000-dir'];
const STORE_KIND: Record<string, string> = {
  'symlink-to-dir': 'symlink',
  fifo: 'fifo',
  file: 'file',
  'world-writable-dir': 'directory',
  'mode000-dir': 'directory',
};

function storeDir(): string {
  return join(box.state, `.claude-content-hashes-${PID}.d`);
}

function plantStore(kind: string, victimDir: string): void {
  const dir = storeDir();
  if (kind === 'symlink-to-dir') symlinkSync(victimDir, dir);
  else if (kind === 'fifo') plant('fifo', dir, '');
  else if (kind === 'file') writeFileSync(dir, '');
  else {
    mkdirSync(dir);
    chmodSync(dir, kind === 'world-writable-dir' ? 0o777 : 0o000);
    if (kind === 'mode000-dir') box.lockedDirs.push(dir);
  }
}

describe('#2021 R15 content-hash-validator store directory', () => {
  test(
    'positive control: store on Read, warn on Edit after a change',
    () => {
      const file = join(box.work, 'file.txt');
      writeFileSync(file, 'one\n');
      const stored = runHook(hook('content-hash-validator.sh'), readInput(file));
      expectExit(stored, 0);
      expect(readdirSync(storeDir())).toHaveLength(1);
      writeFileSync(file, 'two\n');
      const validated = runHook(hook('content-hash-validator.sh'), editInput(file));
      expectExit(validated, 0);
      expect(validated.stdout).toContain('[Content-Hash] WARNING: file.txt may have changed');
    },
    CASE_TIMEOUT_MS
  );

  for (const kind of STORE_PLANTS) {
    test(
      `planted ${kind}: store and validate skip, nothing written through it`,
      () => {
        const file = join(box.work, 'file.txt');
        writeFileSync(file, 'one\n');
        const victimDir = join(box.root, 'victim-dir');
        mkdirSync(victimDir);
        plantStore(kind, victimDir);
        const stored = runHook(hook('content-hash-validator.sh'), readInput(file));
        expectExit(stored, 0);
        expect(stored.stdout).toBe(`${readInput(file)}\n`);
        expect(readdirSync(victimDir)).toEqual([]);
        expect(nodeKind(storeDir())).toBe(STORE_KIND[kind]);
        if (kind === 'mode000-dir') chmodSync(storeDir(), 0o700);
        if (kind.endsWith('-dir') && kind !== 'symlink-to-dir') {
          expect(readdirSync(storeDir())).toEqual([]);
        }
        if (kind === 'mode000-dir') chmodSync(storeDir(), 0o000);
        writeFileSync(file, 'two\n');
        const validated = runHook(hook('content-hash-validator.sh'), editInput(file));
        expectExit(validated, 0);
        expect(validated.stdout).toBe('');
      },
      CASE_TIMEOUT_MS
    );
  }

  test(
    'an entry planted in a world-writable store dir is not trusted',
    () => {
      const file = join(box.work, 'file.txt');
      writeFileSync(file, 'current\n');
      plantStore('world-writable-dir', '');
      writeFileSync(join(storeDir(), cksumOf(file)), `deadbeef\n${file}\n`);
      const r = runHook(hook('content-hash-validator.sh'), editInput(file));
      expectExit(r, 0);
      expect(r.stdout).toBe('');
    },
    CASE_TIMEOUT_MS
  );
});

// ---------------------------------------------------------------------------
// #2040 StrategicCompact counter (strategic-compact-advisor.sh) and its precompact reader
// ---------------------------------------------------------------------------

/** An `id` first on PATH (box.bin) that reports another uid, so this uid's files look foreign. */
function installOtherUidShim(): void {
  const other = (process.getuid?.() ?? 0) + 1;
  writeFileSync(join(box.bin, 'id'), `#!/bin/bash\nprintf '%s\\n' ${other}\n`, { mode: 0o755 });
}

function counterPath(): string {
  return join(box.state, `claude-tool-count-${PID}`);
}

function runCounter(extra: Record<string, string> = {}): Run {
  return runHook(hook('strategic-compact-advisor.sh'), editInput(join(box.work, 'a.ts')), extra);
}

describe('#2040 W18 strategic-compact-advisor counter semantics', () => {
  test(
    'an own counter at 49 is read: this call reaches 50 and announces it',
    () => {
      writeFileSync(counterPath(), '49\n');
      const r = runCounter();
      expectExit(r, 0);
      expect(r.stderr).toBe('');
      expect(JSON.parse(r.stdout).hookSpecificOutput.additionalContext).toContain(
        '[StrategicCompact] Reached 50 tool calls'
      );
      expect(readFileSync(counterPath(), 'utf8')).toBe('50\n');
    },
    CASE_TIMEOUT_MS
  );

  test(
    'OMCUSTOM_COMPACT_COUNTER_FILE wins over OMCUSTOM_STATE_DIR',
    () => {
      const custom = join(box.work, 'count');
      writeFileSync(custom, '2\n');
      const r = runCounter({ OMCUSTOM_COMPACT_COUNTER_FILE: custom });
      expectExit(r, 0);
      expect(readFileSync(custom, 'utf8')).toBe('3\n');
      expect(existsSync(counterPath())).toBe(false);
    },
    CASE_TIMEOUT_MS
  );

  test(
    'a counter not owned by this uid (id shim) is not honoured: no spoofed threshold',
    () => {
      writeFileSync(counterPath(), '49\n');
      installOtherUidShim();
      const r = runCounter();
      expectExit(r, 0);
      expect(r.stderr).toBe('');
      expect(r.stdout).toBe('');
      // Read as 0; the parent is still this process's own dir, so the new count is published.
      expect(readFileSync(counterPath(), 'utf8')).toBe('1\n');
    },
    CASE_TIMEOUT_MS
  );
});

describe('#2040 R16 precompact reads the counter path the script writes', () => {
  test(
    'three counter runs, then tool_calls is 3; a symlink at that path reads as absent',
    () => {
      for (let i = 0; i < 3; i++) expectExit(runCounter(), 0);
      expect(readFileSync(counterPath(), 'utf8')).toBe('3\n');
      // No OMCUSTOM_COMPACT_COUNTER_FILE: both sides use their default expression.
      const precompact = (): Run => runHook(hook('task-state-precompact.sh'), '{"trigger":"auto"}');
      expectExit(precompact(), 0);
      expect(precompactState().tool_calls).toBe(3);
      rmSync(counterPath());
      symlinkSync(writeVictim('tools', '3\n'), counterPath());
      expectExit(precompact(), 0);
      expect(precompactState().tool_calls).toBeUndefined();
    },
    CASE_TIMEOUT_MS
  );
});

// ---------------------------------------------------------------------------
// #2040 advisory marker dirs: fail open (emit) unless state_dir_ok accepts the dir
// ---------------------------------------------------------------------------

interface MarkerAdvisor {
  id: string;
  script: string;
  dir: () => string;
  /** The advisory key this input claims (its cksum names the key dir). */
  key: string;
  setup: () => void;
  input: () => string;
  emitted: string;
}

const MARKER_ADVISORS: MarkerAdvisor[] = [
  {
    id: 'agent-teams-advisor',
    script: 'agent-teams-advisor.sh',
    dir: () => join(box.state, `.claude-teams-advisory-shown-${PID}.d`),
    key: 'repeat',
    // The next call is #2, which raises the "repeat" advisory.
    setup: () => writeFileSync(join(box.state, `.claude-task-count-${PID}`), '1\n'),
    input: () => agentInput(),
    emitted: 'Agent/Task tool call #2',
  },
  {
    id: 'model-escalation-advisor',
    script: 'model-escalation-advisor.sh',
    dir: () => join(box.state, `.claude-model-advisory-shown-${PID}.d`),
    key: 'esc:qa-engineer:sonnet->opus',
    setup: () => writeFileSync(join(box.state, `.claude-task-outcomes-${PID}`), FAILURE3()),
    input: () => agentInput('qa-engineer', 'sonnet'),
    emitted: 'Model Escalation Advisory',
  },
];

const MARKER_PLANTS = [
  'symlink-to-dir',
  'fifo',
  'file',
  'world-writable-preclaimed',
  'mode000-dir',
] as const;
type MarkerPlant = (typeof MARKER_PLANTS)[number];
const MARKER_KIND: Record<MarkerPlant, string> = {
  'symlink-to-dir': 'symlink',
  fifo: 'fifo',
  file: 'file',
  'world-writable-preclaimed': 'directory',
  'mode000-dir': 'directory',
};

function plantMarkerDir(kind: MarkerPlant, dir: string, key: string, victimDir: string): void {
  if (kind === 'symlink-to-dir') symlinkSync(victimDir, dir);
  else if (kind === 'fifo') plant('fifo', dir, '');
  else if (kind === 'file') writeFileSync(dir, '');
  else if (kind === 'world-writable-preclaimed') {
    // Anyone could pre-claim the key in a world-writable dir and so suppress the advisory.
    mkdirSync(dir);
    chmodSync(dir, 0o777);
    mkdirSync(join(dir, cksumOf(key)));
  } else {
    mkdirSync(dir);
    chmodSync(dir, 0o000);
    box.lockedDirs.push(dir);
  }
}

for (const adv of MARKER_ADVISORS) {
  describe(`#2040 ${adv.id} marker dir`, () => {
    test(
      'positive control: emits once, then silent; a 0700 dir under the state dir, no /tmp name',
      () => {
        adv.setup();
        const first = runHook(hook(adv.script), adv.input());
        expectExit(first, 0);
        expect(first.stdout).toContain(adv.emitted);
        expect(nodeKind(adv.dir())).toBe('directory');
        expect(lstatSync(adv.dir()).mode & 0o777).toBe(0o700);
        expect(readdirSync(adv.dir())).toEqual([cksumOf(adv.key)]);
        const second = runHook(hook(adv.script), adv.input());
        expectExit(second, 0);
        expect(second.stdout).toBe('');
        expect(existsSync(join('/tmp', basename(adv.dir())))).toBe(false);
      },
      CASE_TIMEOUT_MS
    );

    for (const kind of MARKER_PLANTS) {
      test(
        `planted ${kind}: exit 0, no hang, advisory emitted, victim untouched`,
        () => {
          adv.setup();
          const victimDir = join(box.root, 'victim-dir');
          mkdirSync(victimDir);
          plantMarkerDir(kind, adv.dir(), adv.key, victimDir);
          const r = runHook(hook(adv.script), adv.input());
          expectExit(r, 0);
          expect(r.stdout).toContain(adv.emitted);
          expect(readdirSync(victimDir)).toEqual([]);
          expect(nodeKind(adv.dir())).toBe(MARKER_KIND[kind]);
        },
        CASE_TIMEOUT_MS
      );
    }

    // Plant-only cases that each catch a marker-dir regression without the static check (#2054):
    // N1 fails when the marker dir ignores OMCUSTOM_STATE_DIR (M6); N2 and N3 fail when the dir
    // is made with `mkdir -p` and checked with `[ -d ]` instead of state_dir_ok (M5). Unlike the
    // positive control's 0700 mode check, they do not depend on the umask.
    test(
      'own 0700 dir with the key already recorded (#2054 N1): silent, key kept',
      () => {
        adv.setup();
        mkdirSync(adv.dir(), { mode: 0o700 });
        mkdirSync(join(adv.dir(), cksumOf(adv.key)));
        const r = runHook(hook(adv.script), adv.input());
        expectExit(r, 0);
        expect(r.stdout).toBe('');
        expect(nodeKind(adv.dir())).toBe('directory');
        expect(readdirSync(adv.dir())).toEqual([cksumOf(adv.key)]);
      },
      CASE_TIMEOUT_MS
    );

    test(
      'symlink to a dir that already holds the key (#2054 N2): advisory emitted, victim unchanged',
      () => {
        adv.setup();
        const victimDir = join(box.root, 'victim-dir');
        mkdirSync(victimDir);
        mkdirSync(join(victimDir, cksumOf(adv.key)));
        symlinkSync(victimDir, adv.dir());
        const r = runHook(hook(adv.script), adv.input());
        expectExit(r, 0);
        expect(r.stdout).toContain(adv.emitted);
        expect(readdirSync(victimDir)).toEqual([cksumOf(adv.key)]);
        expect(nodeKind(adv.dir())).toBe('symlink');
      },
      CASE_TIMEOUT_MS
    );

    test(
      'empty world-writable dir (#2054 N3): advisory emitted, no key written into it',
      () => {
        adv.setup();
        mkdirSync(adv.dir());
        chmodSync(adv.dir(), 0o777);
        const r = runHook(hook(adv.script), adv.input());
        expectExit(r, 0);
        expect(r.stdout).toContain(adv.emitted);
        expect(nodeKind(adv.dir())).toBe('directory');
        expect(readdirSync(adv.dir())).toEqual([]);
      },
      CASE_TIMEOUT_MS
    );
  });
}

// ---------------------------------------------------------------------------
// #2040 statusline debug log (opt-in STATUSLINE_DEBUG) goes through state_append
// ---------------------------------------------------------------------------

describe('#2040 statusline debug log', () => {
  const debugLog = (): string => join(box.state, `.claude-statusline-debug-${PID}.jsonl`);
  const runDebug = (extra: Record<string, string> = { STATUSLINE_DEBUG: '1' }): Run =>
    runHook(STATUSLINE, statuslineInput(box.work), extra);

  test(
    'positive control: one line per run under the state dir, nothing under /tmp',
    () => {
      expectExit(runDebug(), 0);
      expect(readFileSync(debugLog(), 'utf8')).toBe(`${statuslineInput(box.work)}\n`);
      expectExit(runDebug(), 0);
      const lines = readFileSync(debugLog(), 'utf8').split('\n');
      expect(lines.filter((line) => line !== '')).toHaveLength(2);
      expect(existsSync(`/tmp/.claude-statusline-debug-${PID}.jsonl`)).toBe(false);
    },
    CASE_TIMEOUT_MS
  );

  test(
    'STATUSLINE_DEBUG unset: no debug file',
    () => {
      const r = runDebug({});
      expectExit(r, 0);
      expect(r.stdout).toContain('CTX:33%');
      expect(existsSync(debugLog())).toBe(false);
    },
    CASE_TIMEOUT_MS
  );

  for (const kind of PLANTS) {
    test(
      `planted ${kind}: exit 0, no hang, nothing appended, victim unchanged`,
      () => {
        const victimText = '{"victim":true}\n';
        const victim = writeVictim('debug', victimText);
        plant(kind, debugLog(), victim);
        const r = runDebug();
        expectExit(r, 0);
        expect(r.stdout).toContain('CTX:33%');
        expect(readFileSync(victim, 'utf8')).toBe(victimText);
        expect(nodeKind(debugLog())).toBe(PLANT_KIND[kind]);
        if (kind === 'directory') expect(readdirSync(debugLog())).toEqual([]);
        if (kind === 'mode000') {
          // An own mode-000 file passes state_ok, but the append fails silently.
          chmodSync(debugLog(), 0o600);
          expect(readFileSync(debugLog(), 'utf8')).toBe('');
        }
      },
      CASE_TIMEOUT_MS
    );
  }

  test(
    'a debug log not owned by this uid (id shim) gets no line',
    () => {
      writeFileSync(debugLog(), '');
      installOtherUidShim();
      const r = runDebug();
      expectExit(r, 0);
      expect(readFileSync(debugLog(), 'utf8')).toBe('');
    },
    CASE_TIMEOUT_MS
  );
});
