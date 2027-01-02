import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { buildFakeAgy, installFakeAgy, startFakeAgy } from '../../helpers/fake-agy.js';
import { useSharedStubs } from '../../helpers/herdr-stub.js';
import { skillEnv } from '../../helpers/skill-env.js';
import { endGroup } from '../../helpers/wait-for.js';

// ---------------------------------------------------------------------------
// herdr-delegate #2073 review round 5:
//   M1  hd_codex_precheck bounds each tomllib parse (SIGALRM, 3 s; tomllib is
//       quadratic in dotted-key depth) and reads at most 64 KiB (was 1 MiB);
//   M2  a missing --cwd refuses every agy auto-answer (agy-dialog.py,
//       agy-answer.sh; hc-watch.sh without --cwd never auto-answers);
//   L1  prompt-template.md states accurately which script creates the result
//       file's parent directory, and when;
//   L2  hc-launch.sh --cwd "" is a usage error (exit 2, nothing launched);
//   I   hc-detect.sh documents that DIR defaults to the current directory.
// The real hc, ~/.codex and the per-user state directory are never touched:
// HC is a stub, HOME and CODEX_HOME are lab directories (asserted in spawn()).
// Every child runs with a timeout; a python left running by a timed-out child
// is stopped by its unique lab path. HD_2073E_SCRIPTS / HD_2073E_SKILL point
// the suite at another copy (used to show these tests fail on the old version).
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SKILL = process.env.HD_2073E_SKILL || join(REPO_ROOT, '.claude/skills/herdr-delegate');
const SCRIPTS = process.env.HD_2073E_SCRIPTS || join(SKILL, 'scripts');
const PYTHON3 = Bun.which('python3');
const BASE_PATH = `${PYTHON3 ? `${dirname(PYTHON3)}:` : ''}/usr/bin:/bin`;
// These limits only end a hang (#2156): TIMEOUT_MS is for one child, the bound of the timed runs is
// below it, and the limit of a test is above both. It is set here, because
// tests/helpers/default-timeout.ts reaches only the first file of a serial run.
const TIMEOUT_MS = 20_000;
const BOUND_MS = 15_000;
setDefaultTimeout(60_000);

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
    pid=$(cat "$L/agy.pid" 2>/dev/null || echo null)
    printf '{"address":"%s","state":"live","turn":%s,"foreground":{"name":"antigravity","cwd":"%s/work","pid":%s,"argv":["agy"]},"status":{"state":"%s","app":"antigravity"}}' "$last" "$t" "$L" "$pid" "$st"
    exit 0 ;;
  read) cat "$L/screen.txt"; exit 0 ;;
  keys) printf '%s\\n' "$*" >> "$L/keys.txt"; exit 0 ;;
  wait) exit 0 ;;
