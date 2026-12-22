import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

// ---------------------------------------------------------------------------
// herdr-delegate launch judgment (#2110 item 12) and the trust contract
// warning (#2102). Measured on hc 0.1.23 (2026-12-22): a fresh child has no
// status for up to 2.5 s, and hc read can block for 25 s on a starting child.
//   - live without a status is "not reported yet" (exit 9 at its own bound),
//     never "exited" (exit 4 needs positive evidence);
//   - liveness is judged from an hc get taken after the screen search;
//   - agy still blocked at the bound: nothing sent, an exact manual command;
//   - `Result file:` prose is ignored next to a valid declaration;
//   - an unfilled trust contract section only warns.
// HC is a stub; HOME and CODEX_HOME are lab directories.
// HD_2110_SCRIPTS points the suite at another copy of the scripts (used to
// show that these tests fail on the previous version).
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SKILL = join(REPO_ROOT, '.claude/skills/herdr-delegate');
const SCRIPTS = process.env.HD_2110_SCRIPTS || join(SKILL, 'scripts');
const PYTHON3 = Bun.which('python3');
const BASE_PATH = `${PYTHON3 ? `${dirname(PYTHON3)}:` : ''}/usr/bin:/bin`;
const ID = { HC_TERMINAL_ID: 'tSELF' };
const WATCH_SEAMS = { HERDR_DELEGATE_POLL_SECONDS: '0', HERDR_DELEGATE_CONFIRM_SECONDS: '0' };

// Stub hc. State in $STUB_LAB: calls.log; templates.json; run.json;
// send-args.txt, send.json; get.<n>.json (the last one repeats) or get.<n>.rc
// (that exit code, no output); screen.cmd, run by hc read (it may replace
// get.<max>.json: a state change during a slow read).
const STUB = `#!/bin/sh
L="$STUB_LAB"
printf '%s\\n' "$*" >> "$L/calls.log"
cmd="$1"; shift
case "$cmd" in
  templates) cat "$L/templates.json"; exit 0 ;;
  get)
    n=$(cat "$L/n"); n=$((n + 1)); echo "$n" > "$L/n"
    max=$(cat "$L/max"); [ "$n" -gt "$max" ] && n="$max"
    [ -f "$L/get.$n.rc" ] && exit "$(cat "$L/get.$n.rc")"
    cat "$L/get.$n.json"; exit 0 ;;
  run) cat "$L/run.json"; exit 0 ;;
  send)
    for a in "$@"; do printf '%s\\n' "$a"; done > "$L/send-args.txt"
    cat "$L/send.json"; exit 0 ;;
  wait) exit 0 ;;
  read) [ -f "$L/screen.cmd" ] && sh "$L/screen.cmd"; exit 0 ;;
esac
echo "stub: unsupported $cmd" >&2
exit 64
`;

const HEAD = '# Brief\n\n## Resource isolation\n\nOwned: x\n\n## Report back\n\nuse the line\n';

type Get = Record<string, unknown> | number;

interface Lab {
  dir: string;
  stub: string;
  work: string;
  result: string;
}

interface Outcome {
  code: number;
  stdout: string;
  stderr: string;
}

let root = '';
let labN = 0;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-2110-')));
});

afterAll(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true });
  }
});

function newLab(gets: Get[], firstMessage?: { sent: boolean }): Lab {
  labN += 1;
  const dir = join(root, `lab${labN}`);
  mkdirSync(join(dir, 'work'), { recursive: true });
  mkdirSync(join(dir, 'codex-home'));
  mkdirSync(join(dir, 'state'), { mode: 0o700 });
  chmodSync(join(dir, 'state'), 0o700);
  const stub = join(dir, 'hc-stub');
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  writeFileSync(join(dir, 'templates.json'), '{"templates":[]}');
  writeFileSync(
    join(dir, 'run.json'),
    JSON.stringify({ address: 't9', first_message: firstMessage })
  );
  writeFileSync(join(dir, 'send.json'), '{"turn":0,"status":"idle"}');
  gets.forEach((g, i) => {
    if (typeof g === 'number') {
      writeFileSync(join(dir, `get.${i + 1}.rc`), String(g));
    } else {
      writeFileSync(join(dir, `get.${i + 1}.json`), JSON.stringify(g));
    }
  });
  writeFileSync(join(dir, 'max'), String(gets.length));
  writeFileSync(join(dir, 'n'), '0');
  return { dir, stub, work: join(dir, 'work'), result: join(dir, 'out', 'r.md') };
}

