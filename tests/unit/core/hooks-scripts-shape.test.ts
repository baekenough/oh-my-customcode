import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { envWithoutGit } from '../../helpers/git-env.js';

// Payload-shape conformance for the two hooks whose stdin selectors were written
// against a shape Claude Code does not actually send (#1656 B / #1656 C).
//
// Ground truth for this file comes from two measured sources, recorded here so a
// later reader can re-derive it rather than trusting the assertions:
//
//   1. The Claude Code 2.1.259 binary's embedded hook-input schema
//      (`~/.local/share/claude/versions/2.1.259`). SubagentStop is defined as:
//        base .and({ hook_event_name: "SubagentStop", stop_hook_active: boolean,
//                    agent_id: string, agent_transcript_path: string,
//                    agent_type: string, last_assistant_message?: string,
//                    background_tasks?: array, session_crons?: array })
//      where `base` = { session_id, transcript_path, cwd, prompt_id?,
//                       permission_mode?, agent_id?, agent_type?, effort?, ... }.
//      Note what is ABSENT: no `tool_input`, no `tool_output`, no `model`,
//      no `description`, no `prompt`, and no error signal of any kind.
//      PostToolUse in the same schema is:
//        base .and({ hook_event_name: "PostToolUse", tool_name, tool_input,
//                    tool_response, tool_use_id, duration_ms? })
//      — again with no top-level `agent_type` guaranteed and no top-level `model`.
//
//   2. This project's session transcript corpus (889 files, 458MB). It contains
//      ZERO SubagentStop hook records (hookEvent distribution: PreToolUse 1982,
//      PostToolUse 1976, Stop 1122, SessionStart 124, UserPromptSubmit 4), so the
//      SubagentStop fixtures below are schema-derived, not corpus-derived. The
//      PostToolUse fixtures ARE corpus-derived: `resolvedModel` appears 892 times
//      under the Agent tool's result object, alongside `agentId` / `agentType` /
//      `description` / `prompt` / `status`.

const SCRIPTS_DIR = resolve(import.meta.dir, '../../../templates/.claude/hooks/scripts');
const TASK_OUTCOME_RECORDER_SCRIPT = join(SCRIPTS_DIR, 'task-outcome-recorder.sh');
const AUDIT_LOG_SCRIPT = join(SCRIPTS_DIR, 'audit-log.sh');
const GIT_DELEGATION_GUARD_SCRIPT = join(SCRIPTS_DIR, 'git-delegation-guard.sh');

// #2048: every hook run here gets OMCUSTOM_STATE_DIR = this per-file sandbox (runHookScript), so no
// test touches the real per-user state directory.
const STATE_DIR = mkdtempSync(join(tmpdir(), 'omcc-hooks-shape-state-'));
afterAll(() => {
  rmSync(STATE_DIR, { recursive: true, force: true });
});

// task-outcome-recorder.sh appends to <state dir>/.claude-task-outcomes-$PPID. runHookScript
// spawns bash directly from this bun process, so the script's $PPID is process.pid.
const OUTCOME_FILE = `${STATE_DIR}/.claude-task-outcomes-${process.pid}`;
const TASK_COUNT_FILE = `${STATE_DIR}/.claude-task-count-${process.pid}`;
const R010_VIOLATION_FILE = `${STATE_DIR}/.claude-r010-violations-${process.pid}`;
// #1885: count-line marker dir of git-delegation-guard.sh (claimed once per session).
const R010_THRESHOLD_DIR = `${STATE_DIR}/.claude-r010-threshold-${process.pid}`;

// runHookScript resolves on child close, after audit-log's final performance write.
afterEach(async () => {
  await rm(`${STATE_DIR}/.claude-hook-perf-${process.pid}.log`, { force: true });
});

interface ScriptResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

interface PreToolUseAdvisory {
  hookSpecificOutput: { hookEventName: string; additionalContext: string };
}

/**
 * #1885: a PreToolUse advisory hook that fires prints exactly one line of JSON on stdout
 * (`hookSpecificOutput.additionalContext`), nothing on stderr, and exits 0. Asserts that
 * contract and returns the additionalContext text for content assertions.
 */
function preToolUseContext(result: ScriptResult): string {
  expect(result.exitCode).toBe(0);
  expect(result.stderr).toBe('');
  expect(result.stdout.endsWith('\n')).toBe(true);
  expect(result.stdout.trimEnd().split('\n')).toHaveLength(1);
  const parsed = JSON.parse(result.stdout.trim()) as PreToolUseAdvisory;
  expect(parsed.hookSpecificOutput.hookEventName).toBe('PreToolUse');
  expect(typeof parsed.hookSpecificOutput.additionalContext).toBe('string');
  return parsed.hookSpecificOutput.additionalContext;
}

/**
 * Copy of process.env without any GIT_-prefixed variable (#1983). Hook scripts call git (for
 * example `git rev-parse --show-toplevel`), so an inherited GIT_DIR or GIT_INDEX_FILE from a
 * parent git context would redirect them to another repository. The strip itself is the shared
 * helper tests/helpers/git-env.ts (`envWithoutGit()`).
 */
function inheritedEnvWithoutGit(): NodeJS.ProcessEnv {
  return envWithoutGit();
}

/** Run a hook script by spawning bash, piping `stdinInput`, and collecting its streams. */
function runHookScript(
  scriptPath: string,
  stdinInput: string,
  env?: Record<string, string>
): Promise<ScriptResult> {
  return new Promise((resolve_) => {
    const childEnv: NodeJS.ProcessEnv = {
      ...inheritedEnvWithoutGit(),
      OMCUSTOM_STATE_DIR: STATE_DIR,
      ...env,
    };
    const child = spawn('bash', [scriptPath], { env: childEnv, cwd: tmpdir() });

    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    child.on('close', (code: number | null) => {
      resolve_({ stdout, stderr, exitCode: code ?? -1 });
    });

    child.stdin.write(stdinInput);
    child.stdin.end();
  });
}

