import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defined, envWithoutGit } from '../../helpers/git-env.js';
import { endRecorded, psOf, readPid, waitFor } from '../../helpers/wait-for.js';

// #2065 (owner comment 2026-12-14, proposals 1 and 2): two herdr hooks.
//   1. herdr-idle-advisor.sh — PreToolUse(Agent|Task) advisory naming idle/done herdr agents.
//   2. claude-md-reinject.sh — SessionStart(compact) herdr terminal list + one instruction line.
// Every run uses a stub `hc` (HC env; hc-lib.sh never falls back to PATH when HC is set), a
// mkdtemp sandbox for OMCUSTOM_STATE_DIR and HOME, and an env without HC_*, OMCUSTOM_*, CLAUDE_*
// and GIT_* from the parent, so a suite run inside a real herdr terminal never reaches real hc.

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const ADVISOR = join(REPO_ROOT, '.claude/hooks/scripts/herdr-idle-advisor.sh');
const ADVISOR_MIRROR = join(REPO_ROOT, 'templates/.claude/hooks/scripts/herdr-idle-advisor.sh');
const REINJECT = join(REPO_ROOT, '.claude/hooks/scripts/claude-md-reinject.sh');
const REINJECT_MIRROR = join(REPO_ROOT, 'templates/.claude/hooks/scripts/claude-md-reinject.sh');
const SKILL_DIR = join(REPO_ROOT, '.claude/skills/herdr-delegate');
const SELF = 't0';
const TIMEOUT_MS = 15_000;
// Above the limits of the runs and waits of one test, so that these end first (#2156). Set here,
// because tests/helpers/default-timeout.ts reaches only the first file of a serial run.
setDefaultTimeout(90_000);
const INSTRUCTION =
  'Use herdr-delegate: check idle herdr agents before every spawn/dispatch, not a wait; verification/review by another model family.';

interface Run {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

interface Terminal {
  address: string;
  app: string;
  status: string;
  /** Defaults to the sandbox work dir. */
  cwd?: string;
}

interface Sandbox {
  root: string;
  work: string;
  state: string;
  home: string;
  stub: string;
  hc: string;
}

let sb: Sandbox;

/** The sleep of a hanging hc: no process but those of this test run has this time. */
const HANG = `sleep 90.${process.pid}`;

/** The stub hc processes that hung, of every run so far. */
function hungPids(): number[] {
  const file = join(sb.stub, 'hang.pid');
  const lines = existsSync(file) ? readFileSync(file, 'utf-8').split('\n').filter(Boolean) : [];
  return lines.map((line) => readPid(line, file));
}
const hungGone = (): boolean => hungPids().every((pid) => psOf(pid, 'stat') === '');

beforeEach(() => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'omcc-herdr-2065-')));
  sb = {
    root,
    work: join(root, 'work'),
    state: join(root, 'state'),
    home: join(root, 'home'),
    stub: join(root, 'stub'),
    hc: join(root, 'hc'),
  };
  mkdirSync(sb.work);
  mkdirSync(sb.state, { mode: 0o700 });
  mkdirSync(sb.home);
  mkdirSync(sb.stub);
  writeFileSync(
    sb.hc,
    [
      '#!/bin/bash',
      'd="$HC_STUB_DIR"',
      'printf "%s\\n" "$*" >> "$d/calls.log"',
      // `|| mode=""`: the stub must also run under an inherited errexit (SHELLOPTS tests).
      'mode=$(cat "$d/mode" 2>/dev/null) || mode=""',
      'case "$mode" in',
      '  fail) exit 1 ;;',
      `  hang) echo $$ >> "$d/hang.pid"; exec ${HANG} ;;`,
      'esac',
      'case "$1" in',
      '  ls) cat "$d/ls.json" ;;',
      '  get) f="$d/get-$3.json"; [ -f "$f" ] || exit 3; cat "$f" ;;',
      '  *) exit 2 ;;',
      'esac',
      '',
    ].join('\n')
  );
  chmodSync(sb.hc, 0o755);
  writeFileSync(join(sb.stub, 'bash-env.sh'), WATCH_DETECTOR);
});

afterEach(() => {
  endRecorded(hungPids(), [HANG]);
  rmSync(sb.root, { recursive: true, force: true });
});

function setTerminals(terms: Terminal[], includeSelf = true): void {
  const all: Terminal[] = includeSelf
    ? [{ address: SELF, app: 'claude-code', status: 'working' }, ...terms]
    : terms;
  writeFileSync(
    join(sb.stub, 'ls.json'),
    JSON.stringify({ terminals: all.map((t) => ({ address: t.address, state: 'live' })) })
  );
  for (const t of all) {
    writeFileSync(
      join(sb.stub, `get-${t.address}.json`),
      JSON.stringify({
        address: t.address,
        state: 'live',
        status: { state: t.status, app: t.app },
        cwd: t.cwd ?? sb.work,
      })
    );
  }
}

function setMode(mode: '' | 'fail' | 'hang'): void {
  writeFileSync(join(sb.stub, 'mode'), mode);
}

