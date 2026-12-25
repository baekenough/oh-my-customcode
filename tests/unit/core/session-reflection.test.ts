/**
 * Tests for session-reflection.sh hook (Phase 1 MVP).
 *
 * The script is a Stop hook:
 * - Reads Stop-hook JSON from stdin
 * - Spawns a background worker to analyse the session transcript
 * - Immediately echoes stdin back to stdout (pass-through) and exits 0
 *
 * ── Transcript schema (this is the part that was previously wrong) ──────────────────────
 * Measured 2026-08-05 against real transcripts (#1553): JSONL lines carry NO top-level
 * `role`/`content`. Role lives at `.message.role`, blocks at `.message.content`, and there
 * is exactly ONE content block per line — so a single assistant TURN spans MULTIPLE lines
 * and must be reconstructed before the R008 adjacency test means anything. `isSidechain:
 * true` marks subagent lines. Tool results arrive as `.message.role == "user"` with
 * `tool_result` blocks and are NOT turn boundaries; only a genuine prompt ends a turn.
 *
 * The previous fixtures used a top-level `{role, content:[...]}` shape, which matched the
 * worker's buggy `.role`/`.content` selectors — the suite passed green while the analyzer
 * matched zero lines of any real transcript (0-layer detection). Fixtures below build the
 * REAL schema, and this file is the twin of r007-r008-drift-advisor.test.ts: the two share
 * fixture conventions, so both must be corrected together or the next copy re-contaminates.
 *
 * Test strategy:
 * - Use OMCUSTOM_TRANSCRIPT_BASE + OMCUSTOM_PROJECT_ROOT env-overrides to
 *   isolate every test in a temporary directory (no global state).
 * - Run the script directly against the templates/ canonical copy.
 * - Poll the reflection log until the owned worker has exited, so every assertion reads a
 *   complete entry (waitForLog, #1981).
 *
 * Fixtures
 * ─────────
 * 1. Clean transcript       → log emitted, R007=0 R008=0
 * 2. R007 violation         → R007 count ≥ 1, sample line in log
 * 3. R008 violation         → R008 count ≥ 1, sample line in log
 * 4. OMCUSTOM_SESSION_REFLECTION=off → analysis skipped, no log file
 * 5. Sample cap             → ≤ 3 sample entries even with 5 violations
 * 6. Multi-line turn reconstruction + isSidechain filtering (#1553)
 */

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// ── Canonical script path (tests always target templates/) ──
const SCRIPTS_DIR = resolve(import.meta.dir, '../../../templates/.claude/hooks/scripts');
// OMCUSTOM_TEST_REFLECTION_SCRIPT is test-only: it lets a mutation run point this suite at a
// scratch copy of the hook (#2021 mutation proof) without touching the tracked scripts.
const SCRIPT =
  process.env.OMCUSTOM_TEST_REFLECTION_SCRIPT ?? join(SCRIPTS_DIR, 'session-reflection.sh');

// ── Helpers ──

/** One hook process spawned by the current test and the state dir its worker is created in. */
interface Spawned {
  pid: number;
  stateDir: string;
}

/** Every hook process spawned by the current test (reset in beforeEach). */
let spawned: Spawned[] = [];

/**
 * #2048: every hook run gets OMCUSTOM_STATE_DIR = this per-file sandbox (unless a test passes its
 * own), so worker scripts and the worker error log never reach the real per-user state directory.
 */
const STATE_DIR = mkdtempSync(join(tmpdir(), 'omcc-session-reflection-state-'));
afterAll(() => {
  rmSync(STATE_DIR, { recursive: true, force: true });
});

/**
 * The hook backgrounds a worker as
 * `${OMC_STATE_DIR}/.claude-reflection-worker-${PPID}-$$.XXXXXX` (mktemp, so the random
 * suffix is unpredictable, #2021; under the state dir since #2040, #2048) and removes it as its last
 * action. From this process, the hook's PPID is process.pid and `$$` is the spawned child's pid. The
 * suffix cannot be derived, so the live worker scripts of one hook process are found by a prefix
 * scan of the state dir that spawn ran with (recorded per spawn, so an exported
 * OMCUSTOM_STATE_DIR is followed too). The static contract test below pins this naming against
 * the script.
 */
function workerScripts(s: Spawned): string[] {
  const prefix = `.claude-reflection-worker-${process.pid}-${s.pid}.`;
  let names: string[];
  try {
    names = readdirSync(s.stateDir);
  } catch {
    return [];
  }
  return names.filter((name) => name.startsWith(prefix));
}

/** Poll until no tracked worker script exists (worker finished) or the deadline passes. */
async function waitForWorkers(timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!spawned.some((s) => workerScripts(s).length > 0)) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Owned reflection worker did not finish before teardown deadline');
}

interface ScriptResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Run session-reflection.sh with given stdin and env overrides.
 * Resolves when parent stdio closes; detached worker completion is a separate
 * waitForWorkers()/waitForLog() contract, not implied by this promise.
 */
function runScript(
  stdinJson: string,
  env: Record<string, string> = {},
  cwd?: string
): Promise<ScriptResult> {
  return new Promise((done) => {
    const childEnv: Record<string, string | undefined> = {
      ...process.env,
      OMCUSTOM_STATE_DIR: STATE_DIR,
      ...env,
    };
    const child = spawn('bash', [SCRIPT], {
      env: childEnv,
      cwd: cwd ?? tmpdir(),
    });
    // The hook uses a non-empty OMCUSTOM_STATE_DIR verbatim (#2048); runScript always sets one.
    const stateDir = childEnv.OMCUSTOM_STATE_DIR || STATE_DIR;
    if (child.pid !== undefined) spawned.push({ pid: child.pid, stateDir });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c: string) => {
      stdout += c;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (c: string) => {
      stderr += c;
    });
    child.on('close', (code) => done({ stdout, stderr, exitCode: code ?? -1 }));
    child.stdin.write(stdinJson);
    child.stdin.end();
  });
}