/** Read the last JSONL entry the recorder appended, or `null` when it wrote nothing. */
async function lastOutcomeEntry(): Promise<Record<string, unknown> | null> {
  let raw: string;
  try {
    raw = await readFile(OUTCOME_FILE, 'utf-8');
  } catch {
    return null;
  }
  const lines = raw.trim().split('\n').filter(Boolean);
  if (lines.length === 0) return null;
  return JSON.parse(lines[lines.length - 1]) as Record<string, unknown>;
}

/**
 * Build a SubagentStop payload matching the 2.1.259 schema exactly — every required
 * field present, and deliberately NO `tool_input` / `tool_output` / `model`.
 */
function makeSubagentStopInput(extra?: Record<string, unknown>): string {
  return JSON.stringify({
    session_id: 'sess-shape-0001',
    transcript_path: '/tmp/parent-transcript.jsonl',
    cwd: '/Users/example/project',
    permission_mode: 'auto',
    hook_event_name: 'SubagentStop',
    stop_hook_active: false,
    agent_id: 'agent-shape-0001',
    agent_transcript_path: '/tmp/agent-transcript.jsonl',
    agent_type: 'lang-rust-expert',
    ...extra,
  });
}

/**
 * Build a PostToolUse payload for an Agent tool call, matching the corpus-measured
 * result shape (`resolvedModel` + `agentType` live under `tool_response`).
 */
function makeAgentPostToolUseInput(
  toolInput: Record<string, unknown>,
  toolResponse: unknown
): string {
  return JSON.stringify({
    session_id: 'sess-shape-0002',
    transcript_path: '/tmp/parent-transcript.jsonl',
    cwd: '/Users/example/project',
    permission_mode: 'auto',
    hook_event_name: 'PostToolUse',
    tool_name: 'Agent',
    tool_use_id: 'toolu_shape_0002',
    duration_ms: 1234,
    tool_input: toolInput,
    tool_response: toolResponse,
  });
}

// -------------------------------------------------------------------
// #1656 B — task-outcome-recorder.sh vs the real SubagentStop payload
// -------------------------------------------------------------------
//
// The script is wired to SubagentStop and to nothing else (settings.json
// `hooks.SubagentStop[0]`), yet it read `.tool_input.subagent_type`,
// `.tool_input.description`, `.tool_input.prompt` and `.tool_output.is_error` —
// none of which exist on that event. Every recorded entry therefore carried an
// empty description, an empty skill and outcome=success regardless of what the
// subagent actually did. `last_assistant_message` is the one text-bearing field
// the event does carry, so the selectors fall back to it.
describe('#1656 B: task-outcome-recorder.sh SubagentStop payload conformance', () => {
  afterEach(async () => {
    await rm(OUTCOME_FILE, { force: true });
  });

  it('records agent_type from the top-level SubagentStop field', async () => {
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, makeSubagentStopInput());
    expect(result.exitCode).toBe(0);

    const entry = await lastOutcomeEntry();
    expect(entry?.agent_type).toBe('lang-rust-expert');
  });

  it('prefers the top-level agent_type over a stray tool_input.subagent_type', async () => {
    const input = makeSubagentStopInput({ tool_input: { subagent_type: 'stale-shape' } });
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, input);
    expect(result.exitCode).toBe(0);

    const entry = await lastOutcomeEntry();
    expect(entry?.agent_type).toBe('lang-rust-expert');
  });

  it('falls back to last_assistant_message for the description', async () => {
    const input = makeSubagentStopInput({
      last_assistant_message: 'Refactored the parser and all 12 tests pass.',
    });
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, input);
    expect(result.exitCode).toBe(0);

    const entry = await lastOutcomeEntry();
    expect(entry?.description).toContain('Refactored the parser');
  });

  it('extracts a skill name from last_assistant_message', async () => {
    const input = makeSubagentStopInput({
      last_assistant_message: 'Skill: systematic-debugging applied to the failing case.',
    });
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, input);
    expect(result.exitCode).toBe(0);

    const entry = await lastOutcomeEntry();
    expect(entry?.skill).toBe('systematic-debugging');
  });

  it('truncates an oversized last_assistant_message instead of storing it whole', async () => {
    const input = makeSubagentStopInput({ last_assistant_message: 'z'.repeat(5000) });
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, input);
    expect(result.exitCode).toBe(0);

    const entry = await lastOutcomeEntry();
    expect((entry?.description as string).length).toBeLessThanOrEqual(200);
  });

  // --- Degenerate shapes must never crash the hook (R021: hooks never block) ---

  it('exits 0 when the payload carries no text-bearing field at all', async () => {
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, makeSubagentStopInput());
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
  });

  it('exits 0 when agent_type arrives as a scalar number', async () => {
    const input = makeSubagentStopInput({ agent_type: 42 });
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, input);
    expect(result.exitCode).toBe(0);
  });

  it('exits 0 when last_assistant_message arrives as an object', async () => {
    const input = makeSubagentStopInput({ last_assistant_message: { unexpected: 'shape' } });
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, input);
    expect(result.exitCode).toBe(0);
  });

  it('exits 0 when tool_input arrives as a string scalar', async () => {
    const input = makeSubagentStopInput({ tool_input: 'not-an-object' });
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, input);
    expect(result.exitCode).toBe(0);
  });

  it('exits 0 and writes nothing on non-object stdin', async () => {
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, 'not json at all');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
  });
});

