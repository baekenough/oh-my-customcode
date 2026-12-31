import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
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
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

// #2021 (lane A1a): the predictable state paths of the append/count hooks go through the
// `omcustom-state-io` helper block, pasted byte-identical into every caller. This file pins:
//   1. block identity (sha256 of the frozen text) and top-level placement in every caller;
//   2. the helper contract under bash `set -euo pipefail` (symlink, hard link, FIFO, directory,
//      own mode-000 file, missing parent, other owner, restricted PATH, vanish race);
//   3. every write/read point in the A1a scripts against the same plants, inside a mkdtemp
//      sandbox reached through OMCUSTOM_STATE_DIR or a file-specific env (nothing under /tmp).
// Every hook run is spawned with a timeout and asserted not killed, which detects FIFO hangs.

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPTS_DIR = join(REPO_ROOT, 'templates/.claude/hooks/scripts');
const SOURCE_SCRIPTS_DIR = join(REPO_ROOT, '.claude/hooks/scripts');
const BLOCK_CARRIER_DIRS = [SCRIPTS_DIR, SOURCE_SCRIPTS_DIR] as const;
const STATUSLINE_FILES = [
  join(REPO_ROOT, '.claude/statusline.sh'),
  join(REPO_ROOT, 'templates/.claude/statusline.sh'),
];

/** sha256 of the frozen block text (markers included, trailing newline). */
const FROZEN_BLOCK_SHA256 = 'f40c379cdf22592fad5a977da7dfe5a757f2c9cec6cad185cced996828fb44a5';
const BEGIN_MARKER = '# BEGIN omcustom-state-io';
const END_MARKER = '# END omcustom-state-io';

const A1A_SCRIPTS = [
  'agent-start-recorder.sh',
  'stuck-detector.sh',
  'task-outcome-recorder.sh',
  'audit-log.sh',
  'context-budget-advisor.sh',
  'git-delegation-guard.sh',
  'destructive-git-guard.sh',
] as const;

const HANG_TIMEOUT_MS = 5_000;
const PID = process.pid;
const IS_ROOT = process.getuid?.() === 0;
const VICTIM_TEXT = '# victim shell rc file\nexport FOO=1\n';

// -------------------------------------------------------------------
// Shared helpers
// -------------------------------------------------------------------

interface Run {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

interface Sandbox {
  root: string;
  state: string;
  home: string;
  victim: string;
  /** Every FIFO made by mkfifo(); afterEach releases each one before removing the sandbox. */
  fifos: string[];
}

let sb: Sandbox;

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
  const root = mkdtempSync(join(tmpdir(), 'omcc-state-io-2021-'));
  sb = {
    root,
    state: join(root, 'state'),
    home: join(root, 'home'),
    victim: join(root, 'victim', 'victim_rc'),
    fifos: [],
  };
  for (const dir of [
    sb.state,
    sb.home,
    join(root, 'tmp'),
    join(root, 'victim'),
    join(root, 'bin'),
  ]) {
    mkdirSync(dir, { recursive: true });
  }
  writeFileSync(sb.victim, VICTIM_TEXT);
});

afterEach(() => {
  // A hook or helper still blocked opening a planted FIFO would outlive the test (#2040).
  for (const fifo of sb.fifos) releaseFifo(fifo);
  rmSync(sb.root, { recursive: true, force: true });
});

/** Inherited env without git, shell-startup, preload and every OMCUSTOM_* variable. */
function cleanEnv(): Record<string, string> {
  // GIT_* stripping is the shared helper tests/helpers/git-env.ts.
  return defined(
    envWithoutGit({
      alsoDrop: [
        'BASH_ENV',
        'ENV',
        'LD_PRELOAD',
        'DYLD_INSERT_LIBRARIES',
        'CLAUDE_STUCK_THRESHOLD',
      ],
      dropPrefixes: ['BASH_FUNC_', 'OMCUSTOM_'],
    })
  );
}

function hookEnv(extra: Record<string, string> = {}): Record<string, string> {
  return {
    ...cleanEnv(),
    HOME: sb.home,
    TMPDIR: join(sb.root, 'tmp'),
    OMCUSTOM_STATE_DIR: sb.state,
    ...extra,
  };
}

/**
 * SIGKILL on timeout: a child that ignores SIGTERM is not left running past the timeout. Observed
 * on Bun 1.3.14 (#2040 Wave 2, mutation without killSignal): the default signal left a
 * SIGTERM-ignoring `sleep 10` running to completion (10012 ms for a 1000 ms timeout). The harness
 * self-test below pins the bound.
 */
function spawnRun(
  argv: string[],
  input: string,
  env: Record<string, string>,
  timeoutMs: number = HANG_TIMEOUT_MS
): Run {
  const p = Bun.spawnSync(argv, {
    stdin: new TextEncoder().encode(input),
    stdout: 'pipe',
    stderr: 'pipe',
    env,
    cwd: sb.root,
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
  });
  return {
    exitCode: p.exitCode,
    stdout: p.stdout.toString(),
    stderr: p.stderr.toString(),
    timedOut: p.exitedDueToTimeout === true || (p.signalCode ?? null) !== null,
  };
}

function runHook(script: string, input: string, extra: Record<string, string> = {}): Run {
  return spawnRun(['bash', join(SCRIPTS_DIR, script)], input, hookEnv(extra));
}

function mkfifo(path: string): void {
  const p = Bun.spawnSync(['mkfifo', path]);
  expect(p.exitCode).toBe(0);
  sb.fifos.push(path);
}

type NodeKind = 'missing' | 'symlink' | 'fifo' | 'directory' | 'file' | 'other';