/** Build the Stop-hook JSON payload. */
function stopInput(sessionId: string): string {
  return JSON.stringify({ session_id: sessionId, stop_reason: 'end_turn' });
}

// ── Real-schema transcript line builders (mirrors r007-r008-drift-advisor.test.ts) ──────
// One content block PER LINE — this is what real Claude Code transcripts look like.

let uuidSeq = 0;
function nextUuid(): string {
  uuidSeq += 1;
  return `sr-uuid-${uuidSeq}`;
}

/**
 * Build the JSONL lines for ONE assistant turn: one line per content block.
 * Returns an ARRAY of lines — the multi-line turn helper the old fixtures lacked.
 */
function assistantTurn(blocks: object[], opts: { sidechain?: boolean } = {}): string[] {
  return blocks.map((block) =>
    JSON.stringify({
      type: 'assistant',
      uuid: nextUuid(),
      parentUuid: null,
      isSidechain: opts.sidechain === true,
      message: { role: 'assistant', content: [block] },
    })
  );
}

/** Build a genuine user prompt line (string content) — this IS a turn boundary. */
function userTurn(text: string): string[] {
  return [
    JSON.stringify({
      type: 'user',
      uuid: nextUuid(),
      isSidechain: false,
      message: { role: 'user', content: text },
    }),
  ];
}

/** Build a tool_result line — role "user", but NOT a turn boundary. */
function toolResultLine(toolUseId: string): string[] {
  return [
    JSON.stringify({
      type: 'user',
      uuid: nextUuid(),
      isSidechain: false,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: toolUseId, content: 'ok' }],
      },
    }),
  ];
}

/**
 * Poll a file until it contains expectedText, or timeout. No worker semantics: use it for
 * single-write marker files only, never for the reflection log (see waitForLog).
 * Returns the file content (or '' on timeout/absent).
 */
async function waitForText(path: string, expectedText: string, timeoutMs = 8000): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(path)) {
      const text = await readFile(path, 'utf-8');
      if (text.includes(expectedText)) return text;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return existsSync(path) ? readFile(path, 'utf-8') : '';
}

/**
 * Poll the reflection log until it holds a COMPLETE entry containing expectedText (#1981).
 *
 * The worker appends its entry through one `{ echo …; printf …; } >> LOG_FILE` group, i.e. one
 * write per line, so a reader can observe a partial entry (CI saw only the header and the R007
 * line). The entry's last line also varies (crons line, last sample, dangling or cron lists), so
 * no fixed final-line marker exists. The hook's subshell runs `rm -f "$WORKER_SCRIPT"` only after
 * the worker process has exited, so a missing owned worker script means the group write is done.
 * The worker check therefore happens BEFORE the read that is returned.
 * Returns the file content (or the current content / '' on timeout).
 */
