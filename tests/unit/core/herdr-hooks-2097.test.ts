import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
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
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

// #2097: herdr-idle-advisor.sh also emits a lane reminder on Agent/Task spawns while
// herdr-delegate is active, even with no idle/done candidate: re-run hc-detect.sh, pick the lane
// from the Roles table (project overrides in CLAUDE.md or .claude/rules/* win), and keep git, R017
// verification and memory work in-session. #2139: both messages also give Codex part of an
// implementation that can be split by file, and verifier families are chosen part by part. Rate limit: at most once per 300 s per session
// (state ${OMC_STATE_DIR}/.claude-herdr-lane-${PPID}). Same stub-hc sandbox as the #2065 suite.

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const ADVISOR = join(REPO_ROOT, '.claude/hooks/scripts/herdr-idle-advisor.sh');
const ADVISOR_MIRROR = join(REPO_ROOT, 'templates/.claude/hooks/scripts/herdr-idle-advisor.sh');
const SELF = 't0';
const TIMEOUT_MS = 15_000;
const DEADLINE_HIT_MS = 1_900;
const ADVISE_ATTEMPTS = 3;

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
}

let root: string;
let work: string;
let state: string;
let stub: string;
let hc: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'omcc-herdr-2097-')));
  work = join(root, 'work');
  state = join(root, 'state');
  stub = join(root, 'stub');
  hc = join(root, 'hc');
  mkdirSync(work);
  mkdirSync(state, { mode: 0o700 });
  mkdirSync(join(root, 'home'));
  mkdirSync(stub);
  writeFileSync(
    hc,
    [
      '#!/bin/bash',
      'd="$HC_STUB_DIR"',
      'printf "%s\\n" "$*" >> "$d/calls.log"',
      'case "$1" in',
      '  ls) cat "$d/ls.json" ;;',
      '  get) f="$d/get-$3.json"; [ -f "$f" ] || exit 3; cat "$f" ;;',
      '  *) exit 2 ;;',
      'esac',
      '',
    ].join('\n')
  );
  chmodSync(hc, 0o755);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function setTerminals(terms: Terminal[]): void {
  const all = [{ address: SELF, app: 'claude-code', status: 'working' }, ...terms];
  writeFileSync(
    join(stub, 'ls.json'),
    JSON.stringify({ terminals: all.map((t) => ({ address: t.address, state: 'live' })) })
  );
  for (const t of all) {
    writeFileSync(
      join(stub, `get-${t.address}.json`),
      JSON.stringify({
        address: t.address,
        state: 'live',
        status: { state: t.status, app: t.app },
        cwd: work,
      })
    );
  }
}

function hookEnv(extra: Record<string, string> = {}, inside = true): Record<string, string> {
  const base = defined(
    envWithoutGit({
      alsoDrop: ['BASH_ENV', 'ENV', 'SHELLOPTS', 'BASHOPTS'],
      dropPrefixes: ['HC_', 'OMCUSTOM_', 'CLAUDE_', 'BASH_FUNC_'],
    })
  );
  return {
    ...base,
    HOME: join(root, 'home'),
    HC: hc,
    HC_STUB_DIR: stub,
    OMCUSTOM_STATE_DIR: state,
    CLAUDE_PROJECT_DIR: REPO_ROOT,
    ...(inside ? { HC_TERMINAL_ID: SELF } : {}),
    ...extra,
  };
}

