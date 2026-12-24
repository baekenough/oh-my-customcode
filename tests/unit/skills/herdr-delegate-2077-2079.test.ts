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
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

// ---------------------------------------------------------------------------
// herdr-delegate #2077 / #2079 (options A + E):
//   hc-dispatch.sh --no-report   Mode B without a report: only the task line
//                                is sent, no token or mapping; the brief's
//                                result paths are checked before any hc call;
//   hc-watch.sh --results-only   read-only metadata scan of the result files
//                                (no hc call, no screen, no keys, no content);
//   hc-report.sh                 one send; a refusal of a blocked target
//                                (exit 9, empty stdout, one JSON object with
//                                error.kind "blocked") gets a fixed message,
//                                every other failure keeps "may have arrived";
//   hc-launch.sh                 both modes print the result paths and the
//                                collection rule; an agy child that reports a
//                                transient blocked before idle still gets the
//                                task line (host measurement, agy 1.5.32);
//   templates                    conditional report, HERDR_STATUS last line.
// HC is a stub; HOME and the state dir are lab directories.
// HD_2077_SCRIPTS points the suite at another copy of the scripts (used to
// show that these tests fail on the previous version).
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SKILL = join(REPO_ROOT, '.claude/skills/herdr-delegate');
const SCRIPTS = process.env.HD_2077_SCRIPTS || join(SKILL, 'scripts');
const PYTHON3 = Bun.which('python3');
const BASE_PATH = `${PYTHON3 ? `${dirname(PYTHON3)}:` : ''}/usr/bin:/bin`;
const SELF = 'tSELF';
const SLOW_TEST_MS = 30_000;

// Stub hc. State in $STUB_LAB: calls.log (one line per call);
// term/<t>/get.<n>.json (the last one repeats; no dir = not found, exit 3);
// send: the n-th call answers send.<n>.out / send.<n>.err / send.<n>.rc
// (fallback send.out / send.err / send.rc), records send-args.<n>.txt;
// run.json/run.rc; templates.json; wait.rc; read prints term/<t>/screen.txt.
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
    n=$(cat "$L/send.n" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$L/send.n"
    for a in "$@"; do printf '%s\\n' "$a"; done > "$L/send-args.$n.txt"
    f() { if [ -f "$L/send.$n.$1" ]; then cat "$L/send.$n.$1"; elif [ -f "$L/send.$1" ]; then cat "$L/send.$1"; fi; }
    f out
    f err >&2
    rc=$(f rc); exit "\${rc:-0}" ;;
  wait) exit "$(cat "$L/wait.rc" 2>/dev/null || echo 0)" ;;
  read)
    [ -f "$L/term/$last/screen.txt" ] && cat "$L/term/$last/screen.txt"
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
}

let root = '';
let labN = 0;
const LOCKED: string[] = [];

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-2077-')));
});

afterAll(() => {
  if (root) {
    // A test makes a directory unreadable; give access back before removing.
    for (const d of LOCKED) {
      chmodSync(d, 0o700);
    }
    rmSync(root, { recursive: true, force: true });
  }
});

function newLab(): Lab {
  labN += 1;
  const dir = join(root, `lab${labN}`);
  const state = join(dir, 'state');
  mkdirSync(join(dir, 'term'), { recursive: true });
  mkdirSync(join(dir, 'work'));
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o700);
  const stub = join(dir, 'hc-stub');
  writeFileSync(stub, STUB);
  chmodSync(stub, 0o755);
  writeFileSync(join(dir, 'templates.json'), JSON.stringify({ templates: [] }));
  return { dir, stub, work: join(dir, 'work'), state };
}

function getJson(over: Record<string, unknown> = {}): Record<string, unknown> {
  const status = (over.status as string | undefined) ?? 'idle';
  const app = (over.app as string | undefined) ?? 'codex';
  return {
    address: over.address ?? 't1',
    state: 'live',
    turn: over.turn ?? 0,
    exit_code: null,
    foreground: { name: app, cwd: '/w', pid: 1, argv: [app, '--no-daemon'] },
    status: over.statusObj ?? { state: status, app },
  };
}

function term(lab: Lab, t: string, gets: Record<string, unknown>[]): void {
  const d = join(lab.dir, 'term', t);
  mkdirSync(d, { recursive: true });
  gets.forEach((g, i) => {
    writeFileSync(join(d, `get.${i + 1}.json`), JSON.stringify(g));
  });
  writeFileSync(join(d, 'max'), String(gets.length));
  writeFileSync(join(d, 'n'), '0');
}

const HEAD = '# Brief\n\n## Resource isolation\n\nOwned: x\n\n## Report back\n\nsee the line\n';

