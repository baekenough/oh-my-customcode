import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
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
import { join, resolve } from 'node:path';
import { defined, envWithoutGit } from '../../helpers/git-env.js';
import { silentUtf8Locale } from '../../helpers/silent-locale.js';
import { endGroup } from '../../helpers/wait-for.js';

// #2146: herdr-idle-advisor.sh never ended when its stdin was closed, and wrote to stderr when
// OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS held a character that bash counts inside [0-9]. Same stub-hc
// sandbox as the #2065 and #2097 suites.

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const ADVISOR = join(REPO_ROOT, '.claude/hooks/scripts/herdr-idle-advisor.sh');
const SELF = 't0';
const TIMEOUT_MS = 15_000;
const HUNG_AFTER_MS = 20_000;
// Above the limits of the runs and waits of one test, so that these end first (#2156). Set here,
// because tests/helpers/default-timeout.ts reaches only the first file of a serial run.
setDefaultTimeout(90_000);
// The advisor kills its detector after 2000 ms and then stays silent; a slow silent run is repeated.
const DEADLINE_HIT_MS = 2_000;
const ATTEMPTS = 3;

let root: string;
let work: string;
let state: string;
let stub: string;
let hc: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'omcc-herdr-2146-')));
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
      '  get) cat "$d/get.json" ;;',
      '  *) exit 2 ;;',
      'esac',
      '',
    ].join('\n')
  );
  chmodSync(hc, 0o755);
  writeFileSync(join(stub, 'bash-env.sh'), WATCH_DETECTOR);
  writeFileSync(
    join(stub, 'ls.json'),
    JSON.stringify({ terminals: [{ address: 't1', state: 'live' }] })
  );
  writeFileSync(
    join(stub, 'get.json'),
    JSON.stringify({
      address: 't1',
      state: 'live',
      status: { state: 'idle', app: 'codex' },
      cwd: work,
    })
  );
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function env(extra: Record<string, string> = {}): Record<string, string> {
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
    BASH_ENV: join(stub, 'bash-env.sh'),
    HC_TERMINAL_ID: SELF,
    OMCUSTOM_STATE_DIR: state,
    CLAUDE_PROJECT_DIR: REPO_ROOT,
    ...extra,
  };
}

interface Run {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  ms: number;
}

function once(extra: Record<string, string>): Run {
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
    env: env(extra),
    cwd: work,
    timeout: TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  const ms = performance.now() - t0;
  if (p.exitedDueToTimeout || p.signalCode) {
    throw new Error(
      `the hook was stopped (${p.signalCode}) after ${Math.round(ms)} ms, it did not end by itself`
    );
  }
  return {
    exitCode: p.exitCode,
    stdout: p.stdout.toString(),
    stderr: p.stderr.toString(),
    ms,
  };
}

/** How often the stub hc was called so far. */
function hcCalls(): number {
  const log = join(stub, 'calls.log');
  return existsSync(log) ? readFileSync(log, 'utf-8').split('\n').length - 1 : 0;
}

// bash reads this file before each script (BASH_ENV): a detector that comes to its end writes that
// down; one that is killed at the limit does not. $0 is the script only once it runs.
const WATCH_DETECTOR =
  'trap \'case "$0" in */hc-detect.sh) echo finished >> "$HC_STUB_DIR/finished.log" ;; esac\' EXIT\n';
const finishedLog = (): string => join(stub, 'finished.log');

/** How often the detector came to its end so far. */
function finishes(): number {
  const file = finishedLog();
  const finished = existsSync(file) ? readFileSync(file, 'utf-8').split('\n').length - 1 : 0;
  return finished;
}

/**
 * True for a silent run that the limit of the detector explains: it was started (the stub hc was
 * called) and did not finish. `before`: hcCalls() and finishes() up to this run.
 */
const hitDeadline = (r: Run, before: [number, number]): boolean =>
  r.exitCode === 0 &&
  r.stdout === '' &&
  r.stderr === '' &&
  r.ms >= DEADLINE_HIT_MS &&
  hcCalls() > before[0] &&
  finishes() === before[1];

/** A run that must print: repeated only when it hit the detector deadline. */
function shown(extra: Record<string, string> = {}): Run {
  let before: [number, number] = [hcCalls(), finishes()];
  let r = once(extra);
  for (let i = 1; i < ATTEMPTS && hitDeadline(r, before); i++) {
    before = [hcCalls(), finishes()];
    r = once(extra);
  }
  return r;
}

function expectAdvisory(r: Run): void {
  expect({ exitCode: r.exitCode, stderr: r.stderr }).toEqual({ exitCode: 0, stderr: '' });
  expect(r.stdout).toContain(
    'Idle herdr agents in this project directory (#2065): t1 codex (idle).'
  );
}

describe('#2146 herdr-idle-advisor.sh closed stdin', () => {
  it('ends at once: exit 0, silent, no hc call, no state', async () => {
    // Its own process group, so that a hang cannot leave the hook's children behind.
    const p = Bun.spawn(['bash', '-c', 'exec bash "$1" 0<&-', '_', ADVISOR], {
      stdin: 'ignore',
      stdout: 'pipe',
      stderr: 'pipe',
      env: env(),
      cwd: work,
      detached: true,
    });
    const code = await Promise.race([
      p.exited,
      Bun.sleep(HUNG_AFTER_MS).then(() => 'hung' as const),
    ]);
    if (code === 'hung') {
      endGroup(p);
    }
    expect(code).toBe(0);
    expect(await new Response(p.stdout).text()).toBe('');
    expect(await new Response(p.stderr).text()).toBe('');
    expect(existsSync(join(stub, 'calls.log'))).toBe(false);
    expect(readdirSync(state)).toEqual([]);
  });

  it('the same sandbox with stdin open prints the advisory', () => {
    expectAdvisory(shown());
    expect(readFileSync(join(stub, 'calls.log'), 'utf-8')).toContain('ls --json');
  });
});

describe('#2146 herdr-idle-advisor.sh timeout value', () => {
  // U+2185 is inside [0-9] in bash 3.2 under en_US.UTF-8. A machine without that locale makes bash
  // itself warn on stderr, so another UTF-8 locale is used there; without any that bash accepts
  // silently the two cases are skipped.
  const utf8 = silentUtf8Locale();

  it.skipIf(utf8 === undefined).each<[string, Record<string, string>]>([
    ['U+2185', {}],
    ['U+2185 and errexit', { SHELLOPTS: 'errexit' }],
  ])(
    `%s under ${utf8 ?? '(skipped: bash accepts no UTF-8 locale silently)'}: no stderr, advisory shown`,
    (_name, extra) => {
      expectAdvisory(
        shown({ ...extra, LC_ALL: utf8 ?? '', OMCUSTOM_HERDR_ADVISOR_TIMEOUT_MS: '\u2185' })
      );
    }
  );
});
