import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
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
import { dirname, join, resolve } from 'node:path';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

// ---------------------------------------------------------------------------
// herdr-delegate launch path (hc-launch.sh, hc-lib.sh):
//   #2086       agy/antigravity are launched without the task line, then the
//               task line is typed once with hc send --if idle;
//   #2096 (1)   a delivery proof (screen match included) counts only while
//               the child is live with an agent in the foreground;
//   #2096 (3)   the codex pre-check finds a TOML parser without installing
//               anything (python3.1x on PATH; never uv, never an
//               interpreter inside the cwd or its git root);
//   #2095       an existing Result file: --no-report refuses, report warns;
//   #2092       the "next" guidance ends with the hc kill / hc rm step.
// HC is a stub; HOME and CODEX_HOME are lab directories.
// HD_2086_SCRIPTS points the suite at another copy of the scripts (used to
// show that these tests fail on the previous version).
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPTS =
  process.env.HD_2086_SCRIPTS || join(REPO_ROOT, '.claude/skills/herdr-delegate', 'scripts');
const PYTHON3 = Bun.which('python3');
const BASE_PATH = `${PYTHON3 ? `${dirname(PYTHON3)}:` : ''}/usr/bin:/bin`;
const SYS_PY = '/usr/bin/python3';
const ID = { HC_TERMINAL_ID: 'tSELF' };

// Stub hc. State in $STUB_LAB: calls.log; templates.json; run.json/run.rc;
// run-args.txt; send-args.txt, send.json, send.rc;
// term/<t>/get.<n>.json (the last one repeats); term/<t>/screen.cmd.
const STUB = `#!/bin/sh
L="$STUB_LAB"
printf '%s\\n' "$*" >> "$L/calls.log"
cmd="$1"; shift
last=""
for a in "$@"; do last="$a"; done
case "$cmd" in
  templates) cat "$L/templates.json"; exit 0 ;;
  ls) echo '{"terminals":[]}'; exit 0 ;;
  get)
    d="$L/term/$last"
    [ -d "$d" ] || exit 3
    n=$(cat "$d/n" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$d/n"
    max=$(cat "$d/max"); [ "$n" -gt "$max" ] && n="$max"
    cat "$d/get.$n.json"
    exit 0 ;;
  run)
    for a in "$@"; do printf '%s\\n' "$a"; done > "$L/run-args.txt"
    [ -f "$L/run.json" ] && cat "$L/run.json"
    exit "$(cat "$L/run.rc" 2>/dev/null || echo 0)" ;;
  send)
    for a in "$@"; do printf '%s\\n' "$a"; done > "$L/send-args.txt"
    [ -f "$L/send.json" ] && cat "$L/send.json"
    exit "$(cat "$L/send.rc" 2>/dev/null || echo 0)" ;;
  read)
    [ -f "$L/term/$last/screen.cmd" ] && sh "$L/term/$last/screen.cmd"
    exit 0 ;;
esac
echo "stub: unsupported $cmd" >&2
exit 64
`;

interface Lab {
  dir: string;
  stub: string;
  work: string;
  state: string;
  codex: string;
  bin: string;
}

let root = '';
let labN = 0;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-2086-')));
});

afterAll(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true });
  }
});

function newLab(): Lab {
  labN += 1;
  const dir = join(root, `lab${labN}`);
  const state = join(dir, 'state');
  mkdirSync(join(dir, 'term'), { recursive: true });
  mkdirSync(join(dir, 'work'));
  mkdirSync(join(dir, 'bin'));
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o700);
  const codex = join(dir, 'codex-home');
  mkdirSync(codex);
  const stub = join(dir, 'hc-stub');
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  writeFileSync(join(dir, 'templates.json'), JSON.stringify({ templates: [] }));
  writeFileSync(join(dir, 'run.json'), JSON.stringify({ address: 't9' }));
  return { dir, stub, work: join(dir, 'work'), state, codex, bin: join(dir, 'bin') };
}

