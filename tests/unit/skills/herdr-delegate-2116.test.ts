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
// herdr-delegate #2116: a codex child stops at an approval prompt when its
// `Result file:` path is outside what a workspace-write sandbox can write.
// hc-launch.sh (and hc-dispatch.sh, from the hc get answer it already has)
// warns before the launch; it never blocks.
// HC is a stub; HOME, CODEX_HOME and TMPDIR are lab directories. On Linux the
// lab itself sits under /tmp, so the lab config sets exclude_slash_tmp unless
// a test is about /tmp.
// HD_2116_SCRIPTS points the suite at another copy of the scripts (used to
// show that these tests fail on the previous version).
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPTS =
  process.env.HD_2116_SCRIPTS || join(REPO_ROOT, '.claude/skills/herdr-delegate/scripts');
const PYTHON3 = Bun.which('python3');
const BASE_PATH = `${PYTHON3 ? `${dirname(PYTHON3)}:` : ''}/usr/bin:/bin`;
const HEAD = '# Brief\n\n## Resource isolation\n\nOwned: x\n\n## Report back\n\nuse the line\n';
const OUTSIDE = 'is outside what a workspace-write sandbox can write';
const UNDECIDED = 'cannot decide whether';

// Stub hc: calls.log, run.json, get.json, send.json in $STUB_LAB.
const STUB = `#!/bin/sh
L="$STUB_LAB"
printf '%s\\n' "$1" >> "$L/calls.log"
case "$1" in
  templates) echo '{"templates":[]}' ;;
  get) cat "$L/get.json" ;;
  run) cat "$L/run.json" ;;
  send) cat "$L/send.json" ;;
  wait|read) : ;;
  *) echo "stub: unsupported $1" >&2; exit 64 ;;
esac
`;

interface Lab {
  dir: string;
  /** The delegation cwd, `<dir>/job/repo`. */
  cwd: string;
  /** The sibling result folder of the issue, `<dir>/job/results`. */
  results: string;
  tmp: string;
  codex: string;
}

interface Outcome {
  code: number;
  stdout: string;
  stderr: string;
}

let root = '';
let labN = 0;

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-2116-')));
});