async function waitForLog(
  logPath: string,
  expectedText: string,
  timeoutMs = 8000
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const workersDone = !spawned.some((s) => workerScripts(s).length > 0);
    if (workersDone && existsSync(logPath)) {
      const text = await readFile(logPath, 'utf-8');
      if (text.includes(expectedText)) return text;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  return existsSync(logPath) ? readFile(logPath, 'utf-8') : '';
}

// ── Per-test isolated environment ──

let tmpRoot: string;
let transcriptDir: string;
let reflectionsDir: string;

beforeEach(async () => {
  spawned = [];
  tmpRoot = join(tmpdir(), `sr-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  transcriptDir = join(tmpRoot, 'transcripts');
  reflectionsDir = join(tmpRoot, '.claude', 'outputs', 'reflections');
  await mkdir(transcriptDir, { recursive: true });
  await mkdir(reflectionsDir, { recursive: true });
});

afterEach(async () => {
  // Wait for the disowned background worker (its script file disappears when it is done)
  // before deleting tmpRoot; bounded at 2000ms.
  await waitForWorkers();
  await rm(join(STATE_DIR, `.claude-reflection-err-${process.pid}.log`), { force: true });
  await rm(tmpRoot, { recursive: true, force: true });
});

/** Write a .jsonl transcript and return the expected log path. */
async function writeTranscript(sessionId: string, lines: string[]): Promise<string> {
  await writeFile(join(transcriptDir, `${sessionId}.jsonl`), `${lines.join('\n')}\n`);
  // bun:test forces TZ=UTC but the bash worker uses the system local date.
  // Use execFileSync('date', ['+%Y-%m-%d']) — same logic as the worker — to guarantee the paths match.
  const date = execFileSync('date', ['+%Y-%m-%d']).toString().trim();
  return join(reflectionsDir, `${date}.md`);
}

/** Common env overrides for an isolated test run. */
function testEnv(): Record<string, string> {
  return {
    OMCUSTOM_TRANSCRIPT_BASE: transcriptDir,
    OMCUSTOM_PROJECT_ROOT: tmpRoot,
  };
}

// ════════════════════════════════════════════════════════════════
// File existence & syntax
// ════════════════════════════════════════════════════════════════

describe('session-reflection.sh — file existence', () => {
  it('exists at templates/.claude/hooks/scripts/session-reflection.sh', () => {
    expect(existsSync(SCRIPT)).toBe(true);
  });

  it('passes bash -n syntax check', async () => {
    const r = await new Promise<{ exitCode: number; stderr: string }>((res) => {
      const c = spawn('bash', ['-n', SCRIPT]);
      let stderr = '';
      c.stderr.setEncoding('utf8');
      c.stderr.on('data', (d: string) => {
        stderr += d;
      });
      c.on('close', (code) => res({ exitCode: code ?? -1, stderr }));
    });
    expect(r.exitCode).toBe(0);
    expect(r.stderr).toBe('');
  });

  it('selects role/content from .message (real transcript schema), not top-level', async () => {
    // Regression guard for #1553: the worker's top-level `.role` selector matched nothing in
    // any real transcript, making this analyzer a 0-layer detector.
    const src = await Bun.file(SCRIPT).text();
    expect(src).toContain('.message.role');
    expect(src).toContain('.message.content');
    expect(src).not.toMatch(/jq -r '\.role \/\/ empty'/);
  });

  it('keeps the worker-script naming contract that waitForWorkers() relies on', async () => {
    // waitForWorkers() scans each spawn's state dir (OMCUSTOM_STATE_DIR) for
    // `.claude-reflection-worker-${process.pid}-${childPid}.`. If the hook renames, moves or stops
    // removing that file, the wait silently becomes a no-op. The name must come from mktemp
    // (O_EXCL, 0600), never a predictable fixed name (#2021), and the file is used only after
    // state_ok accepts it (#2040).
    const src = await Bun.file(SCRIPT).text();
    expect(src).toContain(
      `WORKER_SCRIPT=$(mktemp "\${OMC_STATE_DIR}/.claude-reflection-worker-\${PPID}-$$.XXXXXX" 2>/dev/null)`
    );
    expect(src).toContain('if ! state_ok "$WORKER_SCRIPT"; then rm -f "$WORKER_SCRIPT"');
    expect(src).toContain('rm -f "$WORKER_SCRIPT"');
    expect(src).not.toContain('-$$.sh"');
    expect(src).not.toContain('mktemp "/tmp/');
  });

  it('positive control: a spawned bash sees PPID === process.pid and $$ === child.pid', async () => {
    // The contract test above only pins the hook's SOURCE text. waitForWorkers() additionally
    // assumes that, at runtime, a child spawned the way runScript() spawns it has
    // $PPID === process.pid and $$ === child.pid. If that ever stopped holding (e.g. a Bun
    // process-model change or an intermediate shell), the derived worker path would never match
    // and waitForWorkers() would silently become a no-op. This probes the same relationship
    // with the same spawn shape (same env/cwd handling, piped stdio) as runScript().
    const probe = await new Promise<{ pid: number | undefined; stdout: string }>((done) => {
      const child = spawn('bash', ['-c', 'echo "$PPID $$"'], {
        env: { ...process.env },
        cwd: tmpdir(),
      });
      let stdout = '';
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (c: string) => {
        stdout += c;
      });
      child.on('close', () => done({ pid: child.pid, stdout }));
      child.stdin.end();
    });
    const [ppid, selfPid] = probe.stdout.trim().split(/\s+/).map(Number);
    expect(ppid).toBe(process.pid);
    expect(selfPid).toBe(probe.pid as number);
  });
});

// ════════════════════════════════════════════════════════════════
// Pass-through protocol
// ════════════════════════════════════════════════════════════════

describe('session-reflection.sh — Stop hook pass-through', () => {
  it('echoes stdin unchanged and exits 0 (no transcript)', async () => {
    const input = stopInput('nonexistent-xyz');
    const r = await runScript(input);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe(input);
  });

  it('exits 0 when jq is absent (PATH stripped)', async () => {
    const input = stopInput('no-jq-test');
    const r = await runScript(input, { PATH: '/usr/bin:/bin' });
    expect(r.exitCode).toBe(0);
  });

  it('exits 0 when session_id is missing from input', async () => {
    const input = JSON.stringify({ stop_reason: 'end_turn' });
    const r = await runScript(input);
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe(input);
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 1: clean transcript
// ════════════════════════════════════════════════════════════════

// Worker-only jq wrapper: owned PATH injection, not a native Claude survival probe.
// Parent jq calls pass through; injected jq stderr retains existing analysis suppression.
async function workerJqEnv(mode: 'hold' | 'fail'): Promise<Record<string, string>> {
  const binDir = join(tmpRoot, 'worker-bin');
  await mkdir(binDir);
  const realJq = execFileSync('bash', ['-c', 'command -v jq']).toString().trim();
  const wrapper = join(binDir, 'jq');
  await writeFile(
    wrapper,
    `${[
      '#!/bin/bash',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: literal bash ${1:-} in fixture script
      'if [ "${1:-}" = -Rsr ]; then',
      '  printf "%s\\n" "[fixture] worker jq diagnostic" >&2',
      '  printf "%s\\n" entered > "$OMCC_WORKER_ENTERED"',
      '  if [ "$OMCC_WORKER_MODE" = fail ]; then exit 7; fi',
      '  while [ ! -f "$OMCC_WORKER_RELEASE" ]; do sleep 0.01; done',
      'fi',
      'exec "$OMCC_REAL_JQ" "$@"',
    ].join('\n')}\n`
  );
  await chmod(wrapper, 0o700);
  return {
    ...testEnv(),
    PATH: `${binDir}:${process.env.PATH ?? ''}`,
    OMCC_REAL_JQ: realJq,
    OMCC_WORKER_MODE: mode,
    OMCC_WORKER_ENTERED: join(tmpRoot, 'worker-entered'),
    OMCC_WORKER_RELEASE: join(tmpRoot, 'worker-release'),
  };
}

describe('session-reflection.sh — detached worker lifecycle (#1800)', () => {
  it('closes parent pipes before held worker completion, then logs and self-removes', async () => {
    const sid = 'held-worker';
    const logPath = await writeTranscript(sid, [
      ...userTurn('fixture'),
      ...assistantTurn([{ type: 'text', text: '┌─ Agent: fixture' }]),
    ]);
    const env = await workerJqEnv('hold');
    const releasePath = env.OMCC_WORKER_RELEASE as string;
    // A safety release prevents an inherited-pipe regression from hanging teardown.
    // No wall-clock speed threshold is asserted; the marker orders completion.
    const failsafe = setTimeout(() => writeFileSync(releasePath, 'release'), 8000);
    try {
      const input = stopInput(sid);
      const result = await runScript(input, env);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(`${input}\n`);
      expect(result.stderr).toBe('');
      expect(spawned.some((s) => workerScripts(s).length > 0)).toBe(true);
      expect(existsSync(logPath)).toBe(false);
      // The worker is still held here, so the worker-aware waitForLog would never return.
      expect(await waitForText(env.OMCC_WORKER_ENTERED as string, 'entered')).toContain('entered');
      await writeFile(releasePath, 'release');
      const log = await waitForLog(logPath, 'Total assistant turns analyzed: 1');
      expect(log).toContain('**R007 violations**: 0');
      expect(log).toContain('**R008 violations**: 0');
      await waitForWorkers();
      expect(spawned.every((s) => workerScripts(s).length === 0)).toBe(true);
      const diagnostic = await readFile(
        join(STATE_DIR, `.claude-reflection-err-${process.pid}.log`),
        'utf-8'
      );
      expect(diagnostic).not.toContain('[fixture] worker jq diagnostic');
      expect(diagnostic).toContain('[session-reflection] Analysis complete:');
    } finally {
      clearTimeout(failsafe);
      await writeFile(releasePath, 'release');
      await waitForWorkers();
    }
  }, 15000);

  it('retains worker stderr and analysis fallback when owned jq exits with an error', async () => {
    const sid = 'failed-worker-analysis';
    const logPath = await writeTranscript(sid, [
      ...userTurn('fixture'),
      ...assistantTurn([{ type: 'text', text: 'Missing header in fixture' }]),
    ]);
    const input = stopInput(sid);
    const result = await runScript(input, await workerJqEnv('fail'));
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(`${input}\n`);
    expect(result.stderr).toBe('');
    const log = await waitForLog(logPath, 'Total assistant turns analyzed: 0');
    // jq failure uses the existing empty-analysis fallback; it is not proof
    // that this deliberately violating transcript contains no violations.
    expect(log).toContain('**R007 violations**: 0');
    expect(log).toContain('**R008 violations**: 0');
    await waitForWorkers();
    expect(spawned.every((s) => workerScripts(s).length === 0)).toBe(true);
    const diagnostic = await readFile(
      join(STATE_DIR, `.claude-reflection-err-${process.pid}.log`),
      'utf-8'
    );
    expect(diagnostic).not.toContain('[fixture] worker jq diagnostic');
    expect(diagnostic).toContain('[session-reflection] Analysis complete:');
  }, 15000);
});

describe('session-reflection.sh — unpredictable worker and err-log names (#2021)', () => {
  /** A state dir under tmpRoot (owned by this uid) so planted nodes are the only variable. */
  async function stateDirEnv(): Promise<{
    dir: string;
    errLog: string;
    env: Record<string, string>;
  }> {
    const dir = join(tmpRoot, 'state');
    await mkdir(dir);
    return {
      dir,
      errLog: join(dir, `.claude-reflection-err-${process.pid}.log`),
      env: { ...testEnv(), OMCUSTOM_STATE_DIR: dir },
    };
  }

  async function transcriptFor(sid: string): Promise<string> {
    return writeTranscript(sid, [
      ...userTurn('fixture'),
      ...assistantTurn([{ type: 'text', text: '┌─ Agent: fixture' }]),
    ]);
  }

  it('creates the worker script by mktemp: random suffix, mode 0600, no fixed .sh name', async () => {
    const sid = 'mktemp-worker';
    const logPath = await transcriptFor(sid);
    const env = await workerJqEnv('hold');
    const releasePath = env.OMCC_WORKER_RELEASE as string;
    const failsafe = setTimeout(() => writeFileSync(releasePath, 'release'), 8000);
    try {
      const result = await runScript(stopInput(sid), env);
      expect(result.exitCode).toBe(0);
      expect(await waitForText(env.OMCC_WORKER_ENTERED as string, 'entered')).toContain('entered');
      // The worker is held, so its script exists right now.
      const names = spawned.flatMap((s) => workerScripts(s).map((name) => ({ s, name })));
      expect(names.length).toBe(1);
      const { s, name } = names[0] as { s: Spawned; name: string };
      expect(name).toMatch(
        new RegExp(`^\\.claude-reflection-worker-${process.pid}-${s.pid}\\.[A-Za-z0-9]{6}$`)
      );
      const fixedName = join(s.stateDir, `.claude-reflection-worker-${process.pid}-${s.pid}.sh`);
      expect(existsSync(fixedName)).toBe(false);
      expect(statSync(join(s.stateDir, name)).mode & 0o777).toBe(0o600);
      // The worker still runs and the script is removed afterwards.
      await writeFile(releasePath, 'release');
      const log = await waitForLog(logPath, 'Total assistant turns analyzed: 1');
      expect(log).toContain('**R007 violations**: 0');
      await waitForWorkers();
      expect(workerScripts(s)).toEqual([]);
    } finally {
      clearTimeout(failsafe);
      await writeFile(releasePath, 'release');
      await waitForWorkers();
    }
  }, 15000);

  it('a FIFO planted at the err-log path does not hang the hook or the worker', async () => {
    const sid = 'errlog-fifo';
    const logPath = await transcriptFor(sid);
    const { errLog, env } = await stateDirEnv();
    execFileSync('mkfifo', [errLog]);
    const input = stopInput(sid);
    const result = await runScript(input, env);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(`${input}\n`);
    const log = await waitForLog(logPath, 'Total assistant turns analyzed: 1');
    expect(log).toContain('**R007 violations**: 0');
    await waitForWorkers();
    expect(statSync(errLog).isFIFO()).toBe(true);
  }, 15000);

  it('a symlink planted at the err-log path is not followed; the victim is unchanged', async () => {
    const sid = 'errlog-symlink';
    const logPath = await transcriptFor(sid);
    const { errLog, env } = await stateDirEnv();
    const victim = join(tmpRoot, 'victim.txt');
    writeFileSync(victim, 'VICTIM\n');
    symlinkSync(victim, errLog);
    const input = stopInput(sid);
    const result = await runScript(input, env);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(`${input}\n`);
    const log = await waitForLog(logPath, 'Total assistant turns analyzed: 1');
    expect(log).toContain('**R007 violations**: 0');
    await waitForWorkers();
    expect(readFileSync(victim, 'utf-8')).toBe('VICTIM\n');
    expect(lstatSync(errLog).isSymbolicLink()).toBe(true);
  }, 15000);

  it('creates the err log on the first run under the state dir and logs completion there', async () => {
    const sid = 'errlog-create';
    const logPath = await transcriptFor(sid);
    const { errLog, env } = await stateDirEnv();
    await runScript(stopInput(sid), env);
    await waitForLog(logPath, 'Total assistant turns analyzed: 1');
    await waitForWorkers();
    const diagnostic = await waitForText(errLog, '[session-reflection] Analysis complete:');
    expect(diagnostic).toContain('[session-reflection] Analysis complete:');
    expect(statSync(errLog).isFile()).toBe(true);
  }, 15000);

  it('creates the worker under OMCUSTOM_STATE_DIR, not under /tmp (#2040)', async () => {
    const sid = 'state-dir-worker';
    const logPath = await transcriptFor(sid);
    const { dir } = await stateDirEnv();
    const env: Record<string, string> = { ...(await workerJqEnv('hold')), OMCUSTOM_STATE_DIR: dir };
    const releasePath = env.OMCC_WORKER_RELEASE as string;
    const failsafe = setTimeout(() => writeFileSync(releasePath, 'release'), 8000);
    try {
      const result = await runScript(stopInput(sid), env);
      expect(result.exitCode).toBe(0);
      expect(await waitForText(env.OMCC_WORKER_ENTERED as string, 'entered')).toContain('entered');
      // The worker is held, so its script exists right now, under the state dir only.
      expect(spawned.map((s) => s.stateDir)).toEqual([dir]);
      const s = spawned[0] as Spawned;
      const names = workerScripts(s);
      expect(names.length).toBe(1);
      expect(statSync(join(dir, names[0] as string)).mode & 0o777).toBe(0o600);
      expect(workerScripts({ pid: s.pid, stateDir: '/tmp' })).toEqual([]);
      await writeFile(releasePath, 'release');
      const log = await waitForLog(logPath, 'Total assistant turns analyzed: 1');
      expect(log).toContain('**R007 violations**: 0');
      await waitForWorkers();
      expect(workerScripts(s)).toEqual([]);
    } finally {
      clearTimeout(failsafe);
      await writeFile(releasePath, 'release');
      await waitForWorkers();
    }
  }, 15000);

  it('skips reflection when state_ok refuses the worker file: nothing runs (#2040)', async () => {
    // An `id` shim that reports another uid makes state_ok refuse the hook's own mktemp file, the
    // verdict it gives a file another uid owns. The held jq wrapper keeps a worker that did start
    // (and so its script file) alive, so a missing state_ok check fails the readdir check below.
    const sid = 'refused-worker';
    const logPath = await transcriptFor(sid);
    const { dir, errLog } = await stateDirEnv();
    const base = await workerJqEnv('hold');
    const shimDir = join(tmpRoot, 'id-shim');
    await mkdir(shimDir);
    const otherUid = (process.getuid?.() ?? 0) + 1;
    await writeFile(join(shimDir, 'id'), `#!/bin/bash\nprintf '%s\\n' ${otherUid}\n`);
    await chmod(join(shimDir, 'id'), 0o700);
    const env: Record<string, string> = {
      ...base,
      OMCUSTOM_STATE_DIR: dir,
      PATH: `${shimDir}:${base.PATH}`,
    };
    const releasePath = env.OMCC_WORKER_RELEASE as string;
    try {
      const input = stopInput(sid);
      const result = await runScript(input, env);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(`${input}\n`);
      expect(result.stderr).toBe('');
      const workers = readdirSync(dir).filter((n) => n.startsWith('.claude-reflection-worker-'));
      expect(workers).toEqual([]);
      expect(existsSync(errLog)).toBe(false);
      expect(existsSync(env.OMCC_WORKER_ENTERED as string)).toBe(false);
      expect(existsSync(logPath)).toBe(false);
    } finally {
      await writeFile(releasePath, 'release');
      await waitForWorkers();
    }
  }, 15000);
});

