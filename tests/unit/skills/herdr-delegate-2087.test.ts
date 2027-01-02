import { afterAll, beforeAll, test as bunTest, describe, expect } from 'bun:test';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { useSharedStubs } from '../../helpers/herdr-stub.js';
import { skillEnv } from '../../helpers/skill-env.js';
import { endGroup, endRecorded, psOf, readPid } from '../../helpers/wait-for.js';

// ---------------------------------------------------------------------------
// herdr-delegate #2087: the first REAL agy permission dialog (agy 1.5.31,
// hc 0.1.23, recorded from the hc-watch.sh summary) has no box: a horizontal
// rule, `tool:<name>` right BEFORE "Grant requested permission?", six options
// ("Yes, grant permission" first, cursor `>`), a hint line and an
// `esc to cancel` status line. agy-dialog.py accepts it as a second, separate
// "unboxed" layout, only when the terminal's foreground program is the
// PINNED agy (AGY_BIN, else `agy` on PATH; never the terminal's own binary)
// and `<pinned> --version` reports 1.5.x; the boxed layout of #2065 is
// unchanged. Auto-answer presses option 1 (one-time grant); option 3
// (persist) only with OMCUSTOM_HERDR_AGY_PERSIST=1 and its exact text.
// Option 2 ("in this conversation") is never pressed.
// No real agy or hc is run: agy is a tiny binary compiled per suite with
// /usr/bin/cc (a script cannot be "running agy": its executable is the
// interpreter), hc is a stub, HOME and CODEX_HOME are lab directories.
// HD_2087_SCRIPTS points the suite at another copy (used to show these tests
// fail on the version before #2087).
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPTS =
  process.env.HD_2087_SCRIPTS || join(REPO_ROOT, '.claude/skills/herdr-delegate/scripts');
const PYTHON3 = Bun.which('python3');
// How long agy-dialog.py waits for `agy --version` here (5 s in use): the first start of the
// newly written fake agy can take longer on a busy machine (#2156). The test of the limit itself
// sets its own.
const AGY_VERSION_SECONDS = '60';
// Above that limit, so that the script ends by itself; only a hang reaches it.
const TIMEOUT_MS = 70_000;
// Every test spawns several subprocesses; explicit per-test timeout because the
// repo-wide default (tests/helpers/default-timeout.ts) reaches only the
// first file of a serial run.
const SLOW_TEST_MS = 120_000;
/** How long the helpers below wait for a process to stop or to be gone. */
const PROCESS_WAIT_MS = 20_000;
const test = (name: string, fn: () => void) =>
  bunTest(
    name,
    () => {
      try {
        fn();
      } finally {
        endVersionRuns();
      }
    },
    SLOW_TEST_MS
  );

// hc stub. get: status blocked (idle once keys.txt exists), foreground pid
// and argv[0] from fgpid / fgargv0; from the second get on, the files
// probe2.<status|live|turn|fgpid|fgargv0> override those values (the
// re-probe agy-answer.sh makes right before pressing, #2087).
const STUB = `#!/bin/sh
L="$STUB_LAB"
printf '%s\\n' "$*" >> "$L/calls.log"
cmd="$1"; shift
last=""
for a in "$@"; do last="$a"; done
case "$cmd" in
  get)
    n=$(cat "$L/getn" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$L/getn"
    st=blocked; [ -f "$L/keys.txt" ] && st=idle
    t=0; [ -f "$L/keys.txt" ] && t=1
    live=live
    fp="$L/fgpid"; fa="$L/fgargv0"
    if [ "$n" -ge 2 ]; then
      [ -f "$L/probe2.status" ] && st=$(cat "$L/probe2.status")
      [ -f "$L/probe2.live" ] && live=$(cat "$L/probe2.live")
      [ -f "$L/probe2.turn" ] && t=$(cat "$L/probe2.turn")
      [ -f "$L/probe2.fgpid" ] && fp="$L/probe2.fgpid"
      [ -f "$L/probe2.fgargv0" ] && fa="$L/probe2.fgargv0"
    fi
    pid=""; [ -f "$fp" ] && pid=",\\"pid\\":$(cat "$fp")"
    [ -f "$fa" ] && pid="$pid,\\"argv\\":[\\"$(cat "$fa")\\"]"
    printf '{"address":"%s","state":"%s","turn":%s,"foreground":{"name":"antigravity","cwd":"%s/work"%s},"status":{"state":"%s","app":"antigravity"}}' "$last" "$live" "$t" "$L" "$pid" "$st"
    exit 0 ;;
  read) cat "$L/screen.txt"; exit 0 ;;
  keys) printf '%s\\n' "$*" >> "$L/keys.txt"; exit 0 ;;
esac
echo "stub: unsupported $cmd" >&2
exit 64
`;

/** A character by code point (kept as code so no raw control or line-break character sits in this file). */
const ch = (code: number): string => String.fromCharCode(code);
const NBSP = ch(0xa0);
const ZWSP = ch(0x200b);

const RULE = '─'.repeat(40);
const TOOL = 'manage_task';
const HINT = '  ↑/↓ Navigate · tab Amend';
const STATUS =
  'esc to cancel                                                    auto · Gemini 4 Neon · high';

/** Option lines 1..6 of the recorded layout for `name` (cursor on option 1). */
function optionLines(name: string): string[] {
  return [
    '> 1. Yes, grant permission',
    `  2. Yes, and always grant permission for 'tool:${name}' in this conversation`,
    `  3. Yes, and always grant permission for 'tool:${name}' (Persist to settings.json)`,
    '  4. No, deny permission',
    `  5. No, and always deny permission for 'tool:${name}' in this conversation`,
    `  6. No, and always deny permission for 'tool:${name}' (Persist to settings.json)`,
  ];
}

/** The recorded screen lines of issue #2087 (the rule's "(터미널 폭 전체 가로줄)" is the reporter's note, not screen text). */
function recordedLines(name = TOOL): string[] {
  return [
    `● ManageTask(status task-10) (ctrl+o to expand)`,
    'Tool',
    RULE,
    `tool:${name}`,
    'Grant requested permission?',
    ...optionLines(name),
    HINT,
    STATUS,
  ];
}

const RECORDED = recordedLines().join('\n');
const I_RULE = 2;
const I_TOOL = 3;
const I_HEAD = 4;
const I_OPT1 = 5;
const I_HINT = 11;
const I_STATUS = 12;

/** The recorded lines with line `i` replaced by `line` (or removed with null). */
function mutate(i: number, line: string | null, base = recordedLines()): string {
  const lines = [...base];
  if (line === null) lines.splice(i, 1);
  else lines[i] = line;
  return lines.join('\n');
}

const BOXED_SCREEN = [
  '╭────────────────────────────╮',
  '│ Grant requested permission?',
  '│ tool:update_steps',
  '│ › 1. Yes',
  "│   2. Yes, and don't ask again for this conversation",
  "│   3. Yes, and always allow 'tool:update_steps' (Persist to settings.json)",
  '│   4. No',
  '╰────────────────────────────╯',
].join('\n');

interface Lab {
  dir: string;
  stub: string;
  work: string;
  state: string;
  codex: string;
  bin: string;
  /** PATH with this lab's python3 link, /usr/bin and /bin only: no real agy on it. */
  path: string;
}

