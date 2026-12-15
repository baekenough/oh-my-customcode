import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  chmodSync,
  existsSync,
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
const INSTRUCTION =
  'Use the herdr-delegate skill: check idle herdr agents at every delegation point; verification/review by a different model family.';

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
      'mode=$(cat "$d/mode" 2>/dev/null)',
      'case "$mode" in',
      '  fail) exit 1 ;;',
      '  hang) echo $$ > "$d/hang.pid"; exec sleep 30 ;;',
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
});

afterEach(() => {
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
  return {
    exitCode: p.exitCode,
    stdout: p.stdout.toString(),
    stderr: p.stderr.toString(),
    ms: performance.now() - t0,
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
const DEADLINE_HIT_MS = 1_900;
const ADVISE_ATTEMPTS = 3;

/** advise().stdout for calls that must emit the advisory; retries only a detector-deadline miss. */
function adviseShown(extra: Record<string, string> = {}, inside = true, tool = 'Agent'): string {
  let r = advise(extra, inside, tool);
  for (
    let attempt = 1;
    attempt < ADVISE_ATTEMPTS && r.exitCode === 0 && r.stdout === '' && r.ms >= DEADLINE_HIT_MS;
    attempt++
  ) {
    r = advise(extra, inside, tool);
  }
  return r.stdout;
}

function contextOf(r: Run, event: string): string {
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
    const r = advise({ OMCUSTOM_HERDR_ORCHESTRATION: 'on' });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).not.toBe('');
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

  it('no idle/done candidate: no output, the empty set is recorded', () => {
    setTerminals([
      { address: 't1', app: 'codex', status: 'working' },
      { address: 't2', app: 'antigravity', status: 'blocked' },
    ]);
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
    const env = hookEnv();
    const input = new TextEncoder().encode(agentInput());
    const procs = Array.from({ length: 4 }, () =>
      Bun.spawn(['bash', ADVISOR], {
        stdin: input,
        stdout: 'pipe',
        stderr: 'pipe',
        env,
        cwd: sb.work,
      })
    );
    const outs = await Promise.all(
      procs.map(async (p) => {
        const [stdout, stderr, code] = await Promise.all([
          new Response(p.stdout).text(),
          new Response(p.stderr).text(),
          p.exited,
        ]);
        return { stdout, stderr, code };
      })
    );
    expect(outs.map((o) => o.code)).toEqual([0, 0, 0, 0]);
    expect(outs.map((o) => o.stderr)).toEqual(['', '', '', '']);
    expect(outs.filter((o) => o.stdout !== '')).toHaveLength(1);
    expect(existsSync(`${throttleFile()}.lock`)).toBe(false);
  });

  it('a fresh claim dir held by another call suppresses; a stale one (5 min) is taken over', () => {
    setTerminals(IDLE_SET);
    const claim = `${throttleFile()}.lock`;
    mkdirSync(claim);
    expectSilent(advise());
    const old = Date.now() / 1000 - 300;
    utimesSync(claim, old, old);
    expect(adviseShown()).not.toBe('');
    expect(existsSync(claim)).toBe(false);
  });

  it('an unusable state dir (missing): advisory emitted every time (fail open), nothing created', () => {
    setTerminals(IDLE_SET);
    const missing = join(sb.root, 'no-such-state');
    expect(adviseShown({ OMCUSTOM_STATE_DIR: missing })).not.toBe('');
    expect(adviseShown({ OMCUSTOM_STATE_DIR: missing })).not.toBe('');
    expect(existsSync(missing)).toBe(false);
  });

  it('the claim name taken by a regular file: advisory emitted every time (fail open)', () => {
    setTerminals(IDLE_SET);
    writeFileSync(`${throttleFile()}.lock`, '');
    expect(adviseShown()).not.toBe('');
    expect(adviseShown()).not.toBe('');
  });

  it('a world-writable state dir fails state_dir_ok: advisory emitted, no state written', () => {
    setTerminals(IDLE_SET);
    chmodSync(sb.state, 0o777);
    expect(adviseShown()).not.toBe('');
    expect(adviseShown()).not.toBe('');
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

  it('hc hanging: silent after the 2 s bound, and the hung hc is killed with its group', () => {
    setTerminals(IDLE_SET);
    setMode('hang');
    const r = advise();
    expectSilent(r);
    expect(r.ms).toBeGreaterThanOrEqual(1_900);
    expect(r.ms).toBeLessThan(5_000);
    const pid = Number(readFileSync(join(sb.stub, 'hang.pid'), 'utf-8').trim());
    expect(Number.isInteger(pid) && pid > 1).toBe(true);
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch {
      alive = false;
    }
    expect(alive).toBe(false);
  });

  it('OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS lowers the bound; values above 2000 are ignored', () => {
    setTerminals(IDLE_SET);
    setMode('hang');
    const fast = advise({ OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS: '300' });
    expectSilent(fast);
    expect(fast.ms).toBeLessThan(1_800);
    const capped = advise({ OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS: '9000' });
    expectSilent(capped);
    expect(capped.ms).toBeLessThan(5_000);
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
    mkdirSync(join(dir, '.claude/skills'), { recursive: true });
    writeFileSync(join(dir, 'CLAUDE.md'), '# fixture rules\n');
    symlinkSync(SKILL_DIR, join(dir, '.claude/skills/herdr-delegate'));
    return dir;
  }

  function reinject(extra: Record<string, string> = {}, inside = true): Run {
    return run(
      REINJECT,
      hookEnv({ CLAUDE_PROJECT_DIR: project(), ...extra }, inside),
      JSON.stringify({ hook_event_name: 'SessionStart', source: 'compact', cwd: sb.work })
    );
  }

  const herdrBlock = (rows: string): string =>
    `[herdr-delegate] This session runs inside herdr. Terminals in this directory (address agent state):\n${rows}\n${INSTRUCTION}`;

  it('inside herdr: CLAUDE.md, then the terminal list and the instruction line', () => {
    setTerminals(IDLE_SET);
    const r = reinject();
    expect(r.exitCode).toBe(0);
    const ctx = contextOf(r, 'SessionStart');
    expect(ctx).toBe(
      `[claude-md-reinject] CLAUDE.md re-injection (source: compact)\n\n# fixture rules\n\n${herdrBlock(
        '- t1 codex idle\n- t2 antigravity done\n- t3 codex working\n- t5 bash idle\n- t6 claude-code idle'
      )}`
    );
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
    const ctx = contextOf(reinject(), 'SessionStart');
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
    const r = reinject();
    expect(r.ms).toBeLessThan(5_000);
    expect(contextOf(r, 'SessionStart')).not.toContain('[herdr-delegate]');
  });

  it('CLAUDE.md opted out and no task state: the herdr note alone', () => {
    setTerminals([{ address: 't1', app: 'codex', status: 'idle' }]);
    const r = reinject({ OMCUSTOM_CLAUDEMD_REINJECT: 'off' });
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
      expect(group?.hooks).toEqual([{ type: 'command', command: COMMAND, timeout: 5 }]);
      expect(group?.description?.startsWith('PreToolUse|herdr idle-agent advisory (#2065)')).toBe(
        true
      );
    });

    it(`${tree || 'root '}settings.json: the generated group matches Agent|Task`, () => {
      const groups = groupsWithAdvisor(join(REPO_ROOT, tree, '.claude/settings.json'));
      expect(groups).toHaveLength(1);
      expect(groups[0]?.matcher).toBe('Agent|Task');
      expect(groups[0]?.hooks).toEqual([{ type: 'command', command: COMMAND, timeout: 5 }]);
    });
  }

  it('settings.json skillOverrides turns the templates copy of herdr-delegate off', () => {
    const json = JSON.parse(readFileSync(join(REPO_ROOT, '.claude/settings.json'), 'utf-8')) as {
      skillOverrides?: Record<string, string>;
    };
    expect(json.skillOverrides?.['templates:herdr-delegate']).toBe('off');
  });
});