describe('session-reflection.sh — Fixture 1: clean transcript', () => {
  it('emits log with R007=0 R008=0 when all turns are compliant', async () => {
    const sid = `clean-${Date.now()}`;
    const logPath = await writeTranscript(sid, [
      ...userTurn('Hello'),
      // Turn 1: valid R007 header + R008 prefix before tool_use (3 lines, one turn)
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: mgr-creator (sonnet)\n└─ Task: test' },
        {
          type: 'text',
          text: '[mgr-creator][sonnet] → Tool: Read\n[mgr-creator][sonnet] → Target: file.md',
        },
        { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'file.md' } },
      ]),
      ...toolResultLine('tu1'),
      // A genuine user prompt ends turn 1 and opens turn 2
      ...userTurn('One more question'),
      // Turn 2: shorthand header, no tool_use
      ...assistantTurn([{ type: 'text', text: '[claude] Answering question…' }]),
    ]);

    const r = await runScript(stopInput(sid), testEnv());
    expect(r.exitCode).toBe(0);

    const log = await waitForLog(logPath, `Session ${sid}`);
    expect(log).toContain(`Session ${sid}`);
    expect(log).toContain('**R007 violations**: 0');
    expect(log).toContain('**R008 violations**: 0');
    expect(log).toContain('Total assistant turns analyzed: 2');
  }, 15000);
});