function brief(lab: Lab, results: string[], name = 'brief.md', raw = ''): string {
  const p = join(lab.dir, name);
  writeFileSync(p, `${HEAD}\n${results.map((r) => `Result file: \`${r}\`\n`).join('')}${raw}`);
  return p;
}

function labFile(lab: Lab, name: string): string {
  const p = join(lab.dir, name);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

function sendCalls(lab: Lab): number {
  return (labFile(lab, 'calls.log').match(/^send /gm) ?? []).length;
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
    CODEX_HOME: join(lab.dir, 'codex-home'),
    HC: lab.stub,
    STUB_LAB: lab.dir,
    OMCUSTOM_STATE_DIR: lab.state,
    HERDR_DELEGATE_LAUNCH_GRACE_SECONDS: '0',
    HERDR_DELEGATE_IDLE_SECONDS: '0',
    HERDR_DELEGATE_CONFIRM_SECONDS: '0',
    HERDR_DELEGATE_POLL_SECONDS: '0',
    HERDR_DELEGATE_RETRY_SECONDS: '0',
    ...extra,
  };
  for (const k of Object.keys(env)) {
    if (env[k] === '\u0000unset') {
      delete env[k];
    }
  }
  if (!env.HOME?.startsWith(`${root}/`)) {
    throw new Error('test isolation: HOME must be a lab directory');
  }
  const proc = Bun.spawnSync([join(SCRIPTS, script), ...args], {
    cwd: lab.work,
    env,
    timeout: 20_000,
  });
  return {
    code: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
}

/** A report mapping for tSELF, made by the library itself; returns the token. */
function mapping(lab: Lab): string {
  const p = Bun.spawnSync(
    [
      '/bin/bash',
      '-c',
      'HERE="$1"; . "$1/hc-lib.sh"; hd_new_report_target tSELF',
      'x',
      realpathSync(SCRIPTS),
    ],
    { env: { PATH: BASE_PATH, HOME: lab.dir, OMCUSTOM_STATE_DIR: lab.state } }
  );
  const token = p.stdout.toString().trim();
  expect(token).toMatch(/^[0-9a-f]{32}$/);
  return token;
}

const BLOCKED_ERR =
  '{"error":{"hint":"typing would answer its dialog; read its screen first (hc read tSELF), or --force","kind":"blocked","message":"tSELF is blocked (permission)"}}\n';
const BLOCKED_MSG = 'the report target is blocked';
const MAYBE_MSG = 'it may have arrived';

type Setup = (
  dir: string,
  r1: string,
  r2: string
) => { results?: string[]; args?: string[]; raw?: string };
/** Result-path refusals shared by Mode B (dispatch) and Mode A (launch) with --no-report. */
const refusals: [string, boolean, Setup][] = [
  [
    'an existing result file',
    true,
    (d, _r1, r2) => {
      mkdirSync(join(d, 'out'));
      writeFileSync(r2, 'old');
      return {};
    },
  ],
  [
    'a dangling link at the result path',
    true,
    (d, r1) => {
      mkdirSync(join(d, 'out'));
      symlinkSync(join(d, 'nowhere'), r1);
      return {};
    },
  ],
  ['result-file arguments that differ from the brief', false, (_d, r1) => ({ args: [r1] })],
  ['result-file arguments in another order', false, (_d, r1, r2) => ({ args: [r2, r1] })],
  ['a path named twice', false, (_d, r1) => ({ results: [r1, r1] })],
  ['a brief without a Result file line', false, () => ({ results: [] })],
  [
    'a symlinked existing prefix',
    false,
    (d) => {
      mkdirSync(join(d, 'real'));
      symlinkSync(join(d, 'real'), join(d, 'via'));
      return { results: [join(d, 'via', 'sub', 'a.md')] };
    },
  ],
  ['a .. component', false, (d) => ({ results: [`${join(d, 'out')}/../x/a.md`] })],
  [
    'a relative first declaration before a valid one',
    false,
    (_d, r1) => ({ results: [], raw: `Result file: \`primary.md\`\nResult file: \`${r1}\`\n` }),
  ],
  [
    'a valid declaration followed by one without backticks',
    false,
    (_d, r1, r2) => ({ results: [r1], raw: `- Result file: ${r2}\n` }),
  ],
  ['an unclosed backtick', false, (_d, r1) => ({ results: [], raw: `Result file: \`${r1}\n` })],
];