function get(state: string | null, fg: string | null, extra: Record<string, unknown> = {}): Get {
  return {
    address: 't9',
    state: 'live',
    turn: 0,
    exit_code: null,
    status: state === null ? null : { state, app: fg },
    foreground: fg === null ? null : { name: fg, cwd: '/w', pid: 1 },
    ...extra,
  };
}

const EXITED = get(null, null, { state: 'finished', exit_code: 2 });
const BLOCKED = get(null, 'agy', {
  status: { app: 'antigravity', kind: 'auth', msg: 'Sign in required', state: 'blocked' },
});

/** Writes the brief: valid head, one valid Result file line, then `raw`. */
function brief(lab: Lab, raw = '', name = 'brief.md'): string {
  const p = join(lab.dir, name);
  writeFileSync(p, `${HEAD}\nResult file: \`${lab.result}\`\n${raw}`);
  return p;
}

function labFile(lab: Lab, name: string): string {
  const p = join(lab.dir, name);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

const sends = (lab: Lab): number => labFile(lab, 'calls.log').match(/^send /gm)?.length ?? 0;

function labEnv(lab: Lab, extra: Record<string, string>): Record<string, string> {
  return {
    ...defined(
      envWithoutGit({
        alsoDrop: ['HC', 'HERDR_CORE', 'BASH_ENV', 'ENV', 'CDPATH', 'CODEX_HOME'],
        dropPrefixes: ['HC_', 'HERDR_DELEGATE_', 'OMCUSTOM_', 'AGY_', 'BASH_FUNC_', 'UV_'],
      })
    ),
    PATH: BASE_PATH,
    HOME: lab.dir,
    CODEX_HOME: join(lab.dir, 'codex-home'),
    HC: lab.stub,
    STUB_LAB: lab.dir,
    OMCUSTOM_STATE_DIR: join(lab.dir, 'state'),
    HERDR_DELEGATE_LAUNCH_GRACE_SECONDS: '0',
    HERDR_DELEGATE_IDLE_SECONDS: '0',
    HERDR_DELEGATE_REPORT_SECONDS: '0',
    ...extra,
  };
}

function spawn(lab: Lab, cmd: string[], extra: Record<string, string> = {}): Outcome {
  const proc = Bun.spawnSync(cmd, { cwd: lab.work, env: labEnv(lab, extra) });
  return {
    code: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

function launch(
  lab: Lab,
  briefPath: string,
  agent: string[],
  extra: Record<string, string> = {}
): Outcome {
  const args = ['--name', 'v', '--no-report', briefPath, ...agent];
  return spawn(lab, [join(SCRIPTS, 'hc-launch.sh'), ...args], extra);
}

function dispatch(lab: Lab, briefPath: string): Outcome {
  const args = ['--no-watch', '--no-report', 't9', briefPath];
  return spawn(lab, [join(SCRIPTS, 'hc-dispatch.sh'), ...args], ID);
}

/** The exact no-report task line of the scripts under test. */
function taskLine(lab: Lab, briefPath: string): string {
  const src = 'HERE="$1"; . "$1/hc-lib.sh"; hd_task_line_noreport "$2"';
  return spawn(lab, ['/bin/bash', '-c', src, 'x', SCRIPTS, briefPath]).stdout;
}

describe('#2110 item 12: "not reported yet" is not "exited"', () => {
  const SENT = { sent: true };

  test('a late report within the bound: exit 0', () => {
    const lab = newLab([get(null, 'claude'), get(null, 'claude'), get('working', 'claude')], SENT);
    const r = launch(lab, brief(lab), ['claude'], { HERDR_DELEGATE_REPORT_SECONDS: '30' });
    expect({ code: r.code, err: r.stderr }).toEqual({ code: 0, err: '' });
    // Ended by the report, not by the bound: one hc get per observation.
    expect(labFile(lab, 'n').trim()).toBe('3');
  });

  test('the default bound is longer than the launch grace (four unreported answers): exit 0', () => {
    const none = get(null, 'claude');
    const lab = newLab([none, none, none, none, none, get('idle', 'claude')], SENT);
    const r = launch(lab, brief(lab), ['claude'], { HERDR_DELEGATE_REPORT_SECONDS: 'bad' });
    expect(r.code).toBe(0);
    expect(readFileSync(join(SCRIPTS, 'hc-launch.sh'), 'utf8')).toMatch(
      /hd_seam "\$\{HERDR_DELEGATE_REPORT_SECONDS:-\}" 15\)/
    );
  }, 30_000);

  test.each([
    ['first_message.sent=true', true],
    ['the task line in the launched argv', false],
  ])('never reports, delivery proof %s: exit 9, not 4', (proof, hcSaysSent) => {
    const lab = newLab([get(null, 'claude')], hcSaysSent ? SENT : undefined);
    const b = brief(lab);
    if (!hcSaysSent) {
      const fg = { name: 'claude', cwd: '/w', pid: 1, argv: ['claude', taskLine(lab, b)] };
      writeFileSync(
        join(lab.dir, 'get.1.json'),
        JSON.stringify(get(null, 'claude', { foreground: fg }))
      );
    }
    const r = launch(lab, b, ['claude'], { HERDR_DELEGATE_REPORT_SECONDS: '1' });
    expect(r.code).toBe(9);
    expect(r.stderr).toContain(proof);
    expect(r.stderr).toMatch(/not reported a status within 1 s/);
    expect(r.stderr).toMatch(/may (already )?be working/);
    expect(r.stderr).toMatch(/hc read t9/);
    expect(r.stderr).toMatch(/do not resend/i);
    expect(r.stderr).toMatch(/do not kill it yet/i);
    expect(r.stderr).not.toMatch(/launch failed|no longer the foreground|hc kill/);
  });

  test('agy seen idle, then live without a status and agy in the foreground: exit 9, one send', () => {
    const lab = newLab([get('idle', 'agy'), get(null, 'agy')]);
    const r = launch(lab, brief(lab), ['agy']);
    expect(r.code).toBe(9);
    expect(sends(lab)).toBe(1);
    expect(r.stderr).not.toMatch(/launch failed/);
  });

  test('hc get fails after an unreported answer: exit 9, neither accepted nor "exited"', () => {
    const lab = newLab([get(null, 'claude'), 2], SENT);
    const r = launch(lab, brief(lab), ['claude'], { HERDR_DELEGATE_REPORT_SECONDS: '1' });
    expect(r.code).toBe(9);
  });

  test.each([
    ['finished', EXITED, /has exited \(state finished, exit_code 2\)/],
    ['gone', 3, /no longer exists/],
  ])('%s while waiting for the first report: exit 4', (_name, last, why) => {
    const lab = newLab([get(null, 'claude'), last], SENT);
    const r = launch(lab, brief(lab), ['claude'], { HERDR_DELEGATE_REPORT_SECONDS: '10' });
    expect(r.code).toBe(4);
    expect(r.stderr).toMatch(why);
  });

  test('status error while waiting for the first report: exit 5', () => {
    const lab = newLab([get(null, 'claude'), get('error', 'claude')], SENT);
    const r = launch(lab, brief(lab), ['claude'], { HERDR_DELEGATE_REPORT_SECONDS: '10' });
    expect(r.code).toBe(5);
    expect(r.stderr).toMatch(/reports status error/);
  });

  test('delivery proof from the screen, never reports: exit 9 naming that proof', () => {
    const lab = newLab([get(null, null)]);
    const b = brief(lab);
    writeFileSync(join(lab.dir, 'screen.cmd'), `printf '%s\\n' '${b}'\n`);
    const r = launch(lab, b, ['claude']);
    expect(r.code).toBe(9);
    expect(r.stderr).toMatch(/Delivery proof: the brief path on the screen/);
    expect(r.stderr).not.toMatch(/launch failed/);
  });

  test('the first hc get after sent=true says not found, twice: exit 4', () => {
    const lab = newLab([3], SENT);
    const r = launch(lab, brief(lab), ['claude']);
    expect(r.code).toBe(4);
    expect(labFile(lab, 'n').trim()).toBe('2'); // confirmed once
    expect(r.stderr).toMatch(/terminal t9 no longer exists/);
    expect(r.stdout).not.toMatch(/collect/);
  });

  test('not found right after the argv proof: exit 4', () => {
    const lab = newLab([get('working', 'claude'), 3]);
    const b = brief(lab);
    const fg = { name: 'claude', cwd: '/w', pid: 1, argv: ['claude', taskLine(lab, b)] };
    writeFileSync(
      join(lab.dir, 'get.1.json'),
      JSON.stringify(get('working', 'claude', { foreground: fg }))
    );
    expect(launch(lab, b, ['claude']).code).toBe(4);
  });

  test('not found once, then live: exit 0 (the confirmation decides)', () => {
    const lab = newLab([3, get('working', 'claude')], SENT);
    expect(launch(lab, brief(lab), ['claude']).code).toBe(0);
  });

  test.each([
    ['hc get fails', [2]],
    ['not found once, then hc get fails', [3, 2]],
  ])('%s: not evidence of an exit, a warning and exit 0', (_name, gets) => {
    const lab = newLab(gets, SENT);
    const r = launch(lab, brief(lab), ['claude']);
    expect(r.code).toBe(0);
    expect(r.stderr).toMatch(/could not be read .*liveness not checked/);
  });

  test('the agent was seen, then a shell is in the foreground: exit 4', () => {
    const lab = newLab([get('idle', 'agy'), get(null, 'zsh')]);
    const r = launch(lab, brief(lab), ['agy'], { HERDR_DELEGATE_REPORT_SECONDS: '30' });
    expect(r.code).toBe(4);
    expect(labFile(lab, 'n').trim()).toBe('2'); // at once, not at the bound
    expect(r.stderr).toMatch(/no longer the foreground program of t9 \(.*foreground zsh\)/);
  });

  test('never seen as an agent and a shell in the foreground at the bound: exit 4', () => {
    const lab = newLab([get(null, 'zsh')], SENT);
    const r = launch(lab, brief(lab), ['claude'], { HERDR_DELEGATE_REPORT_SECONDS: '1' });
    expect(r.code).toBe(4);
  });
});

describe('#2110 item 12: liveness comes from an hc get taken after the screen search', () => {
  // hc read prints the brief path (delivery proof) while the state changes.
  function slowRead(lab: Lab, b: string, after: Get): void {
    writeFileSync(join(lab.dir, 'after.json'), JSON.stringify(after));
    writeFileSync(
      join(lab.dir, 'screen.cmd'),
      `cp "$STUB_LAB/after.json" "$STUB_LAB/get.1.json"\nprintf '%s\\n' '${b}'\n`
    );
  }

  test('unreported before the read, done after it: exit 0', () => {
    const lab = newLab([get(null, null)]);
    const b = brief(lab);
    slowRead(lab, b, get('done', 'claude'));
    const r = launch(lab, b, ['claude']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/last observed status of t9: done/);
  });

  test('working before the read, exited during it: exit 4', () => {
    const lab = newLab([get('working', 'claude')]);
    const b = brief(lab);
    slowRead(lab, b, EXITED);
    const r = launch(lab, b, ['claude']);
    expect(r.code).toBe(4);
    expect(r.stderr).toMatch(/has exited/);
  });
});

describe('#2110 item 12: agy still blocked at the bound', () => {
  test('exit 9, nothing sent, and the printed manual command sends exactly the task line', () => {
    const lab = newLab([BLOCKED]);
    const b = brief(lab, '', "브리프 it's $HOME `x`.md");
    const r = launch(lab, b, ['agy'], {
      HERDR_DELEGATE_IDLE_SECONDS: '1',
      LC_ALL: 'en_US.UTF-8',
    });
    expect(r.code).toBe(9);
    expect(sends(lab)).toBe(0);
    expect(r.stderr).toMatch(/^hc-launch: the task line was NOT sent: /m);
    expect(r.stderr).not.toMatch(/may still be typed|sending is not confirmed/);
    expect(r.stderr).toMatch(/last status blocked, kind auth, msg Sign in required/);
    expect(r.stderr).toMatch(/dialog.*a person answers it/);
    expect(r.stderr).toMatch(/empty input box/);
    const cmd = /^hc-launch: {3}(\S.* send t9 .*)$/m.exec(r.stderr)?.[1] ?? '';
    expect(cmd).not.toBe('');
    expect(cmd).not.toContain('--force');
    // ASCII only, so no locale can garble it when it is copied.
    expect(cmd).toMatch(/^[\x20-\x7e]+$/);
    expect(spawn(lab, ['/bin/bash', '-c', cmd]).code).toBe(0);
    expect(labFile(lab, 'send-args.txt')).toBe(`t9\n${taskLine(lab, b)}\n`);
  });

  test('report mode: the printed manual command carries the report line of this launch', () => {
    const lab = newLab([BLOCKED]);
    const b = brief(lab, '', '브리프 one.md');
    const args = ['--name', 'v', b, 'agy'];
    const utf8 = { ...ID, LC_ALL: 'en_US.UTF-8' };
    const r = spawn(lab, [join(SCRIPTS, 'hc-launch.sh'), ...args], utf8);
    expect(r.code).toBe(9);
    const cmd = /^hc-launch: {3}(\S.* send t9 .*)$/m.exec(r.stderr)?.[1] ?? '';
    expect(cmd).toMatch(/^[\x20-\x7e]+$/);
    expect(spawn(lab, ['/bin/bash', '-c', cmd], utf8).code).toBe(0);
    const token = /report token ([0-9a-f]{32}) /.exec(r.stdout)?.[1] ?? 'none';
    const sent = labFile(lab, 'send-args.txt');
    expect(sent).toStartWith(`t9\nRead "${b}" and carry out`);
    expect(sent).toContain(`/hc-report.sh --token ${token} `);
  });

  test('a transient blocked status is still tolerated: exit 0, one send', () => {
    const lab = newLab([BLOCKED, get('idle', 'agy')]);
    const r = launch(lab, brief(lab), ['agy'], { HERDR_DELEGATE_IDLE_SECONDS: '30' });
    expect(r.code).toBe(0);
    expect(sends(lab)).toBe(1);
  });

  test('not idle for another reason (working): exit 9 without a manual send command', () => {
    const lab = newLab([get('working', 'agy')]);
    const r = launch(lab, brief(lab), ['agy']);
    expect(r.code).toBe(9);
    expect(sends(lab)).toBe(0);
    expect(r.stderr).not.toMatch(/ send t9 /);
    expect(r.stderr).toMatch(/^hc-launch: the task line was NOT sent: /m);
    expect(r.stderr).not.toMatch(/may still be typed/);
  });
});

// Verbatim from raw-c/accidental-refusal (measurement of 2026-12-22).
const MEASURED =
  '- Result file: the output of the first and last command (at most 6 lines), then the last line `HERDR_STATUS=done`.';

describe('#2110 item 12: a further Result file line is ignored only when it is clearly prose', () => {
  // What follows "Result file:" next to one valid declaration.
  const PROSE_CASES = [
    MEASURED.replace('- Result file:', ''),
    ' a table of every finding, then the status line.',
    ' pass and/or fail per row, n/a allowed',
    ' columns id, verdict (PASS or FAIL), evidence - since v1.2, e.g. "short" text...',
    ' same file(s) as above \u2014 nothing else',
    ' 첫 줄에는 요약, 마지막 줄에는 `HERDR_STATUS=done`을 적습니다.',
    '\ta short table per item',
    '\u00a0the final list of rows',
  ];
  const REFUSED_CASES = [
    // Nothing, or too little to be a sentence.
    '',
    '   ',
    ' two',
    ' two words',
    // A path in first place, with every kind of blank before it.
    ' `out/two.md`',
    ' `/abs/two.md',
    ' "two.md"',
    " 'two.md'",
    ' /abs/two.md',
    ' ~/two.md',
    './two.md',
    ' out/two.md',
    ' two.md',
    '\t/abs/two.md',
    '\t`out/two.md`',
    '\t~/two.md',
    '\t./two.md',
    '\u00a0/abs/two.md',
    '\u00a0out/two.md',
    '\u3000two.md',
    '\u200b/abs/two.md for the second table',
    // A path later in the line.
    ' write to\t/abs/two.md',
    ' written to /abs/two.md',
    ' written to `~/two.md`.',
    ' the second one (./two.md)',
    ' see ["../two.md"] for details',
    ' the second goes to out/two.md',
    ' the second goes to out/two',
    ' the second goes to two.md',
    ' the second goes to .hidden here',
    ' the second goes into .. as before',
    ' the second goes to $OUT',
    ' the second goes to C:\\out\\two',
    ' the second goes to \uff0fabs\uff0ftwo\uff0emd',
    ' the second is at https://example.test/two',
    ' 표는 한글.md 파일에 적습니다',
    ' 표는 `결과/둘`에 적습니다',
    // Not clearly a sentence: refused, because in doubt a path may be lost.
    ' `two.md` holds the second table',
    ' 2 tables and one list',
    ' (second) table goes here too',
    ' columns with pass/fail per row',
  ];

  function strict(lab: Lab, rest: string): Outcome {
    const src = '. "$1/hc-lib.sh"; hd_brief_result_files "$2" strict';
    const b = brief(lab, `Result file:${rest}\n`);
    return spawn(lab, ['/bin/bash', '-c', src, 'x', SCRIPTS, b]);
  }

  test.each(PROSE_CASES.map((c) => [c]))('ignored with a warning: %j', (rest) => {
    const lab = readyLab();
    const r = strict(lab, rest);
    expect({ code: r.code, out: r.stdout }).toEqual({ code: 0, out: `${lab.result}\n` });
    expect(r.stderr.match(/^WARNING ignored a line/gm)?.length).toBe(1);
  });

  test.each(REFUSED_CASES.map((c) => [c]))('refused: %j', (rest) => {
    const r = strict(readyLab(), rest);
    expect({ code: r.code, out: r.stdout }).toEqual({ code: 1, out: '' });
    expect(r.stderr).toMatch(/^malformed Result file declaration/);
  });
});

// Both scripts read the brief through the same hc-lib.sh functions.
const SCRIPT_CASES: [string, (lab: Lab, b: string) => Outcome][] = [
  ['hc-launch.sh', (lab, b) => launch(lab, b, ['claude'])],
  ['hc-dispatch.sh', (lab, b) => dispatch(lab, b)],
];
const readyLab = (): Lab => newLab([get('idle', 'claude')], { sent: true });

describe.each(SCRIPT_CASES)('#2110 item 12: strict Result file lines, %s', (_script, call) => {
  const PROSE = '- Result file: a table of every finding, then the status line.';

  test('prose after a valid declaration: one warning with the line, accepted', () => {
    const lab = readyLab();
    const r = call(lab, brief(lab, `${PROSE}\n`));
    expect(r.code).toBe(0);
    expect(r.stderr.match(/WARNING/g)?.length).toBe(1);
    expect(r.stderr).toContain(PROSE);
    expect(r.stdout.match(/ {3}result file: .*/g)).toEqual([`   result file: ${lab.result}`]);
  });

  test('prose before the valid declaration: accepted, the valid path stays primary', () => {
    const lab = readyLab();
    const p = join(lab.dir, 'brief.md');
    writeFileSync(p, `${HEAD}\n${PROSE}\nResult file: \`${lab.result}\`\n`);
    const r = call(lab, p);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain(PROSE);
  });

  test('the real refused line of the 2026-12-22 measurement: warned about and ignored', () => {
    const lab = readyLab();
    const r = call(lab, brief(lab, `${MEASURED}\n`));
    expect(r.code).toBe(0);
    expect(r.stderr).toContain('WARNING ignored a line that starts with Result file:');
    expect(r.stderr).toContain(MEASURED);
  });

  test.each([
    ['a plain relative path', 'Result file: out/two.md'],
    ['a tab before an absolute path', 'Result file:\t/abs/two.md'],
    ['nothing after the colon', '- Result file:'],
  ])('%s next to a valid declaration: refused, no hc call', (_name, line) => {
    const lab = readyLab();
    const r = call(lab, brief(lab, `${line}\n`));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('malformed Result file declaration');
    expect(r.stderr).toContain(line.replace('\t', '?'));
    expect(labFile(lab, 'calls.log')).toBe('');
  });

  test('prose and no valid declaration: refused', () => {
    const lab = readyLab();
    const p = join(lab.dir, 'brief.md');
    writeFileSync(p, `${HEAD}\n${PROSE}\n`);
    const r = call(lab, p);
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('malformed Result file declaration');
    expect(labFile(lab, 'calls.log')).toBe('');
  });

  test('a repeated valid path: refused', () => {
    const lab = readyLab();
    const r = call(lab, brief(lab, `Result file: \`${lab.result}\` again\n`));
    expect(r.code).toBe(2);
    expect(r.stderr).toContain('is named twice');
  });
});

describe('printed commands survive copying (non-ASCII paths, UTF-8 locale)', () => {
  test('hc-dispatch.sh --no-watch: the printed watcher command is ASCII and runs as copied', () => {
    const lab = readyLab();
    lab.work = join(lab.dir, '작업 폴더');
    mkdirSync(lab.work);
    lab.result = join(lab.dir, '결과 폴더', '한글.md');
    const args = ['--no-watch', '--no-report', 't9', brief(lab)];
    const utf8 = { ...ID, LC_ALL: 'en_US.UTF-8' };
    const r = spawn(lab, [join(SCRIPTS, 'hc-dispatch.sh'), ...args], utf8);
    expect(r.code).toBe(0);
    const cmd = /every word is quoted\): (.*)$/m.exec(r.stdout)?.[1] ?? '';
    expect(cmd).toMatch(/^[\x20-\x7e]+$/);
    // Every word arrives intact: compare the argv, then run the real watcher.
    const argv = spawn(lab, ['/bin/bash', '-c', `printf '%s\\n' ${cmd}`], utf8).stdout.split('\n');
    expect(argv[0]).toBe(join(SCRIPTS, 'hc-watch.sh'));
    expect(argv[argv.indexOf('--cwd') + 1]).toBe(lab.work);
    expect(argv.at(-2)).toBe(lab.result);
    writeFileSync(join(lab.dir, 'get.1.json'), JSON.stringify(get('done', 'claude', { turn: 1 })));
    const w = spawn(lab, ['/bin/bash', '-c', cmd], { ...utf8, ...WATCH_SEAMS });
    expect({ code: w.code, err: w.stderr }).toEqual({ code: 0, err: '' });
    expect(w.stdout).toContain(lab.result);
  });

  test('hd_quote_cmd and hd_results_cmd accept zero arguments under set -u', () => {
    const src = 'set -u; HERE=/s; . "$1/hc-lib.sh"; hd_quote_cmd; hd_results_cmd; echo " ok"';
    const r = spawn(readyLab(), ['/bin/bash', '-c', src, 'x', SCRIPTS]);
    expect(r).toEqual({ code: 0, stdout: '/s/hc-watch.sh --results-only ok\n', stderr: '' });
  });

  test('hd_quote_cmd is the only place in the scripts that uses printf %q', () => {
    const uses = readdirSync(SCRIPTS).flatMap((f) =>
      readFileSync(join(SCRIPTS, f), 'utf8')
        .split('\n')
        .filter((l) => l.includes('%q') && !l.trimStart().startsWith('#'))
        .map((l) => `${f}: ${l.trim()}`)
    );
    expect(uses.length).toBe(1);
    expect(uses[0]).toStartWith('hc-lib.sh: ');
  });

  test('a non-ASCII result path under a UTF-8 locale: ASCII only, and it scans that path', () => {
    const lab = readyLab();
    lab.result = join(lab.dir, '결과 폴더', '한글.md');
    const r = launch(lab, brief(lab), ['claude'], { LC_ALL: 'en_US.UTF-8' });
    expect(r.code).toBe(0);
    const cmds = [...r.stdout.matchAll(/: (\S*hc-watch\.sh --results-only .*)$/gm)].map(
      (m) => m[1]
    );
    expect(cmds.length).toBe(2);
    for (const cmd of cmds) {
      expect(cmd).toMatch(/^[\x20-\x7e]+$/);
      const scan = spawn(lab, ['/bin/bash', '-c', cmd ?? ''], { LC_ALL: 'en_US.UTF-8' });
      expect(scan.code).toBe(0);
      expect(scan.stdout).toContain(`MISSING`);
      expect(scan.stdout).toContain(lab.result);
    }
  });
});

test('SKILL.md: exit 6 names the agy send whose status changed', () => {
  const skill = readFileSync(join(SKILL, 'SKILL.md'), 'utf8');
  expect(skill).toMatch(/6 \(task NOT sent: [^)]*agy `hc send` found the status changed[^)]*\)/);
});