// -------------------------------------------------------------------
// Ledger contract: session_id and cwd appended at the END of every record
// -------------------------------------------------------------------
//
// eval-core's collector correlates a ledger record with a session through `session_id` and `cwd`
// (SubagentStop payload `.session_id` / `.cwd`). The nine original keys keep their order; the two
// new keys come last. Its readers parse the JSON (eval-core, the skill-extractor skill).
describe('task-outcome-recorder.sh ledger record carries session_id and cwd last', () => {
  const ORIGINAL_KEYS = [
    'timestamp',
    'agent_type',
    'model',
    'outcome',
    'pattern_used',
    'skill',
    'description',
    'error_summary',
    'duration_seconds',
  ];

  afterEach(async () => {
    await rm(OUTCOME_FILE, { force: true });
  });

  /** The last raw ledger line (serialized text, not parsed), or null when nothing was written. */
  async function lastOutcomeLine(): Promise<string | null> {
    let raw: string;
    try {
      raw = await readFile(OUTCOME_FILE, 'utf-8');
    } catch {
      return null;
    }
    const lines = raw.split('\n').filter(Boolean);
    return lines.length === 0 ? null : (lines[lines.length - 1] ?? null);
  }

  it('serializes the nine original keys in their original order, then session_id and cwd', async () => {
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, makeSubagentStopInput());
    expect(result.exitCode).toBe(0);

    const line = await lastOutcomeLine();
    expect(line).not.toBeNull();
    // The serialized prefix up to duration_seconds is byte-for-byte the pre-change shape; the two
    // new keys follow it and nothing else does.
    expect(line).toMatch(
      /^\{"timestamp":"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z","agent_type":"lang-rust-expert","model":"inherit","outcome":"success","pattern_used":"[a-z-]+","skill":"","description":"","error_summary":"","duration_seconds":\d+,"session_id":"sess-shape-0001","cwd":"\/Users\/example\/project"\}$/
    );
    expect(Object.keys(JSON.parse(line as string))).toEqual([
      ...ORIGINAL_KEYS,
      'session_id',
      'cwd',
    ]);
  });

  it('records the payload session_id and cwd as strings', async () => {
    const input = makeSubagentStopInput({ session_id: 'sess-abc-123', cwd: '/work/repo' });
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, input);
    expect(result.exitCode).toBe(0);

    const entry = await lastOutcomeEntry();
    expect(entry?.session_id).toBe('sess-abc-123');
    expect(entry?.cwd).toBe('/work/repo');
  });

  it('records empty strings, not null or a missing key, when the payload lacks both', async () => {
    const input = makeSubagentStopInput({ session_id: undefined, cwd: undefined });
    expect(JSON.parse(input)).not.toHaveProperty('session_id');
    expect(JSON.parse(input)).not.toHaveProperty('cwd');
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, input);
    expect(result.exitCode).toBe(0);

    const line = await lastOutcomeLine();
    expect(line).toMatch(/,"duration_seconds":\d+,"session_id":"","cwd":""\}$/);
    const entry = JSON.parse(line as string) as Record<string, unknown>;
    expect(Object.keys(entry).slice(0, ORIGINAL_KEYS.length)).toEqual(ORIGINAL_KEYS);
    expect(entry.session_id).toBe('');
    expect(entry.cwd).toBe('');
  });

  it('records each key independently: only session_id present, only cwd present', async () => {
    await runHookScript(
      TASK_OUTCOME_RECORDER_SCRIPT,
      makeSubagentStopInput({ session_id: 'only-sid', cwd: undefined })
    );
    let entry = await lastOutcomeEntry();
    expect(entry?.session_id).toBe('only-sid');
    expect(entry?.cwd).toBe('');

    await rm(OUTCOME_FILE, { force: true });
    await runHookScript(
      TASK_OUTCOME_RECORDER_SCRIPT,
      makeSubagentStopInput({ session_id: undefined, cwd: '/only/cwd' })
    );
    entry = await lastOutcomeEntry();
    expect(entry?.session_id).toBe('');
    expect(entry?.cwd).toBe('/only/cwd');
  });

  it('degrades non-string session_id and cwd to empty strings instead of failing the hook', async () => {
    const input = makeSubagentStopInput({ session_id: 42, cwd: { nested: 'object' } });
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, input);
    expect(result.exitCode).toBe(0);

    const entry = await lastOutcomeEntry();
    expect(entry?.session_id).toBe('');
    expect(entry?.cwd).toBe('');
    expect(Object.keys(entry ?? {})).toEqual([...ORIGINAL_KEYS, 'session_id', 'cwd']);
  });

  it('keeps one JSON object per line when cwd holds quotes, a backslash and a newline', async () => {
    const hostileCwd = '/tmp/we"ird\\dir\nsecond-line';
    const result = await runHookScript(
      TASK_OUTCOME_RECORDER_SCRIPT,
      makeSubagentStopInput({ cwd: hostileCwd })
    );
    expect(result.exitCode).toBe(0);

    const raw = await readFile(OUTCOME_FILE, 'utf-8');
    expect(raw.split('\n').filter(Boolean)).toHaveLength(1);
    const entry = await lastOutcomeEntry();
    expect(entry?.cwd).toBe(hostileCwd);
  });

  it('a cwd spelling out the failure pattern cannot forge a failure (JSON escapes the quotes)', async () => {
    const forgedCwd = '/x","outcome":"failure","y":"';
    await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, makeSubagentStopInput({ cwd: forgedCwd }));

    const entry = await lastOutcomeEntry();
    expect(entry?.cwd).toBe(forgedCwd);
    expect(entry?.outcome).toBe('success');
  });
});