function hcCalls(): string[] {
  const log = join(sb.stub, 'calls.log');
  return existsSync(log) ? readFileSync(log, 'utf-8').split('\n').filter(Boolean) : [];
}

/** Parent env without HC_*, OMCUSTOM_*, CLAUDE_*, GIT_*; inside herdr unless `inside` is false. */
function hookEnv(extra: Record<string, string> = {}, inside = true): Record<string, string> {
  const base = defined(
    envWithoutGit({
      alsoDrop: ['BASH_ENV', 'ENV', 'SHELLOPTS', 'BASHOPTS'],
      dropPrefixes: ['HC_', 'OMCUSTOM_', 'CLAUDE_', 'BASH_FUNC_'],
    })
  );
  return {
    ...base,
    HOME: sb.home,
    HC: sb.hc,
    HC_STUB_DIR: sb.stub,
    BASH_ENV: join(sb.stub, 'bash-env.sh'),
    OMCUSTOM_STATE_DIR: sb.state,
    CLAUDE_PROJECT_DIR: REPO_ROOT,
    ...(inside ? { HC_TERMINAL_ID: SELF } : {}),
    ...extra,
  };
}

function agentInput(tool = 'Agent'): string {
  return JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: tool,
    tool_input: { subagent_type: 'lang-typescript-expert', description: 'x', prompt: 'y' },
    session_id: 's1',
    cwd: sb.work,
  });
}

function run(script: string, env: Record<string, string>, input: string): Run {
  const t0 = performance.now();
  const p = Bun.spawnSync(['bash', script], {
    stdin: new TextEncoder().encode(input),
    stdout: 'pipe',
    stderr: 'pipe',
    env,
    cwd: sb.work,
    timeout: TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  const ms = performance.now() - t0;
  if (p.exitedDueToTimeout || p.signalCode) {
    throw new Error(
      `the hook was stopped (${p.signalCode}) after ${Math.round(ms)} ms, it did not end by itself`
    );
  }
  return {
    exitCode: p.exitCode,
    stdout: p.stdout.toString(),
    stderr: p.stderr.toString(),
    ms,
  };
}

function advise(extra: Record<string, string> = {}, inside = true, tool = 'Agent'): Run {
  return run(ADVISOR, hookEnv(extra, inside), agentInput(tool));
}

// The advisor kills its detector after a hard 2000 ms (herdr_limit_ms in herdr-idle-advisor.sh;
// OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS can only lower it) and then exits 0 with no output, before the
// throttle state is read or written. Under `bun test --parallel` (many test files spawning bash/jq/
// python at once) the stub-hc detector can miss that deadline, so a call that must show the
// advisory comes back silent after ~2 s (#2076). Only that signature, silent after at least
// DEADLINE_HIT_MS, is retried; it left no state behind, so a retry is a clean repeat. A silent call
// that returned quickly, or one that is still silent after the last attempt, is returned as is
// and fails the assertion.
const DEADLINE_HIT_MS = 2_000;
const ADVISE_ATTEMPTS = 3;

// bash reads this file before each script (BASH_ENV): a detector that comes to its end writes that
// down; one that is killed at the limit does not. $0 is the script only once it runs.
const WATCH_DETECTOR =
  'trap \'case "$0" in */hc-detect.sh) echo finished >> "$HC_STUB_DIR/finished.log" ;; esac\' EXIT\n';
const finishedLog = (): string => join(sb.stub, 'finished.log');

interface Traces {
  called: number;
  finished: number;
}

/** What the detector left in all runs so far: calls of the stub hc, and runs that came to their end. */
function traces(): Traces {
  const file = finishedLog();
  const finished = existsSync(file) ? readFileSync(file, 'utf-8').split('\n').length - 1 : 0;
  return { called: hcCalls().length, finished };
}

/** True when the detector was started after `before`, and did not finish. */
function detectorCut(before: Traces): boolean {
  const now = traces();
  return now.called > before.called && now.finished === before.finished;
}

/** True for a silent run that the limit of the detector explains. `before`: traces() up to this run. */
const hitDeadline = (r: Run, before: Traces): boolean =>
  r.exitCode === 0 &&
  r.stdout === '' &&
  r.stderr === '' &&
  r.ms >= DEADLINE_HIT_MS &&
  detectorCut(before);

/** The final advise() run for calls that must emit; retries only a detector-deadline miss. */
function adviseShownRun(extra: Record<string, string> = {}, inside = true, tool = 'Agent'): Run {
  let before = traces();
  let r = advise(extra, inside, tool);
  for (let i = 1; i < ADVISE_ATTEMPTS && hitDeadline(r, before); i++) {
    before = traces();
    r = advise(extra, inside, tool);
  }
  return r;
}

/**
 * The time of the fastest of up to ADVISE_ATTEMPTS runs: one slow run on a busy machine does not fail
 * a time bound, while a limit at or above the bound does in every run (#2156). Stops at the first one
 * below `boundMs`. Only a run in which a stub hc hung counts; Infinity when there was none.
 */
function fastestHang(boundMs: number, once: () => Run): number {
  let fastest = Number.POSITIVE_INFINITY;
  for (let i = 0; i < ADVISE_ATTEMPTS && fastest >= boundMs; i++) {
    const before = hungPids().length;
    const { ms } = once();
    if (hungPids().length > before) fastest = Math.min(fastest, ms);
  }
  return fastest;
}

/** adviseShownRun().stdout after asserting the final run exited 0 with an empty stderr. */
function adviseShown(extra: Record<string, string> = {}, inside = true, tool = 'Agent'): string {
  const r = adviseShownRun(extra, inside, tool);
  expect({ exitCode: r.exitCode, stderr: r.stderr }).toEqual({ exitCode: 0, stderr: '' });
  return r.stdout;
}

function contextOf(r: Run, event: string): string {
  expect(r.exitCode).toBe(0);
  const parsed = JSON.parse(r.stdout) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
  };
  expect(parsed.hookSpecificOutput.hookEventName).toBe(event);
  return parsed.hookSpecificOutput.additionalContext;
}

function expectSilent(r: Run): void {
  expect({ exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr }).toEqual({
    exitCode: 0,
    stdout: '',
    stderr: '',
  });
}

const throttleFile = (): string => join(sb.state, `.claude-herdr-idle-${process.pid}`);
const lockFile = (): string => `${throttleFile()}.lock`;
const laneFile = (): string => join(sb.state, `.claude-herdr-lane-${process.pid}`);

/**
 * Lock-release proof: with the lane stamp expired on the same PPID, the next call must take the
 * lock and show the lane reminder (the idle set is still inside its window, so lane-only).
 */
function expectLockReleased(): void {
  writeFileSync(laneFile(), `${Math.floor(Date.now() / 1000) - 310}\n`);
  const r = adviseShownRun();
  expect({ exitCode: r.exitCode, stderr: r.stderr }).toEqual({ exitCode: 0, stderr: '' });
  const ctx = contextOf(r, 'PreToolUse');
  expect(ctx).toContain('re-run hc-detect.sh');
  expect(ctx).not.toContain('Idle herdr agents');
  expect(readFileSync(laneFile(), 'utf-8')).toMatch(/^\d+\n$/);
}

const IDLE_TEXT =
  'Idle herdr agents in this project directory (#2065): t1 codex (idle), t2 agy (done), t6 claude-code (idle).';

/** Parses one advisory JSON line from stdout and asserts the #2065 idle text for IDLE_SET. */
function expectIdleAdvisory(stdout: string): void {
  expect(stdout.trimEnd().split('\n')).toHaveLength(1);
  const parsed = JSON.parse(stdout) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
  };
  expect(Object.keys(parsed)).toEqual(['hookSpecificOutput']);
  expect(Object.keys(parsed.hookSpecificOutput).sort()).toEqual([
    'additionalContext',
    'hookEventName',
  ]);
  expect(parsed.hookSpecificOutput.hookEventName).toBe('PreToolUse');
  expect(parsed.hookSpecificOutput.additionalContext).toContain(IDLE_TEXT);
}