function nodeKind(path: string): NodeKind {
  if (!existsSync(path) && !isLink(path)) return 'missing';
  const st = lstatSync(path);
  if (st.isSymbolicLink()) return 'symlink';
  if (st.isFIFO()) return 'fifo';
  if (st.isDirectory()) return 'directory';
  if (st.isFile()) return 'file';
  return 'other';
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Every plant kind; mode000 is an OWN regular file the hook cannot read or write. */
const PLANTS = ['symlink', 'hardlink', 'fifo', 'directory', 'mode000'] as const;
type Plant = (typeof PLANTS)[number];

/** Plants `kind` at `path`. `victimText` replaces the victim content first (bait data). */
function plant(kind: Plant, path: string, victimText: string): void {
  writeFileSync(sb.victim, victimText);
  if (kind === 'symlink') symlinkSync(sb.victim, path);
  else if (kind === 'hardlink') linkSync(sb.victim, path);
  else if (kind === 'fifo') mkfifo(path);
  else if (kind === 'directory') mkdirSync(path);
  else {
    writeFileSync(path, victimText);
    chmodSync(path, 0o000);
  }
}

/** Asserts the plant at `path` is still what `plant` left there, and the victim is unchanged. */
function expectPlantUnchanged(kind: Plant, path: string, victimText: string): void {
  expect(readFileSync(sb.victim, 'utf-8')).toBe(victimText);
  if (kind === 'symlink') expect(nodeKind(path)).toBe('symlink');
  else if (kind === 'fifo') expect(nodeKind(path)).toBe('fifo');
  else if (kind === 'directory') {
    expect(nodeKind(path)).toBe('directory');
    expect(readdirSync(path)).toEqual([]);
  } else if (kind === 'hardlink') {
    expect(lstatSync(path).nlink).toBe(2);
  } else {
    const st = lstatSync(path);
    expect(st.isFile()).toBe(true);
    expect(st.mode & 0o777).toBe(0);
    expect(st.size).toBe(Buffer.byteLength(victimText));
  }
}

function expectCleanExit(r: Run): void {
  expect({ timedOut: r.timedOut, exitCode: r.exitCode }).toEqual({ timedOut: false, exitCode: 0 });
}

/** Lines of a regular file, or [] when the path is not a regular file. */
function fileLines(path: string): string[] {
  if (nodeKind(path) !== 'file') return [];
  return readFileSync(path, 'utf-8')
    .split('\n')
    .filter((line) => line !== '');
}

/** Text between the BEGIN and END markers (inclusive, trailing newline), or null. */
function extractBlock(source: string): string | null {
  const start = source.indexOf(`\n${BEGIN_MARKER}`);
  if (start < 0) return null;
  const endAt = source.indexOf(`\n${END_MARKER}\n`, start);
  if (endAt < 0) return null;
  return source.slice(start + 1, endAt + END_MARKER.length + 2);
}

function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function blockFile(): string {
  const source = readFileSync(join(SCRIPTS_DIR, 'agent-start-recorder.sh'), 'utf-8');
  const block = extractBlock(source);
  expect(block).not.toBeNull();
  const file = join(sb.root, 'block.sh');
  writeFileSync(file, block ?? '');
  return file;
}

/** Runs `snippet` after sourcing the block under `set -euo pipefail`; prints AFTER at the end. */
function runHelper(
  snippet: string,
  args: string[] = [],
  extraEnv: Record<string, string> = {}
): Run {
  const script = `set -euo pipefail\n. "$BLOCK"\n${snippet}\necho AFTER\n`;
  return spawnRun(['/bin/bash', '-c', script, 'helper', ...args], '', {
    ...cleanEnv(),
    BLOCK: blockFile(),
    ...extraEnv,
  });
}

function expectHelperOk(r: Run, stdout: string): void {
  expect({ timedOut: r.timedOut, exitCode: r.exitCode, stderr: r.stderr }).toEqual({
    timedOut: false,
    exitCode: 0,
    stderr: '',
  });
  expect(r.stdout).toBe(`${stdout}AFTER\n`);
}

// -------------------------------------------------------------------
// 1. Block identity and placement
// -------------------------------------------------------------------

function blockCarriers(): string[] {
  const files: string[] = [];
  for (const dir of BLOCK_CARRIER_DIRS) {
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.sh'))) {
      files.push(join(dir, name));
    }
  }
  for (const file of STATUSLINE_FILES) if (existsSync(file)) files.push(file);
  return files.filter((file) => readFileSync(file, 'utf-8').includes(BEGIN_MARKER));
}

/** Non-comment lines outside the block. */
function linesOutsideBlock(source: string): { before: string[]; after: string[] } {
  const lines = source.split('\n');
  const begin = lines.indexOf(`${BEGIN_MARKER} (#2021)`);
  const end = lines.indexOf(END_MARKER);
  const code = (l: string) => !/^\s*#/.test(l);
  return { before: lines.slice(0, begin).filter(code), after: lines.slice(end + 1).filter(code) };
}

const STATE_HELPER_CALL =
  /\b(state_ok|state_dir_ok|state_create|state_append|state_write|state_read|state_count_lines)\b/;
const RAW_STATE_REDIRECT =
  /(^|[^0-9&>])(>>?|2>>)\s*"?(\/tmp\/|\$\{?(OMC_STATE_DIR|PERF_LOG|LOG_FILE|VIOLATION_FILE|OUTCOME_FILE|OUTCOMES_FILE|AGENT_START_FILE|DURATION_FILE|HISTORY_FILE|TASK_COUNT_FILE|PIPELINE_STATE)\b)/;