// -------------------------------------------------------------------
// #1656 C — audit-log.sh agent_type / model always logged as "unknown"
// -------------------------------------------------------------------
//
// PostToolUse has no top-level `agent_type` on the main thread (the schema marks it
// optional and present only inside a subagent) and no top-level `model` at all, so
// both reads resolved to "unknown" on every entry. The Agent tool's `tool_response`
// carries the real values: `resolvedModel` (892 corpus occurrences) and `agentType`.
describe('#1656 C: audit-log.sh agent_type / model resolution', () => {
  let auditHome: string;

  /** Run audit-log.sh against a throwaway HOME so the real ~/.claude/audit.jsonl is untouched. */
  async function runAuditLog(input: string): Promise<ScriptResult> {
    auditHome = await mkdtemp(join(tmpdir(), 'sh-audit-'));
    return runHookScript(AUDIT_LOG_SCRIPT, input, { HOME: auditHome, OMCUSTOM_AUDIT_LOG: '1' });
  }

  /** Read the last entry audit-log.sh appended under the throwaway HOME. */
  async function lastAuditEntry(): Promise<Record<string, unknown> | null> {
    let raw: string;
    try {
      raw = await readFile(join(auditHome, '.claude', 'audit.jsonl'), 'utf-8');
    } catch {
      return null;
    }
    const lines = raw.trim().split('\n').filter(Boolean);
    if (lines.length === 0) return null;
    return JSON.parse(lines[lines.length - 1]) as Record<string, unknown>;
  }

  afterEach(async () => {
    if (auditHome) await rm(auditHome, { recursive: true, force: true });
  });

  it('resolves model from tool_response.resolvedModel', async () => {
    const input = makeAgentPostToolUseInput(
      { subagent_type: 'lang-golang-expert', description: 'review' },
      { agentId: 'agent-1', resolvedModel: 'claude-opus-5[1m]', status: 'completed' }
    );
    const result = await runAuditLog(input);
    expect(result.exitCode).toBe(0);

    const entry = await lastAuditEntry();
    expect(entry?.model).toBe('claude-opus-5[1m]');
  });

  it('resolves agent_type from tool_input.subagent_type', async () => {
    const input = makeAgentPostToolUseInput(
      { subagent_type: 'lang-golang-expert', description: 'review' },
      { agentId: 'agent-1', resolvedModel: 'claude-sonnet-5', status: 'completed' }
    );
    const result = await runAuditLog(input);
    expect(result.exitCode).toBe(0);

    const entry = await lastAuditEntry();
    expect(entry?.agent_type).toBe('lang-golang-expert');
  });

  it('resolves agent_type from tool_response.agentType when tool_input lacks it', async () => {
    const input = makeAgentPostToolUseInput(
      { description: 'review' },
      { agentId: 'agent-1', agentType: 'qa-engineer', resolvedModel: 'claude-sonnet-5' }
    );
    const result = await runAuditLog(input);
    expect(result.exitCode).toBe(0);

    const entry = await lastAuditEntry();
    expect(entry?.agent_type).toBe('qa-engineer');
  });

  it('prefers a top-level agent_type when the hook fires inside a subagent', async () => {
    const base = JSON.parse(
      makeAgentPostToolUseInput(
        { subagent_type: 'stale-shape' },
        { resolvedModel: 'claude-sonnet-5' }
      )
    ) as Record<string, unknown>;
    const result = await runAuditLog(
      JSON.stringify({ ...base, agent_id: 'agent-9', agent_type: 'mgr-gitnerd' })
    );
    expect(result.exitCode).toBe(0);

    const entry = await lastAuditEntry();
    expect(entry?.agent_type).toBe('mgr-gitnerd');
  });

  it('still records "unknown" when no agent or model signal is present', async () => {
    const input = JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Read',
      tool_input: { file_path: '/tmp/x.txt' },
      tool_response: { file: { content: 'hello' } },
    });
    const result = await runAuditLog(input);
    expect(result.exitCode).toBe(0);

    const entry = await lastAuditEntry();
    expect(entry?.agent_type).toBe('unknown');
    expect(entry?.model).toBe('unknown');
  });

  it('exits 0 and records "unknown" when tool_response is a bare string', async () => {
    const input = makeAgentPostToolUseInput({ subagent_type: 'qa-planner' }, 'plain string result');
    const result = await runAuditLog(input);
    expect(result.exitCode).toBe(0);

    const entry = await lastAuditEntry();
    expect(entry?.agent_type).toBe('qa-planner');
    expect(entry?.model).toBe('unknown');
  });

  it('exits 0 when tool_input is a scalar', async () => {
    const input = JSON.stringify({
      hook_event_name: 'PostToolUse',
      tool_name: 'Agent',
      tool_input: 'not-an-object',
      tool_response: { resolvedModel: 'claude-haiku-4-5-20251001' },
    });
    const result = await runAuditLog(input);
    expect(result.exitCode).toBe(0);

    const entry = await lastAuditEntry();
    expect(entry?.model).toBe('claude-haiku-4-5-20251001');
  });
});

