import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from 'bun:test';
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { buildFakeAgy, installFakeAgy, startFakeAgy } from '../../helpers/fake-agy.js';
import { useSharedStubs } from '../../helpers/herdr-stub.js';
import { skillEnv } from '../../helpers/skill-env.js';

// ---------------------------------------------------------------------------
// herdr-delegate #2073 review round 3 (hc-lib.sh, hc-watch.sh, hc-dispatch.sh):
//   M1  hd_codex_precheck opens a config non-blocking and reads only a regular
//       file of at most 64 KiB (was 1 MiB before #2073e; a FIFO used to block
//       the launch forever);
//   M2  hc-watch.sh passes an empty --cwd through to agy-answer.sh (refused)
//       instead of dropping it (which auto-answered);
//   L1  hc-dispatch.sh names the result directory it leaves in place when the
//       send fails;
//   I1  the pre-check replaces Unicode format characters (Cf, e.g. U+202E)
//       and line/paragraph separators, not only C0/C1 controls.
// The real hc, ~/.codex and the per-user state directory are never touched:
// HC is a stub, HOME and CODEX_HOME are lab directories (asserted in run()).
// Every child runs with a timeout, so a regression that blocks fails the test
// instead of hanging the suite. HD_2073D_SCRIPTS points the suite at another
// copy of the scripts (used to show that these tests fail on the old version).
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPTS =
  process.env.HD_2073D_SCRIPTS || join(REPO_ROOT, '.claude/skills/herdr-delegate', 'scripts');
const PYTHON3 = Bun.which('python3');
const BASE_PATH = `${PYTHON3 ? `${dirname(PYTHON3)}:` : ''}/usr/bin:/bin`;
const SELF = 'tSELF';
// These limits only end a hang (#2156). A child that blocks is stopped and has no exit code, within
// the time limit of its own test. Set here, because tests/helpers/default-timeout.ts reaches only
// the first file of a serial run.
const TIMEOUT_MS = 20_000;
setDefaultTimeout(60_000);

