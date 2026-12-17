import { afterAll, beforeAll, test as bunTest, describe, expect } from 'bun:test';
import {
  chmodSync,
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
import { defined, envWithoutGit } from '../../helpers/git-env.js';

// ---------------------------------------------------------------------------
// herdr-delegate #2087: the first REAL agy permission dialog (agy 1.5.31,
// hc 0.1.23, recorded from the hc-watch.sh summary) has no box: a horizontal
// rule, `tool:<name>` right BEFORE "Grant requested permission?", six options
// ("Yes, grant permission" first, cursor `>`), a hint line and an
// `esc to cancel` status line. agy-dialog.py accepts it as a second, separate
// "unboxed" layout, only when `<agy> --version` reports 1.5.x; the boxed
// layout of #2065 is unchanged. Auto-answer presses option 1 (one-time
// grant); option 3 (persist) only with OMCUSTOM_HERDR_AGY_PERSIST=1 and its
// exact text. Option 2 ("in this conversation") is never pressed.
// No real agy or hc is run: agy is a fake script per lab (AGY_BIN or a fake
// `agy` on PATH), hc is a stub, HOME and CODEX_HOME are lab directories.
// HD_2087_SCRIPTS points the suite at another copy (used to show these tests
// fail on the version before #2087).
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPTS =
  process.env.HD_2087_SCRIPTS || join(REPO_ROOT, '.claude/skills/herdr-delegate/scripts');
const PYTHON3 = Bun.which('python3');
const TIMEOUT_MS = 8000;
// Every test spawns several subprocesses; explicit per-test timeout because the
// repo-wide 30 s default (tests/helpers/default-timeout.ts) reaches only the
// first file of a serial run.
const SLOW_TEST_MS = 30_000;
const test = (name: string, fn: () => void) => bunTest(name, fn, SLOW_TEST_MS);

const STUB = `#!/bin/sh
L="$STUB_LAB"
printf '%s\\n' "$*" >> "$L/calls.log"
cmd="$1"; shift
last=""
for a in "$@"; do last="$a"; done
case "$cmd" in
  get)
    st=blocked; [ -f "$L/keys.txt" ] && st=idle
    t=0; [ -f "$L/keys.txt" ] && t=1
    pid=""; [ -f "$L/fgpid" ] && pid=",\\"pid\\":$(cat "$L/fgpid")"
    printf '{"address":"%s","state":"live","turn":%s,"foreground":{"name":"antigravity","cwd":"/x"%s},"status":{"state":"%s","app":"antigravity"}}' "$last" "$t" "$pid" "$st"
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

let root = '';
let labN = 0;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-delegate-2087-')));
});

afterAll(() => {
  if (root) {
    stopLeftovers(root);
    rmSync(root, { recursive: true, force: true });
  }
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
  const stub = join(dir, 'hc-stub');
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  writeFileSync(join(dir, 'screen.txt'), screen);
  return { dir, stub, work: join(dir, 'work'), state, codex, bin, path: `${py}:/usr/bin:/bin` };
}

/**
 * A fake agy at `<lab>/bin/agy` whose `--version` runs `body` (sh); every
 * run is logged to agy-calls.log. Returns its path.
 */
function fakeAgy(lab: Lab, body: string): string {
  const p = join(lab.bin, 'agy');
  writeFileSync(p, `#!/bin/sh\necho "$*" >> "${lab.dir}/agy-calls.log"\n${body}\n`);
  chmodSync(p, 0o755);
  return p;
}

const printing = (version: string) => `printf '%s\\n' '${version}'`;

function labFile(lab: Lab, name: string): string {
  const p = join(lab.dir, name);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

/** Stop a process this suite started that outlived its timed-out parent (matched by lab path). */
function stopLeftovers(path: string): void {
  Bun.spawnSync(['/usr/bin/pkill', '-f', path]);
}

function spawn(
  lab: Lab,
  argv: string[],
  extra: Record<string, string> = {},
  path = lab.path,
  stdin?: string
) {
  const inherited = defined(
    envWithoutGit({
      alsoDrop: ['HC', 'HERDR_CORE', 'BASH_ENV', 'ENV', 'CDPATH', 'CODEX_HOME'],
      dropPrefixes: ['HC_', 'HERDR_DELEGATE_', 'OMCUSTOM_', 'AGY_', 'BASH_FUNC_'],
    })
  );
  const env: Record<string, string> = {
    ...inherited,
    PATH: path,
    HOME: lab.dir,
    CODEX_HOME: lab.codex,
    HC: lab.stub,
    STUB_LAB: lab.dir,
    OMCUSTOM_STATE_DIR: lab.state,
    HERDR_DELEGATE_AGY_SETTLE_SECONDS: '0',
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
    stdin: stdin === undefined ? 'ignore' : Buffer.from(stdin),
  });
  const ms = Date.now() - t0;
  stopLeftovers(lab.dir);
  return {
    code: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
    ms,
  };
}