interface Out {
  stdout: string;
  stderr: string;
  code: number;
}

/** Starts `n` advisor processes at once with the same parent (this test process). */
async function adviseParallel(n: number, tool = 'Agent'): Promise<Out[]> {
  const env = hookEnv();
  const input = new TextEncoder().encode(agentInput(tool));
  const procs = Array.from({ length: n }, () =>
    Bun.spawn(['bash', ADVISOR], {
      stdin: input,
      stdout: 'pipe',
      stderr: 'pipe',
      env,
      cwd: sb.work,
    })
  );
  return Promise.all(
    procs.map(async (p) => {
      const [stdout, stderr, code] = await Promise.all([
        new Response(p.stdout).text(),
        new Response(p.stderr).text(),
        p.exited,
      ]);
      return { stdout, stderr, code };
    })
  );
}

const IDLE_SET: Terminal[] = [
  { address: 't1', app: 'codex', status: 'idle' },
  { address: 't2', app: 'antigravity', status: 'done' },
  { address: 't3', app: 'codex', status: 'working' },
  { address: 't4', app: 'codex', status: 'idle', cwd: '/' },
  { address: 't5', app: 'bash', status: 'idle' },
  { address: 't6', app: 'claude-code', status: 'idle' },
];

// -------------------------------------------------------------------
// Static: both trees, frozen blocks present
// -------------------------------------------------------------------

describe('#2065 herdr hooks: files', () => {
  it('the advisor and the reinject hook are byte-identical in both trees; the advisor is executable', () => {
    expect(readFileSync(ADVISOR_MIRROR, 'utf-8')).toBe(readFileSync(ADVISOR, 'utf-8'));
    expect(readFileSync(REINJECT_MIRROR, 'utf-8')).toBe(readFileSync(REINJECT, 'utf-8'));
    for (const file of [ADVISOR, ADVISOR_MIRROR]) {
      expect(statSync(file).mode & 0o111).not.toBe(0);
    }
  });

  it('the advisor carries the frozen state-dir and state-io blocks after its fast exit', () => {
    const source = readFileSync(ADVISOR, 'utf-8');
    // biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell expansion matched verbatim
    const fastExit = source.indexOf('if [ -z "${HC_TERMINAL_ID:-}" ]; then');
    const stateDir = source.indexOf('\n# BEGIN omcustom-state-dir (#2048)\n');
    const stateIo = source.indexOf('\n# BEGIN omcustom-state-io (#2021)\n');
    expect(fastExit).toBeGreaterThan(0);
    expect(stateDir).toBeGreaterThan(fastExit);
    expect(stateIo).toBeGreaterThan(stateDir);
  });

  it('the skill detector the hooks call exists', () => {
    expect(existsSync(join(SKILL_DIR, 'scripts/hc-detect.sh'))).toBe(true);
  });
});