describe('#2021 omcustom-state-io block identity and placement', () => {
  it('every file carrying the BEGIN marker holds exactly one block with the frozen sha256', () => {
    const carriers = blockCarriers();
    expect(carriers.length).toBeGreaterThanOrEqual(A1A_SCRIPTS.length * 2);
    const report = carriers.map((file) => {
      const source = readFileSync(file, 'utf-8');
      const count = source.split('\n').filter((l) => l.startsWith(BEGIN_MARKER)).length;
      const block = extractBlock(source);
      return { file, count, sha: block === null ? null : sha256(block) };
    });
    for (const row of report) {
      expect(row).toEqual({ file: row.file, count: 1, sha: FROZEN_BLOCK_SHA256 });
    }
  });

  it('both trees carry the block in the same files (templates mirror = source)', () => {
    const inTree = (prefix: string) =>
      blockCarriers()
        .filter((file) => file.startsWith(prefix))
        .map((file) => file.slice(prefix.length))
        .sort();
    const mirror = inTree(join(REPO_ROOT, 'templates/'));
    const source = blockCarriers()
      .filter((file) => !file.startsWith(join(REPO_ROOT, 'templates/')))
      .map((file) => file.slice(REPO_ROOT.length + 1))
      .sort();
    expect(mirror).toEqual(source);
    expect(mirror.length).toBeGreaterThanOrEqual(A1A_SCRIPTS.length);
  });

  it('every A1a script carries the block in both trees, and each pair is byte-identical', () => {
    for (const name of A1A_SCRIPTS) {
      const mirror = readFileSync(join(SCRIPTS_DIR, name), 'utf-8');
      const source = readFileSync(join(SOURCE_SCRIPTS_DIR, name), 'utf-8');
      expect({ name, has: mirror.includes(`\n${BEGIN_MARKER} (#2021)\n`) }).toEqual({
        name,
        has: true,
      });
      expect({ name, same: mirror === source }).toEqual({ name, same: true });
    }
  });

  it('the block sits at top level: the text before it parses on its own (bash -n)', () => {
    for (const name of A1A_SCRIPTS) {
      const source = readFileSync(join(SCRIPTS_DIR, name), 'utf-8');
      const prefix = source.slice(0, source.indexOf(`\n${BEGIN_MARKER}`) + 1);
      const file = join(sb.root, `prefix-${name}`);
      writeFileSync(file, prefix);
      const p = Bun.spawnSync(['bash', '-n', file], { stderr: 'pipe' });
      expect({ name, exitCode: p.exitCode, stderr: p.stderr.toString() }).toEqual({
        name,
        exitCode: 0,
        stderr: '',
      });
    }
  });

  it('no helper is called before the block, and no local helper definition remains', () => {
    for (const name of A1A_SCRIPTS) {
      const source = readFileSync(join(SCRIPTS_DIR, name), 'utf-8');
      const { before, after } = linesOutsideBlock(source);
      expect({ name, before: before.filter((l) => STATE_HELPER_CALL.test(l)) }).toEqual({
        name,
        before: [],
      });
      expect({ name, defs: after.filter((l) => /^\s*state_[a-z_]+\(\)/.test(l)) }).toEqual({
        name,
        defs: [],
      });
    }
  });

  it('no raw redirect to a state path and no `wc -l <` remain outside the block', () => {
    for (const name of A1A_SCRIPTS) {
      const { before, after } = linesOutsideBlock(readFileSync(join(SCRIPTS_DIR, name), 'utf-8'));
      const outside = [...before, ...after];
      expect({ name, raw: outside.filter((l) => RAW_STATE_REDIRECT.test(l)) }).toEqual({
        name,
        raw: [],
      });
      expect({ name, wc: outside.filter((l) => /wc -l\s*</.test(l)) }).toEqual({ name, wc: [] });
    }
  });

  it('the redirect pattern matches the pre-#2021 shapes (positive control)', () => {
    const old = [
      `  echo "[Hook Perf] x" >> "/tmp/hook-perf-\${PPID}.log"`,
      `  echo "[Hook Perf] x" >> "\${OMC_STATE_DIR}/.claude-hook-perf-\${PPID}.log"`,
      `    echo "[Hook Perf] x" >> "$PERF_LOG"`,
      `  2>>"$LOG_FILE" || {`,
      `printf '%s\\n' "$entry" >> "$LOG_FILE" 2>/dev/null || true`,
    ];
    for (const line of old)
      expect({ line, hit: RAW_STATE_REDIRECT.test(line) }).toEqual({ line, hit: true });
    expect(RAW_STATE_REDIRECT.test(`  tail -50 "$F" > "$ring_tmp"`)).toBe(false);
  });
});

// -------------------------------------------------------------------
// 2. Helper contract under bash `set -euo pipefail`
// -------------------------------------------------------------------