// -------------------------------------------------------------------
// #1656 D — task-outcome-recorder.sh pattern detection input scope
// -------------------------------------------------------------------
//
// `$description` now falls back to `last_assistant_message`, i.e. free-form LLM
// prose written by the subagent itself. Feeding that into the pattern cascade
// mislabels any run whose closing summary happens to say "parallel" or
// "orchestrator". Pattern detection must read ONLY the spawn argument
// (`tool_input.description`); with no spawn argument the honest value is
// "unknown", not a fabricated "sequential".
describe('#1656 D: task-outcome-recorder.sh pattern detection reads only the spawn argument', () => {
  beforeEach(async () => {
    await rm(OUTCOME_FILE, { force: true });
    await rm(TASK_COUNT_FILE, { force: true });
  });

  afterEach(async () => {
    await rm(OUTCOME_FILE, { force: true });
    await rm(TASK_COUNT_FILE, { force: true });
  });

  it('detects parallel from tool_input.description (spawn argument)', async () => {
    const input = makeAgentPostToolUseInput(
      { subagent_type: 'qa-engineer', description: '[1] Parallel review of the parser' },
      { resolvedModel: 'claude-sonnet-5', status: 'completed' }
    );
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, input);
    expect(result.exitCode).toBe(0);

    const entry = await lastOutcomeEntry();
    expect(entry?.pattern_used).toBe('parallel');
  });

  it('does not classify from last_assistant_message prose', async () => {
    const input = makeSubagentStopInput({
      last_assistant_message: 'I ran the parallel orchestrator pipeline and everything passed.',
    });
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, input);
    expect(result.exitCode).toBe(0);

    const entry = await lastOutcomeEntry();
    // The prose is still recorded as the description — it is simply not a pattern signal.
    expect(entry?.description).toContain('parallel orchestrator');
    expect(entry?.pattern_used).not.toBe('parallel');
    expect(entry?.pattern_used).not.toBe('orchestrator');
    expect(entry?.pattern_used).toBe('unknown');
  });

  it('records sequential when the spawn argument carries no pattern keyword', async () => {
    const input = makeAgentPostToolUseInput(
      { subagent_type: 'qa-engineer', description: 'Fix the failing assertion' },
      { resolvedModel: 'claude-sonnet-5', status: 'completed' }
    );
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, input);
    expect(result.exitCode).toBe(0);

    const entry = await lastOutcomeEntry();
    expect(entry?.pattern_used).toBe('sequential');
  });

  it('keeps the session agent-count signal (non-prose) as a parallel inference', async () => {
    await writeFile(TASK_COUNT_FILE, '3\n');
    const result = await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, makeSubagentStopInput());
    expect(result.exitCode).toBe(0);

    const entry = await lastOutcomeEntry();
    expect(entry?.pattern_used).toBe('parallel');
  });
});