// -------------------------------------------------------------------
// Hook 1: herdr-idle-advisor.sh
// -------------------------------------------------------------------

describe('#2065 herdr-idle-advisor.sh', () => {
  it('outside herdr (HC_TERMINAL_ID unset): no output, exit 0, hc never called', () => {
    setTerminals(IDLE_SET);
    expectSilent(advise({}, false));
    expect(hcCalls()).toEqual([]);
    expect(readdirSync(sb.state)).toEqual([]);
  });

  it.each([
    'off',
    'OFF',
    '0',
    'false',
    'No',
  ])('disabled (OMCUSTOM_HERDR_ORCHESTRATION=%s): no output, hc never called', (value) => {
    setTerminals(IDLE_SET);
    expectSilent(advise({ OMCUSTOM_HERDR_ORCHESTRATION: value }));
    expect(hcCalls()).toEqual([]);
  });

  it('a value that does not disable (on) still advises', () => {
    setTerminals(IDLE_SET);
    const r = adviseShownRun({ OMCUSTOM_HERDR_ORCHESTRATION: 'on' });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
    expectIdleAdvisory(r.stdout);
  });

  it('a non-Agent tool: no output, hc never called', () => {
    setTerminals(IDLE_SET);
    expectSilent(advise({}, true, 'Bash'));
    expect(hcCalls()).toEqual([]);
  });

  it('idle/done Codex, agy and claude-code terminals in this cwd: one valid advisory JSON line', () => {
    setTerminals(IDLE_SET);
    const r = advise();
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
    expect(r.stdout.endsWith('\n')).toBe(true);
    expect(r.stdout.trimEnd().split('\n')).toHaveLength(1);
    const ctx = contextOf(r, 'PreToolUse');
    expect(ctx).toContain(
      'Idle herdr agents in this project directory (#2065): t1 codex (idle), t2 agy (done), t6 claude-code (idle).'
    );
    expect(ctx).toContain('herdr-delegate skill');
    expect(ctx).toContain('Codex = real-environment repro / re-verification');
    expect(ctx).toContain('agy (Antigravity) = independent review');
    expect(ctx).toContain('different model families');
    // working (t3), another cwd (t4), not an agent (t5) and self (t0) are not named.
    for (const absent of ['t3 ', 't4 ', 't5 ', `${SELF} `]) {
      expect(ctx).not.toContain(absent);
    }
    expect(readFileSync(throttleFile(), 'utf-8')).toMatch(/^\d+ t1:codex,t2:agy,t6:claude-code\n$/);
  });

  it('no idle/done candidate (lane reminder of #2097 not due): no output, the empty set is recorded', () => {
    setTerminals([
      { address: 't1', app: 'codex', status: 'working' },
      { address: 't2', app: 'antigravity', status: 'blocked' },
    ]);
    // A fresh #2097 lane stamp keeps the lane reminder quiet (covered in herdr-hooks-2097.test.ts).
    writeFileSync(
      join(sb.state, `.claude-herdr-lane-${process.pid}`),
      `${Math.floor(Date.now() / 1000)}\n`
    );
    expectSilent(advise());
    expect(readFileSync(throttleFile(), 'utf-8')).toMatch(/^\d+ -\n$/);
  });

  it('throttle: the same set within 10 minutes is suppressed; a changed set is shown again', () => {
    setTerminals(IDLE_SET);
    expect(adviseShown()).not.toBe('');
    expectSilent(advise());
    expectSilent(advise());
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    const changed = advise();
    expect(contextOf(changed, 'PreToolUse')).toContain(': t1 codex (idle).');
    expectSilent(advise());
  });

  it('throttle: an idle -> done status change of the same terminals is not a new set', () => {
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    expect(adviseShown()).not.toBe('');
    setTerminals([{ address: 't1', app: 'codex', status: 'done' }]);
    expectSilent(advise());
  });

  it('throttle: a set that disappears and comes back is shown again', () => {
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    expect(adviseShown()).not.toBe('');
    setTerminals([{ address: 't1', app: 'codex', status: 'working' }]);
    expectSilent(advise());
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    expect(adviseShown()).not.toBe('');
  });

  it('throttle: the same set is shown again once the stored time is 600 s or more ago', () => {
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    expect(adviseShown()).not.toBe('');
    const now = Math.floor(Date.now() / 1000);
    // The script reads its own clock after process spawn (~0.1-0.3 s), so stay well clear of the
    // 600 s boundary instead of testing 599/601 against a second that may tick in between.
    writeFileSync(throttleFile(), `${now - 590} t1:codex\n`);
    expectSilent(advise());
    writeFileSync(throttleFile(), `${now - 610} t1:codex\n`);
    expect(adviseShown()).not.toBe('');
    // A stored time in the future (clock skew) does not suppress forever.
    writeFileSync(throttleFile(), `${now + 3600} t1:codex\n`);
    expect(adviseShown()).not.toBe('');
    // A malformed state line counts as no state.
    writeFileSync(throttleFile(), 'garbage\n');
    expect(adviseShown()).not.toBe('');
  });

  it('parallel Agent calls of one message: exactly one advisory', async () => {
    setTerminals(IDLE_SET);
    const outs = await adviseParallel(4);
    expect(outs.map((o) => o.code)).toEqual([0, 0, 0, 0]);
    expect(outs.map((o) => o.stderr)).toEqual(['', '', '', '']);
    const shown = outs.filter((o) => o.stdout !== '');
    expect(shown).toHaveLength(1);
    expectIdleAdvisory(shown[0]?.stdout ?? '');
    // The lock is a plain file that stays; flock(2) is dropped when each hook exits.
    expect(lstatSync(lockFile()).isFile()).toBe(true);
    expectLockReleased();
  });

  it('stale legacy claim dir + 6 parallel calls: exactly one advisory, no stderr (#2097 re-verification)', async () => {
    setTerminals(IDLE_SET);
    mkdirSync(lockFile());
    const old = Date.now() / 1000 - 300;
    utimesSync(lockFile(), old, old);
    const outs = await adviseParallel(6);
    expect(outs.map((o) => o.code)).toEqual([0, 0, 0, 0, 0, 0]);
    expect(outs.map((o) => o.stderr)).toEqual(['', '', '', '', '', '']);
    const shown = outs.filter((o) => o.stdout !== '');
    expect(shown).toHaveLength(1);
    expectIdleAdvisory(shown[0]?.stdout ?? '');
    expect(lstatSync(lockFile()).isFile()).toBe(true);
    expect(readFileSync(throttleFile(), 'utf-8')).toMatch(/^\d+ t1:codex,t2:agy,t6:claude-code\n$/);
    expectLockReleased();
  });

  it('a fresh legacy claim dir suppresses; a stale one (5 min) is replaced by the lock file', () => {
    setTerminals(IDLE_SET);
    mkdirSync(lockFile());
    expectSilent(advise());
    const old = Date.now() / 1000 - 300;
    utimesSync(lockFile(), old, old);
    expectIdleAdvisory(adviseShown());
    expect(lstatSync(lockFile()).isFile()).toBe(true);
  });

  it('a lock held by another process suppresses; once that holder dies the advisory is shown', async () => {
    setTerminals(IDLE_SET);
    const ready = join(sb.root, 'holder-ready');
    const holder = Bun.spawn(
      [
        'python3',
        '-I',
        '-c',
        'import fcntl, os, sys, time\n' +
          'fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT, 0o600)\n' +
          'fcntl.flock(fd, fcntl.LOCK_EX)\n' +
          'open(sys.argv[2], "w").close()\n' +
          'time.sleep(30)\n',
        lockFile(),
        ready,
      ],
      { stdout: 'ignore', stderr: 'ignore' }
    );
    try {
      await waitFor(() => existsSync(ready), 'the other process holds the lock');
      expectSilent(advise());
      // Under an inherited errexit (SHELLOPTS) the contention exit (75) still ends in exit 0.
      expectSilent(advise({ SHELLOPTS: 'errexit' }));
      expectSilent(advise({ SHELLOPTS: 'errexit:pipefail' }));
      expect(existsSync(throttleFile())).toBe(false);
    } finally {
      holder.kill('SIGKILL');
      await holder.exited;
    }
    // A killed holder leaves nothing stale: the kernel dropped its lock.
    expectIdleAdvisory(adviseShown());
  });

  it('under an inherited errexit: advisory shown once, then suppressed; exit 0, no stderr', () => {
    setTerminals(IDLE_SET);
    const errexit = { SHELLOPTS: 'errexit' };
    expectIdleAdvisory(adviseShown(errexit));
    expectSilent(advise(errexit));
    writeFileSync(laneFile(), 'garbage\n');
    expect(contextOf(adviseShownRun(errexit), 'PreToolUse')).toContain('re-run hc-detect.sh');
    expectIdleAdvisory(adviseShown({ ...errexit, OMCUSTOM_STATE_DIR: join(sb.root, 'missing') }));
  });

  it('an idle set whose key exceeds 1024 bytes is stored hashed and still throttled', () => {
    // 20 distinct 64-character addresses: the key is 20 * 76 + 19 = 1539 bytes.
    const big: Terminal[] = Array.from({ length: 20 }, (_, i) => ({
      address: `a${String(i).padStart(2, '0')}${'x'.repeat(61)}`,
      app: 'claude-code',
      status: 'idle',
    }));
    setTerminals(big);
    const first = adviseShownRun();
    expect({ exitCode: first.exitCode, stderr: first.stderr }).toEqual({ exitCode: 0, stderr: '' });
    expect(contextOf(first, 'PreToolUse')).toContain(`${big[0]?.address} claude-code (idle)`);
    expect(readFileSync(throttleFile(), 'utf-8')).toMatch(/^\d+ cksum:\d+-1539\n$/);
    expectSilent(advise());
    // A different large set (one terminal fewer) is a new key: shown again.
    setTerminals(big.slice(1));
    const changed = adviseShownRun();
    expect(contextOf(changed, 'PreToolUse')).toContain('Idle herdr agents');
    expect(readFileSync(throttleFile(), 'utf-8')).toMatch(/^\d+ cksum:\d+-1462\n$/);
  });

  it('cksum failing for an oversized key: two same-length sets in a row both show (fail open)', () => {
    const bin = join(sb.root, 'failbin');
    mkdirSync(bin);
    writeFileSync(join(bin, 'cksum'), '#!/bin/sh\nexit 1\n');
    chmodSync(join(bin, 'cksum'), 0o755);
    const env = { PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}` };
    const set = (lead: string): Terminal[] =>
      Array.from({ length: 20 }, (_, i) => ({
        address: `${i === 0 ? lead : 'a'}${String(i).padStart(2, '0')}${'x'.repeat(61)}`,
        app: 'claude-code',
        status: 'idle',
      }));
    const first = set('a');
    const second = set('b'); // same 1539-byte key length, different first address
    setTerminals(first);
    const r1 = adviseShownRun(env);
    expect({ exitCode: r1.exitCode, stderr: r1.stderr }).toEqual({ exitCode: 0, stderr: '' });
    expect(contextOf(r1, 'PreToolUse')).toContain(`${first[0]?.address} claude-code (idle)`);
    expect(readFileSync(throttleFile(), 'utf-8')).toMatch(/^\d+ !\n$/);
    setTerminals(second);
    const r2 = adviseShownRun(env);
    expect({ exitCode: r2.exitCode, stderr: r2.stderr }).toEqual({ exitCode: 0, stderr: '' });
    const ctx = contextOf(r2, 'PreToolUse');
    expect(ctx).toContain(`${second[0]?.address} claude-code (idle)`);
    expect(ctx).not.toContain(`${first[0]?.address} `);
    // The lane reminder keeps its own 300 s throttle: shown on the first call only.
    expect(ctx).not.toContain('(#2097)');
  });

  it('an unusable state dir (missing): advisory emitted every time (fail open), nothing created', () => {
    setTerminals(IDLE_SET);
    const missing = join(sb.root, 'no-such-state');
    expectIdleAdvisory(adviseShown({ OMCUSTOM_STATE_DIR: missing }));
    expectIdleAdvisory(adviseShown({ OMCUSTOM_STATE_DIR: missing }));
    expect(existsSync(missing)).toBe(false);
  });

  it('the lock name taken by a symlink: advisory every time (fail open), the link target untouched', () => {
    setTerminals(IDLE_SET);
    const target = join(sb.root, 'link-target');
    writeFileSync(target, 'keep\n');
    symlinkSync(target, lockFile());
    expectIdleAdvisory(adviseShown());
    expectIdleAdvisory(adviseShown());
    expect(lstatSync(lockFile()).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, 'utf-8')).toBe('keep\n');
  });

  it('the lock name taken by a FIFO: advisory every time (fail open), never blocks', () => {
    setTerminals(IDLE_SET);
    const mk = Bun.spawnSync(['mkfifo', lockFile()]);
    expect(mk.exitCode).toBe(0);
    // Each call is bounded by run()'s 15 s SIGKILL timeout; a blocking open would come back
    // killed and silent instead of with the advisory.
    const t0 = performance.now();
    expectIdleAdvisory(adviseShown());
    expectIdleAdvisory(adviseShown());
    expect(performance.now() - t0).toBeLessThan(10_000);
    expect(lstatSync(lockFile()).isFIFO()).toBe(true);
  });

  it('the lock name taken by a non-empty directory: advisory every time (fail open)', () => {
    setTerminals(IDLE_SET);
    mkdirSync(join(lockFile(), 'inner'), { recursive: true });
    const old = Date.now() / 1000 - 300;
    utimesSync(lockFile(), old, old);
    expectIdleAdvisory(adviseShown());
    expectIdleAdvisory(adviseShown());
  });

  it('a world-writable state dir fails state_dir_ok: advisory emitted, no state written', () => {
    setTerminals(IDLE_SET);
    chmodSync(sb.state, 0o777);
    expectIdleAdvisory(adviseShown());
    expectIdleAdvisory(adviseShown());
    expect(readdirSync(sb.state)).toEqual([]);
  });

  it('hc failing (ls exit 1): silent, exit 0', () => {
    setTerminals(IDLE_SET);
    setMode('fail');
    expectSilent(advise());
    expect(hcCalls().length).toBeGreaterThan(0);
  });

  it('hc missing (HC not executable): silent, exit 0', () => {
    setTerminals(IDLE_SET);
    expectSilent(advise({ HC: join(sb.root, 'no-such-hc') }));
  });

  it('no detector under the project dir: silent, exit 0, hc never called', () => {
    setTerminals(IDLE_SET);
    expectSilent(advise({ CLAUDE_PROJECT_DIR: sb.root }));
    expect(hcCalls()).toEqual([]);
  });

  it('hc hanging: silent after the 2 s bound, and the hung hc is killed with its group', async () => {
    setTerminals(IDLE_SET);
    setMode('hang');
    const once = (): Run => {
      const r = advise();
      expectSilent(r);
      expect(r.ms).toBeGreaterThanOrEqual(DEADLINE_HIT_MS);
      return r;
    };
    expect(fastestHang(5_000, once)).toBeLessThan(5_000);
    await waitFor(hungGone, 'the end of every hung hc');
  });

  it('OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS lowers the bound; values above 2000 are ignored', () => {
    setTerminals(IDLE_SET);
    setMode('hang');
    const silentWith = (limit: string) => (): Run => {
      const r = advise({ OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS: limit });
      expectSilent(r);
      return r;
    };
    // 1000 and not less: the stub hc has to start within it, or the run does not count.
    expect(fastestHang(1_800, silentWith('1000'))).toBeLessThan(1_800);
    expect(fastestHang(5_000, silentWith('9000'))).toBeLessThan(5_000);
  });

  it('non-JSON stdin inside herdr: silent, exit 0', () => {
    setTerminals(IDLE_SET);
    expectSilent(run(ADVISOR, hookEnv(), 'not json'));
    expectSilent(run(ADVISOR, hookEnv(), ''));
  });
});

// -------------------------------------------------------------------
// Hook 2: claude-md-reinject.sh herdr block
// -------------------------------------------------------------------

describe('#2065 claude-md-reinject.sh herdr block', () => {
  /** A project with a CLAUDE.md and the real skill linked in. */
  function project(): string {
    const dir = join(sb.root, 'project');
    if (existsSync(dir)) return dir; // a repeated run
    mkdirSync(join(dir, '.claude/skills'), { recursive: true });
    writeFileSync(join(dir, 'CLAUDE.md'), '# fixture rules\n');
    symlinkSync(SKILL_DIR, join(dir, '.claude/skills/herdr-delegate'));
    return dir;
  }

  /** Runs the hook with the CLAUDE.md body opted in (#2133), unless `extra` says otherwise. */
  function reinject(extra: Record<string, string> = {}, inside = true): Run {
    return run(
      REINJECT,
      hookEnv({ CLAUDE_PROJECT_DIR: project(), OMCUSTOM_CLAUDEMD_REINJECT: '1', ...extra }, inside),
      JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', cwd: sb.work })
    );
  }

  const REINJECTED = '[claude-md-reinject] CLAUDE.md re-injection (source: compact)';

  /** True for the run that the 2 s limit of the detector explains: all as expected but the block. */
  function onlyBlockMissing(r: Run, bodyOff: boolean): boolean {
    const hookSpecificOutput = {
      hookEventName: 'SessionStart',
      additionalContext: `${REINJECTED}\n\n# fixture rules`,
    };
    return (
      r.exitCode === 0 &&
      r.ms >= DEADLINE_HIT_MS &&
      r.stdout === (bodyOff ? '' : `${JSON.stringify({ hookSpecificOutput })}\n`) &&
      r.stderr === (bodyOff ? '' : `${REINJECTED}\n`)
    );
  }

  /** reinject() for calls that must show the herdr block; repeated only when the limit explains it. */
  function reinjectShown(extra: Record<string, string> = {}): Run {
    const bodyOff = extra.OMCUSTOM_CLAUDEMD_REINJECT === 'off';
    let before = traces();
    let r = reinject(extra);
    const again = (): boolean => onlyBlockMissing(r, bodyOff) && detectorCut(before);
    for (let i = 1; i < ADVISE_ATTEMPTS && again(); i++) {
      before = traces();
      r = reinject(extra);
    }
    return r;
  }

  const herdrBlock = (rows: string): string =>
    `[herdr-delegate] This session runs inside herdr. Terminals in this directory (address agent state):\n${rows}\n${INSTRUCTION}`;

  it('inside herdr: CLAUDE.md, then the terminal list and the instruction line', () => {
    setTerminals(IDLE_SET);
    const r = reinjectShown();
    expect(r.exitCode).toBe(0);
    const ctx = contextOf(r, 'SessionStart');
    expect(ctx).toBe(
      `[claude-md-reinject] CLAUDE.md re-injection (source: compact)\n\n# fixture rules\n\n${herdrBlock(
        '- t1 codex idle\n- t2 antigravity done\n- t3 codex working\n- t5 bash idle\n- t6 claude-code idle'
      )}`
    );
  });

  it('a project whose hooks.json is not wired: the herdr block is still there', () => {
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    mkdirSync(join(sb.work, '.claude/hooks'), { recursive: true });
    writeFileSync(
      join(sb.work, '.claude/hooks/hooks.json'),
      JSON.stringify({
        hooks: { Stop: [{ hooks: [{ type: 'command', command: 'bash .claude/hooks/x.sh' }] }] },
      })
    );
    const ctx = contextOf(reinjectShown(), 'SessionStart');
    expect(ctx.endsWith(herdrBlock('- t1 codex idle'))).toBe(true);
  });

  it('outside herdr: no herdr block, hc never called', () => {
    setTerminals(IDLE_SET);
    const ctx = contextOf(reinject({}, false), 'SessionStart');
    expect(ctx).toBe(
      '[claude-md-reinject] CLAUDE.md re-injection (source: compact)\n\n# fixture rules'
    );
    expect(hcCalls()).toEqual([]);
  });

  it('disabled: no herdr block, hc never called', () => {
    setTerminals(IDLE_SET);
    const ctx = contextOf(reinject({ OMCUSTOM_HERDR_ORCHESTRATION: 'off' }), 'SessionStart');
    expect(ctx).not.toContain('[herdr-delegate]');
    expect(hcCalls()).toEqual([]);
  });

  it('no candidate in this directory: the list says none', () => {
    setTerminals([]);
    const ctx = contextOf(reinjectShown(), 'SessionStart');
    expect(ctx.endsWith(herdrBlock('- (none in this directory)'))).toBe(true);
  });

  it('hc failing: no herdr block, CLAUDE.md still injected', () => {
    setTerminals(IDLE_SET);
    setMode('fail');
    const ctx = contextOf(reinject(), 'SessionStart');
    expect(ctx).toBe(
      '[claude-md-reinject] CLAUDE.md re-injection (source: compact)\n\n# fixture rules'
    );
  });

  it('hc hanging: bounded, no herdr block', () => {
    setTerminals(IDLE_SET);
    setMode('hang');
    const once = (): Run => {
      const r = reinject();
      expect(onlyBlockMissing(r, false)).toBe(true);
      return r;
    };
    expect(fastestHang(5_000, once)).toBeLessThan(5_000);
  });

  it('CLAUDE.md opted out and no task state: the herdr note alone', () => {
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    const r = reinjectShown({ OMCUSTOM_CLAUDEMD_REINJECT: 'off' });
    expect(r.stderr).toBe('[claude-md-reinject] herdr note (source: compact)\n');
    expect(contextOf(r, 'SessionStart')).toBe(herdrBlock('- t1 codex idle'));
  });

  it('CLAUDE.md opted out, outside herdr, no task state: silent', () => {
    setTerminals(IDLE_SET);
    expectSilent(reinject({ OMCUSTOM_CLAUDEMD_REINJECT: 'off' }, false));
  });
});