describe('#2021 helper contract (sourced block, set -euo pipefail)', () => {
  const target = () => join(sb.state, 'node');

  for (const kind of PLANTS) {
    const skip = kind === 'mode000' && IS_ROOT;
    it.skipIf(skip)(`${kind}: append/count/read refuse silently, rc 0, no hang`, () => {
      plant(kind, target(), 'v1\nv2\n');
      expectHelperOk(runHelper('state_append "$1" new-line', [target()]), '');
      expectHelperOk(runHelper('state_count_lines "$1"', [target()]), '0\n');
      expectHelperOk(runHelper('state_read "$1"', [target()]), '');
      expectPlantUnchanged(kind, target(), 'v1\nv2\n');
    });

    it.skipIf(skip)(`${kind}: state_write never writes through the plant`, () => {
      plant(kind, target(), 'v1\nv2\n');
      expectHelperOk(runHelper('state_write "$1" fresh', [target()]), '');
      expect(readFileSync(sb.victim, 'utf-8')).toBe('v1\nv2\n');
      if (kind === 'directory') {
        expect(readdirSync(target())).toEqual([]);
      } else {
        expect(nodeKind(target())).toBe('file');
        expect(readFileSync(target(), 'utf-8')).toBe('fresh\n');
      }
      expect(readdirSync(sb.state)).toEqual(['node']);
    });
  }

  it('state_ok refuses a symlink, hard link, FIFO and directory, accepts an own file', () => {
    const verdicts: Record<string, number | null> = {};
    for (const kind of ['symlink', 'hardlink', 'fifo', 'directory'] as const) {
      const path = join(sb.state, kind);
      plant(kind, path, 'v\n');
      verdicts[kind] =
        runHelper('state_ok "$1" || echo refused', [path]).stdout === 'refused\nAFTER\n' ? 1 : 0;
    }
    writeFileSync(join(sb.state, 'own'), 'x\n');
    verdicts.own =
      runHelper('state_ok "$1" || echo refused', [join(sb.state, 'own')]).stdout === 'AFTER\n'
        ? 0
        : 1;
    expect(verdicts).toEqual({ symlink: 1, hardlink: 1, fifo: 1, directory: 1, own: 0 });
  });

  it('positive control: creates, appends, counts and reads an own file', () => {
    const path = join(sb.state, 'own');
    expectHelperOk(runHelper('state_append "$1" first', [path]), '');
    expectHelperOk(runHelper('state_append "$1" second', [path]), '');
    expectHelperOk(runHelper('state_count_lines "$1"', [path]), '2\n');
    expectHelperOk(runHelper('state_read "$1"', [path]), 'first\nsecond\n');
    expect(lstatSync(path).nlink).toBe(1);
    expect(readdirSync(sb.state)).toEqual(['own']);
  });

  it('missing parent: state_append rc 1 with the #1800 message; nothing is created', () => {
    const parent = join(sb.state, 'missing-parent');
    const path = join(parent, 'f');
    const r = runHelper('state_append "$1" x', [path]);
    expect({ timedOut: r.timedOut, exitCode: r.exitCode }).toEqual({
      timedOut: false,
      exitCode: 1,
    });
    expect(r.stderr).toBe(`${path}: No such file or directory\n`);
    expectHelperOk(
      runHelper('state_write "$1" x; state_count_lines "$1"; state_read "$1"', [path]),
      '0\n'
    );
    expect(existsSync(parent)).toBe(false);
  });

  it('#2048: after a refused state dir, state_append under it is silent with rc 0', () => {
    const refused = '/dev/null/omcustom-state-refused/.claude-x';
    const r = runHelper('_omc_state_refused=1; state_append "$1" x', [refused]);
    expectHelperOk(r, '');
    // Negative control: without the flag the same missing parent keeps the #1800 rc 1.
    const plain = runHelper('state_append "$1" x', [refused]);
    expect({ exitCode: plain.exitCode, stderr: plain.stderr }).toEqual({
      exitCode: 1,
      stderr: `${refused}: No such file or directory\n`,
    });
    // A usable path still appends while the flag is set (file-specific overrides keep working).
    const own = join(sb.state, 'own');
    expectHelperOk(runHelper('_omc_state_refused=1; state_append "$1" kept', [own]), '');
    expect(readFileSync(own, 'utf-8')).toBe('kept\n');
  });

  it('a parent that is neither owned nor sticky-and-root-owned is refused (/etc/hosts)', () => {
    expect(existsSync('/etc/hosts')).toBe(true);
    const r = runHelper('state_ok "$1" || echo refused; state_count_lines "$1"; state_read "$1"', [
      '/etc/hosts',
    ]);
    expectHelperOk(r, 'refused\n0\n');
  });

  it('other owner: a file not owned by the uid from `id -u` is refused (id shim, uid+1)', () => {
    const path = join(sb.state, 'own');
    writeFileSync(path, 'x\n');
    const shim = join(sb.root, 'bin', 'id');
    const fakeUid = String((process.getuid?.() ?? 1000) + 1);
    writeFileSync(shim, `#!/bin/sh\necho ${fakeUid}\n`, { mode: 0o755 });
    const env = { PATH: `${join(sb.root, 'bin')}:${process.env.PATH ?? ''}` };
    const r = runHelper(
      'state_ok "$1" || echo refused; state_append "$1" appended; state_count_lines "$1"',
      [path],
      env
    );
    expectHelperOk(r, 'refused\n0\n');
    expect(readFileSync(path, 'utf-8')).toBe('x\n');
  });

  it('restricted PATH (no id/find/mktemp): every helper refuses, rc 0, nothing created', () => {
    const path = join(sb.state, 'new');
    const r = runHelper(
      'state_append "$1" x; state_write "$1" y; state_count_lines "$1"; state_read "$1"',
      [path],
      { PATH: join(sb.root, 'no-such-bin') }
    );
    expectHelperOk(r, '0\n');
    expect(readdirSync(sb.state)).toEqual([]);
  });

  it('vanish race: a file removed between the check and wc counts 0 with rc 0', () => {
    const path = join(sb.state, 'own');
    writeFileSync(path, 'a\nb\nc\n');
    const shim = join(sb.root, 'bin', 'find');
    // Runs the real find (PATH without the shim dir), then removes the target it was asked
    // about, so the name vanishes after the lstat and before `wc` opens it.
    const shimText = [
      '#!/bin/bash',
      `out=$(PATH=\${PATH#*:} find "$@")`,
      'rc=$?',
      'if [ "$1" = "$VANISH" ]; then rm -f -- "$1"; fi',
      `[ -n "$out" ] && printf '%s\\n' "$out"`,
      'exit $rc',
    ];
    writeFileSync(shim, `${shimText.join('\n')}\n`, { mode: 0o755 });
    const env = { PATH: `${join(sb.root, 'bin')}:${process.env.PATH ?? ''}`, VANISH: path };
    expectHelperOk(runHelper('state_count_lines "$1"', [path], env), '0\n');
    expect(existsSync(path)).toBe(false);
  });

  it('state_dir_ok: own private dir yes; world-writable, symlink, file, missing no', () => {
    const own = join(sb.state, 'own-dir');
    mkdirSync(own, { mode: 0o700 });
    const open = join(sb.state, 'open-dir');
    mkdirSync(open);
    chmodSync(open, 0o777);
    const link = join(sb.state, 'link-dir');
    symlinkSync(own, link);
    const file = join(sb.state, 'file');
    writeFileSync(file, 'x');
    const verdict = (path: string) =>
      runHelper('state_dir_ok "$1" && echo yes || echo no', [path]).stdout.split('\n')[0];
    expect([own, open, link, file, join(sb.state, 'missing')].map(verdict)).toEqual([
      'yes',
      'no',
      'no',
      'no',
      'no',
    ]);
  });

  it('state_dir_ok: an own dir is refused when `id -u` reports another uid (#2040)', () => {
    const own = join(sb.state, 'own-dir');
    mkdirSync(own, { mode: 0o700 });
    const fakeUid = String((process.getuid?.() ?? 1000) + 1);
    writeFileSync(join(sb.root, 'bin', 'id'), `#!/bin/sh\necho ${fakeUid}\n`, { mode: 0o755 });
    const env = { PATH: `${join(sb.root, 'bin')}:${process.env.PATH ?? ''}` };
    expectHelperOk(runHelper('state_dir_ok "$1" && echo yes || echo no', [own], env), 'no\n');
    // Positive control: the same dir without the shim.
    expectHelperOk(runHelper('state_dir_ok "$1" && echo yes || echo no', [own]), 'yes\n');
  });
});