afterAll(() => {
  if (root) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** `[sandbox_workspace_write]` of the lab, with extra lines of that table. */
const box = (...lines: string[]) =>
  `[sandbox_workspace_write]\nnetwork_access = true\n${lines.join('\n')}\n`;
const NO_SLASH_TMP = 'exclude_slash_tmp = true';
const roots = (...paths: string[]) => `writable_roots = ${JSON.stringify(paths)}`;
const trust = (p: string) => `[projects."${p}"]\ntrust_level = "trusted"\n`;

/** Writes the global codex config: `top` keys first, then trust and the table. */
function config(lab: Lab, table = box(NO_SLASH_TMP), top = ''): void {
  writeFileSync(join(lab.codex, 'config.toml'), `${top}${trust(lab.cwd)}${table}`);
}

function newLab(): Lab {
  labN += 1;
  const dir = join(root, `lab${labN}`);
  const lab = {
    dir,
    cwd: join(dir, 'job', 'repo'),
    results: join(dir, 'job', 'results'),
    tmp: join(dir, 'tmpdir'),
    codex: join(dir, 'codex-home'),
  };
  for (const d of [lab.cwd, lab.tmp, lab.codex]) {
    mkdirSync(d, { recursive: true });
  }
  mkdirSync(join(dir, 'state'), { mode: 0o700 });
  writeFileSync(join(dir, 'hc-stub'), STUB);
  chmodSync(join(dir, 'hc-stub'), 0o755);
  writeFileSync(
    join(dir, 'run.json'),
    JSON.stringify({ address: 't9', first_message: { sent: true } })
  );
  writeFileSync(join(dir, 'send.json'), '{"turn":0,"status":"idle"}');
  terminal(lab, 'codex', ['codex', '--no-daemon']);
  config(lab);
  return lab;
}

/** What `hc get --json` answers: an idle terminal running `app`. */
function terminal(lab: Lab, app: string, argv: string[] | null, cwd: string = lab.cwd): void {
  const answer = {
    address: 't9',
    state: 'live',
    turn: 0,
    exit_code: null,
    status: { state: 'idle', app },
    foreground: { name: app, argv, cwd, pid: 1 },
  };
  writeFileSync(join(lab.dir, 'get.json'), JSON.stringify(answer));
}

function run(lab: Lab, argv: string[]): Outcome {
  const env: Record<string, string> = {
    ...defined(
      envWithoutGit({
        alsoDrop: ['HC', 'HERDR_CORE', 'BASH_ENV', 'ENV', 'CDPATH', 'CODEX_HOME'],
        dropPrefixes: ['HC_', 'HERDR_DELEGATE_', 'OMCUSTOM_', 'AGY_', 'BASH_FUNC_', 'UV_'],
      })
    ),
    PATH: BASE_PATH,
    HOME: lab.dir,
    TMPDIR: lab.tmp,
    CODEX_HOME: lab.codex,
    HC: join(lab.dir, 'hc-stub'),
    HC_TERMINAL_ID: 'tSELF',
    STUB_LAB: lab.dir,
    OMCUSTOM_STATE_DIR: join(lab.dir, 'state'),
    HERDR_DELEGATE_LAUNCH_GRACE_SECONDS: '0',
    HERDR_DELEGATE_REPORT_SECONDS: '0',
  };
  const proc = Bun.spawnSync(argv, { cwd: lab.cwd, env, timeout: 20000 });
  return { code: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

/** The codex pre-check alone (creates nothing, so any path can be named). */
function precheck(lab: Lab, ...results: string[]): Outcome {
  const script = '. "$0"; hd_codex_check lbl "$@"';
  return run(lab, ['/bin/bash', '-c', script, join(SCRIPTS, 'hc-lib.sh'), lab.cwd, ...results]);
}

function brief(lab: Lab, ...results: string[]): string {
  const p = join(lab.dir, 'brief.md');
  const lines = results.map((r) => `Result file: \`${r}\``).join('\n');
  writeFileSync(p, `${HEAD}\n${lines}\n`);
  return p;
}

function launch(lab: Lab, result: string, agent = ['codex', '--no-daemon']): Outcome {
  const args = ['--name', 'v', '--no-report', brief(lab, result), ...agent];
  return run(lab, [join(SCRIPTS, 'hc-launch.sh'), ...args]);
}

function dispatch(lab: Lab, result: string): Outcome {
  const args = ['--no-watch', '--no-report', 't9', brief(lab, result)];
  return run(lab, [join(SCRIPTS, 'hc-dispatch.sh'), ...args]);
}

/** Report mode: the brief may name no result file; paths can come as arguments. */
function dispatchReport(lab: Lab, inBrief: string[], args: string[]): Outcome {
  const argv = ['--no-watch', 't9', brief(lab, ...inBrief), ...args];
  return run(lab, [join(SCRIPTS, 'hc-dispatch.sh'), ...argv]);
}

/** The result-file location warnings of an outcome. */
function located(out: Outcome): string[] {
  return out.stderr
    .split('\n')
    .filter((l) => /WARNING codex: .*(result file|no path is writable)/.test(l));
}

function calls(lab: Lab, command: string): number {
  const p = join(lab.dir, 'calls.log');
  const log = existsSync(p) ? readFileSync(p, 'utf8') : '';
  return log.split('\n').filter((l) => l === command).length;
}

/** A launched child: exit 0 and exactly one hc run, warning or not. */
function expectLaunched(lab: Lab, out: Outcome): void {
  expect(out.code).toBe(0);
  expect(calls(lab, 'run')).toBe(1);
}

describe('#2116 Mode A: hc-launch.sh', () => {
  test('a result file inside --cwd: no warning', () => {
    const lab = newLab();
    const out = launch(lab, join(lab.cwd, 'out', 'r.md'));
    expectLaunched(lab, out);
    expect(out.stdout).toContain('codex pre-check (read-only)');
    expect(located(out)).toEqual([]);
  });

  test('a sibling result folder (the issue layout): path and remedy, still launched', () => {
    const lab = newLab();
    const result = join(lab.results, 'r.md');
    const out = launch(lab, result);
    expectLaunched(lab, out);
    const warnings = located(out);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`hc-launch: WARNING codex: result file ${result} ${OUTSIDE}`);
    expect(warnings[0]).toContain(
      `raise --cwd to a common parent of the work and result folders (${join(lab.dir, 'job')})`
    );
    expect(warnings[0]).toContain('put the result file under --cwd or a temp directory');
  });

  test('a result file under the temp directory: no warning', () => {
    const lab = newLab();
    const out = launch(lab, join(lab.tmp, 'r.md'));
    expectLaunched(lab, out);
    expect(located(out)).toEqual([]);
  });

  test('a non-codex agent: no codex pre-check and no warning', () => {
    const lab = newLab();
    terminal(lab, 'claude', ['claude']);
    const out = launch(lab, join(lab.results, 'r.md'), ['claude']);
    expectLaunched(lab, out);
    expect(out.stderr + out.stdout).not.toContain('codex');
  });
});

describe('#2116 writable set', () => {
  test('a prefix look-alike of --cwd is outside (compared by component)', () => {
    const lab = newLab();
    const result = `${lab.cwd}-old/r.md`;
    const warnings = located(precheck(lab, result));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`result file ${result} ${OUTSIDE}`);
  });

  test('one warning per outside path, none for the inside one', () => {
    const lab = newLab();
    const a = join(lab.results, 'a.md');
    const b = join(lab.results, 'b.md');
    const warnings = located(precheck(lab, a, join(lab.cwd, 'c.md'), b));
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain(a);
    expect(warnings[1]).toContain(b);
  });

  test('no result file given: no location warning', () => {
    const lab = newLab();
    const out = precheck(lab);
    expect(out.stdout).toContain('codex pre-check (read-only)');
    expect(located(out)).toEqual([]);
  });

  test('/tmp is writable unless exclude_slash_tmp', () => {
    const lab = newLab();
    const result = '/tmp/herdr-2116-no-such-dir/r.md';
    config(lab, box());
    expect(located(precheck(lab, result))).toEqual([]);
    config(lab);
    expect(located(precheck(lab, result))[0]).toContain(OUTSIDE);
  });

  test('$TMPDIR is writable unless exclude_tmpdir_env_var', () => {
    const lab = newLab();
    const result = join(lab.tmp, 'r.md');
    expect(located(precheck(lab, result))).toEqual([]);
    config(lab, box(NO_SLASH_TMP, 'exclude_tmpdir_env_var = true'));
    const warnings = located(precheck(lab, result));
    expect(warnings[0]).toContain(OUTSIDE);
    // No temp directory is left to offer as a remedy.
    expect(warnings[0]).not.toContain('or a temp directory');
  });

  test('the writable set names the temp directories only when one is writable', () => {
    const lab = newLab();
    const result = join(lab.results, 'r.md');
    // NO_SLASH_TMP leaves $TMPDIR writable.
    expect(located(precheck(lab, result))[0]).toContain('the temp directories');
    config(lab, box(NO_SLASH_TMP, 'exclude_tmpdir_env_var = true'));
    const warnings = located(precheck(lab, result));
    expect(warnings[0]).toContain(`${lab.cwd}, 0 configured writable_roots`);
    expect(warnings[0]).not.toContain('temp director');
  });

  test('a configured writable root covers its subtree only', () => {
    const lab = newLab();
    config(lab, box(NO_SLASH_TMP, roots(lab.results)));
    expect(located(precheck(lab, join(lab.results, 'deep', 'r.md')))).toEqual([]);
    const warnings = located(precheck(lab, `${lab.results}-2/r.md`));
    expect(warnings[0]).toContain('1 configured writable_roots');
  });

  test('a trusted project config overrides the global writable_roots', () => {
    const lab = newLab();
    const elsewhere = join(lab.dir, 'elsewhere');
    config(lab, box(NO_SLASH_TMP, roots(lab.results)));
    mkdirSync(join(lab.cwd, '.codex'));
    writeFileSync(join(lab.cwd, '.codex', 'config.toml'), box(roots(elsewhere)));
    expect(located(precheck(lab, join(elsewhere, 'r.md')))).toEqual([]);
    expect(located(precheck(lab, join(lab.results, 'r.md')))[0]).toContain(OUTSIDE);
  });

  test('an untrusted project config is ignored', () => {
    const lab = newLab();
    writeFileSync(join(lab.codex, 'config.toml'), box(NO_SLASH_TMP));
    mkdirSync(join(lab.cwd, '.codex'));
    writeFileSync(join(lab.cwd, '.codex', 'config.toml'), box(roots(lab.results)));
    expect(located(precheck(lab, join(lab.results, 'r.md')))[0]).toContain(OUTSIDE);
  });

  test('unusable writable_roots entries are not evaluated and never printed', () => {
    const lab = newLab();
    const entries = 'writable_roots = ["rel/SECRETROOT", "~/SECRETROOT", "/x\\u0000y", 7]';
    config(lab, box(NO_SLASH_TMP, entries));
    const out = precheck(lab, join(lab.results, 'r.md'));
    const warnings = located(out);
    expect(warnings[0]).toContain(OUTSIDE);
    expect(warnings[0]).toContain('4 writable_roots entries not evaluated');
    expect(out.stdout + out.stderr).not.toContain('SECRETROOT');
  });

  test('a symlink inside --cwd that leads outside is judged by its physical path', () => {
    const lab = newLab();
    mkdirSync(lab.results);
    symlinkSync(lab.results, join(lab.cwd, 'link'));
    const result = join(lab.cwd, 'link', 'r.md');
    const warnings = located(precheck(lab, result));
    expect(warnings[0]).toContain(
      `result file ${result} (physical path ${join(lab.results, 'r.md')}) ${OUTSIDE}`
    );
  });

  test('a symlink outside that leads into --cwd: no warning', () => {
    const lab = newLab();
    symlinkSync(lab.cwd, join(lab.dir, 'job', 'alias'));
    expect(located(precheck(lab, join(lab.dir, 'job', 'alias', 'r.md')))).toEqual([]);
  });

  test('a symlinked writable root is compared by its physical path', () => {
    const lab = newLab();
    mkdirSync(lab.results);
    const alias = join(lab.dir, 'root-alias');
    symlinkSync(lab.results, alias);
    config(lab, box(NO_SLASH_TMP, roots(alias)));
    expect(located(precheck(lab, join(lab.results, 'r.md')))).toEqual([]);
  });

  test('a symlink loop or a .. component cannot be decided: warned', () => {
    const lab = newLab();
    symlinkSync(join(lab.cwd, 'loop'), join(lab.cwd, 'loop'));
    for (const result of [join(lab.cwd, 'loop', 'r.md'), `${lab.cwd}/x/../r.md`]) {
      const warnings = located(precheck(lab, result));
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(`${UNDECIDED} the result file ${result} is writable`);
      expect(warnings[0]).toContain('Remedy: put the result file under --cwd');
    }
  });

  test('a common parent that is HOME or above is not offered as --cwd', () => {
    const lab = newLab();
    const warnings = located(precheck(lab, join(lab.dir, 'other', 'r.md')));
    expect(warnings[0]).toContain(`common parent ${lab.dir} is too broad to use as --cwd`);
    expect(warnings[0]).not.toContain('raise --cwd');
  });
});

describe('#2116 sandbox modes', () => {
  test('read-only: no path is writable, --cwd included', () => {
    const lab = newLab();
    config(lab, box(), 'sandbox_mode = "read-only"\n');
    const result = join(lab.cwd, 'r.md');
    const warnings = located(precheck(lab, result));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain('no path is writable');
    expect(warnings[0]).toContain(result);
  });

  test('danger-full-access: nothing to warn about', () => {
    const lab = newLab();
    config(lab, box(NO_SLASH_TMP), 'sandbox_mode = "danger-full-access"\n');
    expect(located(precheck(lab, join(lab.results, 'r.md')))).toEqual([]);
  });

  test('workspace-write is checked like the default', () => {
    const lab = newLab();
    config(lab, box(NO_SLASH_TMP), 'sandbox_mode = "workspace-write"\n');
    expect(located(precheck(lab, join(lab.results, 'r.md')))[0]).toContain(OUTSIDE);
  });

  test('an unrecognized sandbox_mode cannot be decided, and its text is not printed', () => {
    const lab = newLab();
    config(lab, box(NO_SLASH_TMP), 'sandbox_mode = "SECRETMODE"\n');
    const out = precheck(lab, join(lab.cwd, 'r.md'));
    expect(located(out)[0]).toContain('sandbox_mode is not a recognized value');
    expect(out.stdout + out.stderr).not.toContain('SECRETMODE');
  });
});

describe('#2116 a config that was not read', () => {
  const BROKEN: Record<string, (p: string) => void> = {
    'unreadable (a directory)': (p) => mkdirSync(p),
    'oversized (over 64 KiB)': (p) => writeFileSync(p, `#${'x'.repeat(70000)}\n`),
    unparsable: (p) => writeFileSync(p, 'not = = toml\n'),
  };
  for (const [name, make] of Object.entries(BROKEN)) {
    test(`${name}: outside --cwd cannot be decided, inside is quiet`, () => {
      const lab = newLab();
      const global = join(lab.codex, 'config.toml');
      rmSync(global);
      make(global);
      expect(located(precheck(lab, join(lab.cwd, 'r.md')))).toEqual([]);
      for (const result of [join(lab.results, 'r.md'), join(lab.tmp, 'r.md')]) {
        const warnings = located(precheck(lab, result));
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain(`${UNDECIDED} the result file ${result} is writable`);
        expect(warnings[0]).toContain('the codex config was not read');
      }
    });
  }

  test('a launch with an oversized config still launches', () => {
    const lab = newLab();
    writeFileSync(join(lab.codex, 'config.toml'), `#${'x'.repeat(70000)}\n`);
    const out = launch(lab, join(lab.results, 'r.md'));
    expectLaunched(lab, out);
    expect(located(out)[0]).toContain(UNDECIDED);
  });
});

describe('#2116 Mode B: hc-dispatch.sh', () => {
  test('a plain codex terminal: warned before the send, one hc get, still sent', () => {
    const lab = newLab();
    const result = join(lab.results, 'r.md');
    const out = dispatch(lab, result);
    expect(out.code).toBe(0);
    expect(calls(lab, 'send')).toBe(1);
    expect(calls(lab, 'get')).toBe(1);
    const warnings = located(out);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`hc-dispatch: WARNING codex: result file ${result} ${OUTSIDE}`);
    expect(warnings[0]).toContain('open the terminal in a common parent');
    // Only the location check runs: no trust, approval or summary output.
    expect(out.stdout).not.toContain('codex pre-check');
  });

  test("the terminal's working directory counts, not the dispatcher's", () => {
    const lab = newLab();
    mkdirSync(lab.results);
    terminal(lab, 'codex', ['codex', '--model', 'm', '--no-daemon'], lab.results);
    expect(located(dispatch(lab, join(lab.results, 'r.md')))).toEqual([]);
    expect(located(dispatch(lab, join(lab.cwd, 'r.md')))[0]).toContain(OUTSIDE);
  });

  test('other options or an unreadable command line: cannot decide', () => {
    for (const argv of [['codex', '--sandbox', 'read-only', '--no-daemon'], null]) {
      const lab = newLab();
      terminal(lab, 'codex', argv);
      const result = join(lab.cwd, 'r.md');
      const out = dispatch(lab, result);
      expect(out.code).toBe(0);
      const warnings = located(out);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(`${UNDECIDED} t9 can write the result file(s) ${result}`);
    }
  });

  test('an unknown working directory: cannot decide', () => {
    const lab = newLab();
    terminal(lab, 'codex', ['codex', '--no-daemon'], 'relative/dir');
    const warnings = located(dispatch(lab, join(lab.cwd, 'r.md')));
    expect(warnings[0]).toContain('its working directory could not be read');
  });

  test('a non-codex terminal: no warning', () => {
    const lab = newLab();
    terminal(lab, 'claude', ['claude']);
    const out = dispatch(lab, join(lab.results, 'r.md'));
    expect(out.code).toBe(0);
    expect(out.stderr).not.toContain('codex');
  });
});

describe('#2116 Mode B report mode: brief lines and result arguments', () => {
  test('a path given only as an argument is checked', () => {
    const lab = newLab();
    const result = join(lab.results, 'r.md');
    const out = dispatchReport(lab, [], [result]);
    expect(out.code).toBe(0);
    expect(calls(lab, 'send')).toBe(1);
    const warnings = located(out);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(`hc-dispatch: WARNING codex: result file ${result} ${OUTSIDE}`);
  });

  test('both sources are checked, a path named in both only once', () => {
    const lab = newLab();
    const a = join(lab.results, 'a.md');
    const b = join(lab.results, 'b.md');
    const warnings = located(dispatchReport(lab, [a], [a, b, join(lab.cwd, 'c.md')]));
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain(a);
    expect(warnings[1]).toContain(b);
  });

  test('a brief path is still checked when the argument is inside', () => {
    const lab = newLab();
    const outside = join(lab.results, 'a.md');
    const warnings = located(dispatchReport(lab, [outside], [join(lab.cwd, 'c.md')]));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(outside);
  });

  test('a relative argument is read from the dispatcher directory', () => {
    const lab = newLab();
    const out = dispatchReport(lab, [], ['out/r.md']);
    expect(out.code).toBe(0);
    expect(located(out)).toEqual([]);
  });
});