// Stub hc. State in $STUB_LAB: calls.log; term/<t>/get.<n>.json (the last one
// repeats; no dir = not found; term/<t>/after.json replaces them once hc keys
// was called); term/<t>/screen.txt (hc read); send.rc /
// send.json; keys.txt (hc keys argv, one call per line). @AGYPID@ in a reply
// is the pid in agy.pid (the running fake agy of spawn(), #2087 identity).
const STUB = `#!/bin/sh
L="$STUB_LAB"
printf '%s\\n' "$*" >> "$L/calls.log"
cmd="$1"; shift
last=""
for a in "$@"; do last="$a"; done
case "$cmd" in
  get)
    d="$L/term/$last"
    [ -d "$d" ] || { echo '{"error":{"kind":"not_found"}}' >&2; exit 3; }
    pid=$(cat "$L/agy.pid" 2>/dev/null || echo null)
    if [ -f "$L/keys.txt" ] && [ -f "$d/after.json" ]; then sed "s/@AGYPID@/$pid/g" "$d/after.json"; exit 0; fi
    n=$(cat "$d/n" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$d/n"
    max=$(cat "$d/max"); [ "$n" -gt "$max" ] && n="$max"
    sed "s/@AGYPID@/$pid/g" "$d/get.$n.json"; exit 0 ;;
  send)
    printf '%s' "$last" > "$L/sent.txt"
    [ -f "$L/send.json" ] && cat "$L/send.json"
    exit "$(cat "$L/send.rc" 2>/dev/null || echo 0)" ;;
  keys) printf '%s\\n' "$*" >> "$L/keys.txt"; exit 0 ;;
  wait) exit 0 ;;
  read) [ -f "$L/term/$last/screen.txt" ] && cat "$L/term/$last/screen.txt"; exit 0 ;;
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
}

const linkStub = useSharedStubs();
let root = '';
let labN = 0;
/** The pinned fake agy (AGY_BIN) that agy auto-answer requires in the terminal (#2087). */
let pinnedAgy = '';

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'herdr-delegate-2073d-')));
  pinnedAgy = installFakeAgy(
    buildFakeAgy(root),
    join(root, 'agy-bin'),
    join(root, 'agy-calls.log')
  );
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
  mkdirSync(state, { mode: 0o700 });
  chmodSync(state, 0o700);
  const codex = join(dir, 'codex-home');
  mkdirSync(codex);
  const stub = linkStub(join(dir, 'hc-stub'), STUB);
  return { dir, stub, work: join(dir, 'work'), state, codex };
}

function term(lab: Lab, name: string, gets: Record<string, unknown>[], screen?: string): void {
  const d = join(lab.dir, 'term', name);
  mkdirSync(d, { recursive: true });
  gets.forEach((g, i) => {
    const {
      app = 'codex',
      status = 'idle',
      fgCwd = '/somewhere',
      ...rest
    } = g as {
      app?: string;
      status?: string;
      fgCwd?: string;
    };
    const body = {
      address: name,
      state: 'live',
      turn: 0,
      exit_code: null,
      cwd: fgCwd,
      cols: 200,
      rows: 120,
      foreground: {
        name: app,
        cwd: fgCwd,
        argv: [app],
        ...(app === 'antigravity' || app === 'agy' ? { pid: '@AGYPID@' } : {}),
      },
      status: { state: status, app },
      ...rest,
    };
    writeFileSync(
      join(d, `get.${i + 1}.json`),
      JSON.stringify(body).replaceAll('"@AGYPID@"', '@AGYPID@')
    );
  });
  writeFileSync(join(d, 'max'), String(gets.length));
  writeFileSync(join(d, 'n'), '0');
  if (screen !== undefined) {
    writeFileSync(join(d, 'screen.txt'), screen);
  }
}

function labFile(lab: Lab, name: string): string {
  const p = join(lab.dir, name);
  return existsSync(p) ? readFileSync(p, 'utf8') : '';
}

/** Isolation guard: the codex config a child could read must be inside the lab root. */
function assertIsolated(env: Record<string, string>): void {
  const codexHome = env.CODEX_HOME ?? join(env.HOME ?? '', '.codex');
  if (!env.HOME?.startsWith(`${root}/`) || !codexHome.startsWith(`${root}/`)) {
    throw new Error('test isolation: HOME and CODEX_HOME must be lab directories');
  }
}

function spawn(lab: Lab, argv: string[], extra: Record<string, string> = {}) {
  const inherited = skillEnv();
  const env: Record<string, string> = {
    ...inherited,
    PATH: BASE_PATH,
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
  try {
    const proc = Bun.spawnSync(argv, { cwd: lab.work, env, timeout: TIMEOUT_MS });
    return {
      code: proc.exitCode,
      stdout: proc.stdout.toString(),
      stderr: proc.stderr.toString(),
      ms: Date.now() - t0,
    };
  } finally {
    agy?.stop();
  }
}

/** hd_codex_precheck from hc-lib.sh for the lab's work dir. */
function precheck(lab: Lab) {
  return spawn(lab, [
    '/bin/bash',
    '-c',
    '. "$0"; hd_codex_precheck lbl "$1"; echo "rc=$?"',
    join(SCRIPTS, 'hc-lib.sh'),
    lab.work,
  ]);
}

const trust = (path: string) => `[projects."${path}"]\ntrust_level = "trusted"\n`;
const QUIET = 'approval_policy = "never"\n[sandbox_workspace_write]\nnetwork_access = true\n';

/**
 * Release a reader still blocked in open() on the FIFO (the old pre-check),
 * so a timed-out run leaves no orphan python process. No reader: ENXIO, ignored.
 */
function releaseFifo(p: string): void {
  try {
    closeSync(openSync(p, constants.O_WRONLY | constants.O_NONBLOCK));
  } catch {
    // no reader left
  }
}

function mkfifo(p: string): void {
  const r = Bun.spawnSync(['/usr/bin/mkfifo', p]);
  if (r.exitCode !== 0) {
    throw new Error(`mkfifo failed: ${r.stderr.toString()}`);
  }
}

describe('herdr-delegate #2073 round 3', () => {
  describe('M1: the codex pre-check reads only a bounded regular file', () => {
    test('global config.toml is a FIFO: one warning, returns at once', () => {
      const lab = newLab();
      mkfifo(join(lab.codex, 'config.toml'));
      const r = precheck(lab);
      releaseFifo(join(lab.codex, 'config.toml'));
      expect(r.code).toBe(0);
      expect(r.ms).toBeLessThan(TIMEOUT_MS - 5000);
      expect(r.stdout).toContain('rc=0');
      expect(r.stderr).toContain('is not a regular file');
      expect(r.stderr).toContain('were not checked');
    });

    test('trusted project .codex/config.toml is a FIFO: one warning, returns at once', () => {
      const lab = newLab();
      mkdirSync(join(lab.work, '.git'));
      mkdirSync(join(lab.work, '.codex'));
      writeFileSync(join(lab.codex, 'config.toml'), trust(lab.work));
      mkfifo(join(lab.work, '.codex', 'config.toml'));
      const r = precheck(lab);
      releaseFifo(join(lab.work, '.codex', 'config.toml'));
      expect(r.code).toBe(0);
      expect(r.ms).toBeLessThan(TIMEOUT_MS - 5000);
      expect(r.stderr).toContain(
        `${join(lab.work, '.codex', 'config.toml')} is not a regular file`
      );
    });

    test('a symlink to a device (/dev/null) is not read', () => {
      const lab = newLab();
      symlinkSync('/dev/null', join(lab.codex, 'config.toml'));
      const r = precheck(lab);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('is not a regular file');
    });

    test('a config larger than 64 KiB (here > 1 MiB) is not parsed', () => {
      const lab = newLab();
      writeFileSync(join(lab.codex, 'config.toml'), `${QUIET}${'# pad\n'.repeat(200_000)}`);
      const r = precheck(lab);
      expect(r.code).toBe(0);
      expect(r.stderr).toContain('is larger than 64 KiB');
      expect(r.stdout).not.toContain('codex pre-check (read-only)');
    });

    test('a normal regular config is still read (summary, no warning)', () => {
      const lab = newLab();
      writeFileSync(join(lab.codex, 'config.toml'), `${QUIET}${trust(lab.work)}`);
      const r = precheck(lab);
      expect(r.code).toBe(0);
      expect(r.stderr).toBe('');
      expect(r.stdout).toContain(
        'lbl: codex pre-check (read-only): trusted=yes sandbox_mode=default network_access=on approval_policy=never'
      );
    });
  });

  describe('I1: format characters and separators are replaced', () => {
    test('U+202E, U+200B, U+2028 and U+2029 in a config value become ?', () => {
      const lab = newLab();
      writeFileSync(
        join(lab.codex, 'config.toml'),
        `approval_policy = "on‮q​x y z"\n[sandbox_workspace_write]\nnetwork_access = true\n${trust(lab.work)}`
      );
      const r = precheck(lab);
      expect(r.code).toBe(0);
      const out = r.stdout + r.stderr;
      for (const ch of ['‮', '​', ' ', ' ']) {
        expect(out).not.toContain(ch);
      }
      // Round 7 L1: an unknown value is not printed at all (10 characters).
      expect(r.stderr).toContain('approval_policy is unrecognized(10 chars)');
      expect(r.stdout).toContain('approval_policy=unrecognized(10 chars)');
    });
  });

  describe('M2: hc-watch.sh passes an empty --cwd through (fail closed)', () => {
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
    function watchLab(): Lab {
      const lab = newLab();
      const agy = { app: 'antigravity', fgCwd: realpathSync(lab.work) };
      term(lab, 't1', [{ ...agy, status: 'blocked' }], TOOL_SCREEN);
      term(lab, 'after', [{ ...agy, status: 'idle', turn: 1 }]);
      writeFileSync(
        join(lab.dir, 'term', 't1', 'after.json'),
        readFileSync(join(lab.dir, 'term', 'after', 'get.1.json'), 'utf8').replace(
          '"after"',
          '"t1"'
        )
      );
      return lab;
    }
    const ON = { OMCUSTOM_HERDR_AGY_AUTOALLOW: '1' };
    const keyCalls = (lab: Lab) => labFile(lab, 'keys.txt').split('\n').filter(Boolean);

    test('--cwd "" : no keys, exit 5 (a person is needed)', () => {
      const lab = watchLab();
      const r = spawn(lab, [join(SCRIPTS, 'hc-watch.sh'), 't1', '--cwd', ''], ON);
      expect(keyCalls(lab)).toEqual([]);
      expect(r.code).toBe(5);
    });

    test('a valid --cwd still auto-answers the allow-listed tool (one keys call, exit 0)', () => {
      const lab = watchLab();
      const r = spawn(lab, [join(SCRIPTS, 'hc-watch.sh'), 't1', '--cwd', lab.work], ON);
      expect(keyCalls(lab)).toEqual(['t1 enter']);
      expect(r.code).toBe(0);
    });
  });

  describe('L1: hc-dispatch.sh names the directory it leaves when the send fails', () => {
    const BRIEF =
      '# Brief\n\n## Resource isolation\n\nOwned: x\n\n## Report back\n\nuse the line\n';
    function dispatchLab(sendRc: string): { lab: Lab; result: string; brief: string } {
      const lab = newLab();
      term(lab, 't1', [{ status: 'idle' }]);
      writeFileSync(join(lab.dir, 'send.rc'), sendRc);
      writeFileSync(join(lab.dir, 'send.json'), '{"error":{"kind":"status_mismatch"}}');
      const brief = join(lab.dir, 'brief.md');
      writeFileSync(brief, BRIEF);
      return { lab, result: join(lab.dir, 'out', 'deep', 'r.md'), brief };
    }

    test('status_mismatch (exit 10): exit 1, directory left in place and named', () => {
      const { lab, result, brief } = dispatchLab('10');
      const r = spawn(lab, [join(SCRIPTS, 'hc-dispatch.sh'), '--no-watch', 't1', brief, result], {
        HC_TERMINAL_ID: SELF,
      });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('nothing sent');
      expect(existsSync(dirname(result))).toBe(true);
      expect(r.stderr).toContain(
        `the result directory created before the send was left in place: ${join(lab.dir, 'out')}`
      );
    });

    test('another send failure: the same note', () => {
      const { lab, result, brief } = dispatchLab('1');
      const r = spawn(lab, [join(SCRIPTS, 'hc-dispatch.sh'), '--no-watch', 't1', brief, result], {
        HC_TERMINAL_ID: SELF,
      });
      expect(r.code).toBe(1);
      expect(r.stderr).toContain('left in place');
    });

    test('header comment no longer claims nothing is created on every refusal', () => {
      const src = readFileSync(join(SCRIPTS, 'hc-dispatch.sh'), 'utf8');
      expect(src).not.toMatch(/^# Nothing is created when the dispatch is refused\.$/m);
      expect(src).toContain('left in place');
    });
  });
});