interface DialogOpts {
  persist?: boolean;
  agyBin?: string | null;
  agyPid?: string;
  cwd?: string | null;
  env?: Record<string, string>;
}

/** agy-dialog.py on `screen`; the agy is a fake printing 1.5.31 unless opts.agyBin is given. */
function dialog(screen: string, opts: DialogOpts = {}, lab = newLab()): string {
  const args: string[] = [];
  if (opts.persist) args.push('--persist');
  const agyBin = opts.agyBin === undefined ? fakeAgy(lab, printing('1.5.31')) : opts.agyBin;
  if (agyBin !== null) args.push('--agy-bin', agyBin);
  if (opts.agyPid !== undefined) args.push('--agy-pid', opts.agyPid);
  const cwd = opts.cwd === undefined ? lab.work : opts.cwd;
  if (cwd !== null) args.push('--cwd', cwd);
  return spawn(
    lab,
    ['/bin/sh', '-c', 'python3 -I "$0" "$@"', join(SCRIPTS, 'agy-dialog.py'), ...args],
    opts.env,
    lab.path,
    screen
  ).stdout.trim();
}

const ON = { OMCUSTOM_HERDR_AGY_AUTOALLOW: '1' };

/** True while process `pid` exists (signal 0 probes without signalling). */
function alive(pid: number): boolean {
  for (let i = 0; i < 20; i += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    Bun.sleepSync(50);
  }
  return true;
}

/** Runs `fn` with the pid of a /bin/sleep this suite started (stopped afterwards). */
function withSleeper(fn: (pid: number) => void): void {
  const sleeper = Bun.spawn(['/bin/sleep', '30'], {
    stdin: 'ignore',
    stdout: 'ignore',
    stderr: 'ignore',
  });
  try {
    fn(sleeper.pid);
  } finally {
    sleeper.kill();
  }
}