const LIVE = {
  address: 't9',
  state: 'live',
  turn: 0,
  exit_code: null,
  cwd: '/w',
  foreground: { name: 'agy', cwd: '/w', pid: 1 },
  status: { state: 'idle', app: 'agy' },
};
// What hc get shows after agy 1.5.31 exits 2 on the positional prompt:
// the terminal finished, no foreground argv, no agent status.
const EXITED = {
  address: 't9',
  state: 'finished',
  turn: 0,
  exit_code: 2,
  cwd: '/w',
  status: null,
};

function term(lab: Lab, gets: Record<string, unknown>[], screenCmd?: string): void {
  const d = join(lab.dir, 'term', 't9');
  mkdirSync(d, { recursive: true });
  gets.forEach((g, i) => {
    writeFileSync(join(d, `get.${i + 1}.json`), JSON.stringify(g));
  });
  writeFileSync(join(d, 'max'), String(gets.length));
  writeFileSync(join(d, 'n'), '0');
  if (screenCmd !== undefined) {
    writeFileSync(join(d, 'screen.cmd'), screenCmd);
  }
}

const GOOD_BRIEF =
  '# Brief\n\n## Resource isolation\n\nOwned: x\n\n## Report back\n\nuse the line\n';

function brief(lab: Lab, result?: string): string {
  const p = join(lab.dir, 'brief.md');
  writeFileSync(p, result ? `${GOOD_BRIEF}\nResult file: \`${result}\`\n` : GOOD_BRIEF);
  return p;
}