esac
echo "stub: unsupported $cmd" >&2
exit 64
`;

const TOOL_SCREEN = [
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
}

const linkStub = useSharedStubs();
let root = '';
let labN = 0;
/** The pinned fake agy (AGY_BIN) that agy auto-answer requires in the terminal (#2087). */
let pinnedAgy = '';

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-delegate-2073e-')));
  pinnedAgy = installFakeAgy(
    buildFakeAgy(root),
    join(root, 'agy-bin'),
    join(root, 'agy-calls.log')
  );
});

afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

function newLab(): Lab {
  labN += 1;
  const dir = join(root, `lab${labN}`);
  const state = join(dir, 'state');
  mkdirSync(join(dir, 'work'), { recursive: true });
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o700);
  const codex = join(dir, 'codex-home');
  mkdirSync(codex);
  const stub = linkStub(join(dir, 'hc-stub'), STUB);
  writeFileSync(join(dir, 'screen.txt'), TOOL_SCREEN);
  return { dir, stub, work: join(dir, 'work'), state, codex };
}

function labFile(lab: Lab, name: string): string {
  const p = join(lab.dir, name);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

function assertIsolated(env: Record<string, string>): void {
  const codexHome = env.CODEX_HOME ?? join(env.HOME ?? '', '.codex');
  if (!env.HOME?.startsWith(`${root}/`) || !codexHome.startsWith(`${root}/`)) {
    throw new Error('test isolation: HOME and CODEX_HOME must be lab directories');
  }
}

function spawn(lab: Lab, argv: string[], extra: Record<string, string> = {}, path = BASE_PATH) {
  const inherited = skillEnv();
  const env: Record<string, string> = {
    ...inherited,
    PATH: path,
    HOME: lab.dir,
    CODEX_HOME: lab.codex,
    HC: lab.stub,
    STUB_LAB: lab.dir,
    OMCUSTOM_STATE_DIR: lab.state,
    HERDR_DELEGATE_POLL_SECONDS: '0',
    HERDR_DELEGATE_CONFIRM_SECONDS: '0',
    HERDR_DELEGATE_RETRY_SECONDS: '0',
    HERDR_DELEGATE_AGY_SETTLE_SECONDS: '0',
    ...extra,
  };
  assertIsolated(env);
  // With the agy auto-allow on, the terminal runs the pinned fake agy (#2087).
  const agy = env.OMCUSTOM_HERDR_AGY_AUTOALLOW ? startFakeAgy(pinnedAgy) : null;
  if (agy) {
    writeFileSync(join(lab.dir, 'agy.pid'), String(agy.pid));
    env.AGY_BIN ??= pinnedAgy;
  }
  const t0 = Date.now();
  let proc: ReturnType<typeof Bun.spawnSync>;
  try {
    proc = Bun.spawnSync(argv, { cwd: lab.work, env, timeout: TIMEOUT_MS, detached: true });
  } finally {
    agy?.stop();
  }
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
    stdout: proc.stdout?.toString() ?? '',
    stderr: proc.stderr?.toString() ?? '',
    ms,
  };
}

function precheck(lab: Lab, extra: Record<string, string> = {}) {
  return spawn(
    lab,
    [
      '/bin/bash',
      '-c',
      '. "$0"; hd_codex_precheck lbl "$1"; echo "rc=$?"',
      join(SCRIPTS, 'hc-lib.sh'),
      lab.work,
    ],
    extra
  );
}

/** The real embedded python of hd_codex_precheck (hc-lib.sh). */
function precheckPython(): string {
  const src = readFileSync(join(SCRIPTS, 'hc-lib.sh'), 'utf8');
  const shown = src.match(/^HD_PY_SHOWN='([^']*)'/m)?.[1];
  const m = src.match(
    /hd_codex_precheck\(\) \{\n {2}python3 -I -c "\$HD_PY_SHOWN"'([^']*)' "\$1" "\$2"/
  );
  if (!shown || !m?.[1]) {
    throw new Error('hd_codex_precheck python block not found in hc-lib.sh');
  }
  return shown + m[1];
}

// Runs the extracted pre-check with a fake `tomllib` in sys.modules whose
// loads() sleeps 2 s (interruptible by SIGALRM) and then parses JSON.
const SLOW_TOMLLIB_HARNESS = `import json, sys, time, types
def loads(s):
    time.sleep(2)
    return json.loads(s)