// -------------------------------------------------------------------
// 2b. Harness self-tests (#2040): a SIGTERM-ignoring child is killed, a blocked FIFO opener
//     is released by the same function afterEach uses
// -------------------------------------------------------------------

describe('#2040 harness self-tests', () => {
  it('spawnRun kills a child that ignores SIGTERM within 1500 ms (timeout 1000 ms)', () => {
    const started = Date.now();
    const r = spawnRun(['bash', '-c', 'trap "" TERM; exec sleep 10'], '', cleanEnv(), 1000);
    const elapsed = Date.now() - started;
    expect(r.timedOut).toBe(true);
    expect(elapsed).toBeLessThan(1500);
  });

  it('releaseFifo lets a writer blocked in open(2) exit; none is left after 2 s', async () => {
    const fifo = join(sb.root, 'opener.fifo');
    mkfifo(fifo);
    const tag = `omcc-state-io-2021-fifo-opener-${PID}`;
    const opener = Bun.spawn(['bash', '-c', 'printf x > "$1"', tag, fifo], {
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const alive = (): boolean => Bun.spawnSync(['pgrep', '-f', tag]).exitCode === 0;
    const waitFor = async (want: boolean): Promise<boolean> => {
      const deadline = Date.now() + 2000;
      while (alive() !== want && Date.now() < deadline) await Bun.sleep(20);
      return alive() === want;
    };
    try {
      // The writer blocks in open(2) until a reader appears.
      expect(await waitFor(true)).toBe(true);
      releaseFifo(fifo);
      expect(await waitFor(false)).toBe(true);
    } finally {
      opener.kill('SIGKILL');
    }
  });
});

// -------------------------------------------------------------------
// 3. Every write/read point of the A1a scripts
// -------------------------------------------------------------------

interface Point {
  /** Plan id (deep-plan §1a W/R) and the state file it touches. */
  id: string;
  script: string;
  path: () => string;
  input: () => string;
  /** Bait written to the victim and to the mode-000 own file. */
  bait: () => string;
  /** Extra env (file-specific overrides). */
  env?: () => Record<string, string>;
  /** State the hook needs to reach the point (own files). */
  prepare?: () => void;
  /** The point's writer replaces the path by rename (already-safe writer, pinned by #2009). */
  replacedByWriter?: boolean;
  /** For a refused plant: the hook did not consume or produce data through it. */
  refused: (r: Run) => void;
  /** Positive control with an own regular file at the path seeded with the bait. */
  positive: (r: Run) => void;
}

// task-outcome-recorder.sh finds the start row by both ids.
const IDS = { session_id: 's1', agent_id: 'a1' };
const subagentStop = (agent = 'x') =>
  JSON.stringify({ hook_event_name: 'SubagentStop', agent_type: agent, ...IDS });
const subagentStart = (agent: string) =>
  JSON.stringify({ hook_event_name: 'SubagentStart', agent_type: agent, ...IDS });
const startRecord = (agent: string, ageSeconds: number) =>
  `${JSON.stringify({
    start_epoch: String(Math.floor(Date.now() / 1000) - ageSeconds),
    agent_type: agent,
    model: 'm',
    description: 'd',
    ...IDS,
  })}\n`;
const readInput = () => JSON.stringify({ tool_name: 'Read', tool_input: { file_path: '/x' } });
const statePath = (name: string) => () => join(sb.state, name);
const outcomeRecord = (): Record<string, unknown> => {
  const lines = fileLines(join(sb.state, `.claude-task-outcomes-${PID}`));
  expect(lines).toHaveLength(1);
  return JSON.parse(lines[0]) as Record<string, unknown>;
};
const additionalContext = (r: Run): string => {
  expect(r.stderr).toBe('');
  const parsed = JSON.parse(r.stdout.trim()) as {
    hookSpecificOutput: { additionalContext: string };
  };
  return parsed.hookSpecificOutput.additionalContext;
};
const budgetPath = statePath(`.claude-context-budget-${PID}`);

/** PATH with a `date` that knows %N everywhere; without it the hook writes no perf line. */
function nanosecondClock(): Record<string, string> {
  const bin = join(sb.root, 'bin');
  const real = Bun.which('date') ?? '/bin/date';
  const shim = `#!/bin/sh\ncase "$1" in +%s%N) echo 1700000000000000000 ;; *) exec '${real}' "$@" ;; esac\n`;
  writeFileSync(join(bin, 'date'), shim, { mode: 0o755 });
  return { PATH: `${bin}:${process.env.PATH ?? ''}` };
}

const POINTS: Point[] = [
  {
    id: 'agent-start-recorder W(append): AGENT_START_FILE',
    script: 'agent-start-recorder.sh',
    path: statePath(`.claude-agent-starts-${PID}`),
    input: () => JSON.stringify({ hook_event_name: 'SubagentStart', agent_type: 'x', model: 'm' }),
    bait: () => VICTIM_TEXT,
    refused: (r) => expect(r.stdout).toBe(''),
    positive: () => {
      const lines = fileLines(join(sb.state, `.claude-agent-starts-${PID}`));
      expect(lines.length).toBeGreaterThanOrEqual(3);
      expect(JSON.parse(lines[lines.length - 1]).agent_type).toBe('x');
    },
  },
  {
    id: 'stuck-detector W(append)+R5(counts): HISTORY_FILE',
    script: 'stuck-detector.sh',
    path: statePath(`.claude-tool-history-${PID}`),
    input: () => JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'make build' } }),
    bait: () => VICTIM_TEXT,
    refused: (r) => expect(r.stdout).toBe(''),
    positive: () => {
      const lines = fileLines(join(sb.state, `.claude-tool-history-${PID}`));
      expect(JSON.parse(lines[lines.length - 1]).path).toBe('make build');
    },
  },
  {
    id: 'stuck-detector W3(perf log)',
    script: 'stuck-detector.sh',
    path: statePath(`.claude-hook-perf-${PID}.log`),
    input: readInput,
    bait: () => VICTIM_TEXT,
    // The perf write is reached only with 3+ history lines (earlier exits skip it).
    prepare: () =>
      writeFileSync(
        join(sb.state, `.claude-tool-history-${PID}`),
        `${['s1', 's2', 's3'].map((s) => JSON.stringify({ tool: 'Grep', path: s })).join('\n')}\n`
      ),
    refused: (r) => {
      expect(r.stdout).toBe('');
      expect(fileLines(join(sb.state, `.claude-tool-history-${PID}`))).toHaveLength(4);
    },
    positive: () =>
      expect(readFileSync(join(sb.state, `.claude-hook-perf-${PID}.log`), 'utf-8')).toContain(
        '[Hook Perf] stuck-detector.sh:'
      ),
  },
  {
    id: 'task-outcome-recorder W(append): OUTCOME_FILE',
    script: 'task-outcome-recorder.sh',
    path: statePath(`.claude-task-outcomes-${PID}`),
    input: () => subagentStop('x'),
    bait: () => VICTIM_TEXT,
    refused: (r) => expect(r.stdout).toBe(''),
    positive: () => {
      const lines = fileLines(join(sb.state, `.claude-task-outcomes-${PID}`));
      expect(JSON.parse(lines[lines.length - 1]).agent_type).toBe('x');
    },
  },
  {
    id: 'task-outcome-recorder R2(read): TASK_COUNT_FILE',
    script: 'task-outcome-recorder.sh',
    path: statePath(`.claude-task-count-${PID}`),
    input: () => subagentStop('x'),
    bait: () => '5\n',
    refused: () => expect(outcomeRecord().pattern_used).toBe('unknown'),
    positive: () => expect(outcomeRecord().pattern_used).toBe('parallel'),
  },
  {
    id: 'task-outcome-recorder R2(read, by ids): AGENT_START_FILE',
    script: 'task-outcome-recorder.sh',
    path: statePath(`.claude-agent-starts-${PID}`),
    input: () => subagentStop('x'),
    bait: () => startRecord('x', 30),
    refused: () => expect(outcomeRecord().duration_seconds).toBe(0),
    positive: () => expect(outcomeRecord().duration_seconds).toBeGreaterThanOrEqual(1),
  },
  {
    id: 'audit-log W2(perf log)',
    script: 'audit-log.sh',
    path: statePath(`.claude-hook-perf-${PID}.log`),
    env: () => ({ OMCUSTOM_AUDIT_LOG: '1' }), // opt-in
    input: readInput,
    bait: () => VICTIM_TEXT,
    refused: (r) => expect(r.stdout).toBe(''),
    positive: () =>
      expect(readFileSync(join(sb.state, `.claude-hook-perf-${PID}.log`), 'utf-8')).toContain(
        '[Hook Perf] audit-log.sh:'
      ),
  },
  {
    id: 'context-budget-advisor W4(perf log, OMCUSTOM_STATE_DIR)',
    script: 'context-budget-advisor.sh',
    path: statePath(`.claude-hook-perf-${PID}.log`),
    env: nanosecondClock,
    input: readInput,
    bait: () => VICTIM_TEXT,
    refused: (r) => expect(r.stdout).toBe(''),
    positive: () =>
      expect(readFileSync(join(sb.state, `.claude-hook-perf-${PID}.log`), 'utf-8')).toContain(
        '[Hook Perf] context-budget-advisor.sh:'
      ),
  },
  {
    id: 'context-budget-advisor W4(perf log, OMCUSTOM_CONTEXT_BUDGET_FILE sibling)',
    script: 'context-budget-advisor.sh',
    path: statePath('budget.perf.log'),
    env: () => ({
      ...nanosecondClock(),
      OMCUSTOM_CONTEXT_BUDGET_FILE: join(sb.state, 'budget'),
    }),
    input: readInput,
    bait: () => VICTIM_TEXT,
    refused: (r) => expect(r.stdout).toBe(''),
    positive: () =>
      expect(readFileSync(join(sb.state, 'budget.perf.log'), 'utf-8')).toContain('[Hook Perf]'),
  },
  {
    id: 'context-budget-advisor R6(read): BUDGET_FILE',
    script: 'context-budget-advisor.sh',
    path: budgetPath,
    input: readInput,
    bait: () => 'tool_count=24\n',
    replacedByWriter: true,
    refused: (r) => {
      expect(r.stderr).toBe('');
      // Counted from 0, not from the bait (a planted directory cannot be replaced).
      if (nodeKind(budgetPath()) === 'file')
        expect(fileLines(budgetPath())[1]).toBe('tool_count=1');
    },
    positive: (r) => {
      expect(r.stderr).toBe('');
      expect(fileLines(budgetPath())[1]).toBe('tool_count=25');
    },
  },
  {
    id: 'git-delegation-guard W6(append)+R(count): r010 VIOLATION_FILE',
    script: 'git-delegation-guard.sh',
    path: statePath(`.claude-r010-violations-${PID}`),
    input: () =>
      JSON.stringify({
        tool_name: 'Agent',
        tool_input: { subagent_type: 'lang-typescript-expert', prompt: 'git commit now' },
      }),
    bait: () => 'seed 1\nseed 2\n',
    refused: (r) => {
      const ctx = additionalContext(r);
      expect(ctx).toContain("mentions 'git commit'");
      expect(ctx).not.toContain('this session');
      expect(existsSync(join(sb.state, `.claude-r010-threshold-${PID}`))).toBe(false);
    },
    positive: (r) => {
      expect(additionalContext(r)).toContain('R010 git-keyword mentions: 3 this session');
      expect(existsSync(join(sb.state, `.claude-r010-threshold-${PID}`))).toBe(true);
    },
  },
  {
    id: 'destructive-git-guard W5(append)+R(grep -c): VIOLATION_FILE',
    script: 'destructive-git-guard.sh',
    path: statePath(`.claude-destructive-git-guard-${PID}`),
    input: () =>
      JSON.stringify({ tool: 'Bash', tool_input: { command: 'git reset --hard HEAD~1' } }),
    bait: () => 'seed 1\nseed 2\n',
    refused: (r) => {
      const ctx = additionalContext(r);
      expect(ctx).toContain('DESTRUCTIVE GIT WARNING');
      expect(ctx).not.toContain('this session');
      expect(existsSync(join(sb.state, `.claude-destructive-git-threshold-${PID}`))).toBe(false);
    },
    positive: (r) =>
      expect(additionalContext(r)).toContain('First-tier destructive git warnings: 3 this session'),
  },
];