function labFile(lab: Lab, name: string): string {
  const p = join(lab.dir, name);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

function lines(lab: Lab, name: string): string[] {
  return labFile(lab, name).replace(/\n$/, '').split('\n');
}

function run(lab: Lab, script: string, args: string[], extra: Record<string, string> = {}) {
  const inherited = defined(
    envWithoutGit({
      alsoDrop: ['HC', 'HERDR_CORE', 'BASH_ENV', 'ENV', 'CDPATH', 'CODEX_HOME'],
      dropPrefixes: ['HC_', 'HERDR_DELEGATE_', 'OMCUSTOM_', 'AGY_', 'BASH_FUNC_', 'UV_'],
    })
  );
  const env: Record<string, string> = {
    ...inherited,
    PATH: BASE_PATH,
    HOME: lab.dir,
    CODEX_HOME: lab.codex,
    HC: lab.stub,
    STUB_LAB: lab.dir,
    OMCUSTOM_STATE_DIR: lab.state,
    HERDR_DELEGATE_LAUNCH_GRACE_SECONDS: '0',
    HERDR_DELEGATE_IDLE_SECONDS: '0',
    HERDR_DELEGATE_REPORT_SECONDS: '0', // #2110: no 15 s wait for a missing status
    ...extra,
  };
  const codexHome = env.CODEX_HOME ?? '';
  if (!env.HOME?.startsWith(`${root}/`) || !codexHome.startsWith(`${root}/`)) {
    throw new Error('test isolation: HOME and CODEX_HOME must be lab directories');
  }
  const proc = Bun.spawnSync([join(SCRIPTS, script), ...args], { cwd: lab.work, env });
  return {
    code: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

const called = (lab: Lab, rx: RegExp) => rx.test(labFile(lab, 'calls.log'));

describe('#2086: agy is launched without the task line, then hc send --if idle once', () => {
  test('agy: no task in the hc run argv; the task line goes through one hc send --if idle', () => {
    const lab = newLab();
    term(lab, [LIVE]);
    const r = run(lab, 'hc-launch.sh', ['--name', 'agy-review-01', brief(lab), 'agy'], ID);
    expect(r.code).toBe(0);
    const args = lines(lab, 'run-args.txt');
    expect(args.slice(args.indexOf('--') + 1)).toEqual(['agy']);
    const send = lines(lab, 'send-args.txt');
    expect(send.slice(0, 4)).toEqual(['--json', '--if', 'idle', 't9']);
    expect(send).not.toContain('--force');
    expect(send[4]).toMatch(/^Read ".*brief\.md" and carry out the task/);
    expect(labFile(lab, 'calls.log').match(/^send /gm)?.length).toBe(1);
    expect(r.stdout).toMatch(/first_message\.sent=send/);
  });

  test('antigravity with a model option takes the same path; the model option is kept', () => {
    const lab = newLab();
    term(lab, [{ ...LIVE, status: { state: 'idle', app: 'antigravity' } }]);
    const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'antigravity', '-m', 'x1'], ID);
    expect(r.code).toBe(0);
    const args = lines(lab, 'run-args.txt');
    expect(args.slice(args.indexOf('--') + 1)).toEqual(['antigravity', '-m', 'x1']);
    expect(called(lab, /^send --json --if idle t9 /m)).toBe(true);
  });

  test('agy that never becomes idle within the bound: exit 9, nothing sent', () => {
    const lab = newLab();
    term(lab, [{ ...LIVE, status: { state: 'working', app: 'agy' } }]);
    const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'agy'], ID);
    expect(r.code).toBe(9);
    expect(called(lab, /^send /m)).toBe(false);
    expect(r.stderr).toMatch(/did not become idle within 0 s/);
  });

  test('agy that exits before it is idle: exit 4, nothing sent', () => {
    const lab = newLab();
    term(lab, [EXITED]);
    const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'agy'], ID);
    expect(r.code).toBe(4);
    expect(called(lab, /^send /m)).toBe(false);
    expect(r.stderr).toMatch(/exited before the task line was sent: .*exit_code 2/);
  });

  // Measured (agy 1.5.32, hc 0.1.23): right after hc run a live terminal can
  // have no status and no foreground yet; then blocked (auth, no dialog); then idle.
  const NOT_READY = {
    address: 't9',
    state: 'live',
    turn: 0,
    exit_code: null,
    cwd: '/w',
    status: null,
  };
  const AUTH = {
    ...LIVE,
    foreground: { argv: ['agy'], name: 'agy', cwd: '/w', pid: 1 },
    status: { app: 'antigravity', kind: 'auth', msg: 'Sign in required', state: 'blocked' },
  };

  /** Lists lab.work in the lab's agy settings, so the trust pre-check (#2118) has nothing to warn about. */
  function trustFolder(lab: Lab): void {
    const dir = join(lab.dir, '.gemini', 'antigravity-cli');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ trustedWorkspaces: [lab.work] }));
  }

  test('live with no status/foreground, then blocked(auth), then idle: one send, exit 0', () => {
    const lab = newLab();
    trustFolder(lab);
    term(lab, [NOT_READY, AUTH, { ...LIVE, status: { state: 'idle', app: 'antigravity' } }]);
    const r = run(
      lab,
      'hc-launch.sh',
      ['--name', 'agy-secreview-01', '--no-report', brief(lab, join(lab.dir, 'o', 'r.md')), 'agy'],
      {
        HERDR_DELEGATE_IDLE_SECONDS: '10',
      }
    );
    expect({ code: r.code, err: r.stderr }).toEqual({ code: 0, err: '' });
    expect(labFile(lab, 'calls.log').match(/^send /gm)?.length).toBe(1);
    expect(called(lab, /^send --json --if idle t9 /m)).toBe(true);
    expect(r.stdout).toMatch(/first_message\.sent=send/);
    expect(r.stdout).not.toMatch(/no longer the foreground program/);
  });

  test('live with no foreground until the bound: exit 9, nothing sent, not "exited"', () => {
    const lab = newLab();
    term(lab, [NOT_READY]);
    const r = run(
      lab,
      'hc-launch.sh',
      ['--name', 'v', '--no-report', brief(lab, join(lab.dir, 'o', 'r.md')), 'agy'],
      {
        HERDR_DELEGATE_IDLE_SECONDS: '2',
      }
    );
    expect(r.code).toBe(9);
    expect(called(lab, /^send /m)).toBe(false);
    expect(r.stderr).toMatch(/did not become idle within 2 s/);
    expect(r.stderr).toMatch(/live but has not reported its agent yet/);
    expect(r.stderr).not.toMatch(/exited before the task line was sent/);
  });

  test('a shell foreground after the agent was seen still counts as exited (exit 4)', () => {
    const lab = newLab();
    term(lab, [
      { ...LIVE, status: { state: 'working', app: 'agy' } },
      { ...LIVE, foreground: { name: 'zsh', cwd: '/w', pid: 2 }, status: null },
    ]);
    const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'agy'], {
      ...ID,
      HERDR_DELEGATE_IDLE_SECONDS: '10',
    });
    expect(r.code).toBe(4);
    expect(called(lab, /^send /m)).toBe(false);
  });

  test('hc send exit 10 (status changed): exit 6, never resent or forced', () => {
    const lab = newLab();
    term(lab, [LIVE]);
    writeFileSync(join(lab.dir, 'send.rc'), '10');
    const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'agy'], ID);
    expect(r.code).toBe(6);
    expect(labFile(lab, 'calls.log').match(/^send /gm)?.length).toBe(1);
    expect(labFile(lab, 'calls.log')).not.toMatch(/--force/);
  });

  test('agy exits right after the send: exit 4, not a successful launch', () => {
    const lab = newLab();
    term(lab, [LIVE, EXITED]);
    const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'agy'], ID);
    expect(r.code).toBe(4);
    expect(r.stderr).toMatch(/launch failed: terminal t9 has exited/);
  });

  test('gemini keeps the argv prompt (no evidence that it rejects one)', () => {
    const lab = newLab();
    term(lab, [{ ...LIVE, foreground: { name: 'gemini', cwd: '/w', pid: 1, argv: ['gemini'] } }]);
    run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'gemini'], ID);
    const args = lines(lab, 'run-args.txt');
    expect(args.slice(args.indexOf('--') + 1)[1]).toMatch(/^Read "/);
    expect(called(lab, /^send /m)).toBe(false);
  });

  test('-i and -p are still refused for agy (allowlist unchanged)', () => {
    for (const flag of ['-i', '-p']) {
      const lab = newLab();
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'agy', flag, 'x'], ID);
      expect(r.code).toBe(1);
      expect(called(lab, /^run /m)).toBe(false);
    }
  });
});