// -------------------------------------------------------------------
// #1656 F — git-delegation-guard.sh non-object stdin guard
// -------------------------------------------------------------------
//
// Every sibling hook swallows non-object stdin instead of echoing it back; this one
// did not, so garbage on stdin was reflected verbatim to stdout.
describe('#1656 F: git-delegation-guard.sh stdin guard and advisory behaviour', () => {
  beforeEach(async () => {
    await rm(R010_VIOLATION_FILE, { force: true });
    await rm(R010_THRESHOLD_DIR, { recursive: true, force: true });
  });

  afterEach(async () => {
    await rm(R010_VIOLATION_FILE, { force: true });
    await rm(R010_THRESHOLD_DIR, { recursive: true, force: true });
  });

  function makeSpawnInput(subagentType: string, prompt: string): string {
    return JSON.stringify({
      session_id: 'sess-shape-0004',
      hook_event_name: 'PreToolUse',
      tool_name: 'Agent',
      tool_input: { subagent_type: subagentType, prompt },
    });
  }

  it('warns when a git operation is delegated to a non-mgr-gitnerd agent', async () => {
    const input = makeSpawnInput('lang-rust-expert', 'Please git commit the refactor.');
    const result = await runHookScript(GIT_DELEGATION_GUARD_SCRIPT, input);

    const context = preToolUseContext(result);
    expect(context).toContain("mentions 'git commit'");
    expect(context).toContain('R010');
    expect(result.stdout.trim()).not.toBe(input);
  });

  it('stays silent when the delegate is mgr-gitnerd', async () => {
    const input = makeSpawnInput('mgr-gitnerd', 'Please git commit the refactor.');
    const result = await runHookScript(GIT_DELEGATION_GUARD_SCRIPT, input);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('stays silent when the git keyword sits in a prohibition (excluded occurrence)', async () => {
    const input = makeSpawnInput('lang-rust-expert', 'Forbidden: git commit, push.');
    const result = await runHookScript(GIT_DELEGATION_GUARD_SCRIPT, input);

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('exits 0 and writes nothing on non-object stdin', async () => {
    const result = await runHookScript(GIT_DELEGATION_GUARD_SCRIPT, 'not json at all');

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('exits 0 and writes nothing on a JSON array', async () => {
    const result = await runHookScript(GIT_DELEGATION_GUARD_SCRIPT, '[1, 2, 3]');

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
  });
});

// -------------------------------------------------------------------
// #1656 A — header comments must state measured facts, not inferred ones
// -------------------------------------------------------------------
//
// Adversarial review found three comment claims that outran the measurement:
// a failure-reporting hand-off that does not fire, a line count that was wrong,
// and a "measured failure signal" label on a field never observed true.
describe('#1656 A: hook header comments state measured facts', () => {
  it('task-outcome-recorder.sh does not claim subagent-failure-advisor.sh reports failures', async () => {
    const source = await readFile(TASK_OUTCOME_RECORDER_SCRIPT, 'utf-8');
    expect(source).not.toContain('reported separately by subagent-failure-advisor.sh');
    expect(source).toContain('#1656 G');
  });

  // Its records are one line each (see "keeps one JSON object per line" above), so any count of
  // pretty-printed lines would be a claim about output it does not write.
  it('task-outcome-recorder.sh claims no pretty-printed line count', async () => {
    const source = await readFile(TASK_OUTCOME_RECORDER_SCRIPT, 'utf-8');
    expect(source).not.toMatch(/spans \d+ lines/);
    expect(source).toContain('one complete JSON object per line');
  });

  it('audit-log.sh does not label `interrupted` a measured failure signal', async () => {
    const source = await readFile(AUDIT_LOG_SCRIPT, 'utf-8');
    expect(source).not.toContain('Measured failure signals');
    expect(source).toContain('0/1555');
  });
});

// -------------------------------------------------------------------
// #2009 — PPID-scoped /tmp state is written atomically and never evaluated
// -------------------------------------------------------------------

const HOOK_SCRIPT_DIRS = [
  SCRIPTS_DIR,
  resolve(import.meta.dir, '../../../.claude/hooks/scripts'),
] as const;

/** A redirect into a fixed `${VAR}.tmp` name shared by every concurrent hook instance. */
const FIXED_TMP_REDIRECT = /> "\$\{[A-Z_]+\}\.tmp"/;

/** The literal shell expansion text `${name}` (built here so it is not a JS template). */
function shellVar(name: string): string {
  return `$\{${name}}`;
}

/** The literal shell text of a per-instance mktemp sibling of `name`. */
function mktempOf(name: string, suffix = '.XXXXXX'): string {
  return `mktemp "${shellVar(name)}${suffix}"`;
}

describe('#2009: no hook script rewrites state through a fixed <FILE>.tmp name', () => {
  it('the pattern matches a synthetic fixed-name redirect (positive control)', () => {
    const outcome = `tail -50 "$OUTCOME_FILE" > "${shellVar('OUTCOME_FILE')}.tmp"`;
    expect(FIXED_TMP_REDIRECT.test(outcome)).toBe(true);
    const short = `awk 1 "$F" > "${shellVar('X')}.tmp" 2>/dev/null || true`;
    expect(FIXED_TMP_REDIRECT.test(short)).toBe(true);
  });

  it('the pattern does not match mktemp sibling writes (negative control)', () => {
    const source = [
      `tmp=$(mktemp "${shellVar('STATE_FILE')}.tmp.XXXXXX")`,
      `printf '%s\\n' 1 > "$tmp" && mv -f "$tmp" "$STATE_FILE"`,
    ].join('\n');
    expect(source).toContain(mktempOf('STATE_FILE', '.tmp.XXXXXX'));
    expect(FIXED_TMP_REDIRECT.test(source)).toBe(false);
  });

  for (const dir of HOOK_SCRIPT_DIRS) {
    it(`no *.sh under ${dir.split('/').slice(-4).join('/')} matches`, async () => {
      const scripts = readdirSync(dir).filter((name) => name.endsWith('.sh'));
      expect(scripts.length).toBeGreaterThan(30);
      const offenders: string[] = [];
      for (const name of scripts) {
        const source = await readFile(join(dir, name), 'utf-8');
        if (FIXED_TMP_REDIRECT.test(source)) offenders.push(name);
      }
      expect(offenders).toEqual([]);
    });
  }

  it('the converted ring buffers use a per-instance mktemp sibling and mv -f', async () => {
    const expected: Record<string, string[]> = {
      'stuck-detector.sh': ['HISTORY_FILE'],
    };
    for (const [name, vars] of Object.entries(expected)) {
      const source = await readFile(join(SCRIPTS_DIR, name), 'utf-8');
      for (const variable of vars) {
        expect({ name, variable, has: source.includes(mktempOf(variable)) }).toEqual({
          name,
          variable,
          has: true,
        });
      }
      expect({ name, has: source.includes('mv -f ') }).toEqual({ name, has: true });
    }
  });

  /** The script without its comments and without the shared omcustom-state-io helpers. */
  async function ownCode(name: string): Promise<string> {
    const source = await readFile(join(SCRIPTS_DIR, name), 'utf-8');
    const block = /^# BEGIN omcustom-state-io[\s\S]*?^# END omcustom-state-io$/m;
    expect(source).toMatch(block);
    return source.replace(block, '').replace(/^\s*#.*$/gm, '');
  }

  it('the recorders only append: no rewrite of the file can lose the row of another agent', async () => {
    for (const [name, variable] of [
      ['agent-start-recorder.sh', 'AGENT_START_FILE'],
      ['task-outcome-recorder.sh', 'OUTCOME_FILE'],
    ] as const) {
      const code = await ownCode(name);
      expect(code.match(new RegExp(`\\bstate_append "\\$${variable}"`, 'g'))).toHaveLength(1);
      expect(code).not.toMatch(/\b(mktemp|mv|state_write|tail)\b/);
    }
  });

  it('context-budget-advisor.sh replaces its state file only through state_write', async () => {
    const code = await ownCode('context-budget-advisor.sh');
    expect(code.match(/\bstate_write "\$BUDGET_FILE" "\$budget"/g)).toHaveLength(1);
    expect(code).not.toMatch(/\b(mktemp|mv)\b/);
  });

  it('context-budget-advisor.sh never sources its state file', async () => {
    const source = await readFile(join(SCRIPTS_DIR, 'context-budget-advisor.sh'), 'utf-8');
    expect(source).not.toMatch(/^\s*(source|\.)\s+"\$BUDGET_FILE"/m);
    expect(source).toContain('case "$v" in \'\'|*[!0-9]*|??????????*) v=0 ;; esac');
  });
});

// #2009 r1 H1: the JSONL record appends followed a symlink planted at the predictable
// /tmp path; every JSON string is also a valid shell double-quoted string, so a field such
// as `$(...)` ran once a shell sourced the target. Each hook now appends only to a
// regular, non-symlink file the user owns. Paths come from per-test override env vars.
describe('#2009 r1 H1: record appends refuse a planted symlink', () => {
  const VICTIM_TEXT = '# victim shell rc file\nexport FOO=1\n';
  let stateDir: string;

  beforeEach(async () => {
    stateDir = await mkdtemp(join(tmpdir(), 'omcc-record-append-'));
  });
  afterEach(async () => {
    await rm(stateDir, { recursive: true, force: true });
  });

  const hostileDescription = () => `review $(touch ${join(stateDir, 'PWNED')}) now`;

  interface Case {
    script: string;
    /** Path written by the append under test. */
    target: () => string;
    env: () => Record<string, string>;
    input: () => string;
  }

  const startsFile = () => join(stateDir, 'starts');
  const outcomesFile = () => join(stateDir, 'outcomes');

  const cases: Case[] = [
    {
      script: 'agent-start-recorder.sh',
      target: startsFile,
      env: () => ({ OMCUSTOM_AGENT_STARTS_FILE: startsFile() }),
      input: () =>
        JSON.stringify({
          hook_event_name: 'SubagentStart',
          agent_type: 'x',
          model: 'sonnet',
          description: hostileDescription(),
        }),
    },
    {
      script: 'task-outcome-recorder.sh',
      target: outcomesFile,
      env: () => ({ OMCUSTOM_TASK_OUTCOMES_FILE: outcomesFile() }),
      input: () =>
        JSON.stringify({
          hook_event_name: 'SubagentStop',
          agent_type: 'x',
          agent_id: 'a1',
          last_assistant_message: hostileDescription(),
        }),
    },
  ];

  for (const c of cases) {
    it(`${c.script} does not write through a symlink to an rc file`, async () => {
      const victim = join(stateDir, 'victim_rc');
      await writeFile(victim, VICTIM_TEXT);
      await symlink(victim, c.target());
      const r = await runHookScript(join(SCRIPTS_DIR, c.script), c.input(), c.env());
      expect(r.exitCode).toBe(0);
      expect(await readFile(victim, 'utf-8')).toBe(VICTIM_TEXT);
      expect((await lstat(c.target())).isSymbolicLink()).toBe(true);
      expect(existsSync(join(stateDir, 'PWNED'))).toBe(false);
    });

    it(`${c.script} does not append through a hard link to an rc file (r2 H1)`, async () => {
      const victim = join(stateDir, 'victim_rc');
      await writeFile(victim, VICTIM_TEXT);
      await link(victim, c.target());
      const r = await runHookScript(join(SCRIPTS_DIR, c.script), c.input(), c.env());
      expect(r.exitCode).toBe(0);
      expect(await readFile(victim, 'utf-8')).toBe(VICTIM_TEXT);
      expect(existsSync(join(stateDir, 'PWNED'))).toBe(false);
    });

    it(`${c.script} appends to a regular file (positive control)`, async () => {
      const seed = `${JSON.stringify({ seed: true, duration_seconds: 1 })}\n`;
      await writeFile(c.target(), seed);
      const r = await runHookScript(join(SCRIPTS_DIR, c.script), c.input(), c.env());
      expect(r.exitCode).toBe(0);
      const lines = (await readFile(c.target(), 'utf-8')).trim().split('\n');
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[1]).agent_type).toBe('x');
    });

    it(`${c.script} fails a missing-parent path with exit 1 and creates nothing`, async () => {
      const parent = join(stateDir, 'missing-parent');
      const missing = join(parent, 'state');
      const env = c.env();
      const key = Object.keys(env).find((k) => env[k] === c.target());
      expect(key).toBeDefined();
      const r = await runHookScript(join(SCRIPTS_DIR, c.script), c.input(), {
        ...env,
        [key ?? '']: missing,
      });
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain(`${missing}: No such file or directory`);
      expect(existsSync(parent)).toBe(false);
    });
  }
});

// #2009 r3 Low 1/4: a node planted inside the creation window (between the `[ ! -e ]` test and
// `ln -n`). A PATH-first `mktemp` shim calls the real mktemp, then plants the node at the target
// before returning. `ln -n` loses the race; `|| true` keeps `set -e` from exiting 1, and the
// planted node is neither opened (FIFO), written (hard link) nor followed (symlink to a dir).
describe('#2009 r3: a node planted inside the creation window', () => {
  const SCRIPT = join(SCRIPTS_DIR, 'agent-start-recorder.sh');
  const INPUT = JSON.stringify({ hook_event_name: 'SubagentStart', agent_type: 'x', model: 'm' });
  const VICTIM_TEXT = '# victim shell rc file\nexport FOO=1\n';
  let windowDir: string;

  beforeEach(async () => {
    windowDir = await mkdtemp(join(tmpdir(), 'omcc-create-window-'));
    await mkdir(join(windowDir, 'shim'));
    await mkdir(join(windowDir, 'realdir'));
    await writeFile(join(windowDir, 'victim_rc'), VICTIM_TEXT);
  });
  afterEach(async () => {
    await rm(windowDir, { recursive: true, force: true });
  });

  /** Writes the mktemp shim; `plant` runs with $1 = the template ("<target>.XXXXXX"). */
  async function writeShim(plant: string): Promise<void> {
    const shim = join(windowDir, 'shim', 'mktemp');
    await writeFile(
      shim,
      `#!/bin/bash\nout=$(PATH=\${PATH#*:} mktemp "$@") || exit $?\n${plant}\nprintf '%s\\n' "$out"\n`
    );
    await chmod(shim, 0o755);
  }

  function runWithShim(target: string) {
    const env: NodeJS.ProcessEnv = {
      ...inheritedEnvWithoutGit(),
      PATH: `${join(windowDir, 'shim')}:${process.env.PATH ?? ''}`,
      OMCUSTOM_STATE_DIR: windowDir,
      OMCUSTOM_AGENT_STARTS_FILE: target,
    };
    const p = Bun.spawnSync(['bash', SCRIPT], {
      stdin: new TextEncoder().encode(INPUT),
      stdout: 'pipe',
      stderr: 'pipe',
      env,
      timeout: 25_000,
      killSignal: 'SIGKILL',
    });
    return { code: p.exitCode, stderr: p.stderr.toString() };
  }

  it('exits 0 and leaves a planted FIFO unopened', async () => {
    const target = join(windowDir, 'starts');
    await writeShim(`mkfifo "\${1%.XXXXXX}"`);
    expect(runWithShim(target)).toEqual({ code: 0, stderr: '' });
    expect((await lstat(target)).isFIFO()).toBe(true);
    expect(readdirSync(windowDir).sort()).toEqual(['realdir', 'shim', 'starts', 'victim_rc']);
  });

  it('exits 0 and does not write through a hard link planted in the window', async () => {
    const target = join(windowDir, 'starts');
    const victim = join(windowDir, 'victim_rc');
    await writeShim(`ln "${victim}" "\${1%.XXXXXX}"`);
    expect(runWithShim(target)).toEqual({ code: 0, stderr: '' });
    expect(await readFile(victim, 'utf-8')).toBe(VICTIM_TEXT);
  });

  it('exits 0 and does not follow a symlink to a directory planted in the window', async () => {
    const target = join(windowDir, 'starts');
    await writeShim(`ln -s "${join(windowDir, 'realdir')}" "\${1%.XXXXXX}"`);
    expect(runWithShim(target)).toEqual({ code: 0, stderr: '' });
    expect(readdirSync(join(windowDir, 'realdir'))).toEqual([]);
    expect((await lstat(target)).isSymbolicLink()).toBe(true);
  });
});

// #2021: every JSONL appender now creates its file through the shared omcustom-state-io block
// (`state_create`, `command mktemp` + `ln -n`). The same PATH-first mktemp shim plants a node at
// the target inside the creation window; the shim plants only for the target under test.
describe('#2021: a node planted inside the creation window (other JSONL appenders)', () => {
  const VICTIM_TEXT = '# victim shell rc file\nexport FOO=1\n';
  let windowDir: string;

  beforeEach(async () => {
    windowDir = await mkdtemp(join(tmpdir(), 'omcc-create-window-2021-'));
    await mkdir(join(windowDir, 'shim'));
    await mkdir(join(windowDir, 'realdir'));
    await writeFile(join(windowDir, 'victim_rc'), VICTIM_TEXT);
  });
  afterEach(async () => {
    await rm(windowDir, { recursive: true, force: true });
  });

  interface WindowCase {
    script: string;
    /** File env pointing at the target, plus whatever else the hook needs. */
    env: (target: string) => Record<string, string>;
    input: string;
  }

  const cases: WindowCase[] = [
    {
      script: 'stuck-detector.sh',
      env: (target) => ({ OMCUSTOM_STUCK_HISTORY_FILE: target }),
      input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'make build' } }),
    },
    {
      script: 'task-outcome-recorder.sh',
      env: (target) => ({ OMCUSTOM_TASK_OUTCOMES_FILE: target }),
      input: JSON.stringify({ hook_event_name: 'SubagentStop', agent_type: 'x', agent_id: 'a1' }),
    },
  ];

  /** The shim plants (`plant`, $1 = template) only when the template names PLANT_TARGET. */
  async function writeShim(plant: string): Promise<void> {
    const shim = join(windowDir, 'shim', 'mktemp');
    await writeFile(
      shim,
      `#!/bin/bash\nout=$(PATH=\${PATH#*:} mktemp "$@") || exit $?\nif [ "\${1%.XXXXXX}" = "$PLANT_TARGET" ]; then ${plant}; fi\nprintf '%s\\n' "$out"\n`
    );
    await chmod(shim, 0o755);
  }

  function runWithShim(c: WindowCase, target: string) {
    const env: NodeJS.ProcessEnv = {
      ...inheritedEnvWithoutGit(),
      PATH: `${join(windowDir, 'shim')}:${process.env.PATH ?? ''}`,
      PLANT_TARGET: target,
      OMCUSTOM_STATE_DIR: windowDir,
      ...c.env(target),
    };
    const p = Bun.spawnSync(['bash', join(SCRIPTS_DIR, c.script)], {
      stdin: new TextEncoder().encode(c.input),
      stdout: 'pipe',
      stderr: 'pipe',
      env,
      timeout: 25_000,
      killSignal: 'SIGKILL',
    });
    return {
      code: p.exitCode,
      stderr: p.stderr.toString(),
      timedOut: p.exitedDueToTimeout === true,
    };
  }

  for (const c of cases) {
    it(`${c.script}: exits 0 and leaves a FIFO planted in the window unopened`, async () => {
      const target = join(windowDir, 'state');
      await writeShim(`mkfifo "\${1%.XXXXXX}"`);
      expect(runWithShim(c, target)).toEqual({ code: 0, stderr: '', timedOut: false });
      expect((await lstat(target)).isFIFO()).toBe(true);
    });

    it(`${c.script}: exits 0 and does not write through a hard link planted in the window`, async () => {
      const target = join(windowDir, 'state');
      const victim = join(windowDir, 'victim_rc');
      await writeShim(`ln "${victim}" "\${1%.XXXXXX}"`);
      expect(runWithShim(c, target)).toEqual({ code: 0, stderr: '', timedOut: false });
      expect(await readFile(victim, 'utf-8')).toBe(VICTIM_TEXT);
    });

    it(`${c.script}: exits 0 and does not follow a symlink to a directory planted in the window`, async () => {
      const target = join(windowDir, 'state');
      await writeShim(`ln -s "${join(windowDir, 'realdir')}" "\${1%.XXXXXX}"`);
      expect(runWithShim(c, target)).toEqual({ code: 0, stderr: '', timedOut: false });
      expect(readdirSync(join(windowDir, 'realdir'))).toEqual([]);
      expect((await lstat(target)).isSymbolicLink()).toBe(true);
    });
  }
});