// ════════════════════════════════════════════════════════════════
// Fixture 2: R007 violation
// ════════════════════════════════════════════════════════════════

describe('session-reflection.sh — Fixture 2: R007 violation', () => {
  it('detects missing agent header and increments R007 count', async () => {
    const sid = `r007-${Date.now()}`;
    const logPath = await writeTranscript(sid, [
      ...userTurn('First'),
      // violation: no header
      ...assistantTurn([{ type: 'text', text: 'Sure, I can help with that.' }]),
      ...userTurn('Second'),
      // compliant: shorthand OK
      ...assistantTurn([{ type: 'text', text: '[claude] Here is the answer.' }]),
    ]);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, '**R007 violations**: 1');
    expect(log).toContain('**R007 violations**: 1');
    expect(log).toContain('Total assistant turns analyzed: 2');
    expect(log).toContain('[R007 turn');
  }, 15000);

  it('treats ┌─ Agent: as valid R007 header', async () => {
    const sid = `r007-full-${Date.now()}`;
    const logPath = await writeTranscript(sid, [
      ...userTurn('Ask'),
      ...assistantTurn([{ type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: something' }]),
    ]);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, '**R007 violations**: 0');
    expect(log).toContain('**R007 violations**: 0');
  }, 15000);

  it('treats [agent-name] shorthand as valid R007 header', async () => {
    const sid = `r007-shorthand-${Date.now()}`;
    const logPath = await writeTranscript(sid, [
      ...userTurn('Ask'),
      ...assistantTurn([{ type: 'text', text: '[mgr-creator] Creating agent…' }]),
    ]);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, '**R007 violations**: 0');
    expect(log).toContain('**R007 violations**: 0');
  }, 15000);
});