function expectAfterRefusal(p: Point, kind: Plant, bait: string): void {
  if (!p.replacedByWriter || kind === 'directory') {
    expectPlantUnchanged(kind, p.path(), bait);
    return;
  }
  expect(readFileSync(sb.victim, 'utf-8')).toBe(bait);
  expect(nodeKind(p.path())).toBe('file');
}

describe('#2021 A1a write/read points refuse every plant (exit 0, no hang, victim intact)', () => {
  for (const p of POINTS) {
    for (const kind of PLANTS) {
      const skip = kind === 'mode000' && IS_ROOT;
      it.skipIf(skip)(`${p.id} — ${kind}`, () => {
        // The bait is evaluated once: some baits carry a time-based start_epoch.
        const bait = p.bait();
        p.prepare?.();
        plant(kind, p.path(), bait);
        const r = runHook(p.script, p.input(), p.env?.() ?? {});
        expectCleanExit(r);
        expectAfterRefusal(p, kind, bait);
        p.refused(r);
      });
    }

    it(`${p.id} — own file (positive control)`, () => {
      p.prepare?.();
      writeFileSync(p.path(), p.bait());
      const r = runHook(p.script, p.input(), p.env?.() ?? {});
      expectCleanExit(r);
      p.positive(r);
    });
  }
});