describe.each(SCRIPT_CASES)('#2102: trust contract warning, %s', (_script, call) => {
  const HEADING = '## Trust contract (security reviews)';
  const FILLED = '- In scope: files\n- Out of scope: shells\n- Cost of a miss: x\n';
  const contractWarnings = (r: Outcome): string[] =>
    r.stderr.split('\n').filter((l) => /WARNING.*trust contract/i.test(l));

  test.each([
    ['no heading', ''],
    ['a filled section', `\n${HEADING}\n\n${FILLED}\n## Constraints\n\n- {{later section}}\n`],
    ['the heading in a comment', `\n<!--\n${HEADING}\n-->\n`],
    ['the heading in a code fence', `\n\`\`\`\n${HEADING}\n\`\`\`\n`],
    ['{{ only inside a code fence', `\n${HEADING}\n\n${FILLED}\n\`\`\`\n{{x}}\n\`\`\`\n`],
  ])('%s: no warning', (_name, raw) => {
    const lab = readyLab();
    const r = call(lab, brief(lab, raw));
    expect(r.code).toBe(0);
    expect(contractWarnings(r)).toEqual([]);
  });

  test.each([
    ['nothing before the next heading', `\n${HEADING}\n\n## Constraints\n\n- text\n`],
    ['only a comment', `\n${HEADING}\n\n<!-- fill every line -->\n`],
    ['the end of the file', `\n${HEADING}`],
  ])('an empty section (%s): one warning, not blocked', (_name, raw) => {
    const lab = readyLab();
    const r = call(lab, brief(lab, raw));
    expect(r.code).toBe(0);
    const w = contractWarnings(r);
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/empty/);
    expect(w[0]).toMatch(/in scope.*out of scope.*cost of a miss.*release criterion/i);
  });

  test('{{ under a ### heading of the section: one warning', () => {
    const lab = readyLab();
    const r = call(lab, brief(lab, `\n${HEADING}\n\n${FILLED}\n### Notes\n\n- Budget: {{n}}\n`));
    expect(r.code).toBe(0);
    expect(contractWarnings(r).length).toBe(1);
    expect(contractWarnings(r)[0]).toContain('Budget');
  });

  test('the section as shipped in prompt-template.md: one warning naming the unfilled lines', () => {
    const tpl = readFileSync(join(SKILL, 'prompt-template.md'), 'utf8');
    const section = tpl.slice(tpl.indexOf(HEADING), tpl.indexOf('## Constraints'));
    expect(section).toContain('{{');
    const lab = readyLab();
    const partly = section.replace(/^(- In scope[^:]*:).*$/m, '$1 the child writes files');
    const r = call(lab, brief(lab, `\n${partly}`));
    expect(r.code).toBe(0);
    const w = contractWarnings(r);
    expect(w.length).toBe(1);
    expect(w[0]).toContain('Out of scope');
    expect(w[0]).toContain('Cost of a miss');
    expect(w[0]).toContain('Release criterion');
    expect(w[0]).not.toContain('In scope');
    // No second, general placeholder warning for the same lines.
    expect(r.stderr.match(/WARNING/g)?.length).toBe(1);
  });
});