// A tiny compiled fake agy: a shebang script cannot be used, because the
// executable of a running script is its interpreter. Run without arguments
// it sleeps (the "running agy" in the terminal); `--version` execs /bin/sh on
// the sidecar `<argv[0]>.version.sh`, which decides the output.
const FAKE_AGY_C = `#include <stdio.h>
#include <string.h>
#include <unistd.h>
int main(int argc, char **argv) {
  if (argc > 1 && strcmp(argv[1], "--version") == 0) {
    char script[4096];
    snprintf(script, sizeof script, "%s.version.sh", argv[0]);
    execl("/bin/sh", "sh", script, (char *)0);
    return 127;
  }
  sleep(300);
  return 0;
}
`;

const linkStub = useSharedStubs();
let root = '';
let labN = 0;
let fakeAgyBinary = '';
/** Every "running agy" of this file, for a test that failed before it could stop its own. */
const startedAgys: Array<{ kill(signal: 'SIGKILL'): void }> = [];

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-delegate-2087-')));
  const src = join(root, 'fake-agy.c');
  fakeAgyBinary = join(root, 'fake-agy');
  writeFileSync(src, FAKE_AGY_C);
  const cc = Bun.spawnSync(['/usr/bin/cc', '-o', fakeAgyBinary, src], { stdin: 'ignore' });
  if (cc.exitCode !== 0) {
    throw new Error(`the #2087 suite needs /usr/bin/cc for its fake agy: ${cc.stderr.toString()}`);
  }
});

afterAll(() => {
  for (const agy of startedAgys) agy.kill('SIGKILL');
  if (root) rmSync(root, { recursive: true, force: true });
});

function newLab(screen = RECORDED): Lab {
  labN += 1;
  const dir = join(root, `lab${labN}`);
  const state = join(dir, 'state');
  const bin = join(dir, 'bin');
  mkdirSync(join(dir, 'work'), { recursive: true });
  mkdirSync(bin);
  // python3 is linked into a lab directory so PATH never includes the
  // directory python3 lives in (it may hold a real agy, e.g. /opt/homebrew/bin).
  const py = join(dir, 'py');
  mkdirSync(py);
  if (PYTHON3) symlinkSync(PYTHON3, join(py, 'python3'));
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o700);
  const codex = join(dir, 'codex-home');
  mkdirSync(codex);
  const stub = linkStub(join(dir, 'hc-stub'), STUB);
  writeFileSync(join(dir, 'screen.txt'), screen);
  return { dir, stub, work: join(dir, 'work'), state, codex, bin, path: `${py}:/usr/bin:/bin` };
}

/**
 * A compiled fake agy at `<dir>/agy` (default `<lab>/bin`) whose `--version`
 * runs `body` (sh); every --version run is logged to `<lab>/<log>`.
 * Returns its path.
 */
function fakeAgy(lab: Lab, body: string, dir = lab.bin, log = 'agy-calls.log'): string {
  mkdirSync(dir, { recursive: true });
  const p = join(dir, 'agy');
  if (!existsSync(p)) {
    copyFileSync(fakeAgyBinary, p);
    chmodSync(p, 0o755);
  }
  versionScripts.add(`${p}.version.sh`);
  // Writes itself down first, for endVersionRuns().
  writeFileSync(
    `${p}.version.sh`,
    `echo $$ >> "${join(root, 'agy.pids')}"\necho --version >> "${join(lab.dir, log)}"\n${body}\n`
  );
  return p;
}

const printing = (version: string) => `printf '%s\\n' '${version}'`;

interface RunningAgy {
  pid: number;
  freeze(): void;
  stop(): void;
}