describe('#2021 env precedence and append-only recorders', () => {
  it('task-outcome-recorder reads the start file through OMCUSTOM_AGENT_STARTS_FILE (R2 fix)', () => {
    const starts = join(sb.root, 'custom-starts');
    writeFileSync(starts, startRecord('x', 30));
    const r = runHook('task-outcome-recorder.sh', subagentStop('x'), {
      OMCUSTOM_AGENT_STARTS_FILE: starts,
    });
    expectCleanExit(r);
    expect(outcomeRecord().duration_seconds).toBeGreaterThanOrEqual(1);
  });

  it('task-outcome-recorder reads the task count through OMCUSTOM_TASK_COUNT_FILE', () => {
    const count = join(sb.root, 'custom-count');
    writeFileSync(count, '2\n');
    const r = runHook('task-outcome-recorder.sh', subagentStop('x'), {
      OMCUSTOM_TASK_COUNT_FILE: count,
    });
    expectCleanExit(r);
    expect(outcomeRecord().pattern_used).toBe('parallel');
  });

  it('a file-specific env wins over OMCUSTOM_STATE_DIR (agent-start-recorder)', () => {
    const starts = join(sb.root, 'custom-starts');
    const input = JSON.stringify({ hook_event_name: 'SubagentStart', agent_type: 'x' });
    expectCleanExit(
      runHook('agent-start-recorder.sh', input, { OMCUSTOM_AGENT_STARTS_FILE: starts })
    );
    expect(fileLines(starts)).toHaveLength(1);
    expect(readdirSync(sb.state)).toEqual([]);
  });

  it('the recorders keep every earlier row, past the former limit of 50, and add one', () => {
    const seed = `${Array.from({ length: 55 }, (_, i) => `{"agent_type":"seed-${i}"}`).join('\n')}\n`;
    for (const [script, name, input] of [
      ['agent-start-recorder.sh', `.claude-agent-starts-${PID}`, subagentStart('x')],
      ['task-outcome-recorder.sh', `.claude-task-outcomes-${PID}`, subagentStop('x')],
    ] as const) {
      const file = join(sb.state, name);
      writeFileSync(file, seed);
      expectCleanExit(runHook(script, input));
      expect(readFileSync(file, 'utf-8').startsWith(seed)).toBe(true);
      const rows = fileLines(file);
      expect(rows).toHaveLength(56);
      expect(JSON.parse(rows[55] ?? '').agent_type).toBe('x');
    }
  });

  it('stuck-detector still blocks the third identical edit through OMCUSTOM_STATE_DIR', () => {
    const input = JSON.stringify({
      tool_name: 'Edit',
      tool_input: { file_path: '/src/a.ts', old_string: 'same' },
    });
    const codes = [0, 1, 2].map(() => runHook('stuck-detector.sh', input).exitCode);
    expect(codes).toEqual([0, 0, 2]);
    expect(fileLines(join(sb.state, `.claude-tool-history-${PID}`))).toHaveLength(3);
  });

  it('agent-start-recorder writes only its own state file under OMCUSTOM_STATE_DIR', () => {
    const input = JSON.stringify({ hook_event_name: 'SubagentStart', agent_type: 'x' });
    expectCleanExit(runHook('agent-start-recorder.sh', input));
    expect(readdirSync(sb.state)).toEqual([`.claude-agent-starts-${PID}`]);
  });
});