function advise(extra: Record<string, string> = {}, inside = true): Run {
  const input = JSON.stringify({
    hook_event_name: 'PreToolUse',
    tool_name: 'Agent',
    tool_input: { subagent_type: 'general-purpose', description: 'x', prompt: 'y' },
    session_id: 's1',
    cwd: work,
  });
  const t0 = performance.now();
  const p = Bun.spawnSync(['bash', ADVISOR], {
    stdin: new TextEncoder().encode(input),
    stdout: 'pipe',
    stderr: 'pipe',
    env: hookEnv(extra, inside),
    cwd: work,
    timeout: TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  return {
    exitCode: p.exitCode,
    stdout: p.stdout.toString(),
    stderr: p.stderr.toString(),
    ms: performance.now() - t0,
  };
}

/** advise() for calls that must emit; retries only a detector-deadline miss (see #2065 suite). */
function adviseShown(extra: Record<string, string> = {}): Run {
  let r = advise(extra);
  for (
    let attempt = 1;
    attempt < ADVISE_ATTEMPTS && r.exitCode === 0 && r.stdout === '' && r.ms >= DEADLINE_HIT_MS;
    attempt++
  ) {
    r = advise(extra);
  }
  expect({ exitCode: r.exitCode, stderr: r.stderr }).toEqual({ exitCode: 0, stderr: '' });
  return r;
}

function contextOf(r: Run): string {
  expect(r.exitCode).toBe(0);
  expect(r.stderr).toBe('');
  expect(r.stdout.trimEnd().split('\n')).toHaveLength(1);
  const parsed = JSON.parse(r.stdout) as {
    hookSpecificOutput: { hookEventName: string; additionalContext: string };
  };
  expect(Object.keys(parsed)).toEqual(['hookSpecificOutput']);
  expect(parsed.hookSpecificOutput.hookEventName).toBe('PreToolUse');
  return parsed.hookSpecificOutput.additionalContext;
}

function expectSilent(r: Run): void {
  expect({ exitCode: r.exitCode, stdout: r.stdout, stderr: r.stderr }).toEqual({
    exitCode: 0,
    stdout: '',
    stderr: '',
  });
}

const laneFile = (): string => join(state, `.claude-herdr-lane-${process.pid}`);
const idleFile = (): string => join(state, `.claude-herdr-idle-${process.pid}`);

interface Out {
  stdout: string;
  stderr: string;
  code: number;
}

/** Starts one advisor process per tool name at once, all with this test process as parent. */
async function adviseParallel(tools: string[]): Promise<Out[]> {
  const env = hookEnv();
  const procs = tools.map((tool) =>
    Bun.spawn(['bash', ADVISOR], {
      stdin: new TextEncoder().encode(
        JSON.stringify({
          hook_event_name: 'PreToolUse',
          tool_name: tool,
          tool_input: { subagent_type: 'general-purpose', description: 'x', prompt: 'y' },
          session_id: 's1',
          cwd: work,
        })
      ),
      stdout: 'pipe',
      stderr: 'pipe',
      env,
      cwd: work,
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

/** Exactly one of the parallel calls printed; returns its additionalContext (exact key sets). */
function onlyAdvisory(outs: Out[]): string {
  expect(outs.map((o) => o.code)).toEqual(outs.map(() => 0));
  expect(outs.map((o) => o.stderr)).toEqual(outs.map(() => ''));
  const shown = outs.filter((o) => o.stdout !== '');
  expect(shown).toHaveLength(1);
  const r: Run = { exitCode: 0, stdout: shown[0]?.stdout ?? '', stderr: '', ms: 0 };
  const ctx = contextOf(r);
  const parsed = JSON.parse(r.stdout) as { hookSpecificOutput: Record<string, unknown> };
  expect(Object.keys(parsed.hookSpecificOutput).sort()).toEqual([
    'additionalContext',
    'hookEventName',
  ]);
  expect(ctx.split('(#2097)').length - 1).toBe(1);
  return ctx;
}

/** The stamp was rewritten to a current epoch (one line of digits). */
function expectFreshStamp(): void {
  const st = lstatSync(laneFile());
  expect(st.isFile()).toBe(true);
  const text = readFileSync(laneFile(), 'utf-8');
  expect(text).toMatch(/^\d{1,12}\n$/);
  expect(Math.abs(Number(text.trim()) - Date.now() / 1000)).toBeLessThan(60);
}
const NO_CANDIDATE: Terminal[] = [{ address: 't1', app: 'codex', status: 'working' }];

function expectLaneLines(ctx: string): void {
  expect(ctx).toContain('re-run hc-detect.sh');
  expect(ctx).toContain('CLAUDE.md or .claude/rules/*');
  expect(ctx).toContain('review / re-review -> agy');
  expect(ctx).toContain('real-environment repro / re-verification / research -> Codex');
  expect(ctx).toContain('git operations, R017 verification (mgr-sauron), memory work');
}

describe('#2097 herdr-idle-advisor.sh lane reminder', () => {
  it('both trees stay byte-identical', () => {
    expect(readFileSync(ADVISOR_MIRROR, 'utf-8')).toBe(readFileSync(ADVISOR, 'utf-8'));
  });

  it('active + no idle/done candidate: one advisory with the lane lines, at most 4 lines', () => {
    setTerminals(NO_CANDIDATE);
    const ctx = contextOf(adviseShown());
    expectLaneLines(ctx);
    expect(ctx.split('\n').length).toBeLessThanOrEqual(4);
    expect(ctx).not.toContain('Idle herdr agents');
    expect(readFileSync(laneFile(), 'utf-8')).toMatch(/^\d+\n$/);
    // The first call also records the empty idle set (#2065 throttle state).
    expect(readFileSync(idleFile(), 'utf-8')).toMatch(/^\d+ -\n$/);
  });

  /** The lane-only advisory (no idle/done candidate). */
  function laneOnly(): string {
    setTerminals(NO_CANDIDATE);
    return contextOf(adviseShown());
  }

  /** The idle advisory alone: a fresh lane stamp keeps the lane reminder out. */
  function idleOnly(): string {
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    writeFileSync(laneFile(), `${Math.floor(Date.now() / 1000)}\n`);
    const ctx = contextOf(adviseShown());
    expect(ctx).not.toContain('(#2097)');
    return ctx;
  }

  const LAST_RESORT =
    'no lane judges a part it wrote; last resort when no other lane is usable: a fresh Claude subagent.';

  it('the lane reminder gives Codex part of an implementation split by file (#2139)', () => {
    expect(laneOnly()).toContain(
      "implementation that can be split by file -> Codex owns part of it, within the table's limits"
    );
  });

  it('the idle advisory alone names that implementation share and the Roles table (#2139)', () => {
    const ctx = idleOnly();
    expect(ctx).toContain('and part of an implementation that can be split by file');
    expect(ctx).toContain('limits: the herdr-delegate Roles table');
  });

  it('both texts ask for the reason when an implementation is not split (#2139)', () => {
    expect(laneOnly()).toContain("within the table's limits, else say why;");
    expect(idleOnly()).toContain(
      'can be split by file (else say why; limits: the herdr-delegate Roles table)'
    );
  });

  it('the idle advisory names re-verification in the words of the Roles table (#2139)', () => {
    expect(idleOnly()).toContain(
      'Codex = real-environment repro / re-verification of an implementation or a fix,'
    );
  });

  it('both texts keep a fresh Claude subagent as the last resort checker (#2139)', () => {
    expect(laneOnly()).toContain(LAST_RESORT);
    expect(idleOnly()).toContain(
      `Claude-written parts go to Codex or agy, Codex-written parts to agy, else a Claude subagent; ${LAST_RESORT}`
    );
  });

  it('active + idle candidates: the idle advisory carries the lane lines too', () => {
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    const ctx = contextOf(adviseShown());
    expect(ctx).toContain('Idle herdr agents in this project directory (#2065): t1 codex (idle).');
    expectLaneLines(ctx);
  });

  it('rate limit: a second spawn within 300 s is silent; after 300 s it is shown again', () => {
    setTerminals(NO_CANDIDATE);
    expect(adviseShown().stdout).not.toBe('');
    expectSilent(advise());
    const now = Math.floor(Date.now() / 1000);
    writeFileSync(laneFile(), `${now - 290}\n`);
    expectSilent(advise());
    writeFileSync(laneFile(), `${now - 310}\n`);
    expectLaneLines(contextOf(adviseShown()));
    // A future stamp (clock skew) or a malformed line does not suppress.
    writeFileSync(laneFile(), `${now + 3600}\n`);
    expect(adviseShown().stdout).not.toBe('');
    writeFileSync(laneFile(), 'garbage\n');
    expect(adviseShown().stdout).not.toBe('');
  });

  it('a lane reminder already due does not reopen an idle set inside its 10-minute window', () => {
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    expect(adviseShown().stdout).not.toBe('');
    writeFileSync(laneFile(), `${Math.floor(Date.now() / 1000) - 310}\n`);
    const ctx = contextOf(adviseShown());
    expectLaneLines(ctx);
    expect(ctx).not.toContain('Idle herdr agents');
  });

  // A first line that is a fresh stamp must not suppress when the whole file is not one line of
  // 1-12 digits; NUL bytes never reach the shell (no "ignored null byte" warning on stderr).
  it.each([
    ['a valid first line followed by more lines', (now: number) => `${now - 10}\njunk\n`],
    ['a valid stamp followed by an empty line', (now: number) => `${now - 10}\n\n`],
    [
      'a NUL byte inside the stamp',
      (now: number) => `${`${now - 10}`.replace(/^(\d{3})/, '$1\u0000')}\n`,
    ],
    ['a NUL byte after the stamp', (now: number) => `${now - 10}\u0000\n`],
    ['13 or more digits', () => '0000001765000000\n'],
    ['overlong content (64 KiB of digits)', () => `${'1'.repeat(65_536)}\n`],
    ['a stamp with trailing spaces', (now: number) => `${now - 10}  \n`],
  ])('malformed lane state (%s): reminder shown, stamp rewritten, no stderr', (_name, make) => {
    setTerminals(NO_CANDIDATE);
    writeFileSync(laneFile(), make(Math.floor(Date.now() / 1000)));
    const r = adviseShown();
    expectLaneLines(contextOf(r));
    expect(r.stderr).toBe('');
    expectFreshStamp();
  });

  it('a lane state file that is a symlink: reminder shown, the link target untouched', () => {
    setTerminals(NO_CANDIDATE);
    const target = join(root, 'lane-target');
    writeFileSync(target, `${Math.floor(Date.now() / 1000)}\n`);
    const before = readFileSync(target, 'utf-8');
    symlinkSync(target, laneFile());
    expectLaneLines(contextOf(adviseShown()));
    expect(readFileSync(target, 'utf-8')).toBe(before);
    expectFreshStamp(); // the name itself was replaced by our regular file (rename, not write-through)
  });

  it('a lane state file that is a FIFO: never opened, reminder shown without blocking', () => {
    setTerminals(NO_CANDIDATE);
    expect(Bun.spawnSync(['mkfifo', laneFile()]).exitCode).toBe(0);
    const r = adviseShown();
    expect(r.ms).toBeLessThan(10_000);
    expectLaneLines(contextOf(r));
    expectFreshStamp();
  });

  // Needs a second uid to own the planted file; without root (chown) this cannot be set up, so the
  // case is covered only by the state_ok -user check in the frozen omcustom-state-io block.
  it.skipIf(process.getuid?.() !== 0)('a lane state file owned by another uid is ignored', () => {
    setTerminals(NO_CANDIDATE);
    writeFileSync(laneFile(), `${Math.floor(Date.now() / 1000)}\n`);
    Bun.spawnSync(['chown', '1', laneFile()]);
    expectLaneLines(contextOf(adviseShown()));
  });

  it('parallel Agent + Task, no idle candidate: exactly one lane-only advisory', async () => {
    setTerminals(NO_CANDIDATE);
    const ctx = onlyAdvisory(await adviseParallel(['Agent', 'Task', 'Agent', 'Task']));
    expectLaneLines(ctx);
    expect(ctx).not.toContain('#2065');
  });

  it('parallel Agent + Task with idle candidates: exactly one advisory carrying both texts', async () => {
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    const ctx = onlyAdvisory(await adviseParallel(['Agent', 'Task', 'Agent', 'Task']));
    expect(ctx).toContain('Idle herdr agents in this project directory (#2065): t1 codex (idle).');
    expectLaneLines(ctx);
  });

  it('parallel Agent + Task, idle set inside its window but lane due: one lane-only advisory', async () => {
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    const now = Math.floor(Date.now() / 1000);
    writeFileSync(idleFile(), `${now - 10} t1:codex\n`);
    writeFileSync(laneFile(), `${now - 310}\n`);
    const ctx = onlyAdvisory(await adviseParallel(['Agent', 'Task', 'Task']));
    expectLaneLines(ctx);
    expect(ctx).not.toContain('#2065');
  });

  it('outside herdr: nothing, no state', () => {
    setTerminals(NO_CANDIDATE);
    expectSilent(advise({}, false));
    expect(readdirSync(state)).toEqual([]);
  });

  it.each([
    'off',
    '0',
    'false',
    'NO',
  ])('disabled (OMCUSTOM_HERDR_ORCHESTRATION=%s): nothing', (v) => {
    setTerminals(NO_CANDIDATE);
    expectSilent(advise({ OMCUSTOM_HERDR_ORCHESTRATION: v }));
    expect(readdirSync(state)).toEqual([]);
  });

  it('detector not active (hc ls fails): nothing', () => {
    setTerminals(NO_CANDIDATE);
    writeFileSync(join(stub, 'ls.json'), 'not json');
    expectSilent(advise());
    expect(existsSync(laneFile())).toBe(false);
  });

  // The real hc-detect.sh adds a "hooks: ..." line there; "candidates:" must stay its last line.
  it('a project whose hooks.json is not wired: the reminder is still shown', () => {
    setTerminals(NO_CANDIDATE);
    mkdirSync(join(work, '.claude/hooks'), { recursive: true });
    writeFileSync(
      join(work, '.claude/hooks/hooks.json'),
      JSON.stringify({
        hooks: { Stop: [{ hooks: [{ type: 'command', command: 'bash .claude/hooks/x.sh' }] }] },
      })
    );
    const detect = Bun.spawnSync(
      [
        'bash',
        join(REPO_ROOT, '.claude/skills/herdr-delegate/scripts/hc-detect.sh'),
        '--cwd',
        work,
      ],
      { env: hookEnv(), cwd: work }
    );
    const lines = detect.stdout.toString().trimEnd().split('\n');
    expect(lines.filter((l) => l.startsWith('hooks: not wired'))).toHaveLength(1);
    expectLaneLines(contextOf(adviseShown()));
  });

  it('an unusable state dir: the lane reminder is emitted every time (fail open)', () => {
    setTerminals(NO_CANDIDATE);
    const missing = join(root, 'no-such-state');
    expectLaneLines(contextOf(adviseShown({ OMCUSTOM_STATE_DIR: missing })));
    expectLaneLines(contextOf(adviseShown({ OMCUSTOM_STATE_DIR: missing })));
    expect(existsSync(missing)).toBe(false);
  });
});

// #2117 item 4: with agy installed but no live agy terminal in this directory, the lane reminder
// also says that agy can be started (Mode A). "Installed" is a file lookup on absolute PATH
// entries; agy is never run.
describe('#2117 herdr-idle-advisor.sh installed-agy sentence', () => {
  const HINT =
    'agy is installed but no agy terminal is live here: start one in Mode A (hc-launch.sh) for an independent review, especially of a change Codex wrote.';

  /**
   * A PATH without the host's own agy: wrappers for jq and the real python3, then the system
   * directories. `front` entries come first.
   */
  function cleanPath(...front: string[]): { PATH: string } {
    const tools = join(root, 'tools');
    mkdirSync(tools, { recursive: true });
    const real = Bun.spawnSync(['python3', '-c', 'import sys; print(sys.executable)']);
    const wrapped = { jq: Bun.which('jq'), python3: real.stdout.toString().trim() };
    for (const [name, target] of Object.entries(wrapped)) {
      expect(target).toBeTruthy();
      writeFileSync(join(tools, name), `#!/bin/sh\nexec "${target}" "$@"\n`);
      chmodSync(join(tools, name), 0o755);
    }
    return { PATH: [...front, tools, '/usr/bin', '/bin'].join(':') };
  }

  /** An executable that leaves a marker when something runs it. */
  function install(dir: string, name = 'agy', mode = 0o755): string {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, name), `#!/bin/sh\n: > "${join(root, 'agy-ran')}"\n`);
    chmodSync(join(dir, name), mode);
    return dir;
  }

  it.each(['agy', 'antigravity'])('%s installed, none running: the sentence is added', (name) => {
    setTerminals(NO_CANDIDATE);
    const env = cleanPath(install(join(root, 'bin'), name));
    const ctx = contextOf(adviseShown(env));
    expectLaneLines(ctx);
    expect(ctx.split(HINT).length - 1).toBe(1);
    expect(ctx.split('\n').length).toBeLessThanOrEqual(4);
    expect(existsSync(join(root, 'agy-ran'))).toBe(false);
    // The detector's two calls only: the install lookup adds no hc call.
    expect(readFileSync(join(stub, 'calls.log'), 'utf-8')).toBe('ls --json\nget --json t1\n');
    // Same reminder, same 300 s limit: no second advisory of its own.
    expectSilent(advise(env));
  });

  it('installed, idle codex candidate: one advisory with the candidate and the sentence', () => {
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    const ctx = contextOf(adviseShown(cleanPath(install(join(root, 'bin')))));
    expect(ctx).toContain('Idle herdr agents in this project directory (#2065): t1 codex (idle).');
    expect(ctx.split(HINT).length - 1).toBe(1);
    expect(ctx).not.toContain('+agy');
  });

  it.each([
    ['agy', 'idle'],
    ['agy', 'working'],
    ['antigravity', 'blocked'],
    ['Antigravity', 'done'],
  ])('installed and running (%s, %s): no sentence', (app, status) => {
    setTerminals([{ address: 't1', app, status }]);
    const ctx = contextOf(adviseShown(cleanPath(install(join(root, 'bin')))));
    expectLaneLines(ctx);
    expect(ctx).not.toContain('agy is installed');
  });

  it('a live agy in another directory is not a candidate here: the sentence is added', () => {
    setTerminals([{ address: 't1', app: 'agy', status: 'idle' }]);
    writeFileSync(
      join(stub, 'get-t1.json'),
      JSON.stringify({
        address: 't1',
        state: 'live',
        status: { state: 'idle', app: 'agy' },
        cwd: root,
      })
    );
    expect(contextOf(adviseShown(cleanPath(install(join(root, 'bin')))))).toContain(HINT);
  });

  it('not installed: no sentence', () => {
    setTerminals(NO_CANDIDATE);
    const ctx = contextOf(adviseShown(cleanPath()));
    expectLaneLines(ctx);
    expect(ctx).not.toContain('agy is installed');
  });

  it('reachable only through a relative or empty PATH entry: no sentence', () => {
    setTerminals(NO_CANDIDATE);
    install(join(work, 'relbin'));
    install(work); // what an empty entry would resolve to
    const env = cleanPath('relbin', '', '.');
    const ctx = contextOf(adviseShown(env));
    expectLaneLines(ctx);
    expect(ctx).not.toContain('agy is installed');
    expect(existsSync(join(root, 'agy-ran'))).toBe(false);
  });

  it('a non-executable file or a directory named agy: no sentence', () => {
    setTerminals(NO_CANDIDATE);
    const plain = install(join(root, 'plain'), 'agy', 0o644);
    mkdirSync(join(root, 'dirs', 'agy'), { recursive: true });
    const ctx = contextOf(adviseShown(cleanPath(plain, join(root, 'dirs'))));
    expectLaneLines(ctx);
    expect(ctx).not.toContain('agy is installed');
  });
});