describe.skipIf(!PYTHON3 || !existsSync('/bin/bash'))('herdr-delegate #2077/#2079', () => {
  describe('hc-report.sh: one send; a blocked refusal is told apart from other failures', () => {
    const cases: [string, string, string, string, number, 'blocked' | 'maybe' | 'sent'][] = [
      ['H1 blocked refusal (host measurement)', '9', '', BLOCKED_ERR, 1, 'blocked'],
      ['exit 9, other error kind', '9', '', '{"error":{"kind":"status_mismatch"}}', 1, 'maybe'],
      ['exit 9, blocked, but stdout not empty', '9', '{"x":1}', BLOCKED_ERR, 1, 'maybe'],
      ['blocked kind, but exit 1', '1', '', BLOCKED_ERR, 1, 'maybe'],
      ['exit 9, broken JSON', '9', '', '{"error":{"kind":"blocked"', 1, 'maybe'],
      ['exit 9, two JSON objects', '9', '', `${BLOCKED_ERR}${BLOCKED_ERR}`, 1, 'maybe'],
      ['exit 9, a JSON array', '9', '', `[${BLOCKED_ERR.trim()}]`, 1, 'maybe'],
      ['exit 9, error is a string', '9', '', '{"error":"blocked"}', 1, 'maybe'],
      ['exit 9, blocked, stdout one space', '9', ' ', BLOCKED_ERR, 1, 'maybe'],
      ['exit 9, blocked, stdout a tab', '9', '\t', BLOCKED_ERR, 1, 'maybe'],
      ['exit 9, blocked, stdout LF', '9', '\n', BLOCKED_ERR, 1, 'maybe'],
      ['exit 9, blocked, stdout CRLF', '9', '\r\n', BLOCKED_ERR, 1, 'maybe'],
      [
        'exit 9, duplicate kind keys',
        '9',
        '',
        '{"error":{"kind":"other","kind":"blocked"}}',
        1,
        'maybe',
      ],
      ['exit 9, a NaN in the object', '9', '', '{"error":{"kind":"blocked"},"n":NaN}', 1, 'maybe'],
      ['success', '0', '{"started":true,"status":"idle","turn":4}', '', 0, 'sent'],
    ];
    test.each(cases)('%s', (_name, rc, out, err, code, kind) => {
      const lab = newLab();
      const token = mapping(lab);
      writeFileSync(join(lab.dir, 'send.rc'), rc);
      writeFileSync(join(lab.dir, 'send.out'), out);
      writeFileSync(join(lab.dir, 'send.err'), err);
      const r = run(lab, 'hc-report.sh', ['--token', token, '/abs/r.md', '완료']);
      expect(r.code).toBe(code);
      expect(sendCalls(lab)).toBe(1);
      expect(labFile(lab, 'send-args.1.txt')).toBe(
        `${SELF}\n[herdr-delegate report] /abs/r.md - 완료\n`
      );
      expect(labFile(lab, 'calls.log')).not.toContain('--force');
      // hc's raw stderr (its hint mentions --force) is never printed.
      expect(r.stderr).not.toContain('typing would answer');
      expect(r.stdout).not.toContain('typing would answer');
      if (kind === 'blocked') {
        expect(r.stderr).toContain(BLOCKED_MSG);
        expect(r.stderr).toContain('hc typed nothing');
        expect(r.stderr).not.toContain(MAYBE_MSG);
      } else if (kind === 'maybe') {
        expect(r.stderr).toContain(MAYBE_MSG);
        expect(r.stderr).toContain(`exit ${rc}`);
        expect(r.stderr).not.toContain(BLOCKED_MSG);
      } else {
        expect(r.stdout).toContain('"started":true');
        expect(r.stderr).toBe('');
      }
    });

    test('the wrapper exit codes stay 0/1/2/8 and hc-report.sh has no --force in code', () => {
      const lab = newLab();
      const token = mapping(lab);
      expect(run(lab, 'hc-report.sh', ['--token', token, 'rel.md', 's']).code).toBe(2);
      expect(
        run(lab, 'hc-report.sh', ['--token', token, '/a.md', 's'], {
          OMCUSTOM_HERDR_ORCHESTRATION: 'off',
        }).code
      ).toBe(8);
      expect(run(lab, 'hc-report.sh', ['--token', 'f'.repeat(32), '/a.md', 's']).code).toBe(1);
      expect(sendCalls(lab)).toBe(0);
      const code = readFileSync(join(SCRIPTS, 'hc-report.sh'), 'utf8')
        .split('\n')
        .filter((l) => !/^\s*#/.test(l));
      expect(code.filter((l) => l.includes('--force'))).toEqual([]);
      // The real exit code is kept: no `if ! cmd; then ... $?` inversion.
      expect(code.join('\n')).not.toMatch(/if ! "\$HC_BIN" send/);
    });
  });

  describe('hc-watch.sh --results-only: read-only metadata scan', () => {
    function files(lab: Lab) {
      const d = join(lab.dir, 'res');
      mkdirSync(d);
      const ok = join(d, 'ok.md');
      writeFileSync(ok, 'SECRET-BODY-TEXT\nHERDR_STATUS=done\n');
      const empty = join(d, 'empty.md');
      writeFileSync(empty, '');
      const missing = join(d, 'missing.md');
      const sub = join(d, 'adir');
      mkdirSync(sub);
      const fifo = join(d, 'fifo');
      Bun.spawnSync(['/usr/bin/mkfifo', fifo]);
      const link = join(d, 'link.md');
      symlinkSync(ok, link);
      const spaced = join(d, 'with space $x.md');
      writeFileSync(spaced, 'y');
      const locked = join(d, 'locked');
      mkdirSync(locked);
      const inLocked = join(locked, 'r.md');
      writeFileSync(inLocked, 'z');
      chmodSync(locked, 0o000);
      LOCKED.push(locked);
      const viaLink = join(lab.dir, 'res-link');
      symlinkSync(d, viaLink);
      return { ok, empty, missing, sub, fifo, link, spaced, inLocked, viaLink };
    }

    test(
      'one line per path, no hc call even without hc, no content, exit 0',
      () => {
        const lab = newLab();
        const f = files(lab);
        const paths = [
          f.ok,
          f.empty,
          f.missing,
          f.sub,
          f.fifo,
          f.link,
          f.spaced,
          f.inLocked,
          join(f.viaLink, 'ok.md'),
        ];
        const r = run(lab, 'hc-watch.sh', ['--results-only', ...paths], {
          HC: join(lab.dir, 'no-such-hc'),
        });
        expect(r.code).toBe(0);
        const rows = r.stdout.split('\n').filter((l) => /^[A-Z]+ {2}/.test(l));
        expect(rows.length).toBe(paths.length);
        expect(rows[0]).toMatch(/^EXISTS {2}\d+ bytes {2}mtime \S+ \S+ {2}/);
        expect(rows[0]?.endsWith(f.ok)).toBe(true);
        expect(rows[1]).toMatch(/^EMPTY {2}0 bytes {2}mtime /);
        expect(rows[2]).toBe(`MISSING  ${f.missing}`);
        expect(rows[3]).toBe(`UNSAFE  not a regular file  ${f.sub}`);
        expect(rows[4]).toBe(`UNSAFE  not a regular file  ${f.fifo}`);
        expect(rows[5]).toBe(`UNSAFE  symlink  ${f.link}`);
        expect(rows[6]?.startsWith('EXISTS  1 bytes')).toBe(true);
        expect(rows[6]?.endsWith(f.spaced)).toBe(true);
        if (process.getuid?.() !== 0) {
          expect(rows[7]).toBe(`ERROR  EACCES  ${f.inLocked}`);
        }
        // A symlinked directory component is UNSAFE; the target's metadata is not printed.
        expect(rows[8]).toBe(
          `UNSAFE  a directory component is a symlink (name the physical path, pwd -P)  ${join(f.viaLink, 'ok.md')}`
        );
        expect(r.stdout).not.toContain('SECRET-BODY-TEXT');
        expect(r.stdout).not.toContain('HERDR_STATUS');
        expect(existsSync(join(lab.dir, 'calls.log'))).toBe(false);
        expect(readdirSync(lab.state)).toEqual([]);
      },
      SLOW_TEST_MS
    );

    test('a dangling parent link, a file as a directory, and a directory swapped for a link', () => {
      const lab = newLab();
      const real = join(lab.dir, 'real');
      mkdirSync(real);
      const ok = join(real, 'r.md');
      writeFileSync(ok, 'abc');
      symlinkSync(join(lab.dir, 'gone'), join(lab.dir, 'dangling'));
      const paths = [join(lab.dir, 'dangling', 'r.md'), join(ok, 'x.md'), ok];
      const r = run(lab, 'hc-watch.sh', ['--results-only', ...paths]);
      expect(r.code).toBe(0);
      const rows = r.stdout.split('\n').filter((l) => /^[A-Z]+ {2}/.test(l));
      expect(rows[0]).toBe(
        `UNSAFE  a directory component is a symlink (name the physical path, pwd -P)  ${paths[0]}`
      );
      expect(rows[1]).toBe(`UNSAFE  a directory component is not a directory  ${paths[1]}`);
      expect(rows[2]).toMatch(/^EXISTS {2}3 bytes /);
      // After the delegation the directory is replaced by a link to another place.
      const elsewhere = join(lab.dir, 'elsewhere');
      mkdirSync(elsewhere);
      writeFileSync(join(elsewhere, 'r.md'), 'planted');
      rmSync(real, { recursive: true });
      symlinkSync(elsewhere, real);
      const again = run(lab, 'hc-watch.sh', ['--results-only', ok]);
      expect(again.stdout).toContain(`UNSAFE  a directory component is a symlink`);
      expect(again.stdout).not.toContain('bytes');
    });

    test('a failing scan process: results-only exits 1; the watcher summary says so, keeps its exit', () => {
      const lab = newLab();
      const bin = join(lab.dir, 'pybin');
      mkdirSync(bin);
      // python3 that fails only for the scan program (it alone defines scan(p)).
      writeFileSync(
        join(bin, 'python3'),
        `#!/bin/sh\ncase "$*" in *"def scan(p)"*) exit 3 ;; esac\nexec ${PYTHON3} "$@"\n`
      );
      chmodSync(join(bin, 'python3'), 0o755);
      const a = join(lab.dir, 'a.md');
      writeFileSync(a, 'x');
      const r = run(lab, 'hc-watch.sh', ['--results-only', a], { PATH: `${bin}:${BASE_PATH}` });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('the result scan itself failed (exit 3)');
      expect(r.stdout).not.toContain('===== end results');
      term(lab, 't1', [getJson({ status: 'idle', turn: 3 })]);
      const w = run(lab, 'hc-watch.sh', ['t1', a], { PATH: `${bin}:${BASE_PATH}` });
      expect(w.code).toBe(0);
      expect(w.stdout).toContain('SCAN-FAILED  the result-file scan itself failed (exit 3)');
      expect(w.stdout).toContain('result   : stopped (idle) (exit 0)');
      // A per-path ERROR is not a scan failure.
      const ok = run(lab, 'hc-watch.sh', ['--results-only', a, 'relative-is-usage']);
      expect(ok.code).toBe(2);
    });

    test('a hard-linked file is UNSAFE; usage errors exit 2; disabled exits 8', () => {
      const lab = newLab();
      const a = join(lab.dir, 'a.md');
      writeFileSync(a, 'x');
      Bun.spawnSync(['/bin/ln', a, join(lab.dir, 'b.md')]);
      const r = run(lab, 'hc-watch.sh', ['--results-only', a]);
      expect(r.stdout).toContain(`UNSAFE  several hard links  ${a}`);
      expect(run(lab, 'hc-watch.sh', ['--results-only']).code).toBe(2);
      expect(run(lab, 'hc-watch.sh', ['--results-only', a, 'rel.md']).code).toBe(2);
      expect(
        run(lab, 'hc-watch.sh', ['--results-only', a], { OMCUSTOM_HERDR_ORCHESTRATION: 'off' }).code
      ).toBe(8);
      expect(existsSync(join(lab.dir, 'calls.log'))).toBe(false);
    });

    test('the watcher summary uses the same scan (EXISTS / MISSING / UNSAFE)', () => {
      const lab = newLab();
      term(lab, 't1', [getJson({ status: 'idle', turn: 3 })]);
      const ok = join(lab.dir, 'r1.md');
      writeFileSync(ok, 'abcde');
      const link = join(lab.dir, 'r3.md');
      symlinkSync(ok, link);
      const r = run(lab, 'hc-watch.sh', ['t1', ok, join(lab.dir, 'r2.md'), link]);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('EXISTS  5 bytes  mtime ');
      expect(r.stdout).toContain(`MISSING  ${join(lab.dir, 'r2.md')}`);
      expect(r.stdout).toContain(`UNSAFE  symlink  ${link}`);
    });
  });

  describe('hc-dispatch.sh --no-report', () => {
    function idleLab() {
      const lab = newLab();
      term(lab, 't1', [getJson({ status: 'idle', turn: 2 })]);
      writeFileSync(join(lab.dir, 'send.out'), '{"turn":2,"status":"idle"}');
      return lab;
    }

    test(
      'sends only the task line: no report command, token or mapping, even without a state dir',
      () => {
        const lab = idleLab();
        const r1 = join(lab.dir, 'out', 'primary.md');
        const r2 = join(lab.dir, 'out', "extra file 'q' $HOME.md");
        const b = brief(lab, [r1, r2]);
        writeFileSync(join(lab.dir, 'not-a-dir-file'), '');
        const r = run(lab, 'hc-dispatch.sh', ['--no-report', '--no-watch', 't1', b], {
          HC_TERMINAL_ID: SELF,
          OMCUSTOM_STATE_DIR: join(lab.dir, 'not-a-dir-file'),
        });
        expect({ code: r.code, err: r.stderr }).toEqual({ code: 0, err: '' });
        expect(sendCalls(lab)).toBe(1);
        const args = labFile(lab, 'send-args.1.txt').split('\n');
        expect(args.slice(0, 4)).toEqual(['--json', '--if', 'idle', 't1']);
        const line = args[4] ?? '';
        expect(line).toContain(`Read "${realpathSync(b)}"`);
        expect(line).toContain('Do not run any report command');
        expect(line).not.toContain('hc-report.sh');
        expect(line).not.toContain('--token');
        expect(readdirSync(lab.state)).toEqual([]);
        expect(existsSync(join(lab.dir, 'out'))).toBe(true);
        expect(r.stdout).toContain('report_to=none (--no-report)');
        expect(r.stdout).toContain('no token, no mapping file');
        expect(r.stdout).toContain(`result file: ${r1}`);
        expect(r.stdout).toContain(`result file: ${r2}`);
        expect(r.stdout).toContain('--results-only');
        expect(r.stdout).toContain('first turn after a dialog or question closes');
        // The --no-watch command is quoted word by word: bash reads back every path intact.
        const cmd = r.stdout.split('(every word is quoted): ')[1]?.split('\n')[0] ?? '';
        const words = Bun.spawnSync(['/bin/bash', '-c', `set -- ${cmd}; printf '%s\\n' "$@"`], {
          env: { PATH: BASE_PATH },
        })
          .stdout.toString()
          .split('\n');
        expect(words.slice(1, 9)).toEqual([
          't1',
          '--since-turn',
          '2',
          '--max-minutes',
          '180',
          '--cwd',
          realpathSync(lab.work),
          r1,
        ]);
        expect(words[9]).toBe(r2);
        // The results-only command is quoted the same way.
        const scan =
          r.stdout.split('check every pending result file now (read-only): ')[1]?.split('\n')[0] ??
          '';
        const scanWords = Bun.spawnSync(
          ['/bin/bash', '-c', `set -- ${scan}; printf '%s\\n' "$@"`],
          { env: { PATH: BASE_PATH } }
        )
          .stdout.toString()
          .split('\n');
        expect(scanWords.slice(1, 4)).toEqual(['--results-only', r1, r2]);
      },
      SLOW_TEST_MS
    );

    test.each(refusals)('refuses %s: exit 2 before any hc call or directory', (_n, made, setup) => {
      const lab = idleLab();
      const r1 = join(lab.dir, 'out', 'a.md');
      const r2 = join(lab.dir, 'out', 'b.md');
      const { results = [r1, r2], args = [], raw = '' } = setup(lab.dir, r1, r2);
      const b = brief(lab, results, 'brief.md', raw);
      const r = run(lab, 'hc-dispatch.sh', ['--no-report', '--no-watch', 't1', b, ...args], {
        HC_TERMINAL_ID: SELF,
      });
      expect(r.code).toBe(2);
      expect(existsSync(join(lab.dir, 'calls.log'))).toBe(false);
      expect(readdirSync(lab.state)).toEqual([]);
      // Nothing is created (the out directory exists only when the case made it).
      expect(existsSync(join(lab.dir, 'out'))).toBe(made);
      expect(existsSync(join(lab.dir, 'real', 'sub'))).toBe(false);
      expect(existsSync(join(lab.dir, 'x'))).toBe(false);
    });

    test('declarations inside comments and fences are ignored; report mode stays lenient', () => {
      const lab = idleLab();
      const r1 = join(lab.dir, 'out', 'a.md');
      const raw = '<!-- Result file: `rel.md` -->\n```\nResult file: not-a-path\n```\n';
      const b = brief(lab, [r1], 'brief.md', raw);
      const r = run(lab, 'hc-dispatch.sh', ['--no-report', '--no-watch', 't1', b], {
        HC_TERMINAL_ID: SELF,
      });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain(`result file: ${r1}`);
      const lenient = idleLab();
      const lb = brief(lenient, [], 'brief.md', 'Result file: `primary.md`\n');
      expect(
        run(lenient, 'hc-dispatch.sh', ['--no-watch', 't1', lb], { HC_TERMINAL_ID: SELF }).code
      ).toBe(0);
    });

    test('the matching result-file arguments are accepted', () => {
      const lab = idleLab();
      const r1 = join(lab.dir, 'out', 'a.md');
      const r2 = join(lab.dir, 'out', 'b.md');
      const b = brief(lab, [r1, r2]);
      const r = run(lab, 'hc-dispatch.sh', ['--no-report', '--no-watch', 't1', b, r1, r2], {
        HC_TERMINAL_ID: SELF,
      });
      expect(r.code).toBe(0);
      expect(sendCalls(lab)).toBe(1);
    });

    test('HC_TERMINAL_ID is still required; own, blocked and working terminals are refused', () => {
      const lab = newLab();
      const b = brief(lab, [join(lab.dir, 'out', 'a.md')]);
      expect(
        run(lab, 'hc-dispatch.sh', ['--no-report', '--no-watch', 't1', b], {
          HC_TERMINAL_ID: '\u0000unset',
        }).code
      ).toBe(2);
      term(lab, SELF, [getJson({ address: SELF })]);
      expect(
        run(lab, 'hc-dispatch.sh', ['--no-report', '--no-watch', SELF, b], {
          HC_TERMINAL_ID: SELF,
        }).code
      ).toBe(1);
      term(lab, 'tb', [getJson({ address: 'tb', status: 'blocked' })]);
      term(lab, 'tw', [getJson({ address: 'tw', status: 'working' })]);
      for (const t of ['tb', 'tw']) {
        expect(
          run(lab, 'hc-dispatch.sh', ['--no-report', '--no-watch', t, b], {
            HC_TERMINAL_ID: SELF,
          }).code
        ).toBe(1);
      }
      expect(sendCalls(lab)).toBe(0);
      expect(existsSync(join(lab.dir, 'out'))).toBe(false);
    });

    test('the watcher gets every result path (its summary scans both)', () => {
      const lab = newLab();
      term(lab, 't1', [getJson({ status: 'idle', turn: 2 }), getJson({ status: 'idle', turn: 3 })]);
      writeFileSync(join(lab.dir, 'send.out'), '{"turn":2,"status":"idle"}');
      const r1 = join(lab.dir, 'out', 'a.md');
      const r2 = join(lab.dir, 'out', 'b.md');
      const b = brief(lab, [r1, r2]);
      const r = run(lab, 'hc-dispatch.sh', ['--no-report', 't1', b], { HC_TERMINAL_ID: SELF });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('===== hc-watch summary =====');
      expect(r.stdout).toContain(`MISSING  ${r1}`);
      expect(r.stdout).toContain(`MISSING  ${r2}`);
    });

    test('report mode keeps the token line and prints the brief paths to collect', () => {
      const lab = idleLab();
      const r1 = join(lab.dir, 'out', 'a.md');
      const b = brief(lab, [r1]);
      const r = run(lab, 'hc-dispatch.sh', ['--no-watch', 't1', b], { HC_TERMINAL_ID: SELF });
      expect(r.code).toBe(0);
      expect(labFile(lab, 'send-args.1.txt')).toMatch(/hc-report\.sh --token [0-9a-f]{32} /);
      expect(r.stdout).toContain(`result file: ${r1}`);
      expect(r.stdout).toContain('--results-only');
      const none = idleLab();
      const r0 = run(none, 'hc-dispatch.sh', ['--no-watch', 't1', brief(none, [])], {
        HC_TERMINAL_ID: SELF,
      });
      expect(r0.code).toBe(0);
      expect(r0.stderr).toContain('nothing can be recovered automatically');
    });
  });

  describe('hc-launch.sh: collection guidance in both modes', () => {
    function launchLab(app: string, gets: Record<string, unknown>[]) {
      const lab = newLab();
      writeFileSync(
        join(lab.dir, 'run.json'),
        JSON.stringify({ address: 't9', first_message: { sent: true } })
      );
      term(
        lab,
        't9',
        gets.map((g) => ({ ...g, address: 't9' }))
      );
      return { lab, app };
    }

    test('both modes print the result paths, the results-only command and the hc get caveat', () => {
      for (const extra of [[], ['--no-report']]) {
        const { lab } = launchLab('gemini', [getJson({ app: 'gemini', status: 'working' })]);
        const r1 = join(lab.dir, 'out', 'r.md');
        const b = brief(lab, [r1]);
        const r = run(lab, 'hc-launch.sh', ['--name', 'v', ...extra, b, 'gemini'], {
          HC_TERMINAL_ID: SELF,
        });
        expect({ extra, code: r.code, err: r.stderr }).toEqual({ extra, code: 0, err: '' });
        expect(r.stdout).toContain(`result file: ${r1}`);
        expect(r.stdout).toContain(`--results-only ${r1}`);
        expect(r.stdout).toContain('first turn after a dialog or question closes');
        expect(r.stdout).toContain('hc get t9 marks that child');
        expect(r.stdout).toContain('HERDR_STATUS=done');
      }
    });

    test.each(
      refusals.filter(([name]) => !name.includes('arguments'))
    )('Mode A --no-report refuses %s: exit 2 before any hc call or directory', (_n, made, setup) => {
      const lab = newLab();
      const r1 = join(lab.dir, 'out', 'a.md');
      const r2 = join(lab.dir, 'out', 'b.md');
      const { results = [r1, r2], raw = '' } = setup(lab.dir, r1, r2);
      const b = brief(lab, results, 'brief.md', raw);
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', '--no-report', b, 'gemini']);
      expect(r.code).toBe(2);
      expect(existsSync(join(lab.dir, 'calls.log'))).toBe(false);
      expect(readdirSync(lab.state)).toEqual([]);
      expect(existsSync(join(lab.dir, 'out'))).toBe(made);
      expect(existsSync(join(lab.dir, 'real', 'sub'))).toBe(false);
      expect(existsSync(join(lab.dir, 'x'))).toBe(false);
    });

    test('--allow-existing-result relaxes only an existing regular file of this user', () => {
      const linkTo = (o: string, r1: string): string[] => {
        writeFileSync(join(o, 't'), 'x');
        symlinkSync(join(o, 't'), r1);
        return [r1];
      };
      const hardLink = (o: string, r1: string): string[] => {
        writeFileSync(join(o, 't'), 'x');
        Bun.spawnSync(['/bin/ln', join(o, 't'), r1]);
        return [r1];
      };
      const cases: [string, (out: string, r1: string) => string[], number][] = [
        [
          'existing regular file',
          (_o, r1) => {
            writeFileSync(r1, 'old');
            return [r1];
          },
          0,
        ],
        [
          'dangling link',
          (o, r1) => {
            symlinkSync(join(o, 'nowhere'), r1);
            return [r1];
          },
          2,
        ],
        ['link to a file', linkTo, 2],
        ['hard-linked file', hardLink, 2],
        [
          'a directory',
          (_o, r1) => {
            mkdirSync(r1);
            return [r1];
          },
          2,
        ],
        ['duplicate', (_o, r1) => [r1, r1], 2],
      ];
      for (const [name, setup, want] of cases) {
        const { lab } = launchLab('gemini', [getJson({ app: 'gemini', status: 'working' })]);
        const out = join(lab.dir, 'out');
        mkdirSync(out);
        const r1 = join(out, 'a.md');
        const b = brief(lab, setup(out, r1));
        const r = run(lab, 'hc-launch.sh', [
          '--name',
          'v',
          '--no-report',
          '--allow-existing-result',
          b,
          'gemini',
        ]);
        expect({ name, code: r.code }).toEqual({ name, code: want });
        if (want === 2) {
          expect(existsSync(join(lab.dir, 'calls.log'))).toBe(false);
        } else {
          expect(r.stderr).toContain('already exists');
        }
      }
    });

    test.each([
      ['done', 'it already stopped: judge the result files now'],
      ['blocked', 'handle it now: hc read t9 and ask the user'],
      ['working', 'last observed status of t9: working'],
      // N1: idle right after the delivery is not completion (no result file yet).
      ['idle', 'last observed status of t9: idle - the task may not have started yet'],
    ])('the last observed status (%s) comes after the file check and before the wait', (st, text) => {
      for (const extra of [[], ['--no-report']]) {
        const { lab } = launchLab('gemini', [getJson({ app: 'gemini', status: st })]);
        const r1 = join(lab.dir, 'out', 'r.md');
        const r = run(lab, 'hc-launch.sh', ['--name', 'v', ...extra, brief(lab, [r1]), 'gemini'], {
          HC_TERMINAL_ID: SELF,
        });
        expect(r.code).toBe(0);
        const first = r.stdout.indexOf('first, before any wait: check every pending result file');
        const status = r.stdout.indexOf(text);
        const wait = r.stdout.indexOf('only if work remains and no wait is already running');
        const again = r.stdout.indexOf('check them again on EVERY return');
        if (st !== 'done') {
          expect({ st, extra, stopped: r.stdout.includes('already stopped') }).toEqual({
            st,
            extra,
            stopped: false,
          });
        }
        expect(existsSync(r1)).toBe(false);
        expect({
          st,
          extra,
          ok: first >= 0 && first < status && status < wait && wait < again,
        }).toEqual({
          st,
          extra,
          ok: true,
        });
      }
    });

    test('report mode without a Result file line warns that recovery is impossible', () => {
      const { lab } = launchLab('gemini', [getJson({ app: 'gemini', status: 'working' })]);
      const r = run(lab, 'hc-launch.sh', ['--name', 'v', brief(lab, []), 'gemini'], {
        HC_TERMINAL_ID: SELF,
      });
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('nothing can be recovered automatically');
    });

    test(
      'agy: a transient blocked (auth, no dialog) before idle still gets the task line once',
      () => {
        const blocked = getJson({
          app: 'antigravity',
          statusObj: {
            app: 'antigravity',
            kind: 'auth',
            msg: 'Sign in required',
            state: 'blocked',
          },
        });
        const { lab } = launchLab('agy', [
          blocked,
          blocked,
          getJson({ app: 'antigravity', status: 'idle' }),
        ]);
        writeFileSync(join(lab.dir, 'run.json'), JSON.stringify({ address: 't9' }));
        writeFileSync(join(lab.dir, 'send.out'), '{"started":true,"status":"idle","turn":0}');
        const b = brief(lab, [join(lab.dir, 'out', 'r.md')]);
        // A folder agy trusts: the pre-check of #2118 has nothing to warn about.
        const agyDir = join(lab.dir, '.gemini', 'antigravity-cli');
        mkdirSync(agyDir, { recursive: true });
        const trusted = JSON.stringify({ trustedWorkspaces: [lab.work] });
        writeFileSync(join(agyDir, 'settings.json'), trusted);
        const r = run(lab, 'hc-launch.sh', ['--name', 'v', '--no-report', b, 'agy'], {
          HERDR_DELEGATE_IDLE_SECONDS: '10',
        });
        expect({ code: r.code, err: r.stderr }).toEqual({ code: 0, err: '' });
        expect(sendCalls(lab)).toBe(1);
        expect(labFile(lab, 'send-args.1.txt').split('\n').slice(0, 4)).toEqual([
          '--json',
          '--if',
          'idle',
          't9',
        ]);
        expect(labFile(lab, 'calls.log')).not.toContain('--force');
        expect(labFile(lab, 'calls.log')).not.toMatch(/^keys /m);
      },
      SLOW_TEST_MS
    );

    test(
      'agy: still blocked at the bound: exit 9, nothing sent, last status kind and msg named',
      () => {
        const blocked = getJson({
          app: 'antigravity',
          statusObj: {
            app: 'antigravity',
            kind: 'auth',
            msg: 'Sign in required',
            state: 'blocked',
          },
        });
        const { lab } = launchLab('agy', [blocked]);
        writeFileSync(join(lab.dir, 'run.json'), JSON.stringify({ address: 't9' }));
        const b = brief(lab, [join(lab.dir, 'out', 'r.md')]);
        const r = run(lab, 'hc-launch.sh', ['--name', 'v', '--no-report', b, 'agy'], {
          HERDR_DELEGATE_IDLE_SECONDS: '1',
        });
        expect(r.code).toBe(9);
        expect(sendCalls(lab)).toBe(0);
        expect(r.stderr).toContain('last status blocked, kind auth, msg Sign in required');
        expect(r.stderr).toContain('the task line was NOT sent');
      },
      SLOW_TEST_MS
    );
  });

  describe('templates: conditional report, HERDR_STATUS last line, no name reuse', () => {
    test('hc-templates bodies report only when the line carries a command (#2096 item 4)', () => {
      for (const f of ['agy-reviewer.md', 'codex-verifier.md']) {
        const body = readFileSync(join(SKILL, 'hc-templates', f), 'utf8');
        expect(body).toContain('Report only if your instruction line carries a report command');
        expect(body).toContain('If it carries none, write the file and stop.');
        expect(body).toContain('HERDR_STATUS=done or HERDR_STATUS=stuck');
        expect(body).not.toContain('when done or stuck, report with the hc-report.sh command');
      }
      const readme = readFileSync(join(SKILL, 'hc-templates', 'README.md'), 'utf8');
      expect(readme).toContain('is not replaced automatically');
    });

    test('prompt-template.md: primary result file, status line last, report after the file', () => {
      const tpl = readFileSync(join(SKILL, 'prompt-template.md'), 'utf8');
      expect(tpl).toContain('The first `Result file:` line is the primary result file');
      expect(tpl).toContain('`HERDR_STATUS=done`');
      expect(tpl).toContain('`HERDR_STATUS=stuck`');
      expect(tpl).toContain('as its last non-empty line');
      expect(tpl).toContain('Never reuse a brief or result file name within a session');
      expect(tpl).toContain('do not run it again');
      // F7: all-files only for done; stuck writes the blocker into the primary file anyway.
      expect(tpl).toContain(
        '`HERDR_STATUS=done` only when finished, after every result file is complete'
      );
      expect(tpl).toContain('even when the other result files do not exist');
      expect(tpl).toContain('those arguments are only a cross-check against this line');
      expect(tpl).not.toContain('after everything else (every result file complete)');
      expect(tpl.split('\n').filter((l) => l === '## Resource isolation').length).toBe(1);
      expect(tpl.split('\n').filter((l) => l === '## Report back').length).toBe(1);
    });
  });
});