// -------------------------------------------------------------------
// Wiring: hooks.json (both trees) and the generated settings.json
// -------------------------------------------------------------------

interface HookEntry {
  type: string;
  command?: string;
  timeout?: number;
}

interface HookGroup {
  matcher?: string;
  hooks: HookEntry[];
  description?: string;
}

// biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell expansion matched verbatim
const COMMAND = 'bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/scripts/herdr-idle-advisor.sh"';
// #2143 runs in the same group: hooks-validation forbids a second group with the same matcher.
const FINISHED_COMMAND =
  // biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell expansion matched verbatim
  'bash "${CLAUDE_PROJECT_DIR:-.}/.claude/hooks/scripts/herdr-finished-children-advisor.sh"';
const GROUP_HOOKS = [COMMAND, FINISHED_COMMAND].map((command) => ({
  type: 'command',
  command,
  timeout: 5,
}));

function groupsWithAdvisor(file: string): HookGroup[] {
  const json = JSON.parse(readFileSync(file, 'utf-8')) as { hooks: Record<string, HookGroup[]> };
  const out: HookGroup[] = [];
  for (const [event, groups] of Object.entries(json.hooks)) {
    for (const group of groups) {
      if (group.hooks.some((h) => (h.command ?? '').includes('herdr-idle-advisor.sh'))) {
        out.push({ ...group, description: `${event}|${group.description ?? ''}` });
      }
    }
  }
  return out;
}