// -------------------------------------------------------------------
// Full disk (v2.0.52): bash 3.2 keeps the text of a failed write and prints it with the next output,
// so a line of the state file came out on stdout, before the JSON or instead of nothing.
// -------------------------------------------------------------------

describe('a full disk puts no state text on stdout', () => {
  // No write succeeds beyond a file size of 0; without the signal, as on a full disk.
  const FULL = `trap '' XFSZ; ulimit -f 0; `;
  const onFullDisk = (name: string, payload: unknown, extra: Record<string, string> = {}) =>
    spawnRun(
      ['/bin/bash', '-c', `${FULL}exec /bin/bash "$1"`, '-', join(SCRIPTS_DIR, name)],
      JSON.stringify(payload),
      hookEnv(extra)
    );

  it('state_append and state_write: rc 0, silent, and an existing file stays as it was', () => {
    const [log, value] = [join(sb.state, 'log'), join(sb.state, 'value')];
    for (const file of [log, value]) writeFileSync(file, 'before\n');
    const r = runHelper(`${FULL}state_append "$1" LINE; state_write "$2" VALUE`, [log, value]);
    expectHelperOk(r, '');
    for (const file of [log, value]) expect(readFileSync(file, 'utf-8')).toBe('before\n');
    expect(readdirSync(sb.state).sort()).toEqual(['log', 'value']);
  });

  it('git-delegation-guard.sh prints its JSON object only', () => {
    const r = onFullDisk('git-delegation-guard.sh', {
      hook_event_name: 'PreToolUse',
      tool_name: 'Agent',
      tool_input: { subagent_type: 'general-purpose', prompt: 'git commit and git push' },
    });
    expect(r.exitCode).toBe(0);
    expect(Object.keys(JSON.parse(r.stdout))).toEqual(['hookSpecificOutput']);
  });

  it.each([
    ['agent-start-recorder.sh', { session_id: 's', agent_id: 'a', agent_type: 'qa' }],
    ['context-budget-advisor.sh', { tool_name: 'Bash', tool_input: { command: 'x' } }],
    ['audit-log.sh', { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: {} }],
    ['session-autofix.sh', { hook_event_name: 'SessionStart', source: 'startup' }],
  ])('%s prints nothing', (name, payload) => {
    const r = onFullDisk(name, payload, { OMCUSTOM_AUDIT_LOG: '1', CLAUDE_PROJECT_DIR: sb.root });
    expect([r.exitCode, r.stdout]).toEqual([0, '']);
  });

  it('content-hash-validator.sh prints nothing when it stores', () => {
    const payload = { hook_event_name: 'PostToolUse', tool_name: 'Read' };
    const r = onFullDisk('content-hash-validator.sh', {
      ...payload,
      tool_input: { file_path: sb.victim },
    });
    expect([r.exitCode, r.stdout]).toEqual([0, '']);
  });
});