function answer(
  lab: Lab,
  args: string[] = [],
  extra: Record<string, string> = {},
  path = lab.path
) {
  return spawn(
    lab,
    [join(SCRIPTS, 'agy-answer.sh'), 't2', '--cwd', lab.work, ...args],
    {
      ...ON,
      ...extra,
    },
    path
  );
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
        expect(dialog(RECORDED, { agyBin: fakeAgy(lab, printing(v)) }, lab)).toBe(
          `answer 1 tool ${TOOL}`
        );
      }
      const lab = newLab();
      expect(dialog(RECORDED, { agyBin: fakeAgy(lab, "printf '1.5.31'") }, lab)).toBe(
        `answer 1 tool ${TOOL}`
      );
    });

    test('another major or minor is refused and named', () => {
      for (const v of ['1.6.0', '1.4.99', '2.5.31', '0.5.31', '11.5.31', '1.50.1']) {
        const lab = newLab();
        const out = dialog(RECORDED, { agyBin: fakeAgy(lab, printing(v)) }, lab);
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
        expect(dialog(RECORDED, { agyBin: fakeAgy(lab, body) }, lab)).toMatch(printedOther);
      }
    });

    test('not runnable, failing, missing or unknown agy is refused', () => {
      const lab = newLab();
      expect(dialog(RECORDED, { agyBin: null }, lab)).toMatch(
        /^reject the installed agy version is unknown \(no terminal process id and no AGY_BIN\)/
      );
      expect(dialog(RECORDED, { agyBin: '' }, lab)).toMatch(
        /^reject AGY_BIN is not an absolute path/
      );
      expect(dialog(RECORDED, { agyBin: 'bin/agy' }, lab)).toMatch(
        /^reject AGY_BIN is not an absolute path/
      );
      expect(dialog(RECORDED, { agyBin: join(lab.dir, 'nope') }, lab)).toMatch(
        /could not be inspected/
      );
      expect(dialog(RECORDED, { agyBin: lab.bin }, lab)).toMatch(/is not a regular file/);
      const failing = fakeAgy(lab, `${printing('1.5.31')}\nexit 3`);
      expect(dialog(RECORDED, { agyBin: failing }, lab)).toMatch(
        /^reject `\/\S+\/agy --version` exited 3/
      );
      const plain = join(lab.bin, 'not-exec');
      writeFileSync(plain, `#!/bin/sh\n${printing('1.5.31')}\n`);
      chmodSync(plain, 0o644);
      expect(dialog(RECORDED, { agyBin: plain }, lab)).toMatch(
        /^reject `\/\S+\/not-exec --version` could not be run/
      );
    });

    test('an agy inside the delegation cwd or replaceable by others is refused and not run', () => {
      const lab = newLab();
      const inWork = join(lab.work, 'agy');
      writeFileSync(
        inWork,
        `#!/bin/sh\necho run >> "${lab.dir}/agy-calls.log"\n${printing('1.5.31')}\n`
      );
      chmodSync(inWork, 0o755);
      expect(dialog(RECORDED, { agyBin: inWork }, lab)).toMatch(
        /^reject the agy executable \S+ is inside the delegation cwd/
      );
      const agy = fakeAgy(lab, printing('1.5.31'));
      chmodSync(agy, 0o775);
      expect(dialog(RECORDED, { agyBin: agy }, lab)).toMatch(
        /^reject the agy executable's file is group or world writable/
      );
      chmodSync(agy, 0o757);
      expect(dialog(RECORDED, { agyBin: agy }, lab)).toMatch(
        /^reject the agy executable's file is group or world writable/
      );
      chmodSync(agy, 0o755);
      chmodSync(lab.bin, 0o777);
      expect(dialog(RECORDED, { agyBin: agy }, lab)).toMatch(
        /^reject the agy executable's directory is group or world writable/
      );
      chmodSync(lab.bin, 0o755);
      expect(labFile(lab, 'agy-calls.log')).toBe('');
      // A link inside the workspace to a trusted file outside it is checked (and run) as that file.
      const link = join(lab.work, 'agy-link');
      symlinkSync(agy, link);
      expect(dialog(RECORDED, { agyBin: link }, lab)).toBe(`answer 1 tool ${TOOL}`);
      expect(labFile(lab, 'agy-calls.log')).toBe('--version\n');
    });

    test('a hanging agy --version is cut at HERDR_DELEGATE_AGY_VERSION_SECONDS with its whole process group', () => {
      const lab = newLab();
      const childPid = join(lab.dir, 'child.pid');
      const slow = fakeAgy(
        lab,
        `/bin/sleep 30 &\necho $! > "${childPid}"\n/bin/sleep 6\n${printing('1.5.31')}`
      );
      const t0 = Date.now();
      const out = dialog(
        RECORDED,
        { agyBin: slow, env: { HERDR_DELEGATE_AGY_VERSION_SECONDS: '1' } },
        lab
      );
      expect(out).toMatch(/^reject `\/\S+\/agy --version` did not finish in time/);
      expect(Date.now() - t0).toBeLessThan(5000);
      const pid = Number(labFile(lab, 'child.pid').trim());
      expect(pid).toBeGreaterThan(0);
      expect(alive(pid)).toBe(false);
    });

    test('agy --version runs only for an unboxed screen that matched; the boxed layout is unchanged', () => {
      const lab = newLab();
      const agy = fakeAgy(lab, printing('9.9.9'));
      expect(dialog(BOXED_SCREEN, { agyBin: agy }, lab)).toBe('answer 1 tool update_steps');
      expect(dialog(BOXED_SCREEN, { agyBin: null }, lab)).toBe('answer 1 tool update_steps');
      expect(dialog(BOXED_SCREEN, { agyBin: agy, persist: true }, lab)).toBe(
        'answer 3 tool update_steps'
      );
      expect(dialog(mutate(I_OPT1, '> 1. Yes'), { agyBin: agy }, lab)).toMatch(/^reject option 1/);
      expect(dialog(mutate(I_RULE, null), { agyBin: agy }, lab)).toMatch(/^reject /);
      expect(labFile(lab, 'agy-calls.log')).toBe('');
      expect(dialog(RECORDED, { agyBin: agy }, lab)).toMatch(/^reject installed agy is 9\.9\.9/);
      expect(labFile(lab, 'agy-calls.log')).toBe('--version\n');
    });
  });

  describe('agy-dialog.py: the running executable (--agy-pid)', () => {
    test('the executable of the terminal process is resolved and run (a running /bin/sleep)', () => {
      const lab = newLab();
      withSleeper((pid) => {
        const out = dialog(RECORDED, { agyBin: null, agyPid: String(pid) }, lab);
        // /bin/sleep --version: macOS exits 1, GNU prints its own banner.
        expect(out).toMatch(/^reject `\/\S*sleep --version` (exited|printed)/);
        expect(dialog(RECORDED, { agyBin: '/bin/sleep', agyPid: String(pid) }, lab)).toMatch(
          /^reject `\/\S*sleep --version` (exited|printed)/
        );
      });
    });

    test('AGY_BIN must be the running executable when a pid is given', () => {
      const lab = newLab();
      const agy = fakeAgy(lab, printing('1.5.31'));
      withSleeper((pid) => {
        expect(dialog(RECORDED, { agyBin: agy, agyPid: String(pid) }, lab)).toMatch(
          /^reject AGY_BIN \S+ is not the running agy executable \/\S*sleep/
        );
      });
      expect(labFile(lab, 'agy-calls.log')).toBe('');
    });

    test('a malformed or unknown pid is refused', () => {
      const lab = newLab();
      for (const pid of ['abc', '0', '-1', '12a', '1234567890', ' 1']) {
        expect(dialog(RECORDED, { agyBin: null, agyPid: pid }, lab)).toMatch(
          /^reject the terminal's process id .* is not a process id/
        );
      }
      expect(dialog(RECORDED, { agyBin: null, agyPid: '999999999' }, lab)).toMatch(
        /^reject the executable of the terminal's process 999999999 could not be resolved/
      );
    });
  });

  describe('agy-answer.sh on the unboxed layout (hc stub, fake agy)', () => {
    test('positive: presses enter (option 1) once and reports it', () => {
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

    test('agy on PATH is not used for the version gate', () => {
      const lab = newLab();
      fakeAgy(lab, printing('1.5.32'));
      const r = answer(lab, [], {}, `${lab.bin}:${lab.path}`);
      expect(r.code).toBe(5);
      expect(r.stdout).toContain(
        'the installed agy version is unknown (no terminal process id and no AGY_BIN)'
      );
      expect(labFile(lab, 'keys.txt')).toBe('');
      expect(labFile(lab, 'agy-calls.log')).toBe('');
    });

    test('the foreground pid from hc get --json gates on the running executable', () => {
      const lab = newLab();
      const agy = fakeAgy(lab, printing('1.5.31'));
      withSleeper((pid) => {
        writeFileSync(join(lab.dir, 'fgpid'), String(pid));
        const r = answer(lab);
        expect(r.code).toBe(5);
        expect(r.stdout).toMatch(
          /not-answered not auto-answerable: `\/\S*sleep --version` (exited|printed)/
        );
        const mismatch = answer(lab, [], { AGY_BIN: agy });
        expect(mismatch.code).toBe(5);
        expect(mismatch.stdout).toMatch(/AGY_BIN \S+ is not the running agy executable/);
      });
      for (const bad of ['"7"', '0', '-3', 'true', '1.5']) {
        writeFileSync(join(lab.dir, 'fgpid'), bad);
        const r = answer(lab, [], { AGY_BIN: agy });
        // Not an integer pid: ignored, AGY_BIN alone is checked.
        expect(r.code).toBe(0);
        rmSync(join(lab.dir, 'keys.txt'));
      }
      expect(labFile(lab, 'keys.txt')).toBe('');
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

    test('no agy, an empty AGY_BIN or an unusable AGY_BIN: exit 5, no keys', () => {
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
        expect(r.stdout).toContain('auto-answer is off for the unboxed agy layout');
      }
      expect(existsSync(agy)).toBe(true);
      expect(labFile(lab, 'keys.txt')).toBe('');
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

    test('boxed layout still answers with no agy on PATH (not version-gated)', () => {
      const lab = newLab(BOXED_SCREEN);
      const r = answer(lab);
      expect(r.code).toBe(0);
      expect(labFile(lab, 'keys.txt')).toBe('t2 enter\n');
    });
  });
});