describe('#2065 herdr-idle-advisor wiring', () => {
  for (const tree of ['', 'templates/']) {
    it(`${tree || 'root '}hooks.json: one PreToolUse Agent|Task group runs the advisor`, () => {
      const groups = groupsWithAdvisor(join(REPO_ROOT, tree, '.claude/hooks/hooks.json'));
      expect(groups).toHaveLength(1);
      const [group] = groups;
      expect(group?.matcher).toBe('tool == "Agent" || tool == "Task"');
      expect(group?.hooks).toEqual(GROUP_HOOKS);
      expect(group?.description?.startsWith('PreToolUse|herdr idle-agent advisory (#2065)')).toBe(
        true
      );
    });

    it(`${tree || 'root '}settings.json: the generated group matches Agent|Task`, () => {
      const groups = groupsWithAdvisor(join(REPO_ROOT, tree, '.claude/settings.json'));
      expect(groups).toHaveLength(1);
      expect(groups[0]?.matcher).toBe('Agent|Task');
      expect(groups[0]?.hooks).toEqual(GROUP_HOOKS);
    });
  }

  it('settings.json skillOverrides turns the templates copy of herdr-delegate off', () => {
    const json = JSON.parse(readFileSync(join(REPO_ROOT, '.claude/settings.json'), 'utf-8')) as {
      skillOverrides?: Record<string, string>;
    };
    expect(json.skillOverrides?.['templates:herdr-delegate']).toBe('off');
  });
});