describe('#2096 item 1: a screen match is not delivery when the child exited', () => {
  // The exact false positive: the brief path is on the screen only inside the
  // agent's error message, and the terminal has exited (exit 2).
  const ERROR_SCREEN = `b="$(tail -n 1 "$STUB_LAB/run-args.txt" | sed -n 's/^Read "\\([^"]*\\)".*/\\1/p')"
printf '%s\\n' "Error: unexpected argument \\"Read \\\\\\"$b\\\\\\" and carry out the task in it exactly\\""
echo "Prompts are read only from -p/--print, -i/--prompt-interactive, or stdin, so this argument would have been ignored."
`;

  test('--no-report: brief path only in an error message + terminal exited -> exit 4, not 0', () => {
    const lab = newLab();
    term(lab, [EXITED], ERROR_SCREEN);
    const b = brief(lab, join(lab.dir, 'out', 'r.md'));
    const r = run(lab, 'hc-launch.sh', ['--name', 'v', '--no-report', b, 'claude']);
    expect(r.stdout).toMatch(/unexpected argument/); // the screen really holds the path
    expect(r.code).toBe(4);
    expect(r.stdout).not.toMatch(/treated as sent/);
    expect(r.stderr).toMatch(
      /launch failed: terminal t9 has exited \(state finished, exit_code 2\)/
    );
  });

  test('screen match while the agent left the foreground (shell, no status): exit 4', () => {
    const lab = newLab();
    term(
      lab,
      [{ ...LIVE, status: null, foreground: { name: 'zsh', cwd: '/w', pid: 2 } }],
      ERROR_SCREEN
    );
    const b = brief(lab, join(lab.dir, 'out', 'r.md'));
    const r = run(lab, 'hc-launch.sh', ['--name', 'v', '--no-report', b, 'claude']);
    expect(r.code).toBe(4);
    expect(r.stderr).toMatch(/no longer the foreground program/);
  });

  test('status error after a first_message.sent=true launch: exit 5', () => {
    const lab = newLab();
    writeFileSync(
      join(lab.dir, 'run.json'),
      JSON.stringify({ address: 't9', first_message: { sent: true } })
    );
    term(lab, [{ ...LIVE, status: { state: 'error', app: 'claude' } }]);
    const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab), 'claude'], ID);
    expect(r.code).toBe(5);
    expect(r.stderr).toMatch(/reports status error/);
  });

  test('positive control: screen match with a live agent is still accepted', () => {
    const lab = newLab();
    term(lab, [{ ...LIVE, status: { state: 'working', app: 'claude' } }], ERROR_SCREEN);
    const b = brief(lab, join(lab.dir, 'out', 'r.md'));
    const r = run(lab, 'hc-launch.sh', ['--name', 'v', '--no-report', b, 'claude']);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/treated as sent/);
  });
});

