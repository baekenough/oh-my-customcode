import { afterAll, afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn, spawnSync } from 'node:child_process';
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
  utimes,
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
const MODEL_ESCALATION_SCRIPT = join(SCRIPTS_DIR, 'model-escalation-advisor.sh');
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
// #1885: model-escalation-advisor.sh shows each distinct advisory key once per session
// (state keyed by $PPID = this bun process, shared by every test file in the run).
// Atomic per-key marker DIRECTORY: one entry per shown key (cksum of the key).
// #1885: count-line marker dir of git-delegation-guard.sh (claimed once per session).
const R010_THRESHOLD_DIR = `${STATE_DIR}/.claude-r010-threshold-${process.pid}`;
// Since #2040 the marker dir sits under the state directory (mode 0700, used only when
// state_dir_ok accepts it).
const MODEL_ADVISORY_SHOWN_DIR = `${STATE_DIR}/.claude-model-advisory-shown-${process.pid}.d`;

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
    expect(result.stdout.trim()).toBe(makeSubagentStopInput());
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
// new keys come last, so line-text readers (model-escalation-advisor.sh greps
// `"agent_type":"X".*"outcome":"failure"`) and jq readers (feedback-collector.sh,
// skill-extractor-analyzer.sh) keep working.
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

  beforeEach(async () => {
    await rm(MODEL_ADVISORY_SHOWN_DIR, { recursive: true, force: true });
  });

  afterEach(async () => {
    await rm(OUTCOME_FILE, { force: true });
    await rm(MODEL_ADVISORY_SHOWN_DIR, { recursive: true, force: true });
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

  // The escalation advisor's exact pattern (model-escalation-advisor.sh, `agent_failures=`).
  const escalationPatternCount = (agent: string, ledgerPath: string): number => {
    const r = spawnSync(
      'grep',
      ['-c', `"agent_type":"${agent}".*"outcome":"failure"`, ledgerPath],
      { env: inheritedEnvWithoutGit(), encoding: 'utf-8' }
    );
    return Number.parseInt(r.stdout.trim() || '0', 10);
  };

  it('the model-escalation grep pattern still matches a new-format failure line', async () => {
    await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, makeSubagentStopInput());
    const written = JSON.parse((await lastOutcomeLine()) as string) as Record<string, unknown>;
    // The recorder only writes outcome=success today; flip it on the real record so the key order
    // and the trailing session_id/cwd are exactly what the recorder emitted.
    await writeFile(OUTCOME_FILE, `${JSON.stringify({ ...written, outcome: 'failure' })}\n`);

    expect(escalationPatternCount('lang-rust-expert', OUTCOME_FILE)).toBe(1);
    expect(escalationPatternCount('some-other-agent', OUTCOME_FILE)).toBe(0);
  });

  it('a cwd spelling out the failure pattern cannot forge a failure match (JSON escapes the quotes)', async () => {
    const forgedCwd = '/x","outcome":"failure","y":"';
    await runHookScript(TASK_OUTCOME_RECORDER_SCRIPT, makeSubagentStopInput({ cwd: forgedCwd }));

    const entry = await lastOutcomeEntry();
    expect(entry?.cwd).toBe(forgedCwd);
    expect(entry?.outcome).toBe('success');
    expect(escalationPatternCount('lang-rust-expert', OUTCOME_FILE)).toBe(0);
  });

  it('the advisor fires on two failures recorded in the new format end to end', async () => {
    await runHookScript(
      TASK_OUTCOME_RECORDER_SCRIPT,
      makeSubagentStopInput({ agent_type: 'qa-engineer' })
    );
    const written = JSON.parse((await lastOutcomeLine()) as string) as Record<string, unknown>;
    const failure = JSON.stringify({ ...written, outcome: 'failure' });
    await writeFile(OUTCOME_FILE, `${failure}\n${failure}\n`);

    const result = await runHookScript(
      MODEL_ESCALATION_SCRIPT,
      JSON.stringify({
        hook_event_name: 'PreToolUse',
        tool_name: 'Agent',
        tool_input: { subagent_type: 'qa-engineer', model: 'sonnet', description: 'x' },
      })
    );
    const context = preToolUseContext(result);
    expect(context).toContain('Model Escalation Advisory');
    expect(context).toContain('qa-engineer failed 2x with sonnet');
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
    return runHookScript(AUDIT_LOG_SCRIPT, input, { HOME: auditHome });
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
// #1656 E — model-escalation-advisor.sh `grep -c` count hygiene
// -------------------------------------------------------------------
//
// `grep -c` prints `0` AND exits 1 when nothing matches, so `$(grep -c ... || echo "0")`
// produced the two-line value "0\n0". Every later `[ "$count" -ge N ]` then emitted
// "integer expression expected" to stderr — advisory noise indistinguishable from a
// real hook failure.
describe('#1656 E: model-escalation-advisor.sh emits no integer-expression noise', () => {
  function makePreToolUseAgentInput(toolInput: Record<string, unknown>): string {
    return JSON.stringify({
      session_id: 'sess-shape-0003',
      transcript_path: '/tmp/parent-transcript.jsonl',
      cwd: '/Users/example/project',
      hook_event_name: 'PreToolUse',
      tool_name: 'Agent',
      tool_input: toolInput,
    });
  }

  async function seedLedger(entries: Array<Record<string, unknown>>): Promise<void> {
    await writeFile(OUTCOME_FILE, `${entries.map((e) => JSON.stringify(e)).join('\n')}\n`);
  }

  // De-escalation is opt-in via OMCUSTOM_MODEL_DEESCALATION=on. A developer shell that already
  // exports it would change the "default" cases, so it is scrubbed here and restored after.
  let savedDeescalationEnv: string | undefined;
  const DEESC_ON = { OMCUSTOM_MODEL_DEESCALATION: 'on' };

  beforeEach(async () => {
    savedDeescalationEnv = process.env.OMCUSTOM_MODEL_DEESCALATION;
    delete process.env.OMCUSTOM_MODEL_DEESCALATION;
    await rm(OUTCOME_FILE, { force: true });
    await rm(MODEL_ADVISORY_SHOWN_DIR, { recursive: true, force: true });
  });

  afterEach(async () => {
    if (savedDeescalationEnv === undefined) {
      delete process.env.OMCUSTOM_MODEL_DEESCALATION;
    } else {
      process.env.OMCUSTOM_MODEL_DEESCALATION = savedDeescalationEnv;
    }
    await rm(OUTCOME_FILE, { force: true });
    await rm(MODEL_ADVISORY_SHOWN_DIR, { recursive: true, force: true });
  });

  it('escalates on an all-failure ledger without integer-expression errors', async () => {
    await seedLedger([
      { agent_type: 'qa-engineer', outcome: 'failure' },
      { agent_type: 'qa-engineer', outcome: 'failure' },
      { agent_type: 'qa-engineer', outcome: 'failure' },
    ]);
    const result = await runHookScript(
      MODEL_ESCALATION_SCRIPT,
      makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'sonnet' })
    );

    // #1885: the advisory travels as additionalContext JSON on stdout; stderr stays empty,
    // which also proves no integer-expression noise leaks there.
    expect(preToolUseContext(result)).toContain('Model Escalation Advisory');
  });

  it('stays silent, and error-free, on a ledger with no matching failures', async () => {
    await seedLedger([{ agent_type: 'mgr-gitnerd', outcome: 'success' }]);
    const result = await runHookScript(
      MODEL_ESCALATION_SCRIPT,
      makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'haiku' })
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  it('still de-escalates after a run of successes when OMCUSTOM_MODEL_DEESCALATION=on', async () => {
    await seedLedger(
      Array.from({ length: 5 }, () => ({ agent_type: 'qa-engineer', outcome: 'success' }))
    );
    const result = await runHookScript(
      MODEL_ESCALATION_SCRIPT,
      makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'sonnet' }),
      DEESC_ON
    );

    expect(preToolUseContext(result)).toContain('De-escalation Advisory');
  });

  it('is silent about de-escalation by default (opt-in), even after a run of successes', async () => {
    await seedLedger(
      Array.from({ length: 5 }, () => ({ agent_type: 'qa-engineer', outcome: 'success' }))
    );
    const input = makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'sonnet' });

    const envs: Record<string, string>[] = [
      {},
      { OMCUSTOM_MODEL_DEESCALATION: '' },
      { OMCUSTOM_MODEL_DEESCALATION: 'off' },
    ];
    for (const env of envs) {
      const result = await runHookScript(MODEL_ESCALATION_SCRIPT, input, env);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('');
    }
    // Nothing was claimed either.
    expect(existsSync(MODEL_ADVISORY_SHOWN_DIR)).toBe(false);
  });

  it('stays silent (empty stdout and stderr, exit 0) when no outcome ledger exists', async () => {
    const result = await runHookScript(
      MODEL_ESCALATION_SCRIPT,
      makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'sonnet' })
    );

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).toBe('');
  });

  // --- Once per session (#1885): each distinct key is shown at most once ---

  const FAILURES_FOR_QA = [
    { agent_type: 'qa-engineer', outcome: 'failure' },
    { agent_type: 'qa-engineer', outcome: 'failure' },
    { agent_type: 'qa-engineer', outcome: 'failure' },
  ];

  it('shows the escalation advisory once: the second identical run is silent', async () => {
    await seedLedger(FAILURES_FOR_QA);
    const input = makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'sonnet' });

    const first = await runHookScript(MODEL_ESCALATION_SCRIPT, input);
    expect(preToolUseContext(first)).toContain('Model Escalation Advisory');
    // One marker dir entry for the claimed key.
    expect(readdirSync(MODEL_ADVISORY_SHOWN_DIR)).toHaveLength(1);

    const second = await runHookScript(MODEL_ESCALATION_SCRIPT, input);
    expect(second.exitCode).toBe(0);
    expect(second.stdout).toBe('');
    expect(second.stderr).toBe('');
    expect(readdirSync(MODEL_ADVISORY_SHOWN_DIR)).toHaveLength(1);
  });

  it('still emits for a different escalation key (other model, other agent)', async () => {
    await seedLedger([
      ...FAILURES_FOR_QA,
      ...FAILURES_FOR_QA.map((e) => ({ ...e, agent_type: 'be-fastapi-expert' })),
    ]);

    const sonnet = await runHookScript(
      MODEL_ESCALATION_SCRIPT,
      makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'sonnet' })
    );
    expect(preToolUseContext(sonnet)).toContain('Escalate to opus');

    // Different `from`->`to` pair: esc:qa-engineer:haiku->sonnet
    const haiku = await runHookScript(
      MODEL_ESCALATION_SCRIPT,
      makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'haiku' })
    );
    expect(preToolUseContext(haiku)).toContain('Escalate to sonnet');

    // Different agent: esc:be-fastapi-expert:sonnet->opus
    const other = await runHookScript(
      MODEL_ESCALATION_SCRIPT,
      makePreToolUseAgentInput({ subagent_type: 'be-fastapi-expert', model: 'sonnet' })
    );
    expect(preToolUseContext(other)).toContain('be-fastapi-expert');

    // Three distinct keys -> three marker entries; a repeat of the first stays silent.
    expect(readdirSync(MODEL_ADVISORY_SHOWN_DIR)).toHaveLength(3);
    const repeat = await runHookScript(
      MODEL_ESCALATION_SCRIPT,
      makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'sonnet' })
    );
    expect(repeat.stdout).toBe('');
    expect(readdirSync(MODEL_ADVISORY_SHOWN_DIR)).toHaveLength(3);
  });

  it('shows the de-escalation advisory once, and emits again for a different from->to pair', async () => {
    await seedLedger(
      Array.from({ length: 5 }, () => ({ agent_type: 'qa-engineer', outcome: 'success' }))
    );

    const first = await runHookScript(
      MODEL_ESCALATION_SCRIPT,
      makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'sonnet' }),
      DEESC_ON
    );
    expect(preToolUseContext(first)).toContain('De-escalation Advisory');

    const again = await runHookScript(
      MODEL_ESCALATION_SCRIPT,
      makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'sonnet' }),
      DEESC_ON
    );
    expect(again.exitCode).toBe(0);
    expect(again.stdout).toBe('');
    expect(again.stderr).toBe('');

    // deesc:opus->sonnet is a different key
    const opus = await runHookScript(
      MODEL_ESCALATION_SCRIPT,
      makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'opus' }),
      DEESC_ON
    );
    expect(preToolUseContext(opus)).toContain('opus → sonnet');

    expect(readdirSync(MODEL_ADVISORY_SHOWN_DIR)).toHaveLength(2);
  });

  it('fails open: still emits (rc 0, empty stderr) when the marker dir cannot be created', async () => {
    // A regular file at the marker-dir path makes `mkdir` fail and state_dir_ok refuse it (#2040).
    await writeFile(MODEL_ADVISORY_SHOWN_DIR, 'not a directory');
    await seedLedger(FAILURES_FOR_QA);
    const input = makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'sonnet' });

    for (let i = 0; i < 2; i++) {
      const result = await runHookScript(MODEL_ESCALATION_SCRIPT, input);
      expect(preToolUseContext(result)).toContain('Model Escalation Advisory');
    }
  });

  it('an agent_type with an embedded newline cannot suppress a later legitimate key', async () => {
    // Under the old line-based shown file, a key containing "\ndeesc:sonnet->haiku\n" would
    // have written a line that equals the legitimate de-escalation key and silenced it.
    await seedLedger(FAILURES_FOR_QA);
    const poisoned = makePreToolUseAgentInput({
      subagent_type: 'x\ndeesc:sonnet->haiku\nz',
      model: 'sonnet',
    });
    expect(preToolUseContext(await runHookScript(MODEL_ESCALATION_SCRIPT, poisoned))).toContain(
      'Model Escalation Advisory'
    );

    await seedLedger(
      Array.from({ length: 5 }, () => ({ agent_type: 'qa-engineer', outcome: 'success' }))
    );
    const legitimate = await runHookScript(
      MODEL_ESCALATION_SCRIPT,
      makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'sonnet' }),
      DEESC_ON
    );
    expect(preToolUseContext(legitimate)).toContain('De-escalation Advisory');
  });

  // --- Boundary pins for the hard-coded constants ---
  //
  // NOTE: in production the recorder (task-outcome-recorder.sh) only ever sees SubagentStop, which
  // carries no error signal, so it NEVER writes outcome=failure. The escalation branch below is
  // therefore currently unreachable from real sessions (the docs say so too); these tests pin the
  // thresholds so they stay correct if a failure source is ever wired in.
  //
  // Ledger lines use the exact shape task-outcome-recorder.sh appends (`jq -cn`, insertion order:
  // timestamp, agent_type, model, outcome, pattern_used, skill, description, error_summary,
  // duration_seconds, session_id, cwd), because the advisor greps
  // `"agent_type":"X".*"outcome":"failure"`.

  function outcome(agent: string, result: 'success' | 'failure'): Record<string, unknown> {
    return {
      timestamp: '2026-10-26T00:00:00Z',
      agent_type: agent,
      model: 'sonnet',
      outcome: result,
      pattern_used: 'single',
      skill: '',
      description: 'boundary fixture',
      error_summary: '',
      duration_seconds: 1,
      session_id: 'sess-escalation-fixture',
      cwd: '/Users/example/project',
    };
  }
  const sonnetInput = (agent: string) =>
    makePreToolUseAgentInput({ subagent_type: agent, model: 'sonnet' });

  async function runAdvisor(agent: string, env?: Record<string, string>) {
    return runHookScript(MODEL_ESCALATION_SCRIPT, sonnetInput(agent), env);
  }

  describe('FAILURE_THRESHOLD = 2 (per agent type)', () => {
    it('1 failure of the agent type is silent', async () => {
      await seedLedger([
        outcome('qa-engineer', 'failure'),
        outcome('qa-engineer', 'success'),
        outcome('qa-engineer', 'success'),
        outcome('qa-engineer', 'success'),
      ]);
      const result = await runAdvisor('qa-engineer');
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('');
    });

    it('2 failures of the agent type fire, with the per-type reason', async () => {
      await seedLedger([
        outcome('qa-engineer', 'failure'),
        outcome('qa-engineer', 'success'),
        outcome('qa-engineer', 'success'),
        outcome('qa-engineer', 'success'),
        outcome('qa-engineer', 'failure'),
      ]);
      const context = preToolUseContext(await runAdvisor('qa-engineer'));
      expect(context).toContain('Model Escalation Advisory');
      expect(context).toContain('Reason: qa-engineer failed 2x with sonnet');
    });

    it('failures of ANOTHER agent type do not count toward the per-type threshold', async () => {
      // Two failures, but both belong to other agents, and they are not in the last 3 entries.
      await seedLedger([
        outcome('be-fastapi-expert', 'failure'),
        outcome('be-fastapi-expert', 'failure'),
        outcome('qa-engineer', 'success'),
        outcome('qa-engineer', 'success'),
        outcome('qa-engineer', 'success'),
      ]);
      const result = await runAdvisor('qa-engineer');
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe('');
    });
  });

  describe('CONSECUTIVE_THRESHOLD = 3 (last 3 entries, any agent)', () => {
    it('2 failures in the last 3 entries (other agent, none for this type) are silent', async () => {
      await seedLedger([
        outcome('be-fastapi-expert', 'success'),
        outcome('be-fastapi-expert', 'failure'),
        outcome('be-fastapi-expert', 'failure'),
        outcome('be-fastapi-expert', 'success'),
      ]);
      expect((await runAdvisor('qa-engineer')).stdout).toBe('');
    });

    it('3 failures in the last 3 entries fire, with the consecutive reason', async () => {
      await seedLedger([
        outcome('be-fastapi-expert', 'success'),
        outcome('be-fastapi-expert', 'failure'),
        outcome('be-fastapi-expert', 'failure'),
        outcome('be-fastapi-expert', 'failure'),
      ]);
      const context = preToolUseContext(await runAdvisor('qa-engineer'));
      expect(context).toContain('Reason: 3 consecutive failures');
    });
  });

  describe('COOLDOWN = 5 (de-escalation, opt-in)', () => {
    it('4 successes in the last 5 entries are silent even with the opt-in on', async () => {
      await seedLedger(Array.from({ length: 4 }, () => outcome('qa-engineer', 'success')));
      const result = await runAdvisor('qa-engineer', DEESC_ON);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('');
    });

    it('4 successes preceded by a failure (5 entries, 4 successes) are silent', async () => {
      await seedLedger([
        outcome('qa-engineer', 'failure'),
        ...Array.from({ length: 4 }, () => outcome('qa-engineer', 'success')),
      ]);
      expect((await runAdvisor('qa-engineer', DEESC_ON)).stdout).toBe('');
    });

    it('5 successes fire with the opt-in on', async () => {
      await seedLedger(Array.from({ length: 5 }, () => outcome('qa-engineer', 'success')));
      const context = preToolUseContext(await runAdvisor('qa-engineer', DEESC_ON));
      expect(context).toContain('De-escalation Advisory');
      expect(context).toContain('5 consecutive successes');
    });
  });

  it('does not echo the stdin payload to stdout when it advises', async () => {
    await seedLedger([
      { agent_type: 'qa-engineer', outcome: 'failure' },
      { agent_type: 'qa-engineer', outcome: 'failure' },
      { agent_type: 'qa-engineer', outcome: 'failure' },
    ]);
    const input = makePreToolUseAgentInput({ subagent_type: 'qa-engineer', model: 'sonnet' });
    const result = await runHookScript(MODEL_ESCALATION_SCRIPT, input);

    preToolUseContext(result);
    expect(result.stdout.trim()).not.toBe(input);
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

  it('task-outcome-recorder.sh states the measured pretty-printed line count', async () => {
    const source = await readFile(TASK_OUTCOME_RECORDER_SCRIPT, 'utf-8');
    expect(source).not.toContain('spans 9 lines');
    expect(source).toContain('spans 11 lines');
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

  it('the pattern does not match cost-cap-advisor.sh mktemp writes (negative control)', async () => {
    const source = await readFile(join(SCRIPTS_DIR, 'cost-cap-advisor.sh'), 'utf-8');
    // The control is not vacuous: the file does write through a `.tmp.` mktemp sibling.
    expect(source).toContain(mktempOf('ADVISORY_FILE', '.tmp.XXXXXX'));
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
      'agent-start-recorder.sh': ['AGENT_START_FILE'],
      'stall-detection-advisor.sh': ['AGENT_START_FILE', 'DURATION_FILE'],
      'task-outcome-recorder.sh': ['OUTCOME_FILE'],
      'context-budget-advisor.sh': ['BUDGET_FILE'],
      'auto-continue-guard.sh': ['count_file'],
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

  it('context-budget-advisor.sh never sources its state file', async () => {
    const source = await readFile(join(SCRIPTS_DIR, 'context-budget-advisor.sh'), 'utf-8');
    expect(source).not.toMatch(/^\s*(source|\.)\s+"\$BUDGET_FILE"/m);
    expect(source).toContain('case "$v" in \'\'|*[!0-9]*|??????????*) v=0 ;; esac');
  });
});

describe('#2009: auto-continue-guard.sh counter', () => {
  const GUARD_SCRIPT = join(SCRIPTS_DIR, 'auto-continue-guard.sh');
  const INPUT = JSON.stringify({ hook_event_name: 'SubagentStop', agent_type: 'x' });
  let counterDir: string;
  let counter: string;

  beforeEach(async () => {
    counterDir = await mkdtemp(join(tmpdir(), 'omcc-loop-count-'));
    counter = join(counterDir, 'count');
  });
  afterEach(async () => {
    await rm(counterDir, { recursive: true, force: true });
  });

  const runGuard = () => runHookScript(GUARD_SCRIPT, INPUT, { OMCUSTOM_LOOP_COUNT_FILE: counter });

  it('never evaluates counter text as arithmetic', async () => {
    const marker = join(counterDir, 'marker');
    await writeFile(counter, `a[$(touch ${marker})]\n`);
    const r = await runGuard();
    expect(r.exitCode).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(await readFile(counter, 'utf-8')).toBe('1\n');
  });

  it('reads 08 as decimal 8 and writes 9', async () => {
    await writeFile(counter, '08\n');
    const r = await runGuard();
    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toContain('value too great');
    expect(await readFile(counter, 'utf-8')).toBe('9\n');
  });

  it('treats non-digit, 10-digit and 20-digit counters as 0', async () => {
    for (const bad of ['abc', '1234567890', '12345678901234567890', '']) {
      await writeFile(counter, `${bad}\n`);
      expect((await runGuard()).exitCode).toBe(0);
      expect(await readFile(counter, 'utf-8')).toBe('1\n');
    }
  });

  it('counts sequential completions, advises from the 4th, passes stdin through, leaves no temp', async () => {
    const results: ScriptResult[] = [];
    for (let i = 0; i < 4; i++) results.push(await runGuard());
    expect(results.map((r) => r.exitCode)).toEqual([0, 0, 0, 0]);
    expect(results.map((r) => r.stdout)).toEqual(Array(4).fill(`${INPUT}\n`));
    expect(results[2].stderr).toBe('');
    expect(results[3].stderr).toContain('[ConsecutiveCompletions] ADVISORY');
    expect(await readFile(counter, 'utf-8')).toBe('4\n');
    expect(readdirSync(counterDir)).toEqual(['count']);
  });

  it('never evaluates a value that survives 10# and set -u (BASH_VERSINFO subscript)', async () => {
    const marker = join(counterDir, 'versinfo');
    await writeFile(counter, `0+BASH_VERSINFO[$(touch ${marker})]\n`);
    expect((await runGuard()).exitCode).toBe(0);
    expect(existsSync(marker)).toBe(false);
    expect(await readFile(counter, 'utf-8')).toBe('1\n');
  });

  it('does not read through a symlinked counter and replaces the link, not its target', async () => {
    const target = join(counterDir, 'target');
    await writeFile(target, '40\n');
    await symlink(target, counter);
    expect((await runGuard()).exitCode).toBe(0);
    expect((await lstat(counter)).isSymbolicLink()).toBe(false);
    expect(await readFile(counter, 'utf-8')).toBe('1\n');
    expect(await readFile(target, 'utf-8')).toBe('40\n');
  });

  it('reads only the first 16 bytes of the counter file (r2 Low 3, r3 Low 5)', async () => {
    // A valid value padded with newlines to exactly 16 bytes, then junk: the bounded read
    // sees "7" and writes 8; an unbounded read would see the junk and reset to 1.
    await writeFile(counter, `7${'\n'.repeat(15)}${'x'.repeat(64)}`);
    expect((await runGuard()).exitCode).toBe(0);
    expect(await readFile(counter, 'utf-8')).toBe('8\n');
  });

  it('skips the write when a directory sits at the counter path', async () => {
    await mkdir(counter);
    for (let i = 0; i < 3; i++) expect((await runGuard()).exitCode).toBe(0);
    expect(readdirSync(counter)).toEqual([]);
    expect(readdirSync(counterDir)).toEqual(['count']);
  });

  it('resets after more than 60s idle', async () => {
    await writeFile(counter, '7\n');
    const old = new Date(Date.now() - 120_000);
    await utimes(counter, old, old);
    expect((await runGuard()).exitCode).toBe(0);
    expect(await readFile(counter, 'utf-8')).toBe('1\n');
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
    /** Extra state the hook needs before it reaches the append. */
    prepare?: () => Promise<void>;
  }

  const startsFile = () => join(stateDir, 'starts');
  const durationsFile = () => join(stateDir, 'durations');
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
      script: 'stall-detection-advisor.sh',
      target: durationsFile,
      env: () => ({
        OMCUSTOM_AGENT_STARTS_FILE: startsFile(),
        OMCUSTOM_AGENT_DURATIONS_FILE: durationsFile(),
      }),
      input: () =>
        JSON.stringify({
          hook_event_name: 'SubagentStop',
          agent_type: 'x',
          description: hostileDescription(),
        }),
      prepare: async () => {
        const start = Math.floor(Date.now() / 1000) - 5;
        await writeFile(
          startsFile(),
          `${JSON.stringify({ start_epoch: String(start), agent_type: 'x', model: 'm', description: 'd' })}\n`
        );
      },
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
      await c.prepare?.();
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
      await c.prepare?.();
      const victim = join(stateDir, 'victim_rc');
      await writeFile(victim, VICTIM_TEXT);
      await link(victim, c.target());
      const r = await runHookScript(join(SCRIPTS_DIR, c.script), c.input(), c.env());
      expect(r.exitCode).toBe(0);
      expect(await readFile(victim, 'utf-8')).toBe(VICTIM_TEXT);
      expect(existsSync(join(stateDir, 'PWNED'))).toBe(false);
    });

    it(`${c.script} appends to a regular file (positive control)`, async () => {
      await c.prepare?.();
      const seed = `${JSON.stringify({ seed: true, duration_seconds: 1 })}\n`;
      await writeFile(c.target(), seed);
      const r = await runHookScript(join(SCRIPTS_DIR, c.script), c.input(), c.env());
      expect(r.exitCode).toBe(0);
      const lines = (await readFile(c.target(), 'utf-8')).trim().split('\n');
      expect(lines).toHaveLength(2);
      expect(JSON.parse(lines[1]).agent_type).toBe('x');
    });

    it(`${c.script} fails a missing-parent path with exit 1 and creates nothing`, async () => {
      await c.prepare?.();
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
      timeout: 5_000,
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
    prepare?: () => Promise<void>;
  }

  const startsFile = () => join(windowDir, 'own-starts');
  const cases: WindowCase[] = [
    {
      script: 'stall-detection-advisor.sh',
      env: (target) => ({
        OMCUSTOM_AGENT_STARTS_FILE: startsFile(),
        OMCUSTOM_AGENT_DURATIONS_FILE: target,
      }),
      input: JSON.stringify({ hook_event_name: 'SubagentStop', agent_type: 'x' }),
      prepare: async () => {
        const start = Math.floor(Date.now() / 1000) - 5;
        await writeFile(
          startsFile(),
          `${JSON.stringify({ start_epoch: String(start), agent_type: 'x', model: 'm' })}\n`
        );
      },
    },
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
      timeout: 5_000,
    });
    return {
      code: p.exitCode,
      stderr: p.stderr.toString(),
      timedOut: p.exitedDueToTimeout === true,
    };
  }

  for (const c of cases) {
    it(`${c.script}: exits 0 and leaves a FIFO planted in the window unopened`, async () => {
      await c.prepare?.();
      const target = join(windowDir, 'state');
      await writeShim(`mkfifo "\${1%.XXXXXX}"`);
      expect(runWithShim(c, target)).toEqual({ code: 0, stderr: '', timedOut: false });
      expect((await lstat(target)).isFIFO()).toBe(true);
    });

    it(`${c.script}: exits 0 and does not write through a hard link planted in the window`, async () => {
      await c.prepare?.();
      const target = join(windowDir, 'state');
      const victim = join(windowDir, 'victim_rc');
      await writeShim(`ln "${victim}" "\${1%.XXXXXX}"`);
      expect(runWithShim(c, target)).toEqual({ code: 0, stderr: '', timedOut: false });
      expect(await readFile(victim, 'utf-8')).toBe(VICTIM_TEXT);
    });

    it(`${c.script}: exits 0 and does not follow a symlink to a directory planted in the window`, async () => {
      await c.prepare?.();
      const target = join(windowDir, 'state');
      await writeShim(`ln -s "${join(windowDir, 'realdir')}" "\${1%.XXXXXX}"`);
      expect(runWithShim(c, target)).toEqual({ code: 0, stderr: '', timedOut: false });
      expect(readdirSync(join(windowDir, 'realdir'))).toEqual([]);
      expect((await lstat(target)).isSymbolicLink()).toBe(true);
    });
  }
});