fake = types.ModuleType("tomllib")
fake.loads = loads
sys.modules["tomllib"] = fake
src = open(sys.argv[1]).read()
sys.argv = ["-c"] + sys.argv[2:]
exec(compile(src, "<hd_codex_precheck>", "exec"), {"__name__": "__main__"})
`;

const QUIET = 'approval_policy = "never"\n[sandbox_workspace_write]\nnetwork_access = true\n';
const dotted = (n: number) => `${Array(n).fill('a').join('.')}=1\n`;

describe('herdr-delegate #2073 round 5', () => {
  describe('M1: the codex pre-check is bounded in size and parse time', () => {
    test('a ~200 KB dotted-key config returns 0 with a warning, and is not parsed', () => {
      const lab = newLab();
      writeFileSync(join(lab.codex, 'config.toml'), dotted(100_000));
      const r = precheck(lab);
      expect(r.code).toBe(0);
      expect(r.ms).toBeLessThan(BOUND_MS);
      expect(r.stdout).toContain('rc=0');
      expect(r.stderr).toContain('is larger than 64 KiB');
      expect(r.stderr).toContain('were not checked');
    });

    // Deterministic: the real embedded python of hd_codex_precheck runs with a
    // fake tomllib whose loads() sleeps 2 s (interruptible by the pre-check's
    // SIGALRM, like a slow real parse), so the 1 s limit always fires.
    test('a slow parse under the size cap stops at the time limit (seam: 1 s, fake parse)', () => {
      const lab = newLab();
      writeFileSync(join(lab.codex, 'config.toml'), '{}');
      const code = join(lab.dir, 'precheck.py');
      const harness = join(lab.dir, 'harness.py');
      writeFileSync(code, precheckPython());
      writeFileSync(harness, SLOW_TOMLLIB_HARNESS);
      const r = spawn(lab, [PYTHON3 ?? 'python3', '-I', harness, code, 'lbl', lab.work], {
        HERDR_DELEGATE_CODEX_PARSE_SECONDS: '1',
      });
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('took too long to parse, so the trust, network and approval');
      expect(r.stderr).toContain('limited to 1 s');
      expect(r.stdout).not.toContain('codex pre-check (read-only)');
      expect(r.ms).toBeLessThan(BOUND_MS);
    });

    // Robustness with the real tomllib: ~32000 dotted keys are slow on some
    // pythons (time limit) and raise RecursionError at once on others
    // (cannot parse). Both must warn, skip the checks and return 0, quickly.
    test('a deep dotted-key config under the size cap is skipped with a warning (seam: 1 s)', () => {
      const lab = newLab();
      const body = dotted(32_000);
      expect(body.length).toBeLessThanOrEqual(65_536);
      writeFileSync(join(lab.codex, 'config.toml'), body);
      const r = precheck(lab, { HERDR_DELEGATE_CODEX_PARSE_SECONDS: '1' });
      expect(r.code).toBe(0);
      expect(r.stdout).toContain('rc=0');
      expect(r.stderr).toMatch(/took too long to parse|cannot parse/);
      expect(r.stderr).toContain('settings were not checked');
      expect(r.stdout).not.toContain('codex pre-check (read-only)');
      expect(r.ms).toBeLessThan(BOUND_MS);
    });

    test('a normal config just over 64 KiB is skipped with the size warning', () => {
      const lab = newLab();
      writeFileSync(join(lab.codex, 'config.toml'), `${QUIET}${'# pad\n'.repeat(11_000)}`);
      const r = precheck(lab);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('is larger than 64 KiB');
      expect(r.stdout).not.toContain('codex pre-check (read-only)');
    });

    test('negative: a normal config under 64 KiB is still read', () => {
      const lab = newLab();
      writeFileSync(join(lab.codex, 'config.toml'), `${QUIET}${'# pad\n'.repeat(10_000)}`);
      const r = precheck(lab);
      expect(r.code).toBe(0);
      expect(r.stderr).not.toContain('64 KiB');
      expect(r.stdout).toContain('lbl: codex pre-check (read-only): trusted=no');
    });

    test.skipIf(!existsSync('/usr/bin/python3'))(
      'the embedded python still parses on /usr/bin/python3 (one warning, rc=0)',
      () => {
        const lab = newLab();
        writeFileSync(join(lab.codex, 'config.toml'), QUIET);
        const r = spawn(
          lab,
          [
            '/bin/bash',
            '-c',
            '. "$0"; hd_codex_precheck lbl "$1"; echo "rc=$?"',
            join(SCRIPTS, 'hc-lib.sh'),
            lab.work,
          ],
          {},
          '/usr/bin:/bin'
        );
        expect(r.stdout).toContain('rc=0');
        expect(r.stderr).not.toContain('pre-check failed to run');
        expect(r.stderr).not.toContain('SyntaxError');
      }
    );
  });

  describe('M2: no --cwd, no auto-answer', () => {
    function dialog(lab: Lab, args: string[]): string {
      const r = spawn(lab, [
        '/bin/sh',
        '-c',
        'python3 -I "$0" "$@" < "$STUB_LAB/screen.txt"',
        join(SCRIPTS, 'agy-dialog.py'),
        ...args,
      ]);
      expect(r.code).toBe(0);
      return r.stdout.trim();
    }

    test('agy-dialog.py without --cwd rejects; --signature needs no --cwd', () => {
      const lab = newLab();
      expect(dialog(lab, [])).toMatch(/^reject no --cwd/);
      expect(dialog(lab, ['--persist'])).toMatch(/^reject no --cwd/);
      expect(dialog(lab, ['--signature'])).toMatch(/^sig [0-9a-f]{64}$/);
    });

    test('negative: agy-dialog.py with a valid --cwd answers', () => {
      const lab = newLab();
      // Every answer needs the pinned agy running in the terminal (#2087 identity).
      const agy = startFakeAgy(pinnedAgy);
      try {
        const identity = [
          '--agy-bin',
          pinnedAgy,
          '--agy-pid',
          String(agy.pid),
          '--agy-argv0',
          'agy',
        ];
        expect(dialog(lab, ['--cwd', lab.work, ...identity])).toBe('answer 1 tool update_steps');
      } finally {
        agy.stop();
      }
    });

    test('agy-answer.sh without --cwd: exit 5, no keys, hc never called', () => {
      const lab = newLab();
      const r = spawn(lab, [join(SCRIPTS, 'agy-answer.sh'), 't2'], {
        OMCUSTOM_HERDR_AGY_AUTOALLOW: '1',
      });
      expect(r.code).toBe(5);
      expect(r.stdout).toContain('not-answered no --cwd');
      expect(labFile(lab, 'keys.txt')).toBe('');
      expect(labFile(lab, 'calls.log')).toBe('');
    });

    test('negative: agy-answer.sh with a valid --cwd answers once', () => {
      const lab = newLab();
      const r = spawn(lab, [join(SCRIPTS, 'agy-answer.sh'), 't2', '--cwd', lab.work], {
        OMCUSTOM_HERDR_AGY_AUTOALLOW: '1',
      });
      expect(r.code).toBe(0);
      expect(labFile(lab, 'keys.txt').trim()).toBe('t2 enter');
    });

    test('hc-watch.sh without --cwd never auto-answers (exit 5, no keys)', () => {
      const lab = newLab();
      const r = spawn(lab, [join(SCRIPTS, 'hc-watch.sh'), 't2'], {
        OMCUSTOM_HERDR_AGY_AUTOALLOW: '1',
      });
      expect(r.code).toBe(5);
      expect(labFile(lab, 'keys.txt')).toBe('');
    });

    test('hc-watch.sh header and usage say --cwd is required for auto-answer', () => {
      const src = readFileSync(join(SCRIPTS, 'hc-watch.sh'), 'utf8');
      expect(src).toContain('is required for any auto-answer');
      expect(src).toContain('[--cwd DIR (required for agy auto-answer)]');
    });
  });

  describe('L2: hc-launch.sh --cwd ""', () => {
    test('is a usage error: exit 2, hc never called', () => {
      const lab = newLab();
      const brief = join(lab.dir, 'brief.md');
      writeFileSync(brief, '# brief\n');
      const r = spawn(
        lab,
        [join(SCRIPTS, 'hc-launch.sh'), '--name', 'w1', '--cwd', '', brief, 'codex', '--no-daemon'],
        { HC_TERMINAL_ID: 'tSELF' }
      );
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('--cwd is empty');
      expect(labFile(lab, 'calls.log')).toBe('');
    });
  });

  describe('docs', () => {
    test('hc-detect.sh says DIR defaults to the current directory', () => {
      const src = readFileSync(join(SCRIPTS, 'hc-detect.sh'), 'utf8');
      expect(src).toContain('DIR defaults to the current');
      const lab = newLab();
      const r = spawn(lab, [join(SCRIPTS, 'hc-detect.sh'), '--bogus']);
      expect(r.code).toBe(2);
      expect(r.stderr).toContain('(DIR defaults to the current directory)');
    });

    test('prompt-template.md names which script creates the result parent, and when', () => {
      const src = readFileSync(join(SKILL, 'prompt-template.md'), 'utf8');
      expect(src).not.toContain('create it before sending when this path is absolute');
      expect(src).toContain(
        'hc-launch.sh and hc-dispatch.sh create the parent directory before sending when the path is a physical absolute path'
      );
      // #2077 F7: the brief line is the source; dispatch arguments only in report mode.
      expect(src).toContain(
        'only hc-dispatch.sh in report mode takes it from its result-file arguments, and with `--no-report` those arguments are only a cross-check against this line'
      );
    });
  });
});