describe('#2095: an existing Result file', () => {
  test('--no-report refuses with exit 2 and names the -02 suffix; nothing launched', () => {
    const lab = newLab();
    term(lab, [LIVE]);
    const res = join(lab.dir, 'r.md');
    writeFileSync(res, 'old result\n');
    const r = run(lab, 'hc-launch.sh', ['--name', 'v', '--no-report', brief(lab, res), 'claude']);
    expect(r.code).toBe(2);
    expect(r.stderr).toMatch(/already exists: .*r\.md/);
    expect(r.stderr).toMatch(/-02/);
    expect(called(lab, /^run /m)).toBe(false);
    expect(readFileSync(res, 'utf8')).toBe('old result\n');
  });

  test('--no-report --allow-existing-result: warns and launches', () => {
    const lab = newLab();
    term(lab, [{ ...LIVE, status: { state: 'working', app: 'claude' } }]);
    const res = join(lab.dir, 'r.md');
    writeFileSync(res, 'old\n');
    const r = run(lab, 'hc-launch.sh', [
      '--name',
      'v',
      '--no-report',
      '--allow-existing-result',
      brief(lab, res),
      'claude',
    ]);
    expect(r.stderr).toMatch(/WARNING the brief's result file already exists/);
    expect(called(lab, /^run /m)).toBe(true);
  });

  test('report mode only warns (still launches)', () => {
    const lab = newLab();
    term(lab, [{ ...LIVE, status: { state: 'working', app: 'claude' } }]);
    const res = join(lab.dir, 'r.md');
    writeFileSync(res, 'old\n');
    const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab, res), 'claude'], ID);
    expect(r.stderr).toMatch(/WARNING the brief's result file already exists/);
    expect(called(lab, /^run /m)).toBe(true);
  });

  test('a missing result file gives no warning; the help text names the check', () => {
    const lab = newLab();
    term(lab, [{ ...LIVE, status: { state: 'working', app: 'claude' } }]);
    const r = run(lab, 'hc-launch.sh', [
      '--name',
      'v',
      '--no-report',
      brief(lab, join(lab.dir, 'new.md')),
      'claude',
    ]);
    expect(r.stderr).not.toMatch(/already exists/);
    const h = run(lab, 'hc-launch.sh', ['--help']);
    expect(h.stderr).toMatch(/--allow-existing-result/);
    expect(h.stderr).toMatch(/report mode only warns/);
  });
});

describe('#2092: the next guidance ends with the cleanup step', () => {
  for (const mode of ['report', 'no-report'] as const) {
    test(`${mode}: last stdout line is hc kill + hc rm + hc ls --all`, () => {
      const lab = newLab();
      term(lab, [{ ...LIVE, status: { state: 'working', app: 'claude' } }]);
      writeFileSync(
        join(lab.dir, 'run.json'),
        JSON.stringify({ address: 't9', first_message: { sent: true } })
      );
      const args =
        mode === 'report'
          ? ['--name', 'v', brief(lab), 'claude']
          : ['--name', 'v', '--no-report', brief(lab, join(lab.dir, 'o', 'r.md')), 'claude'];
      const r = run(lab, 'hc-launch.sh', args, mode === 'report' ? ID : {});
      expect(r.code).toBe(0);
      const out = r.stdout.trim().split('\n');
      const lastLine = out[out.length - 1];
      expect(lastLine).toMatch(/hc kill t9; hc rm t9/);
      expect(lastLine).toMatch(/hc ls --all/);
    });
  }
});