/** Starts `bin` (no arguments: it sleeps) as the terminal's "running agy". */
function startAgy(bin: string): RunningAgy {
  const proc = Bun.spawn([bin], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' });
  startedAgys.push(proc);
  // SIGKILL: a stopped (SIGSTOP) process would hold a SIGTERM pending.
  return {
    pid: proc.pid,
    freeze: () => proc.kill('SIGSTOP'),
    stop: () => proc.kill('SIGKILL'),
  };
}

function labFile(lab: Lab, name: string): string {
  const p = join(lab.dir, name);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

/**
 * Ends what a run of `agy --version` left behind: agy-dialog.py gives it a session of its own. Of the
 * processes that the fake agy wrote down, only those that still are what it started.
 */
function endVersionRuns(): void {
  endRecorded(versionPids(), [...versionScripts, ...sleeps]);
  rmSync(join(root, 'agy.pids'), { force: true });
}

/** Every process that the fake agys of the current test wrote down. */
function versionPids(): number[] {
  const file = join(root, 'agy.pids');
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : [];
  return lines.map((line) => readPid(line, file));
}

/** The scripts of the fake agys of this file, each below its own folder. */
const versionScripts = new Set<string>();

/** Two sleeps that only the fake agy of this run starts: the last digits are the pid of the test. */
const sleeps = [90, 45].map((seconds) => `/bin/sleep ${seconds}.${process.pid}`);

function spawn(
  lab: Lab,
  argv: string[],
  extra: Record<string, string> = {},
  path = lab.path,
  stdin?: string
) {
  const inherited = skillEnv();
  const env: Record<string, string> = {
    ...inherited,
    PATH: path,
    HOME: lab.dir,
    CODEX_HOME: lab.codex,
    HC: lab.stub,
    STUB_LAB: lab.dir,
    OMCUSTOM_STATE_DIR: lab.state,
    HERDR_DELEGATE_AGY_SETTLE_SECONDS: '0',
    HERDR_DELEGATE_AGY_VERSION_SECONDS: AGY_VERSION_SECONDS,
    ...extra,
  };
  if (!env.HOME?.startsWith(`${root}/`) || !env.CODEX_HOME?.startsWith(`${root}/`)) {
    throw new Error('test isolation: HOME and CODEX_HOME must be lab directories');
  }
  const t0 = Date.now();
  const proc = Bun.spawnSync(argv, {
    cwd: lab.work,
    env,
    timeout: TIMEOUT_MS,
    detached: true,
    stdin: stdin === undefined ? 'ignore' : Buffer.from(stdin),
  });
  const ms = Date.now() - t0;
  // What it left behind: `detached`, so nothing that this test did not start is in its group (#2156).
  endGroup(proc);
  if (proc.exitedDueToTimeout || proc.signalCode) {
    throw new Error(
      `the script was stopped (${proc.signalCode}) after ${ms} ms, it did not end by itself`
    );
  }
  return {
    code: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
    ms,
  };
}

interface DialogOpts {
  persist?: boolean;
  /** The pinned agy (--agy-bin); default: the lab's fake agy printing 1.5.31; null: not passed. */
  agyBin?: string | null;
  /** The terminal's foreground program to run during the call (default: the lab's fake agy). */
  running?: string;
  /** --agy-pid; default: the pid of `running`; null: not passed. */
  agyPid?: string | null;
  /** --agy-argv0; default 'agy'; null: not passed. */
  argv0?: string | null;
  /** SIGSTOP the running program before the call. */
  stopped?: boolean;
  cwd?: string | null;
  env?: Record<string, string>;
  /** The test is about a time limit of the script, so a refusal because of one is returned. */
  timeLimit?: boolean;
}

// What agy-dialog.py prints when a program it runs (agy --version, hc-lib.sh, ps) hits its time
// limit. These start with `reject` as well, but say nothing about the screen.
const HIT_TIME_LIMIT =
  /did not finish in time|a child can write could not be determined|the state of .* could not be read/;

/**
 * `out`, or an error when the script refused only because it ran into a time limit: else a loose
 * `/^reject /` would pass although the screen was accepted (#2156). `timeLimit`: see DialogOpts.
 */
function judged(out: string, timeLimit = false): string {
  if (!timeLimit && HIT_TIME_LIMIT.test(out)) {
    throw new Error(`agy-dialog.py ran into a time limit, the screen was not judged: ${out}`);
  }
  return out;
}

/**
 * agy-dialog.py on `screen`. By default the lab's fake agy (printing 1.5.31)
 * is both pinned and running in the "terminal" for the duration of the call.
 * Throws when the script ran into a time limit, see judged().
 */
function dialog(screen: string, opts: DialogOpts = {}, lab = newLab()): string {
  const args: string[] = [];
  if (opts.persist) args.push('--persist');
  const labAgy = existsSync(join(lab.bin, 'agy'))
    ? join(lab.bin, 'agy')
    : fakeAgy(lab, printing('1.5.31'));
  const agyBin = opts.agyBin === undefined ? labAgy : opts.agyBin;
  if (agyBin !== null) args.push('--agy-bin', agyBin);
  const running = opts.agyPid === undefined ? startAgy(opts.running ?? labAgy) : null;
  if (running && opts.stopped) stopProcess(running);
  const agyPid = opts.agyPid === undefined ? String(running?.pid) : opts.agyPid;
  if (agyPid !== null) args.push('--agy-pid', agyPid);
  const argv0 = opts.argv0 === undefined ? 'agy' : opts.argv0;
  if (argv0 !== null) args.push('--agy-argv0', argv0);
  const cwd = opts.cwd === undefined ? lab.work : opts.cwd;
  if (cwd !== null) args.push('--cwd', cwd);
  try {
    const r = spawn(
      lab,
      ['/bin/sh', '-c', 'python3 -I "$0" "$@"', join(SCRIPTS, 'agy-dialog.py'), ...args],
      opts.env,
      lab.path,
      screen
    );
    expect(r.code).toBe(0); // a refusal ends with 0 as well
    return judged(r.stdout.trim(), opts.timeLimit);
  } finally {
    running?.stop();
  }
}

const ON = { OMCUSTOM_HERDR_AGY_AUTOALLOW: '1' };

/** SIGSTOP `agy` and wait until ps shows it stopped (T). */
function stopProcess(agy: RunningAgy): void {
  agy.freeze();
  const deadline = Date.now() + PROCESS_WAIT_MS;
  while (Date.now() < deadline) {
    if (psOf(agy.pid, 'stat').includes('T')) return;
    Bun.sleepSync(25);
  }
  throw new Error(`process ${agy.pid} did not stop`);
}

/** Those of `pids` that still exist after PROCESS_WAIT_MS. */
function survivors(pids: number[]): number[] {
  const deadline = Date.now() + PROCESS_WAIT_MS;
  for (;;) {
    const last = Date.now() >= deadline;
    const left = pids.filter((pid) => psOf(pid, 'stat') !== '');
    if (left.length === 0 || last) return left;
    Bun.sleepSync(50);
  }
}

interface AnswerOpts {
  /** The terminal's foreground program (started for the call); default: the lab's fake agy; null: none. */
  running?: string | null;
  /** The stub's .foreground.argv[0]; default: the running program's path. */
  argv0?: string;
  /** The stub's raw .foreground.pid JSON value instead of the running pid. */
  rawPid?: string;
  /** SIGSTOP the running program before the call. */
  stopped?: boolean;
}

/** agy-answer.sh t2 --cwd <work>; the hc stub reports the running program as the terminal's foreground. */
function answer(
  lab: Lab,
  args: string[] = [],
  extra: Record<string, string> = {},
  path = lab.path,
  opts: AnswerOpts = {}
) {
  const labAgy = join(lab.bin, 'agy');
  const bin =
    opts.running === undefined
      ? existsSync(labAgy)
        ? labAgy
        : fakeAgy(lab, printing('1.5.31'))
      : opts.running;
  const running = bin ? startAgy(bin) : null;
  if (running && opts.stopped) stopProcess(running);
  for (const f of ['fgpid', 'fgargv0', 'getn']) rmSync(join(lab.dir, f), { force: true });
  if (opts.rawPid !== undefined) writeFileSync(join(lab.dir, 'fgpid'), opts.rawPid);
  else if (running) writeFileSync(join(lab.dir, 'fgpid'), String(running.pid));
  const argv0 = opts.argv0 ?? bin ?? '';
  if (argv0) writeFileSync(join(lab.dir, 'fgargv0'), argv0);
  try {
    return spawn(
      lab,
      [join(SCRIPTS, 'agy-answer.sh'), 't2', '--cwd', lab.work, ...args],
      { ...ON, ...extra },
      path
    );
  } finally {
    running?.stop();
  }
}

describe('herdr-delegate #2087: unboxed agy 1.5.x permission dialog', () => {
  describe('agy-dialog.py: the recorded screen', () => {
    test('positive: answers option 1 (one-time grant) for the recorded screen', () => {
      expect(dialog(RECORDED)).toBe(`answer 1 tool ${TOOL}`);
    });

    test('positive: with --persist and the exact persist text, option 3', () => {
      expect(dialog(RECORDED, { persist: true })).toBe(`answer 3 tool ${TOOL}`);
    });

    test('positive: other allow-listed tool names in the same layout', () => {
      for (const name of ['update_steps', 'ask_question']) {
        expect(dialog(recordedLines(name).join('\n'))).toBe(`answer 1 tool ${name}`);
      }
    });

    test('positive: lines above the rule may hold any text, or none', () => {
      expect(dialog(recordedLines().slice(I_RULE).join('\n'))).toBe(`answer 1 tool ${TOOL}`);
      const other = ['some agent output', '● UpdateSteps(x)', ...recordedLines().slice(I_RULE)];
      expect(dialog(other.join('\n'))).toBe(`answer 1 tool ${TOOL}`);
    });

    test('positive: a wider rule, a minimal rule, a trailing newline, a tab above the rule', () => {
      expect(dialog(mutate(I_RULE, '─'.repeat(160)))).toBe(`answer 1 tool ${TOOL}`);
      expect(dialog(mutate(I_RULE, '─'.repeat(10)))).toBe(`answer 1 tool ${TOOL}`);
      expect(dialog(`${RECORDED}\n\n`)).toBe(`answer 1 tool ${TOOL}`);
      expect(dialog(mutate(1, 'Tool\tx'))).toBe(`answer 1 tool ${TOOL}`);
    });

    test('positive: blank lines after the options, between hint and status; the bare status line', () => {
      const lines = recordedLines();
      const gaps = [...lines.slice(0, I_HINT), '', lines[I_HINT], '', lines[I_STATUS]];
      expect(dialog(gaps.join('\n'))).toBe(`answer 1 tool ${TOOL}`);
      expect(dialog(mutate(I_STATUS, 'esc to cancel'))).toBe(`answer 1 tool ${TOOL}`);
    });
  });

  describe('agy-dialog.py: mutations of the recorded screen are refused', () => {
    test('option 1 text changed', () => {
      for (const text of [
        'Yes',
        'Yes, grant permission once',
        'yes, grant permission',
        'Yes,  grant permission',
      ]) {
        expect(dialog(mutate(I_OPT1, `> 1. ${text}`))).toMatch(/^reject option 1 is not exactly/);
      }
    });

    test('cursor on another option, on none, on two, or another marker', () => {
      const none = mutate(I_OPT1, '  1. Yes, grant permission');
      expect(dialog(none)).toMatch(/^reject cursor is not on option 1/);
      const second = mutate(
        I_OPT1 + 1,
        `> 2. Yes, and always grant permission for 'tool:${TOOL}' in this conversation`,
        none.split('\n')
      );
      expect(dialog(second)).toMatch(/^reject cursor is not on option 1/);
      const two = mutate(
        I_OPT1 + 1,
        `> 2. Yes, and always grant permission for 'tool:${TOOL}' in this conversation`
      );
      expect(dialog(two)).toMatch(/^reject cursor is not on option 1/);
      for (const marker of ['›', '❯', '▶', '*']) {
        expect(dialog(mutate(I_OPT1, `${marker} 1. Yes, grant permission`))).toMatch(/^reject /);
      }
    });

    test('tool line after the header (the boxed order without a box)', () => {
      const lines = recordedLines();
      [lines[I_TOOL], lines[I_HEAD]] = [lines[I_HEAD], lines[I_TOOL]];
      expect(dialog(lines.join('\n'))).toMatch(/^reject /);
    });

    test('missing rule, or a rule of other characters', () => {
      expect(dialog(mutate(I_RULE, null))).toMatch(
        /^reject the line right above tool:<name> is not a horizontal rule/
      );
      for (const rule of [
        '-'.repeat(40),
        '━'.repeat(40),
        '═'.repeat(40),
        `${RULE} x`,
        `x${RULE}`,
        '─'.repeat(9),
        `\t${RULE}`,
      ]) {
        expect(dialog(mutate(I_RULE, rule))).toMatch(
          /^reject the line right above tool:<name> is not a horizontal rule/
        );
      }
    });

    test('an extra line between the rule and the tool line', () => {
      const lines = recordedLines();
      for (const extra of ['', 'Tool', 'Allow edit to /etc/hosts?']) {
        const screen = [...lines.slice(0, I_TOOL), extra, ...lines.slice(I_TOOL)].join('\n');
        expect(dialog(screen)).toMatch(/^reject /);
      }
    });

    test('header or tool line with other text or at another column', () => {
      const header =
        /^reject the header line is not exactly 'Grant requested permission\?' at column 0/;
      expect(dialog(mutate(I_HEAD, '│ Grant requested permission?'))).toMatch(header);
      expect(dialog(mutate(I_HEAD, '\tGrant requested permission?'))).toMatch(header);
      expect(dialog(mutate(I_HEAD, '  Grant requested permission?'))).toMatch(header);
      const tool = /^reject the line right above the header is not exactly tool:<name> at column 0/;
      expect(dialog(mutate(I_TOOL, `  tool:${TOOL}`))).toMatch(tool);
      expect(dialog(mutate(I_TOOL, `│tool:${TOOL}`))).toMatch(tool);
      expect(dialog(mutate(I_TOOL, 'tool:manage/task'))).toMatch(/^reject /);
    });

    test('everything at column 0: an indented rule or a uniformly indented dialog is refused', () => {
      expect(dialog(mutate(I_RULE, `  ${RULE}`))).toMatch(
        /^reject the line right above tool:<name> is not a horizontal rule/
      );
      const shifted = recordedLines().map((ln, i) => (i >= I_TOOL ? `  ${ln}` : ln));
      expect(dialog(shifted.join('\n'))).toMatch(/^reject the header line is not exactly/);
      const all = recordedLines().map((ln) => `  ${ln}`);
      expect(dialog(all.join('\n'))).toMatch(/^reject /);
      const optionsOnly = recordedLines().map((ln, i) => (i >= I_OPT1 ? `  ${ln}` : ln));
      expect(dialog(optionsOnly.join('\n'))).toMatch(/^reject /);
    });

    test('C0/C1 control characters anywhere on the screen are refused', () => {
      const codes = [0x00, 0x07, 0x08, 0x0e, 0x1b, 0x1f, 0x7f, 0x80, 0x9b, 0x9f];
      for (const code of codes) {
        const control = /^reject the screen contains a C0\/C1 control character/;
        expect(dialog(mutate(0, `● ManageTask${ch(code)}(x)`))).toMatch(control);
        expect(dialog(mutate(I_STATUS, `${STATUS}${ch(code)}`))).toMatch(control);
      }
      expect(dialog(mutate(0, `${ch(0x1b)}[31m● ManageTask(x)${ch(0x1b)}[0m`))).toMatch(/^reject /);
    });

    test('option block: other texts, numbers, gaps, missing or extra options', () => {
      const lines = recordedLines();
      for (let n = 2; n <= 6; n += 1) {
        const i = I_OPT1 + n - 1;
        expect(dialog(mutate(i, (lines[i] ?? '').replace('permission', 'permissions')))).toMatch(
          new RegExp(`^reject option ${n} is not exactly`)
        );
      }
      expect(dialog(mutate(I_OPT1 + 1, lines[I_OPT1 + 1]?.replace('2.', '7.') ?? ''))).toMatch(
        /^reject options are not numbered/
      );
      expect(dialog(mutate(I_OPT1 + 1, lines[I_OPT1 + 1]?.replace('2.', '２.') ?? ''))).toMatch(
        /^reject /
      );
      expect(dialog(mutate(I_OPT1 + 1, lines[I_OPT1 + 1]?.replace('2.', '2)') ?? ''))).toMatch(
        /^reject /
      );
      const gap = [...lines.slice(0, I_OPT1 + 2), '', ...lines.slice(I_OPT1 + 2)].join('\n');
      expect(dialog(gap)).toMatch(/^reject /);
      expect(dialog(mutate(I_OPT1 + 5, null))).toMatch(/^reject /);
      const seventh = [...lines.slice(0, I_HINT), '  7. No, never', ...lines.slice(I_HINT)].join(
        '\n'
      );
      expect(dialog(seventh)).toMatch(/^reject the unboxed dialog has more than six options/);
      expect(
        dialog(
          mutate(
            I_OPT1 + 2,
            `  3. Yes, and always grant permission for 'tool:other' (Persist to settings.json)`
          )
        )
      ).toMatch(/^reject option 3 is not exactly/);
    });

    test('hint and status lines must be the last two non-empty lines, exactly', () => {
      expect(dialog(mutate(I_HINT, null))).toMatch(/^reject /);
      expect(dialog(mutate(I_STATUS, null))).toMatch(/^reject /);
      expect(dialog(mutate(I_HINT, '↑/↓ Navigate · tab Amend'))).toMatch(
        /^reject the line after the options/
      );
      expect(dialog(mutate(I_HINT, '  ↑/↓ Navigate · tab Amend · enter Select'))).toMatch(
        /^reject /
      );
      expect(dialog(mutate(I_STATUS, 'esc to cancelled'))).toMatch(/^reject the last line is not/);
      expect(dialog(mutate(I_STATUS, `  ${STATUS}`))).toMatch(/^reject the last line is not/);
      expect(dialog(mutate(I_STATUS, 'esc to cancel\tauto'))).toMatch(
        /^reject the last line is not/
      );
      expect(dialog(mutate(I_STATUS, `esc to cancel auto${ZWSP}`))).toMatch(
        /^reject the last line is not/
      );
      expect(dialog(mutate(I_STATUS, `esc to cancel${NBSP}auto`))).toMatch(
        /^reject the last line is not/
      );
      expect(dialog(mutate(I_STATUS, `esc to cancel auto ${NBSP}x`))).toMatch(
        /^reject the last line is not/
      );
      expect(dialog(`${RECORDED}\nmore output`)).toMatch(/^reject /);
      expect(dialog(`${RECORDED}\n${RULE}`)).toMatch(/^reject /);
      const swapped = recordedLines();
      [swapped[I_HINT], swapped[I_STATUS]] = [swapped[I_STATUS] ?? '', swapped[I_HINT] ?? ''];
      expect(dialog(swapped.join('\n'))).toMatch(/^reject /);
    });

    test('trailing or leading command dialog markers', () => {
      const never = /^reject command dialogs are never auto-answered/;
      expect(dialog(`${RECORDED}\nRun this command?`)).toMatch(never);
      expect(dialog(mutate(I_STATUS, `${STATUS} Run this command?`))).toMatch(never);
      expect(dialog(`Requesting permission for: rm -rf x\n${RECORDED}`)).toMatch(never);
      expect(dialog(mutate(1, `Requesting${NBSP}permission for:${ZWSP} ls`))).toMatch(never);
    });

    test('screen-wide rules: one header, one tool line, line breaks, tail position', () => {
      expect(dialog(`Grant requested permission?\n${RECORDED}`)).toMatch(
        /^reject 'Grant requested permission\?' is not on the screen exactly once/
      );
      expect(dialog(`tool:${TOOL}\n${RECORDED}`)).toMatch(/^reject /);
      expect(dialog(mutate(0, 'tool:update_steps'))).toMatch(/^reject /);
      for (const brk of ['\r', ch(0x2028), ch(0x2029), ch(0x85), '\x0b', '\x0c']) {
        expect(dialog(mutate(1, `To${brk}ol`))).toMatch(
          /^reject the screen contains a line break other than/
        );
      }
      expect(dialog(RECORDED.replaceAll('\n', '\r\n'))).toBe(`answer 1 tool ${TOOL}`);
      const far = [...recordedLines().slice(0, I_STATUS), ...Array(10).fill(''), STATUS].join('\n');
      expect(dialog(far)).toMatch(/^reject the dialog is not at the bottom of the screen/);
    });

    test('--cwd is still required and must not be broad', () => {
      const lab = newLab();
      expect(dialog(RECORDED, { cwd: null }, lab)).toMatch(/^reject no --cwd/);
      expect(dialog(RECORDED, { cwd: lab.dir }, lab)).toMatch(
        /is \/, \$HOME or an ancestor of \$HOME/
      );
      expect(dialog(RECORDED, { cwd: '' }, lab)).toMatch(
        /^reject the delegation cwd is not an existing absolute directory/
      );
    });
  });

  describe('agy-dialog.py: option 3 persist text variants', () => {
    const variants = [
      `Yes, and always allow 'tool:${TOOL}' (Persist to settings.json)`,
      `Yes, and always grant permission for  'tool:${TOOL}' (Persist to settings.json)`,
      `Yes, and always grant permission for 'tool:${TOOL}' (persist to settings.json)`,
      `Yes, and always grant permission for 'tool:${TOOL}'`,
      `Yes, and always grant permission for 'tool:${TOOL}' in this conversation`,
    ];

    test('exact text: persist off -> option 1, on -> option 3', () => {
      expect(dialog(RECORDED, { persist: false })).toBe(`answer 1 tool ${TOOL}`);
      expect(dialog(RECORDED, { persist: true })).toBe(`answer 3 tool ${TOOL}`);
    });

    test('any other option 3 refuses the screen, persist on or off (never option 2 or 3)', () => {
      for (const text of variants) {
        const screen = mutate(I_OPT1 + 2, `  3. ${text}`);
        expect(dialog(screen, { persist: false })).toMatch(/^reject /);
        expect(dialog(screen, { persist: true })).toMatch(/^reject /);
      }
    });
  });

  describe('agy-dialog.py: version gate of the unboxed layout', () => {
    const off = /auto-answer is off for the unboxed agy layout \(recorded on agy 1\.5\.31\)$/;
    const printedOther =
      /^reject `\/\S+ --version` printed something other than <major>\.<minor>\.<patch>/;

    test('positive: any 1.5.x answers, with or without the trailing newline', () => {
      for (const v of ['1.5.0', '1.5.31', '1.5.32', '1.5.999']) {
        const lab = newLab();
        fakeAgy(lab, printing(v));
        expect(dialog(RECORDED, {}, lab)).toBe(`answer 1 tool ${TOOL}`);
        expect(labFile(lab, 'agy-calls.log')).toBe('--version\n');
      }
      const lab = newLab();
      fakeAgy(lab, "printf '1.5.31'");
      expect(dialog(RECORDED, {}, lab)).toBe(`answer 1 tool ${TOOL}`);
    });

    test('another major or minor is refused and named', () => {
      for (const v of ['1.6.0', '1.4.99', '2.5.31', '0.5.31', '11.5.31', '1.50.1']) {
        const lab = newLab();
        fakeAgy(lab, printing(v));
        const out = dialog(RECORDED, {}, lab);
        expect(out).toStartWith(`reject installed agy is ${v}, not 1.5.x`);
        expect(out).toMatch(off);
      }
    });

    test('unparseable output is refused', () => {
      const outputs = [
        printing('v1.5.31'),
        printing('1.5'),
        printing('1.5.31-beta'),
        printing('agy 1.5.31'),
        "printf '1.5.31\\n\\n'",
        "printf '1.5.31\\nabc123\\n'",
        "printf ' 1.5.31\\n'",
        printing('１.5.31'),
        "printf '\\377\\n'",
        `printf '%s' '${'1'.repeat(80)}.5.31'`,
        'true',
      ];
      for (const body of outputs) {
        const lab = newLab();
        fakeAgy(lab, body);
        expect(dialog(RECORDED, {}, lab)).toMatch(printedOther);
      }
    });

    test('no, a relative, a missing or a failing pinned agy is refused', () => {
      const lab = newLab();
      const unpinned =
        /^reject no pinned agy executable \(AGY_BIN unset and no absolute `agy` on PATH\)/;
      expect(dialog(RECORDED, { agyBin: null }, lab)).toMatch(unpinned);
      expect(dialog(RECORDED, { agyBin: '' }, lab)).toMatch(unpinned);
      expect(dialog(RECORDED, { agyBin: 'bin/agy' }, lab)).toMatch(
        /^reject the pinned agy executable 'bin\/agy' is not an absolute path/
      );
      expect(dialog(RECORDED, { agyBin: join(lab.dir, 'nope') }, lab)).toMatch(
        /could not be inspected/
      );
      expect(dialog(RECORDED, { agyBin: lab.bin }, lab)).toMatch(/is not a regular file/);
      fakeAgy(lab, `${printing('1.5.31')}\nexit 3`);
      expect(dialog(RECORDED, {}, lab)).toMatch(/^reject `\/\S+\/agy --version` exited 3/);
    });

    test('a pinned agy inside the delegation cwd or replaceable by others is refused and not run', () => {
      const lab = newLab();
      const agy = fakeAgy(lab, printing('1.5.31'));
      const inWork = fakeAgy(lab, printing('1.5.31'), join(lab.work, 'tools'));
      expect(dialog(RECORDED, { agyBin: inWork, running: inWork }, lab)).toMatch(
        /^reject the pinned agy executable \S+ is inside the delegation cwd or its git root/
      );
      chmodSync(agy, 0o775);
      expect(dialog(RECORDED, {}, lab)).toMatch(
        /^reject the agy executable's file is group or world writable/
      );
      chmodSync(agy, 0o757);
      expect(dialog(RECORDED, {}, lab)).toMatch(
        /^reject the agy executable's file is group or world writable/
      );
      chmodSync(agy, 0o755);
      chmodSync(lab.bin, 0o777);
      expect(dialog(RECORDED, {}, lab)).toMatch(
        /^reject the agy executable's directory is group or world writable/
      );
      chmodSync(lab.bin, 0o755);
      expect(labFile(lab, 'agy-calls.log')).toBe('');
      // A link inside the workspace to a trusted file outside it: the path as
      // given is inside the cwd, so it is refused (a child could retarget it).
      const link = join(lab.work, 'agy-link');
      symlinkSync(agy, link);
      expect(dialog(RECORDED, { agyBin: link }, lab)).toMatch(
        new RegExp(`^reject the pinned agy executable ${link} is inside the delegation cwd`)
      );
      expect(labFile(lab, 'agy-calls.log')).toBe('');
      expect(dialog(RECORDED, {}, lab)).toBe(`answer 1 tool ${TOOL}`);
      expect(labFile(lab, 'agy-calls.log')).toBe('--version\n');
    });

    test('containment by inode: a symlinked directory, the git root, another letter case', () => {
      const lab = newLab();
      const inWork = fakeAgy(lab, printing('1.5.31'), join(lab.work, 'tools'));
      // An outside directory symlink pointing into the cwd: the real path is inside.
      const outsideLink = join(lab.dir, 'linked-tools');
      symlinkSync(join(lab.work, 'tools'), outsideLink);
      expect(dialog(RECORDED, { agyBin: join(outsideLink, 'agy'), running: inWork }, lab)).toMatch(
        /^reject the pinned agy executable \S+ is inside the delegation cwd or its git root/
      );
      // The git root of a subdirectory cwd.
      mkdirSync(join(lab.work, '.git'));
      mkdirSync(join(lab.work, 'sub'));
      const sub = join(lab.work, 'sub');
      expect(dialog(RECORDED, { agyBin: inWork, running: inWork, cwd: sub }, lab)).toMatch(
        /^reject the pinned agy executable \S+ is inside the delegation cwd or its git root/
      );
      // Another letter case of the cwd (a case-insensitive file system resolves it to the same directory).
      const upper = join(lab.dir, 'WORK');
      const out = dialog(RECORDED, { agyBin: inWork, running: inWork, cwd: upper }, lab);
      if (existsSync(upper)) {
        expect(out).toMatch(
          /^reject the pinned agy executable \S+ is inside the delegation cwd or its git root/
        );
      } else {
        expect(out).toMatch(/^reject the delegation cwd is not an existing absolute directory/);
      }
      expect(labFile(lab, 'agy-calls.log')).toBe('');
    });

    test('a hanging agy --version is cut at HERDR_DELEGATE_AGY_VERSION_SECONDS with its whole process group', () => {
      const lab = newLab();
      // Started once before it counts: the first start of a newly written program can be slow.
      const agy = fakeAgy(lab, printing('1.5.31'));
      expect(Bun.spawnSync([agy, '--version'], { stdin: 'ignore' }).exitCode).toBe(0);
      // Without the limit it would answer after 45 s. 5 s, so that it has written down both of its
      // children by then also after a slow start (#2156).
      fakeAgy(
        lab,
        `${sleeps[0]} &\necho $! >> "${join(root, 'agy.pids')}"\n${sleeps[1]} &\necho $! >> "${join(root, 'agy.pids')}"\nwait $!\n${printing('1.5.31')}`
      );
      const t0 = Date.now();
      const out = dialog(
        RECORDED,
        { env: { HERDR_DELEGATE_AGY_VERSION_SECONDS: '5' }, timeLimit: true },
        lab
      );
      expect(out).toMatch(/^reject `\/\S+\/agy --version` did not finish in time/);
      expect(Date.now() - t0).toBeLessThan(30_000);
      // The start before, the shell of this run and its two sleeps; looked at before the clean-up.
      const pids = versionPids();
      expect(pids).toHaveLength(4);
      expect(survivors(pids)).toEqual([]);
    });

    test('agy --version runs only for an unboxed screen that matched; the boxed layout is not version-gated', () => {
      const lab = newLab();
      fakeAgy(lab, printing('9.9.9'));
      expect(dialog(BOXED_SCREEN, {}, lab)).toBe('answer 1 tool update_steps');
      expect(dialog(BOXED_SCREEN, { persist: true }, lab)).toBe('answer 3 tool update_steps');
      expect(dialog(mutate(I_OPT1, '> 1. Yes'), {}, lab)).toMatch(/^reject option 1/);
      expect(dialog(mutate(I_RULE, null), {}, lab)).toMatch(/^reject /);
      expect(labFile(lab, 'agy-calls.log')).toBe('');
      expect(dialog(RECORDED, {}, lab)).toMatch(/^reject installed agy is 9\.9\.9/);
      expect(labFile(lab, 'agy-calls.log')).toBe('--version\n');
    });
  });

  describe('agy-dialog.py: the terminal must run the pinned agy (never run the terminal binary)', () => {
    test('an impostor in the terminal foreground is refused without running either binary', () => {
      const lab = newLab();
      const pinned = fakeAgy(lab, printing('1.5.31'));
      const impostor = fakeAgy(
        lab,
        `touch "${join(lab.dir, 'impostor-ran')}"\n${printing('1.5.31')}`,
        join(lab.dir, 'impostor'),
        'impostor.log'
      );
      const out = dialog(RECORDED, { running: impostor }, lab);
      expect(out).toStartWith(
        `reject the terminal runs ${impostor}, not the pinned agy executable ${pinned}`
      );
      expect(existsSync(join(lab.dir, 'impostor-ran'))).toBe(false);
      expect(labFile(lab, 'impostor.log')).toBe('');
      expect(labFile(lab, 'agy-calls.log')).toBe('');
      // Without any pinned agy the impostor is not run either.
      expect(dialog(RECORDED, { agyBin: null, running: impostor }, lab)).toMatch(
        /^reject no pinned agy executable/
      );
      expect(existsSync(join(lab.dir, 'impostor-ran'))).toBe(false);
    });

    test('a running /bin/sleep is not the pinned agy (refused, nothing run)', () => {
      const lab = newLab();
      fakeAgy(lab, printing('1.5.31'));
      const sleeper = Bun.spawn(['/bin/sleep', '30'], {
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
      });
      try {
        const out = dialog(RECORDED, { agyPid: String(sleeper.pid) }, lab);
        expect(out).toMatch(
          /^reject the terminal runs \/\S*sleep, not the pinned agy executable \//
        );
      } finally {
        sleeper.kill();
      }
      expect(labFile(lab, 'agy-calls.log')).toBe('');
    });

    test('the foreground argv[0] basename must be agy or antigravity', () => {
      const lab = newLab();
      fakeAgy(lab, printing('1.5.31'));
      for (const argv0 of ['sh', 'python3', 'agy-old', 'Agy', '-', '']) {
        expect(dialog(RECORDED, { argv0 }, lab)).toMatch(
          /^reject the terminal's foreground argv\[0\] basename is .*, not agy or antigravity/
        );
      }
      expect(dialog(RECORDED, { argv0: null }, lab)).toMatch(
        /^reject the terminal's foreground argv\[0\] basename is none/
      );
      expect(labFile(lab, 'agy-calls.log')).toBe('');
      expect(dialog(RECORDED, { argv0: 'antigravity' }, lab)).toBe(`answer 1 tool ${TOOL}`);
    });

    test('a missing, malformed or unknown pid is refused', () => {
      const lab = newLab();
      fakeAgy(lab, printing('1.5.31'));
      expect(dialog(RECORDED, { agyPid: null }, lab)).toMatch(/^reject no terminal process id/);
      for (const pid of ['abc', '0', '-1', '12a', '1234567890', ' 1']) {
        expect(dialog(RECORDED, { agyPid: pid }, lab)).toMatch(
          /^reject the terminal's process id .* is not a process id/
        );
      }
      expect(dialog(RECORDED, { agyPid: '999999999' }, lab)).toMatch(
        /^reject the executable of the terminal's process 999999999 could not be resolved/
      );
      expect(labFile(lab, 'agy-calls.log')).toBe('');
    });
  });

  describe('agy-answer.sh on the unboxed layout (hc stub, fake agy)', () => {
    test('positive: presses enter (option 1) once and reports it (AGY_BIN pinned, the same agy running)', () => {
      const lab = newLab();
      const r = answer(lab, [], { AGY_BIN: fakeAgy(lab, printing('1.5.31')) });
      expect(r.code).toBe(0);
      expect(r.stdout).toMatch(new RegExp(`^answered [0-9a-f]{64} option1 tool:${TOOL}$`, 'm'));
      expect(labFile(lab, 'keys.txt')).toBe('t2 enter\n');
    });

    test('positive: OMCUSTOM_HERDR_AGY_PERSIST=1 presses down down enter (option 3)', () => {
      const lab = newLab();
      const r = answer(lab, [], {
        AGY_BIN: fakeAgy(lab, printing('1.5.31')),
        OMCUSTOM_HERDR_AGY_PERSIST: '1',
      });
      expect(r.code).toBe(0);
      expect(labFile(lab, 'keys.txt')).toBe('t2 down down enter\n');
    });

    test('positive: without AGY_BIN the agy on PATH is pinned', () => {
      const lab = newLab();
      fakeAgy(lab, printing('1.5.32'));
      const r = answer(lab, [], {}, `${lab.bin}:${lab.path}`);
      expect(r.code).toBe(0);
      expect(labFile(lab, 'keys.txt')).toBe('t2 enter\n');
    });

    test('an impostor in the foreground is refused and never run', () => {
      const lab = newLab();
      const pinned = fakeAgy(lab, printing('1.5.31'));
      const impostor = fakeAgy(
        lab,
        `touch "${join(lab.dir, 'impostor-ran')}"\n${printing('1.5.31')}`,
        join(lab.dir, 'impostor'),
        'impostor.log'
      );
      for (const [extra, path] of [
        [{ AGY_BIN: pinned }, lab.path],
        [{}, `${lab.bin}:${lab.path}`],
      ] as Array<[Record<string, string>, string]>) {
        const r = answer(lab, [], extra, path, { running: impostor });
        expect(r.code).toBe(5);
        expect(r.stdout).toContain(
          `the terminal runs ${impostor}, not the pinned agy executable ${pinned}`
        );
      }
      expect(existsSync(join(lab.dir, 'impostor-ran'))).toBe(false);
      expect(labFile(lab, 'impostor.log')).toBe('');
      expect(labFile(lab, 'keys.txt')).toBe('');
    });

    test('a foreground argv[0] other than agy/antigravity is refused', () => {
      const lab = newLab();
      const agy = fakeAgy(lab, printing('1.5.31'));
      for (const argv0 of ['/bin/sh', 'node', 'agy-old', '/x/agy.sh']) {
        const r = answer(lab, [], { AGY_BIN: agy }, lab.path, { argv0 });
        expect(r.code).toBe(5);
        expect(r.stdout).toContain("the terminal's foreground argv[0] basename is");
      }
      const ok = answer(lab, [], { AGY_BIN: agy }, lab.path, { argv0: '/opt/x/antigravity' });
      expect(ok.code).toBe(0);
      expect(labFile(lab, 'keys.txt')).toBe('t2 enter\n');
    });

    test('no usable foreground pid: refused', () => {
      const lab = newLab();
      const agy = fakeAgy(lab, printing('1.5.31'));
      for (const rawPid of ['"7"', '0', '-3', 'true', '1.5', 'null']) {
        const r = answer(lab, [], { AGY_BIN: agy }, lab.path, { rawPid });
        expect(r.code).toBe(5);
        expect(r.stdout).toContain('no terminal process id');
      }
      const none = answer(lab, [], { AGY_BIN: agy }, lab.path, { running: null, argv0: agy });
      expect(none.code).toBe(5);
      expect(none.stdout).toContain('no terminal process id');
      expect(labFile(lab, 'keys.txt')).toBe('');
      expect(labFile(lab, 'agy-calls.log')).toBe('');
    });

    test('version mismatch: exit 5, says so, no keys', () => {
      const lab = newLab();
      const r = answer(lab, [], { AGY_BIN: fakeAgy(lab, printing('1.6.0')) });
      expect(r.code).toBe(5);
      expect(r.stdout).toContain(
        'not-answered not auto-answerable: installed agy is 1.6.0, not 1.5.x'
      );
      expect(labFile(lab, 'keys.txt')).toBe('');
    });

    test('no pinned agy, an empty or an unusable AGY_BIN: exit 5, no keys', () => {
      const lab = newLab();
      const agy = fakeAgy(lab, printing('1.5.31'));
      const plain = join(lab.bin, 'plain');
      writeFileSync(plain, `#!/bin/sh\n${printing('1.5.31')}\n`);
      chmodSync(plain, 0o644);
      const cases: Array<[Record<string, string>, string]> = [
        [{}, lab.path],
        [{ AGY_BIN: '' }, `${lab.bin}:${lab.path}`],
        [{ AGY_BIN: plain }, `${lab.bin}:${lab.path}`],
        [{ AGY_BIN: 'bin/agy' }, `${lab.bin}:${lab.path}`],
        [{ AGY_BIN: lab.bin }, `${lab.bin}:${lab.path}`],
      ];
      for (const [extra, path] of cases) {
        const r = answer(lab, [], extra, path);
        expect(r.code).toBe(5);
        expect(r.stdout).toContain(
          'nothing is auto-answered unless the terminal runs the pinned agy'
        );
      }
      expect(existsSync(agy)).toBe(true);
      expect(labFile(lab, 'keys.txt')).toBe('');
      expect(labFile(lab, 'agy-calls.log')).toBe('');
    });

    test('a tool outside the auto-allow list is not answered unless named with --agy-tool', () => {
      const lab = newLab(recordedLines('search_web').join('\n'));
      const agy = fakeAgy(lab, printing('1.5.31'));
      const r = answer(lab, [], { AGY_BIN: agy });
      expect(r.code).toBe(5);
      expect(r.stdout).toContain('agy asks for tool:search_web, not in the auto-allow list');
      expect(labFile(lab, 'keys.txt')).toBe('');
      const named = answer(lab, ['--agy-tool', 'search_web'], { AGY_BIN: agy });
      expect(named.code).toBe(0);
      expect(labFile(lab, 'keys.txt')).toBe('t2 enter\n');
    });

    test('never presses twice into an unchanged dialog (--skip-signature)', () => {
      const lab = newLab();
      const agy = fakeAgy(lab, printing('1.5.31'));
      const first = answer(lab, [], { AGY_BIN: agy });
      expect(first.code).toBe(0);
      const sig = first.stdout.match(/^answered ([0-9a-f]{64}) /m)?.[1] ?? '';
      expect(sig).toHaveLength(64);
      rmSync(join(lab.dir, 'keys.txt'));
      const again = answer(lab, ['--skip-signature', sig], { AGY_BIN: agy });
      expect(again.code).toBe(5);
      expect(again.stdout).toContain('same dialog as the last answer; not pressing again');
      expect(labFile(lab, 'keys.txt')).toBe('');
    });

    test('without --cwd nothing is pressed and agy --version is not run', () => {
      const lab = newLab();
      const r = spawn(lab, [join(SCRIPTS, 'agy-answer.sh'), 't2'], {
        ...ON,
        AGY_BIN: fakeAgy(lab, printing('1.5.31')),
      });
      expect(r.code).toBe(5);
      expect(r.stdout).toContain('not-answered no --cwd');
      expect(labFile(lab, 'keys.txt')).toBe('');
      expect(labFile(lab, 'agy-calls.log')).toBe('');
    });

    test('boxed layout: answered only with the pinned agy running, and without a version run', () => {
      const lab = newLab(BOXED_SCREEN);
      const agy = fakeAgy(lab, printing('9.9.9'));
      const none = answer(lab, [], {}, lab.path, { running: null });
      expect(none.code).toBe(5);
      expect(none.stdout).toContain('no pinned agy executable');
      const noPid = answer(lab, [], { AGY_BIN: agy }, lab.path, { running: null, argv0: agy });
      expect(noPid.code).toBe(5);
      expect(noPid.stdout).toContain('no terminal process id');
      expect(labFile(lab, 'keys.txt')).toBe('');
      const r = answer(lab, [], { AGY_BIN: agy });
      expect(r.code).toBe(0);
      expect(labFile(lab, 'keys.txt')).toBe('t2 enter\n');
      expect(labFile(lab, 'agy-calls.log')).toBe('');
    });

    test('boxed layout: an impostor in the foreground gets no key and is never run', () => {
      const lab = newLab(BOXED_SCREEN);
      const pinned = fakeAgy(lab, printing('1.5.31'));
      const impostor = fakeAgy(
        lab,
        `touch "${join(lab.dir, 'impostor-ran')}"\n${printing('1.5.31')}`,
        join(lab.dir, 'impostor'),
        'impostor.log'
      );
      for (const opts of [
        { running: impostor },
        { running: impostor, argv0: 'agy' },
      ] as AnswerOpts[]) {
        const r = answer(lab, [], { AGY_BIN: pinned }, lab.path, opts);
        expect(r.code).toBe(5);
        expect(r.stdout).toContain(
          `the terminal runs ${impostor}, not the pinned agy executable ${pinned}`
        );
      }
      const sh = answer(lab, [], { AGY_BIN: pinned }, lab.path, { argv0: '/bin/sh' });
      expect(sh.code).toBe(5);
      expect(sh.stdout).toContain(
        "the terminal's foreground argv[0] basename is 'sh', not agy or antigravity"
      );
      expect(existsSync(join(lab.dir, 'impostor-ran'))).toBe(false);
      expect(labFile(lab, 'impostor.log')).toBe('');
      expect(labFile(lab, 'keys.txt')).toBe('');
    });

    test('a stopped foreground agy gets no key (boxed and unboxed)', () => {
      for (const screen of [BOXED_SCREEN, RECORDED]) {
        const lab = newLab(screen);
        const agy = fakeAgy(lab, printing('1.5.31'));
        const r = answer(lab, [], { AGY_BIN: agy }, lab.path, { stopped: true });
        expect(r.code).toBe(5);
        expect(r.stdout).toMatch(/the terminal's process \d+ is stopped or traced \(state [^)]*T/);
        expect(labFile(lab, 'keys.txt')).toBe('');
        expect(labFile(lab, 'agy-calls.log')).toBe('');
      }
      const lab = newLab();
      expect(dialog(RECORDED, { stopped: true }, lab)).toMatch(
        /^reject the terminal's process \d+ is stopped or traced/
      );
      expect(dialog(BOXED_SCREEN, { stopped: true }, lab)).toMatch(
        /^reject the terminal's process \d+ is stopped or traced/
      );
      expect(labFile(lab, 'agy-calls.log')).toBe('');
    });

    test('re-probe right before pressing: a changed terminal gets no key', () => {
      const cases: Array<[string, string, RegExp]> = [
        ['probe2.status', 'working', /status is 'working' right before pressing, not blocked/],
        ['probe2.live', 'exited', /terminal is no longer live right before pressing/],
        ['probe2.turn', '7', /the turn changed between classifying and pressing/],
        [
          'probe2.fgpid',
          '1',
          /the terminal's foreground process changed between classifying and pressing/,
        ],
        [
          'probe2.fgargv0',
          '/bin/sh',
          /the terminal's foreground process changed between classifying and pressing/,
        ],
      ];
      for (const screen of [BOXED_SCREEN, RECORDED]) {
        for (const [file, value, reason] of cases) {
          const lab = newLab(screen);
          const agy = fakeAgy(lab, printing('1.5.31'));
          writeFileSync(join(lab.dir, file), value);
          const r = answer(lab, [], { AGY_BIN: agy });
          expect(r.code).toBe(5);
          expect(r.stdout).toMatch(reason);
          expect(labFile(lab, 'keys.txt')).toBe('');
        }
      }
    });
  });
});