// ════════════════════════════════════════════════════════════════
// Fixture 3: R008 violation
// ════════════════════════════════════════════════════════════════

describe('session-reflection.sh — Fixture 3: R008 violation', () => {
  it('detects missing tool prefix before tool_use block', async () => {
    const sid = `r008-${Date.now()}`;
    const logPath = await writeTranscript(sid, [
      ...userTurn('Read a file'),
      // violation: tool_use directly after header text (no R008 prefix text between them)
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: read file' },
        // ← no [agent][model] → Tool: line here
        { type: 'tool_use', id: 'tu2', name: 'Read', input: { file_path: 'some.md' } },
      ]),
      ...userTurn('Now write'),
      // compliant: tool_use preceded by R008 prefix text
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: write' },
        { type: 'text', text: '[claude][sonnet] → Tool: Write\n[claude][sonnet] → Target: out.md' },
        {
          type: 'tool_use',
          id: 'tu3',
          name: 'Write',
          input: { file_path: 'out.md', content: 'x' },
        },
      ]),
    ]);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, '**R008 violations**: 1');
    expect(log).toContain('**R008 violations**: 1');
    expect(log).toContain('[R008 turn');
    expect(log).toContain('missing prefix');
  }, 15000);

  it('does NOT flag tool_use when preceded by valid R008 prefix', async () => {
    const sid = `r008-ok-${Date.now()}`;
    const logPath = await writeTranscript(sid, [
      ...userTurn('Search'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: search' },
        { type: 'text', text: '[claude][sonnet] → Tool: Grep' },
        { type: 'tool_use', id: 'tu4', name: 'Grep', input: { pattern: 'test' } },
      ]),
    ]);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, '**R008 violations**: 0');
    expect(log).toContain('**R008 violations**: 0');
  }, 15000);
});

// ════════════════════════════════════════════════════════════════
// Fixture 4: opt-out
// ════════════════════════════════════════════════════════════════

describe('session-reflection.sh — Fixture 4: opt-out', () => {
  it('skips analysis when OMCUSTOM_SESSION_REFLECTION=off', async () => {
    const sid = `opt-out-${Date.now()}`;
    // create transcript so the only skip reason is the env var
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: 'No header — would be R007 violation.' }]),
    ]);

    const date = execFileSync('date', ['+%Y-%m-%d']).toString().trim();
    const logPath = join(reflectionsDir, `${date}.md`);

    await runScript(stopInput(sid), {
      ...testEnv(),
      OMCUSTOM_SESSION_REFLECTION: 'off',
    });

    // wait for any spawned worker to finish, then confirm nothing was written
    await waitForWorkers();
    expect(existsSync(logPath)).toBe(false);
  });

  it('passes stdin through unchanged when opt-out active', async () => {
    const input = stopInput('opt-out-pass');
    const r = await runScript(input, {
      ...testEnv(),
      OMCUSTOM_SESSION_REFLECTION: 'off',
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe(input);
  });
});