describe('#2096 item 3: codex pre-check TOML parser fallback', () => {
  const sysPyOk = existsSync(SYS_PY);
  const realPy = PYTHON3 ? realpathSync(PYTHON3) : '';
  const newPy = (() => {
    if (!realPy) return false;
    const p = Bun.spawnSync([realPy, '-I', '-c', 'import tomllib']);
    return p.exitCode === 0;
  })();
  const oldSys = (() => {
    if (!sysPyOk) return false;
    const p = Bun.spawnSync([SYS_PY, '-I', '-c', 'import tomllib']);
    return p.exitCode !== 0;
  })();

  function detect(lab: Lab, path: string) {
    return run(lab, 'hc-detect.sh', ['--codex', '--cwd', lab.work], { PATH: path });
  }

  test.skipIf(!oldSys)('python3 3.9 only: the existing warning stays', () => {
    const lab = newLab();
    const r = detect(lab, '/usr/bin:/bin');
    expect(r.stderr).toMatch(/needs python >= 3\.11 \(tomllib\)/);
    expect(r.stdout).not.toMatch(/codex pre-check \(read-only\)/);
  });

  test.skipIf(!oldSys || !newPy)('python3 3.9 + python3.12 on PATH: the check runs', () => {
    const lab = newLab();
    symlinkSync(realPy, join(lab.bin, 'python3.12'));
    const r = detect(lab, `${lab.bin}:/usr/bin:/bin`);
    expect(r.stderr).not.toMatch(/needs python >= 3\.11/);
    expect(r.stdout).toMatch(/codex pre-check \(read-only\): trusted=no/);
  });

  /** A python3.12 wrapper that leaves a marker file, then runs the real interpreter. */
  function wrapper(dir: string, marker: string): string {
    mkdirSync(dir, { recursive: true });
    const p = join(dir, 'python3.12');
    writeFileSync(p, `#!/bin/sh\n: > "${marker}"\nexec "${realPy}" "$@"\n`);
    chmodSync(p, 0o755);
    return p;
  }

  test.skipIf(!oldSys)(
    'security: uv and a planted .venv/bin/python in the cwd are never executed',
    () => {
      const lab = newLab();
      const marker = join(lab.dir, 'ran.txt');
      const venv = join(lab.work, '.venv', 'bin');
      mkdirSync(venv, { recursive: true });
      for (const n of ['python', 'python3', 'python3.12']) {
        writeFileSync(join(venv, n), `#!/bin/sh\n: > "${marker}"\nexit 0\n`);
        chmodSync(join(venv, n), 0o755);
      }
      writeFileSync(join(lab.bin, 'uv'), `#!/bin/sh\n: > "${marker}"\nexit 0\n`);
      chmodSync(join(lab.bin, 'uv'), 0o755);
      const r = run(lab, 'hc-detect.sh', ['--codex', '--cwd', lab.work], {
        PATH: `${lab.bin}:/usr/bin:/bin`,
        VIRTUAL_ENV: join(lab.work, '.venv'),
      });
      expect(existsSync(marker)).toBe(false);
      expect(r.stderr).toMatch(/needs python >= 3\.11 \(tomllib\)/);
    }
  );

  test.skipIf(!oldSys || !newPy)(
    'security: a python3.12 planted inside the cwd (on PATH, absolute or relative) is never run',
    () => {
      const lab = newLab();
      const marker = join(lab.dir, 'ran.txt');
      wrapper(join(lab.work, 'bin'), marker);
      for (const path of [`${lab.work}/bin:/usr/bin:/bin`, 'bin:/usr/bin:/bin']) {
        const r = run(lab, 'hc-detect.sh', ['--codex', '--cwd', lab.work], { PATH: path });
        expect({ path, ran: existsSync(marker) }).toEqual({ path, ran: false });
        expect(r.stderr).toMatch(/needs python >= 3\.11 \(tomllib\)/);
      }
      const abs = run(lab, 'hc-detect.sh', ['--codex', '--cwd', lab.work], {
        PATH: `${lab.work}/bin:/usr/bin:/bin`,
      });
      expect(abs.stderr).toMatch(
        /skipped untrusted interpreter\(s\): python3\.12 \(inside the delegation cwd/
      );
      // Inside the git root but outside the cwd: also refused.
      const repo = join(lab.dir, 'repo');
      mkdirSync(join(repo, '.git'), { recursive: true });
      mkdirSync(join(repo, 'sub'));
      wrapper(join(repo, 'tools'), marker);
      run(lab, 'hc-detect.sh', ['--codex', '--cwd', join(repo, 'sub')], {
        PATH: `${join(repo, 'tools')}:/usr/bin:/bin`,
      });
      expect(existsSync(marker)).toBe(false);
    }
  );

  const caseInsensitive = (() => {
    const d = mkdtempSync(join(tmpdir(), 'hd-case-'));
    try {
      return existsSync(d.replace(/hd-case-/, 'HD-CASE-'));
    } finally {
      rmSync(d, { recursive: true, force: true });
    }
  })();

  test.skipIf(!oldSys || !newPy || !caseInsensitive)(
    'security: a cwd given in another letter case does not hide a candidate inside it',
    () => {
      const lab = newLab();
      const marker = join(lab.dir, 'ran.txt');
      wrapper(join(lab.work, 'bin'), marker);
      const casedCwd = join(lab.dir, 'WORK');
      const r = run(lab, 'hc-detect.sh', ['--codex', '--cwd', casedCwd], {
        PATH: `${lab.work}/bin:/usr/bin:/bin`,
      });
      expect(existsSync(marker)).toBe(false);
      expect(r.stderr).toMatch(/python3\.12 \(inside the delegation cwd/);
    }
  );

  test.skipIf(!oldSys || !newPy)(
    'security: an outside symlink into the cwd, or a cwd given through an alias, is refused too',
    () => {
      const lab = newLab();
      const marker = join(lab.dir, 'ran.txt');
      wrapper(join(lab.work, 'bin'), marker);
      symlinkSync(join(lab.work, 'bin'), join(lab.dir, 'outside-link'));
      symlinkSync(lab.work, join(lab.dir, 'work-alias'));
      for (const [cwd, path] of [
        [lab.work, `${join(lab.dir, 'outside-link')}:/usr/bin:/bin`],
        [join(lab.dir, 'work-alias'), `${lab.work}/bin:/usr/bin:/bin`],
      ] as const) {
        run(lab, 'hc-detect.sh', ['--codex', '--cwd', cwd], { PATH: path });
        expect({ cwd, ran: existsSync(marker) }).toEqual({ cwd, ran: false });
      }
    }
  );

  test.skipIf(!oldSys || !newPy)(
    'a candidate in a group-writable directory is skipped; the same file in a 0755 one is used',
    () => {
      const lab = newLab();
      const marker = join(lab.dir, 'ran.txt');
      const gw = join(lab.dir, 'gw-bin');
      wrapper(gw, marker);
      chmodSync(gw, 0o775);
      const r = run(lab, 'hc-detect.sh', ['--codex', '--cwd', lab.work], {
        PATH: `${gw}:/usr/bin:/bin`,
      });
      expect(existsSync(marker)).toBe(false);
      expect(r.stderr).toMatch(/python3\.12 \(directory is group or world writable\)/);
      chmodSync(gw, 0o755);
      const ok = run(lab, 'hc-detect.sh', ['--codex', '--cwd', lab.work], {
        PATH: `${gw}:/usr/bin:/bin`,
      });
      expect(existsSync(marker)).toBe(true);
      expect(ok.stdout).toMatch(/codex pre-check \(read-only\): trusted=no/);
    }
  );

  test('static: hc-lib.sh no longer runs uv for the pre-check', () => {
    const lib = readFileSync(join(SCRIPTS, 'hc-lib.sh'), 'utf8');
    const code = lib.split('\n').filter((l) => !/^\s*#/.test(l));
    expect(code.filter((l) => /\buv\s+run\b|command -v uv/.test(l))).toEqual([]);
  });
});