// ════════════════════════════════════════════════════════════════
// Sample cap: max 3 violation samples logged
// ════════════════════════════════════════════════════════════════

describe('session-reflection.sh — sample cap', () => {
  it('logs at most 3 sample violation entries even with 5+ violations', async () => {
    const sid = `cap-${Date.now()}`;
    // 5 assistant turns each missing a header (5 R007 violations).
    // Each turn is separated by a genuine user prompt — otherwise consecutive assistant
    // lines belong to the SAME turn and would count as one violation.
    const lines: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      lines.push(...userTurn(`Question ${i + 1}`));
      lines.push(...assistantTurn([{ type: 'text', text: `Plain response ${i + 1} — no header` }]));
    }
    const logPath = await writeTranscript(sid, lines);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, '**R007 violations**: 5');
    expect(log).toContain('**R007 violations**: 5');

    // Count [R007 turn N] occurrences — must be ≤ 3
    const matches = log.match(/\[R007 turn \d+\]/g) ?? [];
    expect(matches.length).toBeLessThanOrEqual(3);
  }, 15000);
});

// ════════════════════════════════════════════════════════════════
// Fixture 6: multi-line turn reconstruction + isSidechain filtering (#1553)
// ════════════════════════════════════════════════════════════════

describe('session-reflection.sh — Fixture 6: turn reconstruction & sidechain', () => {
  it('treats consecutive assistant lines as ONE turn (no false R008 violations)', async () => {
    const sid = `sr-multiline-${Date.now()}`;
    const lines = [
      ...userTurn('Read then write'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: multi-step' },
        { type: 'text', text: '[claude][sonnet] → Tool: Read' },
        { type: 'tool_use', id: 'tu-m1', name: 'Read', input: { file_path: 'a.md' } },
      ]),
      ...toolResultLine('tu-m1'),
      ...assistantTurn([
        { type: 'text', text: '[claude][sonnet] → Tool: Write' },
        { type: 'tool_use', id: 'tu-m2', name: 'Write', input: { file_path: 'b.md' } },
      ]),
      ...toolResultLine('tu-m2'),
    ];
    // Sanity: the fixture really is one block per line.
    expect(lines.filter((l) => JSON.parse(l).message.role === 'assistant').length).toBe(5);
    const logPath = await writeTranscript(sid, lines);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, 'Total assistant turns analyzed: 1');
    expect(log).toContain('Total assistant turns analyzed: 1');
    expect(log).toContain('**R007 violations**: 0');
    expect(log).toContain('**R008 violations**: 0');
  }, 15000);

  it('scores R008 as a turn-level COUNT, not block adjacency (#1563 찐빠 #1)', async () => {
    // Twin of r007-r008-drift-advisor.test.ts Fixture 3b. The two scripts share this
    // verdict, so both suites must pin it or the next copy re-contaminates.
    // Turn 1: compliant parallel batch (2 announce lines, 2 tool_use) → 0 violations.
    // Turn 2: under-counted batch (1 announce line, 2 tool_use)       → 1 violation.
    const sid = `sr-parallel-${Date.now()}`;
    const logPath = await writeTranscript(sid, [
      ...userTurn('Read two files in parallel'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: parallel read' },
        { type: 'text', text: '[claude][sonnet] → Tool: Read\n[claude][sonnet] → Tool: Read' },
        { type: 'tool_use', id: 'sr-par-1', name: 'Read', input: { file_path: 'a.md' } },
        { type: 'tool_use', id: 'sr-par-2', name: 'Read', input: { file_path: 'b.md' } },
      ]),
      ...userTurn('Now two more'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: undercounted' },
        { type: 'text', text: '[claude][sonnet] → Tool: Read' },
        { type: 'tool_use', id: 'sr-uc-1', name: 'Read', input: { file_path: 'c.md' } },
        { type: 'tool_use', id: 'sr-uc-2', name: 'Grep', input: { pattern: 'x' } },
      ]),
    ]);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, '**R008 violations**: 1');
    expect(log).toContain('**R008 violations**: 1');
    expect(log).toContain('**R007 violations**: 0');
    expect(log).toContain('Total assistant turns analyzed: 2');
    // The reported sample is the trailing unannounced call of turn 2 — never turn 1.
    expect(log).toContain('[R008 turn 2]');
    expect(log).not.toContain('[R008 turn 1]');
  }, 15000);

  it('accepts the R008 §Parallel Spawn notation (→ Spawning: + [N] lines)', async () => {
    const sid = `sr-spawn-${Date.now()}`;
    const logPath = await writeTranscript(sid, [
      ...userTurn('Review both'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (secretary-routing)\n└─ Task: parallel review' },
        {
          type: 'text',
          text: [
            '[secretary][opus] → Spawning:',
            '  [1] lang-golang-expert:sonnet → Go code review',
            '  [2] lang-python-expert:sonnet → Python code review',
          ].join('\n'),
        },
        { type: 'tool_use', id: 'sr-sp-1', name: 'Agent', input: { subagent_type: 'a' } },
        { type: 'tool_use', id: 'sr-sp-2', name: 'Agent', input: { subagent_type: 'b' } },
      ]),
    ]);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, '**R008 violations**: 0');
    expect(log).toContain('**R008 violations**: 0');
  }, 15000);

  it('exempts the Skill tool from the R008 denominator (#1569)', async () => {
    // Twin of r007-r008-drift-advisor.test.ts Fixture 3c. R008 §"Tier-3 Interaction Tool
    // Prefix" exempts Skill verbatim ("identified via R007 `claude → {skill-name}`
    // integrated header instead"), so a compliant skill invocation carries NO `→ Tool:`
    // line. The two scripts share this verdict — both suites must pin it or the next copy
    // re-contaminates.
    //
    // Turn 1 — negative control: Skill-only, integrated header, zero announce lines → 0.
    // Turn 2 — positive control: exempt Skill PLUS an unannounced Read              → 1.
    // The positive half is what proves the exemption did not simply silence the check.
    const sid = `sr-skill-${Date.now()}`;
    const logPath = await writeTranscript(sid, [
      ...userTurn('run the homework skill'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude → homework\n└─ Task: session retrospective' },
        { type: 'tool_use', id: 'sr-sk-1', name: 'Skill', input: { skill: 'homework' } },
      ]),
      ...userTurn('now run it and read a file'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude → homework\n└─ Task: retrospective + read' },
        { type: 'tool_use', id: 'sr-sk-2', name: 'Skill', input: { skill: 'homework' } },
        { type: 'tool_use', id: 'sr-sk-3', name: 'Read', input: { file_path: 'a.md' } },
      ]),
    ]);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, '**R008 violations**: 1');
    expect(log).toContain('**R008 violations**: 1');
    expect(log).toContain('**R007 violations**: 0');
    expect(log).toContain('Total assistant turns analyzed: 2');
    // The reported sample is turn 2's trailing Read — never the exempt Skill call, and
    // never turn 1.
    expect(log).toContain('[R008 turn 2]: Read');
    expect(log).not.toContain('[R008 turn 1]');
    expect(log).not.toContain('Skill, missing prefix');
  }, 15000);

  it('excludes isSidechain:true (subagent) lines from the analysis', async () => {
    const sid = `sr-sidechain-${Date.now()}`;
    const logPath = await writeTranscript(sid, [
      ...userTurn('Delegate'),
      // Orchestrator turn — compliant
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: delegate' },
        { type: 'text', text: '[claude][sonnet] → Tool: Agent' },
        { type: 'tool_use', id: 'tu-sc', name: 'Agent', input: { subagent_type: 'x' } },
      ]),
      // Subagent turns — violating, must be ignored entirely
      ...assistantTurn([{ type: 'text', text: 'Subagent reply without header.' }], {
        sidechain: true,
      }),
      ...assistantTurn([{ type: 'tool_use', id: 'sc-tu', name: 'Read', input: {} }], {
        sidechain: true,
      }),
    ]);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, 'Total assistant turns analyzed: 1');
    expect(log).toContain('Total assistant turns analyzed: 1');
    expect(log).toContain('**R007 violations**: 0');
    expect(log).toContain('**R008 violations**: 0');
  }, 15000);
});

describe('session-reflection.sh — Fixture 7: api-request-blob exclusion (#1876)', () => {
  /** Real blob shape: request copy of (part of) an assistant message, no isSidechain. */
  function blobCopy(blocks: object[]): string {
    return JSON.stringify({
      type: 'api-request-blob',
      hash: 'h-sr',
      sessionId: 'blob-session',
      message: { role: 'assistant', content: blocks },
    });
  }

  it('a trailing assistant blob duplicating a compliant turn adds no R008 violation (negative)', async () => {
    const sid = `sr-blob-neg-${Date.now()}`;
    const blocks = [
      { type: 'text', text: '┌─ Agent: claude (default)\n[claude][sonnet] → Tool: Read' },
      { type: 'tool_use', id: 'sr-blob-1', name: 'Read', input: { file_path: 'a.md' } },
    ];
    const logPath = await writeTranscript(sid, [
      ...userTurn('read it'),
      ...assistantTurn(blocks),
      blobCopy([blocks[1]]),
    ]);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, '**R008 violations**');
    expect(log).toContain('**R008 violations**: 0');
    expect(log).toContain('Total assistant turns analyzed: 1');
  }, 15000);

  it('a role=user api-request-blob with string content inside a turn does not split it (negative)', async () => {
    const sid = `sr-blob-user-${Date.now()}`;
    const first = [
      { type: 'text', text: '┌─ Agent: claude (default)\n[claude][sonnet] → Tool: Read' },
      { type: 'tool_use', id: 'sr-blob-3', name: 'Read', input: { file_path: 'a.md' } },
    ];
    const userBlob = JSON.stringify({
      type: 'api-request-blob',
      hash: 'h-sr-user',
      sessionId: 'blob-session',
      message: { role: 'user', content: 'request copy as bare string' },
    });
    const logPath = await writeTranscript(sid, [
      ...userTurn('read it'),
      ...assistantTurn(first),
      userBlob, // a string-content user record would be a turn boundary if not filtered
      ...assistantTurn([{ type: 'text', text: 'done' }]),
    ]);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, '**R007 violations**');
    expect(log).toContain('Total assistant turns analyzed: 1');
    expect(log).toContain('**R007 violations**: 0');
  }, 15000);

  it('a real unannounced tool_use still counts exactly once with a blob copy present (positive)', async () => {
    const sid = `sr-blob-pos-${Date.now()}`;
    const blocks = [
      { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: t' },
      { type: 'tool_use', id: 'sr-blob-2', name: 'Read', input: { file_path: 'a.md' } },
    ];
    const logPath = await writeTranscript(sid, [
      ...userTurn('read it'),
      ...assistantTurn(blocks),
      blobCopy([blocks[1]]),
    ]);

    await runScript(stopInput(sid), testEnv());

    const log = await waitForLog(logPath, '**R008 violations**: 1');
    expect(log).toContain('**R008 violations**: 1');
  }, 15000);
});
