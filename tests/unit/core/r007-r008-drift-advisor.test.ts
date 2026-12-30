/**
 * Tests for r007-r008-drift-advisor.sh hook (proactive R007/R008 drift advisory,
 * #1229, #1545, #1547, #1553).
 *
 * The script is wired to UserPromptSubmit, SubagentStop AND PostToolUse:
 * - Reads the hook JSON from stdin (`session_id`, `hook_event_name`, `transcript_path`)
 * - Resolves the transcript: OMCUSTOM_TRANSCRIPT_BASE override wins (test isolation), then
 *   the payload's `transcript_path`, then the default project transcript directory.
 * - Reconstructs the LAST assistant TURN and inspects it for R007/R008 compliance
 * - If the turn violates → emits a Korean advisory to stderr (human-visible audit trail
 *   only — stderr on exit 0 is NEVER delivered to the model per the official hook spec) AND
 *   delivers the SAME advisory to Claude via `hookSpecificOutput.additionalContext` JSON on
 *   stdout, with `hookSpecificOutput.hookEventName` echoing the input's `hook_event_name`.
 * - NEVER includes a top-level `decision`/`continue`/`stopReason` field — this keeps the hook
 *   non-blocking for every wired event (R021 advisory-first enforcement).
 * - Missing `hook_event_name` → exit 0 with EMPTY stdout. There is deliberately NO
 *   "UserPromptSubmit" default: `hookSpecificOutput.hookEventName` must match the ACTUAL
 *   firing event, and a wrong value invalidates the output (#1553).
 * - Deduplicates per TURN: PostToolUse fires on every tool call, so the same turn must not
 *   produce a second advisory. The marker is the turn's first assistant-line `uuid`, stored
 *   under OMCUSTOM_R007_MARKER_DIR — derived purely from transcript content (no date/random).
 * - Advisory, never intends to block (exits 0 on every path).
 *
 * ── Transcript schema (this is the part that was previously wrong) ──────────────────────
 * Measured 2026-08-05 against 771 real transcripts: JSONL lines carry NO top-level
 * `role`/`content`. Role lives at `.message.role`, blocks at `.message.content`, and there
 * is exactly ONE content block per line — so a single assistant TURN spans MULTIPLE lines.
 * `isSidechain: true` marks subagent lines. Tool results come back as `.message.role ==
 * "user"` with `tool_result` blocks and are NOT turn boundaries.
 *
 * The previous fixtures in this file used a top-level `{role, content:[...]}` shape, which
 * matched the script's buggy `.role`/`.content` selectors — so the suite passed green while
 * the hook had never fired in production even once. Fixtures below build the REAL schema.
 *
 * Test strategy:
 * - OMCUSTOM_TRANSCRIPT_BASE + OMCUSTOM_R007_MARKER_DIR env-overrides isolate every test.
 * - Run the script directly against the templates/ canonical copy.
 * - Synchronous result (no background worker) — advisory is emitted immediately.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// ── Canonical script path (tests always target templates/) ──
const SCRIPTS_DIR = resolve(import.meta.dir, '../../../templates/.claude/hooks/scripts');
const SCRIPT = join(SCRIPTS_DIR, 'r007-r008-drift-advisor.sh');

// ── Types ──

interface ScriptResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

// ── Helpers ──

/** Run r007-r008-drift-advisor.sh with given stdin and env overrides. */
function runScript(stdinJson: string, env: Record<string, string> = {}): Promise<ScriptResult> {
  return new Promise((done) => {
    const child = spawn('bash', [SCRIPT], {
      env: { ...process.env, ...env },
      cwd: tmpdir(),
    });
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

/** Build a UserPromptSubmit JSON payload (hook_event_name defaults to UserPromptSubmit). */
function promptInput(sessionId: string, hookEventName = 'UserPromptSubmit'): string {
  return JSON.stringify({ session_id: sessionId, prompt: 'Hello', hook_event_name: hookEventName });
}

/** Build a SubagentStop JSON payload. */
function subagentStopInput(sessionId: string): string {
  return JSON.stringify({ session_id: sessionId, hook_event_name: 'SubagentStop' });
}

/** Build a PostToolUse JSON payload (#1553 wiring). */
function postToolUseInput(sessionId: string): string {
  return JSON.stringify({ session_id: sessionId, hook_event_name: 'PostToolUse' });
}

// ── Real-schema transcript line builders ──────────────────────────────────────────────
// One content block PER LINE — this is what real Claude Code transcripts look like.

let uuidSeq = 0;
function nextUuid(): string {
  uuidSeq += 1;
  return `uuid-${uuidSeq}`;
}

/**
 * Build the JSONL lines for ONE assistant turn: one line per content block.
 * Returns an ARRAY of lines — the multi-line turn helper that the old fixtures lacked.
 */
function assistantTurn(blocks: object[], opts: { sidechain?: boolean; uuid?: string } = {}) {
  const lines: string[] = [];
  blocks.forEach((block, idx) => {
    lines.push(
      JSON.stringify({
        type: 'assistant',
        uuid: idx === 0 && opts.uuid ? opts.uuid : nextUuid(),
        parentUuid: null,
        isSidechain: opts.sidechain === true,
        message: { role: 'assistant', content: [block] },
      })
    );
  });
  return lines;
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

/**
 * Build a tool_result line. In real transcripts these arrive as `.message.role == "user"`
 * but they are NOT turn boundaries — an assistant turn continues across them.
 */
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
 * Parse stdout as the #1547 advisory JSON contract and assert its shape:
 * valid JSON, hookSpecificOutput.{hookEventName,additionalContext} present,
 * no top-level decision/continue/stopReason (non-blocking).
 */
function parseAdvisoryOutput(stdout: string): {
  hookSpecificOutput: { hookEventName: string; additionalContext: string };
} {
  const trimmed = stdout.trim();
  expect(trimmed.length).toBeGreaterThan(0);
  const parsed = JSON.parse(trimmed);
  expect(parsed).not.toHaveProperty('decision');
  expect(parsed).not.toHaveProperty('continue');
  expect(parsed).not.toHaveProperty('stopReason');
  expect(parsed.hookSpecificOutput).toBeDefined();
  expect(typeof parsed.hookSpecificOutput.additionalContext).toBe('string');
  return parsed;
}

/**
 * One JSONL line whose first `mark` starts at byte `offset` of the line (`pad` fills the gap). jq
 * reads raw text in blocks of 4,095 bytes, so offsets just below a multiple of it are the risk.
 */
function lineWithMarkAt(offset: number, mark: string, build: (pad: string) => object): string {
  const position = (pad: string): number => {
    const line = JSON.stringify(build(pad));
    return Buffer.byteLength(line.slice(0, line.indexOf(mark)));
  };
  const pad = 'x'.repeat(offset - position(''));
  expect(position(pad)).toBe(offset);
  return JSON.stringify(build(pad));
}

/** Offsets that put a three-byte character before, on and after the border of a block. */
const BORDER_OFFSETS = [4095, 8190, 65_520].flatMap((border) =>
  [0, 1, 2, 3].map((shift) => border - shift)
);

// ── Per-test isolated environment ──

let tmpRoot: string;
let transcriptDir: string;
let markerDir: string;

beforeEach(async () => {
  tmpRoot = join(
    tmpdir(),
    `drift-advisor-test-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  transcriptDir = join(tmpRoot, 'transcripts');
  markerDir = join(tmpRoot, 'markers');
  await mkdir(transcriptDir, { recursive: true });
  await mkdir(markerDir, { recursive: true });
});

afterEach(async () => {
  await rm(tmpRoot, { recursive: true, force: true });
});

/** Write a .jsonl transcript and return the session id. */
async function writeTranscript(sessionId: string, lines: string[]): Promise<string> {
  await writeFile(join(transcriptDir, `${sessionId}.jsonl`), `${lines.join('\n')}\n`);
  return sessionId;
}

/** Common env overrides for an isolated test run. */
function testEnv(): Record<string, string> {
  return {
    OMCUSTOM_TRANSCRIPT_BASE: transcriptDir,
    OMCUSTOM_R007_MARKER_DIR: markerDir,
  };
}

// ════════════════════════════════════════════════════════════════
// File existence & syntax
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — file existence', () => {
  it('exists at templates/.claude/hooks/scripts/r007-r008-drift-advisor.sh', () => {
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
    // Regression guard for #1553: the top-level `.role` / `.content` selectors made this
    // hook a permanent no-op. Pin the corrected selectors in the source itself so a
    // revert is caught even if a fixture happens to be shaped forgivingly.
    const src = await Bun.file(SCRIPT).text();
    expect(src).toContain('.message.role');
    expect(src).toContain('.message.content');
    expect(src).not.toMatch(/jq -r '\.role \/\/ empty'/);
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 1: clean last turn — no advisory, exit 0, empty stdout
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 1: clean last turn', () => {
  it('emits no advisory when last turn has valid R007 header and R008 prefixes', async () => {
    const sid = `clean-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Please read a file.'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: lang-typescript-expert (sonnet)\n└─ Task: read file' },
        {
          type: 'text',
          text: '[lang-typescript-expert][sonnet] → Tool: Read\n[lang-typescript-expert][sonnet] → Target: file.ts',
        },
        { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: 'file.ts' } },
      ]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
    // #1547: no advisory needed → stdout is empty (no pass-through, no JSON)
    expect(r.stdout.trim()).toBe('');
  });

  it('emits no advisory when last turn uses shorthand [agent] header with no tool_use', async () => {
    const sid = `clean-shorthand-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: '[claude] Here is the answer to your question.' }]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('emits empty stdout on clean turn (no advisory, no JSON)', async () => {
    const sid = `passthrough-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: answer' }]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('ignores thinking blocks when checking R007/R008 adjacency', async () => {
    const sid = `clean-thinking-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Do something'),
      ...assistantTurn([
        { type: 'thinking', thinking: 'internal reasoning that is not user-visible' },
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: read' },
        { type: 'text', text: '[claude][sonnet] → Tool: Read' },
        { type: 'thinking', thinking: 'more reasoning' },
        { type: 'tool_use', id: 'tu-think', name: 'Read', input: { file_path: 'x.md' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 1b: multi-line turn reconstruction (#1553)
//
// Real transcripts store ONE content block per line. A turn spanning several lines must be
// reassembled before adjacency analysis; otherwise every tool_use sits at block index 0 of
// its own line and the R008 check reports a permanent false violation.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 1b: multi-line turn reconstruction', () => {
  it('reassembles a turn split across multiple JSONL lines (no false R008 violation)', async () => {
    const sid = `multiline-${Date.now()}`;
    const lines = [
      ...userTurn('Read then write'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: multi-step' },
        { type: 'text', text: '[claude][sonnet] → Tool: Read' },
        { type: 'tool_use', id: 'tu-a', name: 'Read', input: { file_path: 'a.md' } },
      ]),
    ];
    // Sanity: this fixture really is multi-line (3 assistant lines, not one packed array).
    expect(lines.filter((l) => JSON.parse(l).message.role === 'assistant').length).toBe(3);
    await writeTranscript(sid, lines);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('continues the same turn across tool_result lines (tool_result is not a boundary)', async () => {
    const sid = `toolresult-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Read two files'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: read two' },
        { type: 'text', text: '[claude][sonnet] → Tool: Read' },
        { type: 'tool_use', id: 'tu-b1', name: 'Read', input: { file_path: 'b1.md' } },
      ]),
      ...toolResultLine('tu-b1'),
      ...assistantTurn([
        { type: 'text', text: '[claude][sonnet] → Tool: Read' },
        { type: 'tool_use', id: 'tu-b2', name: 'Read', input: { file_path: 'b2.md' } },
      ]),
      ...toolResultLine('tu-b2'),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    // The second tool_use belongs to the SAME turn (header already emitted at its start)
    // and is preceded by a valid R008 prefix → no advisory.
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('flags a multi-line turn whose tool_use lacks a preceding R008 prefix', async () => {
    const sid = `multiline-bad-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Read a file'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: read' },
        { type: 'tool_use', id: 'tu-c', name: 'Read', input: { file_path: 'c.md' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    // #1643: header IS present → r007=0 must be excluded from the message entirely.
    expect(parsed.hookSpecificOutput.additionalContext).toContain('R008 도구 식별 접두사 누락 1건');
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain(
      'R007 에이전트 식별 헤더 누락'
    );
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 1c: isSidechain filtering (#1553)
// Subagent turns must never be attributed to the orchestrator.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 1c: isSidechain filtering', () => {
  it('ignores isSidechain:true lines when locating the last turn', async () => {
    const sid = `sidechain-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Delegate this'),
      // Orchestrator turn — fully compliant
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: delegate' },
        { type: 'text', text: '[claude][sonnet] → Tool: Agent' },
        { type: 'tool_use', id: 'tu-agent', name: 'Agent', input: { subagent_type: 'x' } },
      ]),
      // Subagent turns — violating, but must be excluded from analysis
      ...assistantTurn([{ type: 'text', text: 'Subagent response without any header.' }], {
        sidechain: true,
      }),
      ...assistantTurn([{ type: 'tool_use', id: 'sc-1', name: 'Read', input: {} }], {
        sidechain: true,
      }),
    ]);

    const r = await runScript(subagentStopInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('still flags the orchestrator turn when only sidechain lines follow it', async () => {
    const sid = `sidechain-bad-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Delegate this'),
      // Orchestrator turn — R007 violation
      ...assistantTurn([{ type: 'text', text: 'Delegating now, no header.' }]),
      // Clean subagent lines that must NOT mask the orchestrator violation
      ...assistantTurn([{ type: 'text', text: '[sub-agent] All good here.' }], {
        sidechain: true,
      }),
    ]);

    const r = await runScript(subagentStopInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    // #1643: no tool_use at all in this turn → r008=0 must be excluded from the message.
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      'R007 에이전트 식별 헤더 누락 1건'
    );
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain('R008 도구 식별 접두사 누락');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 2: R007 violation in last turn
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 2: R007 violation', () => {
  it('emits [R007/R008 Advisory] when last turn first text line lacks agent header', async () => {
    const sid = `r007-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: 'Sure, I can help with that.' }]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain('[R007/R008 Advisory]');
  });

  it('exits 0 even on R007 violation (advisory-only, never blocks)', async () => {
    const sid = `r007-exit0-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: 'No header here at all.' }]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
  });

  it('delivers the advisory via hookSpecificOutput.additionalContext JSON on R007 violation', async () => {
    const sid = `r007-stdout-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: 'Missing identification header.' }]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.additionalContext).toContain('[R007/R008 Advisory]');
  });

  it('treats ┌─ Agent: prefix as valid R007 header (no advisory)', async () => {
    const sid = `r007-full-ok-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: mgr-creator (sonnet)\n└─ Task: create agent' },
      ]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('treats [agent-name] shorthand as valid R007 header (no advisory)', async () => {
    const sid = `r007-shorthand-ok-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: '[mgr-creator] Creating agent structure...' }]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 3: R008 violation in last turn
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 3: R008 violation', () => {
  it('emits [R007/R008 Advisory] when tool_use is not preceded by R008 prefix text', async () => {
    const sid = `r008-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([
        // valid R007 header
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: read file' },
        // tool_use directly after header text — no [agent][model] → Tool: prefix in between
        { type: 'tool_use', id: 'tu2', name: 'Read', input: { file_path: 'some.md' } },
      ]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain('[R007/R008 Advisory]');
  });

  it('emits advisory when tool_use is preceded by non-R008 text', async () => {
    const sid = `r008-bad-prefix-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: search' },
        // text exists but it doesn't match the R008 pattern
        { type: 'text', text: 'Let me search for that...' },
        { type: 'tool_use', id: 'tu5', name: 'Grep', input: { pattern: 'test' } },
      ]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.stderr).toContain('[R007/R008 Advisory]');
  });

  it('does NOT emit advisory when tool_use is preceded by valid R008 prefix', async () => {
    const sid = `r008-ok-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: write' },
        {
          type: 'text',
          text: '[claude][sonnet] → Tool: Write\n[claude][sonnet] → Target: out.md',
        },
        {
          type: 'tool_use',
          id: 'tu3',
          name: 'Write',
          input: { file_path: 'out.md', content: 'x' },
        },
      ]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('accepts -> arrow variant in R008 prefix', async () => {
    const sid = `r008-arrow-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([
        { type: 'text', text: '[claude] Task start' },
        { type: 'text', text: '[claude][sonnet] -> Tool: Read' },
        { type: 'tool_use', id: 'tu6', name: 'Read', input: { file_path: 'x.md' } },
      ]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('delivers the advisory via hookSpecificOutput.additionalContext JSON on R008 violation', async () => {
    const sid = `r008-stdout-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: read' },
        { type: 'tool_use', id: 'tu4', name: 'Read', input: { file_path: 'file.md' } },
      ]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.additionalContext).toContain('[R007/R008 Advisory]');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 3b: R008 is a TURN-LEVEL COUNT, not block adjacency (#1563 찐빠 #1)
//
// R008 verbatim: "For parallel calls: list ALL identifications BEFORE the tool calls."
// The old implementation tested block adjacency (`$blocks[i-1]` must be a matching text
// block), so in the parallel batch `[text, tool_use, tool_use]` — which R009 MANDATES —
// every tool_use after the first was scored a violation. Measured: 212 bytes of advisory on
// a compliant live turn, 348 on a synthetic fixture; both must be 0.
//
// New verdict: violations = max(0, tool_use blocks − announce lines).
// `→ Target:` is deliberately NOT an announce line (it is the companion of `→ Tool:`;
// counting it would score 2 per tool and mask genuine omissions).
//
// The fixtures below are paired negative (must be SILENT) / positive (must FIRE) controls —
// a silence-only suite would pass against a script that never fires at all.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 3b: turn-level R008 counting', () => {
  // ── Negative controls: advisory must stay SILENT (stdout 0 bytes) ──

  it('N1: stays silent on a compliant parallel batch (2 → Tool: lines, 2 tool_use)', async () => {
    const sid = `r008-parallel-ok-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Read two files in parallel'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: parallel read' },
        {
          type: 'text',
          text: '[claude][sonnet] → Tool: Read\n[claude][sonnet] → Tool: Read',
        },
        // Both tool_use blocks are in ONE batch — the second has a tool_use predecessor,
        // which the adjacency implementation scored as a false violation.
        { type: 'tool_use', id: 'par-1', name: 'Read', input: { file_path: 'a.md' } },
        { type: 'tool_use', id: 'par-2', name: 'Read', input: { file_path: 'b.md' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('N2: stays silent on a compliant single call (→ Tool: + → Target: companion, 1 tool_use)', async () => {
    const sid = `r008-single-ok-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Read one file'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: single read' },
        {
          type: 'text',
          text: '[claude][sonnet] → Tool: Read\n[claude][sonnet] → Target: a.md',
        },
        { type: 'tool_use', id: 'single-1', name: 'Read', input: { file_path: 'a.md' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('N3: stays silent on a compliant 3-call parallel batch', async () => {
    const sid = `r008-parallel3-ok-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Three things at once'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: three calls' },
        {
          type: 'text',
          text: [
            '[claude][sonnet] → Tool: Read',
            '[claude][sonnet] → Tool: Grep',
            '[claude][sonnet] → Tool: Bash',
          ].join('\n'),
        },
        { type: 'tool_use', id: 'p3-1', name: 'Read', input: { file_path: 'a.md' } },
        { type: 'tool_use', id: 'p3-2', name: 'Grep', input: { pattern: 'x' } },
        { type: 'tool_use', id: 'p3-3', name: 'Bash', input: { command: 'ls' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('N4: accepts the R008 §Parallel Spawn notation (→ Spawning: + [N] lines, no → Tool:)', async () => {
    // R008 documents parallel Agent spawns as a `→ Spawning:` header plus one indented
    // `[N] subagent_type:model → description` line per agent — with NO `→ Tool: Agent`
    // line. Counting only `→ Tool:` would recreate the same false positive here.
    const sid = `r008-spawn-ok-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Review both files'),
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
        { type: 'tool_use', id: 'sp-1', name: 'Agent', input: { subagent_type: 'a' } },
        { type: 'tool_use', id: 'sp-2', name: 'Agent', input: { subagent_type: 'b' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  // ── Positive controls: advisory MUST fire ──

  it('P1: fires when announce lines under-count the batch (1 → Tool:, 2 tool_use)', async () => {
    const sid = `r008-undercount-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Do two things'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: two calls' },
        { type: 'text', text: '[claude][sonnet] → Tool: Read' },
        { type: 'tool_use', id: 'uc-1', name: 'Read', input: { file_path: 'a.md' } },
        { type: 'tool_use', id: 'uc-2', name: 'Grep', input: { pattern: 'x' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    // #1643 regression pair (a): R007 compliant + R008 violated → message must name ONLY R008.
    expect(parsed.hookSpecificOutput.additionalContext).toContain('R008 도구 식별 접두사 누락 1건');
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain(
      'R007 에이전트 식별 헤더 누락'
    );
  });

  it('P2: fires for R007 only when the header is missing but prefixes are compliant', async () => {
    const sid = `r007-only-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Read two files'),
      ...assistantTurn([
        // No ┌─ Agent: / [agent] header on the first line → R007 violation …
        { type: 'text', text: 'Reading both files now.' },
        // … but the R008 announce count matches the batch → R008 must be 0.
        {
          type: 'text',
          text: '[claude][sonnet] → Tool: Read\n[claude][sonnet] → Tool: Read',
        },
        { type: 'tool_use', id: 'ro-1', name: 'Read', input: { file_path: 'a.md' } },
        { type: 'tool_use', id: 'ro-2', name: 'Read', input: { file_path: 'b.md' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    // #1643 regression pair (b): R007 violated + R008 compliant → message must name ONLY R007.
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      'R007 에이전트 식별 헤더 누락 1건'
    );
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain('R008 도구 식별 접두사 누락');
  });

  it('P3: fires when the turn has no announce text at all (tool_use only)', async () => {
    const sid = `r008-noannounce-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Just do it'),
      ...assistantTurn([
        { type: 'tool_use', id: 'na-1', name: 'Read', input: { file_path: 'a.md' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    // #1643: no text block at all → r007 exempt (0) → must be excluded from the message.
    expect(parsed.hookSpecificOutput.additionalContext).toContain('R008 도구 식별 접두사 누락 1건');
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain(
      'R007 에이전트 식별 헤더 누락'
    );
  });

  // ── Source-level regression guard ──

  it('no longer scores R008 by block adjacency (source guard)', async () => {
    const src = await Bun.file(SCRIPT).text();
    // The adjacency probe (`$blocks[. - 1]`) is what produced the parallel-batch false
    // positive. Pin its absence so a revert is caught even if a fixture is forgiving.
    expect(src).not.toContain('$blocks[. - 1]');
    // `→ Target:` must not be an announce line — counting it scores 2 per tool call.
    expect(src).not.toContain('?(Tool|Target):');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 12: R008 trailing-tool-name attribution (#1687)
//
// The advisor previously reported R008 violations only as a bare count
// ("R008 도구 식별 접두사 누락 N건"). This fixture verifies the new suffix that names
// WHICH tool(s) were unannounced — the trailing N entries of the turn's ordered,
// non-Skill tool_use name list, e.g. "R008 도구 식별 접두사 누락 1건 (미접두 도구: Agent)".
//
// R023 positive/negative pair: (a) fires with the suffix, (b) fully compliant turn stays
// completely silent, (c) Skill-only turn keeps the existing exemption (no suffix, no count).
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 12: R008 trailing-tool-name attribution (#1687)', () => {
  it('(a) names the trailing unannounced tool: two tool_use (Bash, Agent), one announce', async () => {
    const sid = `r008-names-fire-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Do two things'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: two calls' },
        { type: 'text', text: '[claude][sonnet] → Tool: Bash' },
        { type: 'tool_use', id: 'tn-1', name: 'Bash', input: { command: 'ls' } },
        { type: 'tool_use', id: 'tn-2', name: 'Agent', input: { subagent_type: 'Explore' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    // The bare-count phrase must remain byte-identical and contiguous, immediately followed by
    // the trailing-name suffix.
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      'R008 도구 식별 접두사 누락 1건 (미접두 도구: Agent)'
    );
  });

  it('(b) stays fully silent on a fully compliant turn (announce count == tool_use count)', async () => {
    const sid = `r008-names-silent-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Do two things, announced'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: two calls' },
        {
          type: 'text',
          text: '[claude][sonnet] → Tool: Bash\n[claude][sonnet] → Tool: Agent',
        },
        { type: 'tool_use', id: 'tn-3', name: 'Bash', input: { command: 'ls' } },
        { type: 'tool_use', id: 'tn-4', name: 'Agent', input: { subagent_type: 'Explore' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    // Fully compliant → no advisory at all (stdout empty, no additionalContext).
    expect(r.stdout.trim()).toBe('');
  });

  it('(c) Skill-only turn with no announce keeps the exemption: no suffix, no R008 count', async () => {
    const sid = `r008-names-skill-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('run a skill'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude → pipeline\n└─ Task: run skill' },
        { type: 'tool_use', id: 'tn-5', name: 'Skill', input: { skill: 'pipeline' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
    expect(r.stdout).not.toContain('(미접두 도구:');
    expect(r.stdout).not.toContain('R008 도구 식별 접두사 누락');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 3c: the Skill tool is EXEMPT from the R008 denominator (#1569)
//
// R008 §"Tier-3 Interaction Tool Prefix" says verbatim:
//   "Skill | NO separate R008 prefix — identified via R007 `claude → {skill-name}`
//    integrated header instead"
// A compliant skill invocation therefore emits ONLY the integrated R007 header and no
// `→ Tool:` line. Counting the Skill tool_use scored `R008 접두사=1` against a turn that
// follows the rule exactly — the advisor fired at rule-compliant behavior.
//
// Paired controls: N-cases must be SILENT (0 bytes), P-cases must FIRE. A silence-only
// suite would also pass against a script that has stopped firing altogether, and the
// exemption itself is a silence-widening change — the P-cases are what keep it honest.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 3c: Skill tool exemption (#1569)', () => {
  // ── Negative controls: must stay SILENT ──

  it('N5: stays silent on an R007-integrated-header turn whose only tool_use is Skill', async () => {
    const sid = `skill-exempt-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('run the homework skill'),
      ...assistantTurn([
        // The integrated header form R008 points to — and deliberately NO `→ Tool:` line.
        { type: 'text', text: '┌─ Agent: claude → homework\n└─ Task: session retrospective' },
        { type: 'tool_use', id: 'sk-1', name: 'Skill', input: { skill: 'homework' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('N6: stays silent when a Skill call is mixed with a properly announced tool call', async () => {
    const sid = `skill-mixed-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('run the skill then read a file'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude → homework\n└─ Task: retrospective + read' },
        // ONE announce line for the ONE non-exempt tool call. The Skill call adds no
        // announce line and must add nothing to the denominator either.
        { type: 'text', text: '[claude][opus] → Tool: Read' },
        { type: 'tool_use', id: 'sk-2', name: 'Skill', input: { skill: 'homework' } },
        { type: 'tool_use', id: 'sk-3', name: 'Read', input: { file_path: 'a.md' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('N7: stays silent on two consecutive Skill calls with no announce lines at all', async () => {
    const sid = `skill-double-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('run two skills'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude → pipeline\n└─ Task: two skills' },
        { type: 'tool_use', id: 'sk-4', name: 'Skill', input: { skill: 'pipeline' } },
        { type: 'tool_use', id: 'sk-5', name: 'Skill', input: { skill: 'homework' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  // ── Positive controls: the exemption must NOT swallow real violations ──

  it('P4: still fires for an unannounced NON-Skill call sitting beside an exempt Skill call', async () => {
    const sid = `skill-pos-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('run the skill then read'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude → homework\n└─ Task: retrospective + read' },
        // No announce line anywhere: Skill is exempt, Read is not → exactly 1 violation.
        { type: 'tool_use', id: 'sk-6', name: 'Skill', input: { skill: 'homework' } },
        { type: 'tool_use', id: 'sk-7', name: 'Read', input: { file_path: 'a.md' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    // #1643: header IS present → r007=0 must be excluded from the message.
    expect(parsed.hookSpecificOutput.additionalContext).toContain('R008 도구 식별 접두사 누락 1건');
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain(
      'R007 에이전트 식별 헤더 누락'
    );
  });

  it('P5: still fires for R007 when a Skill turn lacks any identification header', async () => {
    const sid = `skill-r007-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('run the skill'),
      ...assistantTurn([
        // Skill exemption covers R008 only — the R007 header is still mandatory.
        { type: 'text', text: 'Running the homework skill now.' },
        { type: 'tool_use', id: 'sk-8', name: 'Skill', input: { skill: 'homework' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    // #1643 regression pair (b), Skill-exempt variant: R007 violated + R008 compliant
    // (Skill excluded from the denominator) → message must name ONLY R007.
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      'R007 에이전트 식별 헤더 누락 1건'
    );
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain('R008 도구 식별 접두사 누락');
  });

  // ── Source-level regression guard ──

  it('excludes Skill from the tool_use denominator (source guard)', async () => {
    const src = await Bun.file(SCRIPT).text();
    expect(src).toContain('!= "Skill"');
    // The bare selector is what counted Skill; pin its absence so a revert is caught.
    expect(src).not.toMatch(/\[ \$blocks\[\] \| select\(\.type\? == "tool_use"\) \]/);
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 3d: REVERSE signal — announced a tool call, emitted none (#1595 제안 #6)
//
// R009 Self-Check #6 requires the announced tool count to match the tool_use blocks actually
// emitted in the same message. The forward verdict only catches `tool_use > announce`; this
// signal catches the opposite direction, which is structurally invisible to it.
//
// It is deliberately NARROW and OPT-IN. Measured over 482 orchestrator turns:
//   * naive `announce - ntools > 0` fires on 36/482 and DOUBLES the advisory rate — 16 of
//     those are Skill-exclusion artifacts and 15 more are prose matching the UNANCHORED
//     announce regexes.
//   * "no tool_use at all" + an ANCHORED `→ Tool:` counter yields 3/3 true positives and 0
//     false positives.
// So the N-cases below are not decoration: RN3/RN4/RN5 each pin one of the exact false
// positives that the narrowing removes, and RN1 pins the opt-in contract itself.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 3d: reverse signal (#1595 #6)', () => {
  /** Env for an isolated run with the reverse signal switched ON. */
  function reverseOnEnv(): Record<string, string> {
    return { ...testEnv(), OMCUSTOM_R008_REVERSE: 'on' };
  }

  // ── Positive controls: MUST fire when opted in ──

  it('RP1: fires when the turn announces a tool call but emits no tool_use block', async () => {
    const sid = `rev-p1-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Spawn the reviewer'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: spawn reviewer' },
        // Announced — and then the turn simply ends. No tool_use anywhere.
        { type: 'text', text: '[claude][opus] → Tool: Agent' },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), reverseOnEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.additionalContext).toContain('R009 Self-Check #6');
  });

  it('RP2: reports the announced count when two calls were announced and none emitted', async () => {
    const sid = `rev-p2-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Read both files'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: parallel read' },
        {
          type: 'text',
          text: '[claude][sonnet] → Tool: Read\n[claude][sonnet] → Tool: Grep',
        },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), reverseOnEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.additionalContext).toContain('도구 호출 2건');
  });

  // ── Negative controls: MUST stay silent (stdout 0 bytes) ──

  it('RN1: stays silent on the RP1 fixture when the opt-in env var is unset (default off)', async () => {
    const sid = `rev-n1-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Spawn the reviewer'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: spawn reviewer' },
        { type: 'text', text: '[claude][opus] → Tool: Agent' },
      ]),
    ]);

    // Identical fixture to RP1 — only the opt-in flag differs.
    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('RN2: stays silent on a compliant turn (1 announce, 1 tool_use)', async () => {
    const sid = `rev-n2-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Read a file'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: read' },
        { type: 'text', text: '[claude][sonnet] → Tool: Read' },
        { type: 'tool_use', id: 'rev-t1', name: 'Read', input: { file_path: 'a.md' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), reverseOnEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('RN3: stays silent when the only tool_use is Skill (Skill-exclusion artifact)', async () => {
    // THE reason the condition counts ALL tool_use blocks instead of the Skill-excluded
    // denominator: this turn DID call a tool, so "announced but never called" is false.
    // Reusing $ntools here would fire on a rule-compliant Skill invocation (#1569).
    const sid = `rev-n3-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('run the homework skill'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude → homework\n└─ Task: retrospective' },
        { type: 'text', text: '[claude][opus] → Tool: Skill' },
        { type: 'tool_use', id: 'rev-sk', name: 'Skill', input: { skill: 'homework' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), reverseOnEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('RN4: stays silent when the R008 form appears only inside a markdown table (anchor guard)', async () => {
    // Documentation/retrospective turns quote the R008 prefix format constantly. The
    // UNANCHORED forward regex matches mid-line, so without the `^` anchor this prose would
    // be scored as an unfulfilled announcement.
    const sid = `rev-n4-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Explain the R008 format'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: explain R008' },
        {
          type: 'text',
          text: [
            '| Anti-pattern | Required |',
            '|---|---|',
            '| prefix 누락 | `[agent][model] → Tool: Read` 를 붙인다 |',
          ].join('\n'),
        },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), reverseOnEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('RN5: stays silent on a numbered list line carrying an arrow (spawn-item guard)', async () => {
    // `[N] ... → ...` is counted by the forward spawn-item regex. The reverse counter must
    // NOT reuse that regex, or every numbered plan/summary list becomes a violation.
    const sid = `rev-n5-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Summarize the plan'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: summarize' },
        {
          type: 'text',
          text: ['[1] 룰 문서 수정 → 미러 동기화', '[2] 테스트 추가 → 단일 실행'].join('\n'),
        },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), reverseOnEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('RN6: stays silent on a prose-only turn with no announce lines at all', async () => {
    const sid = `rev-n6-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('What is R009?'),
      ...assistantTurn([
        {
          type: 'text',
          text: '┌─ Agent: claude (default)\n└─ Task: answer\n\nR009는 병렬 실행 규칙입니다.',
        },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), reverseOnEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  // ── Source-level regression guards ──

  it('anchors the REVERSE counter without anchoring the forward counter (source guard)', async () => {
    const src = await Bun.file(SCRIPT).text();
    const lines = src.split('\n');
    const anAnchored = lines.find((l) => l.includes('as $an_anchored'));
    const anTool = lines.find((l) => l.includes('as $an_tool'));

    expect(anAnchored).toBeDefined();
    expect(anTool).toBeDefined();
    // Reverse counter is anchored to line start.
    expect(anAnchored).toContain('test("^');
    // Forward counter must stay UNANCHORED: the forward verdict is
    // max(0, ntools - announce), so under-counting announce INCREASES reported violations.
    expect(anTool).not.toContain('test("^');

    // The reverse condition must use the all-tools count, never the Skill-excluded one (RN3).
    const revLine = lines.find((l) => l.includes('as $r008rev'));
    expect(revLine).toContain('$nall_tools == 0');
    expect(revLine).not.toContain('$ntools');
  });

  it('keeps the reverse signal opt-in with a default of off (source guard)', async () => {
    const src = await Bun.file(SCRIPT).text();
    expect(src).toContain('OMCUSTOM_R008_REVERSE:-off');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 3e: #1625 찐빠 #3 — forward R008 false positives
//
// An explicit `$nall_tools == 0 → r008 = 0` guard. Under the pre-existing formula
// (max(0, ntools - announce)) this was already unreachable in isolation, but the guard pins
// the invariant in the code itself so a future formula change cannot silently break it.
// G1/G2 are the negative pair the issue asked for; G3 is the positive control proving the
// guard does not swallow a real violation.
//
// A SECOND fix was investigated and REJECTED (not applied): excluding `<task-notification>` /
// `Stop hook feedback:` from the role=user string-content turn-boundary check. It does stop a
// mid-batch notification from splitting an otherwise-compliant multi-tool-call turn — but a
// live-session regression check (200ee7fe, a real `/fsd` autonomous-loop transcript, tail-200
// window simulation) showed these markers are the ONLY turn-boundary signal available during
// headless autonomous re-entry (no UserPromptSubmit ever fires there). Excluding them left
// `$bi` empty, `$b` fell back to -1, and independently-compliant follow-up responses kept
// merging into one ever-growing pseudo-turn — R008 drift measured 6 → 10 → 9 across three
// genuinely separate responses that were each individually clean (0/0) before the exclusion
// was applied. Net regression on the dominant real-world use case of this hook, so it was
// reverted; see the code comment above `$bi` in the script for the full measurement.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 3e: #1625 찐빠 #3 forward guard', () => {
  // ── explicit zero-tool_use guard ──

  it('G1: stays silent on a compliant turn with ZERO tool_use blocks (header+text only)', async () => {
    const sid = `g1625-notools-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Just summarize'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: summarize, no tool calls' },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('G2: stays silent when announce count exactly matches tool_use count (N announces, N calls)', async () => {
    const sid = `g1625-match-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Run three checks'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: three checks' },
        {
          type: 'text',
          text: [
            '[claude][sonnet] → Tool: Bash',
            '[claude][sonnet] → Tool: Bash',
            '[claude][sonnet] → Tool: Bash',
          ].join('\n'),
        },
        { type: 'tool_use', id: 'g2-1', name: 'Bash', input: { command: 'echo a' } },
        { type: 'tool_use', id: 'g2-2', name: 'Bash', input: { command: 'echo b' } },
        { type: 'tool_use', id: 'g2-3', name: 'Bash', input: { command: 'echo c' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('G3: still fires when there is exactly one tool_use and zero announce lines', async () => {
    const sid = `g1625-fire-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Just do it, no announce'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: silent call' },
        { type: 'tool_use', id: 'g3-1', name: 'Bash', input: { command: 'echo x' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    // #1643: header IS present → r007=0 must be excluded from the message.
    expect(parsed.hookSpecificOutput.additionalContext).toContain('R008 도구 식별 접두사 누락 1건');
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain(
      'R007 에이전트 식별 헤더 누락'
    );
  });

  it('source guard: forward r008 is hard-gated on $nall_tools == 0', async () => {
    const src = await Bun.file(SCRIPT).text();
    const lines = src.split('\n');
    const r008Line = lines.findIndex((l) => l.includes('as $r008') && !l.includes('$r008rev'));
    expect(r008Line).toBeGreaterThan(-1);
    // The guard must appear in the small window right before the binding.
    const window = lines.slice(Math.max(0, r008Line - 4), r008Line + 1).join('\n');
    expect(window).toContain('$nall_tools == 0 then 0');
  });

  it('source guard: the task-notification/Stop-hook-feedback exclusion was NOT applied', async () => {
    // Regression pin for the REJECTED fix (see describe-block comment above): a live-session
    // check showed excluding these markers from the turn-boundary test makes autonomous
    // `/fsd`-loop drift WORSE (they are the only boundary signal available there), so the
    // original unconditional string-content boundary check must remain untouched.
    const src = await Bun.file(SCRIPT).text();
    expect(src).not.toContain('^<task-notification>|^<system-reminder>|^Stop hook feedback:');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 3f: #1628 — window-saturation guard on the $b=-1 boundary fallback
//
// When the tail -n 200 window contains NO turn boundary at all, the previous
// implementation ALWAYS fell back to $b=-1, merging the ENTIRE window into one turn.
// That is correct only when the window is NOT saturated (the file has fewer than 200
// lines, so tail returned the whole transcript from session start — there truly is no
// earlier boundary). When the window IS saturated (tail actually returned 200 lines),
// a real boundary may exist just outside the window, and merging the whole window
// misattributes announce/tool_use counts across what are really several independent,
// individually-compliant responses — producing R008 false positives that swung
// 5~10 across a live autonomous-loop session (#1628).
//
// The fix: jq counts the lines of the window it judges ($wlc). When $bi (candidate boundary indices) is empty
// AND $wlc >= 200 (saturated), the verdict is skipped entirely (`empty` → no result →
// exit 0, no advisory). When $bi is empty and $wlc < 200 (genuinely short session), the
// original $b=-1 fallback is preserved unchanged.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 3f: #1628 window-saturation guard', () => {
  it('TP: fires normally when a real boundary exists inside a saturated (>=200 line) window', async () => {
    // Regression guard: the saturation gate must NOT suppress genuine violations when a
    // boundary IS present in the window — it only applies when $bi is completely empty.
    const sid = `g1628-tp-${Date.now()}`;
    const lines: string[] = [];
    for (let i = 0; i < 60; i += 1) {
      lines.push(...userTurn(`Question ${i}`));
      lines.push(
        ...assistantTurn([
          { type: 'text', text: `┌─ Agent: claude (default)\n└─ Task: answer ${i}` },
          { type: 'text', text: '[claude][sonnet] → Tool: Read' },
          { type: 'tool_use', id: `g1628-tp-${i}`, name: 'Read', input: { file_path: `f${i}.md` } },
        ])
      );
    }
    // LAST turn — a genuine violation, preceded by a real boundary.
    lines.push(...userTurn('Last question'));
    lines.push(
      ...assistantTurn([{ type: 'tool_use', id: 'g1628-tp-last', name: 'Bash', input: {} }])
    );
    await writeTranscript(sid, lines);
    // Sanity: the tail-200 window is genuinely saturated for this fixture.
    expect(lines.length).toBeGreaterThanOrEqual(200);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    // #1643: last turn has no text block at all → r007 exempt (0) → excluded from the message.
    expect(parsed.hookSpecificOutput.additionalContext).toContain('R008 도구 식별 접두사 누락 1건');
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain(
      'R007 에이전트 식별 헤더 누락'
    );
  });

  it('TN1: stays SILENT when the window is saturated (>=200 lines) with NO boundary at all', async () => {
    // This is the exact false-positive shape from #1628: a long stretch of purely
    // assistant lines (autonomous-loop re-entry with no UserPromptSubmit boundary) that,
    // pre-fix, would merge into one mega-turn and misfire on tool_use/announce mismatch.
    const sid = `g1628-tn1-${Date.now()}`;
    const lines: string[] = [];
    for (let i = 0; i < 220; i += 1) {
      // No text block at all → no announce lines anywhere, only tool_use blocks. Pre-fix
      // this merges into ONE giant turn with ~220 tool_use and 0 announce → r008=220.
      lines.push(
        ...assistantTurn([{ type: 'tool_use', id: `g1628-tn1-${i}`, name: 'Bash', input: {} }])
      );
    }
    await writeTranscript(sid, lines);
    expect(lines.length).toBeGreaterThanOrEqual(200);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('TN2: preserves the pre-fix $b=-1 fallback when the window is NOT saturated (<200 lines)', async () => {
    // A genuinely short session (no earlier boundary because there IS no earlier content)
    // must keep firing exactly as before — the saturation gate must not swallow this case.
    const sid = `g1628-tn2-${Date.now()}`;
    const lines: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      lines.push(
        ...assistantTurn([{ type: 'tool_use', id: `g1628-tn2-${i}`, name: 'Bash', input: {} }])
      );
    }
    await writeTranscript(sid, lines);
    expect(lines.length).toBeLessThan(200);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    // #1643: merged fallback turn has no text block at all → r007 exempt (0) → excluded.
    expect(parsed.hookSpecificOutput.additionalContext).toContain('R008 도구 식별 접두사 누락 5건');
    expect(parsed.hookSpecificOutput.additionalContext).not.toContain(
      'R007 에이전트 식별 헤더 누락'
    );
  });

  // This replaces a source guard that asked for the text `--argjson wlc`, i.e. for a line count that
  // comes from outside jq. The count and the lines must come from ONE read: the transcript grows.
  it('TN3: counts the lines it judges, when the transcript grows right after a read', async () => {
    const bin = join(tmpRoot, 'bin');
    await mkdir(bin);
    // A `tail` that prints what it read and then appends one record, as Claude Code does meanwhile.
    await writeFile(
      join(bin, 'tail'),
      `#!/bin/bash\n'${Bun.which('tail')}' "$@"\nprintf '%s\\n' "$RECORD" >> "$GROWING"\n`,
      { mode: 0o755 }
    );
    const [record] = assistantTurn([{ type: 'text', text: 'No header.' }], { uuid: 'grown' });
    const fire = async (size: number): Promise<string[]> => {
      const path = await writeTranscript(
        `grow-${size}`,
        Array.from({ length: size }, () => '{}')
      ).then((sid) => join(transcriptDir, `${sid}.jsonl`));
      const env = {
        ...testEnv(),
        OMCUSTOM_R007_COUNTS: 'on',
        PATH: `${bin}:${process.env.PATH}`,
        RECORD: record,
        GROWING: path,
      };
      const outputs: string[] = [];
      for (let i = 0; i < 2; i += 1) {
        outputs.push((await runScript(postToolUseInput(`grow-${size}`), env)).stdout);
      }
      // The shim adds one record per read: two calls, two reads.
      const lines = (await Bun.file(path).text()).split('\n').length - 1;
      return [...outputs, `${lines - size} reads`];
    };
    // 199 lines without an answer, then 200 lines without a boundary: nothing to judge.
    expect(await fire(199)).toEqual(['', '', '2 reads']);
    // Control: with 198 + 1 lines the window is not full, and the second call does judge it.
    expect(await fire(198)).toEqual(['', '1\t0\t0\t0\n', '2 reads']);
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 4: opt-out
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 4: opt-out', () => {
  it('emits no advisory when OMCUSTOM_R007_ADVISOR=off, even with R007 violation', async () => {
    const sid = `opt-out-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: 'No header — would be R007 violation.' }]),
    ]);

    const r = await runScript(promptInput(sid), {
      ...testEnv(),
      OMCUSTOM_R007_ADVISOR: 'off',
    });

    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('emits empty stdout when opt-out active, even with a violating transcript', async () => {
    const sid = `opt-out-pass-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: 'Violation turn without header.' }]),
    ]);

    const r = await runScript(promptInput(sid), {
      ...testEnv(),
      OMCUSTOM_R007_ADVISOR: 'off',
    });

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 5: missing transcript file (graceful degrade)
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 5: missing transcript', () => {
  it('exits 0 with no advisory when transcript file does not exist', async () => {
    const r = await runScript(promptInput('nonexistent-session-xyz'), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('emits empty stdout when transcript is missing', async () => {
    const r = await runScript(promptInput('no-transcript-session'), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 6: missing session_id / hook_event_name in stdin
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 6: missing input fields', () => {
  it('exits 0 with no advisory when session_id is absent from input JSON', async () => {
    const input = JSON.stringify({ prompt: 'Hello', hook_event_name: 'UserPromptSubmit' });
    const r = await runScript(input, testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('emits empty stdout when session_id is missing', async () => {
    const input = JSON.stringify({ prompt: 'No session id here' });
    const r = await runScript(input, testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('exits 0 when jq is absent (PATH stripped)', async () => {
    const r = await runScript(promptInput('no-jq-session'), { PATH: '/usr/bin:/bin' });

    expect(r.exitCode).toBe(0);
  });

  it('emits NOTHING when hook_event_name is absent (no UserPromptSubmit default, #1553)', async () => {
    // hookSpecificOutput.hookEventName must match the ACTUAL firing event. Guessing a
    // default invalidates the output, so a missing field is a hard exit 0.
    const sid = `no-event-name-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: 'No header, no hook_event_name in payload.' }]),
    ]);
    const input = JSON.stringify({ session_id: sid, prompt: 'Hello' });

    const r = await runScript(input, testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 7: only-last-turn semantics
// The hook inspects ONLY the last assistant turn.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 7: only-last-turn semantics', () => {
  it('does NOT emit advisory when only an earlier turn violates R007 but the last is clean', async () => {
    const sid = `last-turn-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('First question'),
      // OLDER turn — R007 violation (no header)
      ...assistantTurn([{ type: 'text', text: 'This response has no identification header.' }]),
      ...userTurn('Second question'),
      // LAST turn — fully compliant
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: answer second question' },
      ]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('does NOT emit advisory when earlier turns violate R008 but the last is clean', async () => {
    const sid = `last-turn-r008-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Read a file'),
      // OLDER turn — R008 violation (tool_use without R008 prefix)
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: read' },
        { type: 'tool_use', id: 'tu-old', name: 'Read', input: { file_path: 'old.md' } },
      ]),
      ...userTurn('Now write a file'),
      // LAST turn — compliant
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: write file' },
        {
          type: 'text',
          text: '[claude][sonnet] → Tool: Write\n[claude][sonnet] → Target: new.md',
        },
        {
          type: 'tool_use',
          id: 'tu-new',
          name: 'Write',
          input: { file_path: 'new.md', content: 'ok' },
        },
      ]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('emits advisory when the LAST turn violates even though all prior turns are clean', async () => {
    const sid = `last-turn-bad-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('First'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: answer first' },
      ]),
      ...userTurn('Second'),
      // LAST turn — R007 violation
      ...assistantTurn([{ type: 'text', text: 'Forgot the header this time.' }]),
    ]);

    const r = await runScript(promptInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stderr).toContain('[R007/R008 Advisory]');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 8: hookSpecificOutput.additionalContext delivery contract (#1547)
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 8: hookSpecificOutput delivery contract (#1547)', () => {
  it('emits valid JSON with hookSpecificOutput.additionalContext for a violating SubagentStop turn', async () => {
    const sid = `hso-subagentstop-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: 'No header on subagent completion.' }]),
    ]);

    const r = await runScript(subagentStopInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.hookEventName).toBe('SubagentStop');
  });

  it('emits valid JSON with hookSpecificOutput.additionalContext for a violating UserPromptSubmit turn', async () => {
    const sid = `hso-userpromptsubmit-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: 'No header on prompt submit re-entry.' }]),
    ]);

    const r = await runScript(promptInput(sid, 'UserPromptSubmit'), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.hookEventName).toBe('UserPromptSubmit');
  });

  it('echoes PostToolUse as hookEventName when fired from the PostToolUse wiring (#1553)', async () => {
    const sid = `hso-posttooluse-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: 'Orchestrator turn with no header.' }]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.hookEventName).toBe('PostToolUse');
  });

  it('never includes a top-level decision/continue/stopReason field (non-blocking)', async () => {
    const sid = `hso-nonblocking-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: read' },
        { type: 'tool_use', id: 'tu-nb', name: 'Read', input: { file_path: 'x.md' } },
      ]),
    ]);

    const r = await runScript(subagentStopInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = JSON.parse(r.stdout.trim());
    expect(parsed).not.toHaveProperty('decision');
    expect(parsed).not.toHaveProperty('continue');
    expect(parsed).not.toHaveProperty('stopReason');
  });

  it('emits empty stdout for a clean SubagentStop turn (no advisory, no JSON)', async () => {
    const sid = `hso-clean-subagentstop-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: '[claude][sonnet] → Tool: Read' }]),
    ]);

    const r = await runScript(subagentStopInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 9: per-turn dedup (#1553)
//
// PostToolUse fires on EVERY tool call. Without dedup the same violating turn would inject
// an advisory on each call. The marker is the turn's first assistant-line uuid — content
// derived, no date/random — so the behavior is idempotent and testable.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 9: per-turn dedup', () => {
  it('emits the advisory once and stays silent on a repeat call for the SAME turn', async () => {
    const sid = `dedup-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Do a thing'),
      ...assistantTurn([{ type: 'text', text: 'No header on this turn.' }], {
        uuid: 'turn-dedup-1',
      }),
    ]);

    const first = await runScript(postToolUseInput(sid), testEnv());
    expect(first.exitCode).toBe(0);
    parseAdvisoryOutput(first.stdout);

    const second = await runScript(postToolUseInput(sid), testEnv());
    expect(second.exitCode).toBe(0);
    expect(second.stdout.trim()).toBe('');
    expect(second.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('emits again once a NEW violating turn appears', async () => {
    const sid = `dedup-newturn-${Date.now()}`;
    const turn1 = [
      ...userTurn('First'),
      ...assistantTurn([{ type: 'text', text: 'First turn, no header.' }], {
        uuid: 'turn-dedup-a',
      }),
    ];
    await writeTranscript(sid, turn1);

    const first = await runScript(postToolUseInput(sid), testEnv());
    parseAdvisoryOutput(first.stdout);

    // Repeat on the same turn → silent
    const repeat = await runScript(postToolUseInput(sid), testEnv());
    expect(repeat.stdout.trim()).toBe('');

    // A NEW turn arrives → advisory again
    await writeTranscript(sid, [
      ...turn1,
      ...userTurn('Second'),
      ...assistantTurn([{ type: 'text', text: 'Second turn, still no header.' }], {
        uuid: 'turn-dedup-b',
      }),
    ]);

    const third = await runScript(postToolUseInput(sid), testEnv());
    expect(third.exitCode).toBe(0);
    parseAdvisoryOutput(third.stdout);
  });

  it('does not consume a dedup slot for a clean turn', async () => {
    const sid = `dedup-clean-${Date.now()}`;
    // Clean turn first — must not write a marker that would mask a later violation.
    await writeTranscript(sid, [
      ...userTurn('Clean'),
      ...assistantTurn([{ type: 'text', text: '[claude] all good' }], { uuid: 'turn-clean' }),
    ]);
    const clean = await runScript(postToolUseInput(sid), testEnv());
    expect(clean.stdout.trim()).toBe('');

    await writeTranscript(sid, [
      ...userTurn('Clean'),
      ...assistantTurn([{ type: 'text', text: '[claude] all good' }], { uuid: 'turn-clean' }),
      ...userTurn('Bad'),
      ...assistantTurn([{ type: 'text', text: 'now missing the header' }], { uuid: 'turn-bad' }),
    ]);
    const bad = await runScript(postToolUseInput(sid), testEnv());
    parseAdvisoryOutput(bad.stdout);
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 10: transcript_path resolution + performance budget (#1553)
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 10: transcript_path + performance', () => {
  it('resolves the transcript from the payload transcript_path when no base override is set', async () => {
    const sid = `tpath-${Date.now()}`;
    await writeTranscript(sid, [
      ...assistantTurn([{ type: 'text', text: 'No header via transcript_path.' }]),
    ]);
    const input = JSON.stringify({
      session_id: 'unrelated-session-id',
      hook_event_name: 'PostToolUse',
      transcript_path: join(transcriptDir, `${sid}.jsonl`),
    });

    // NOTE: no OMCUSTOM_TRANSCRIPT_BASE — forces the transcript_path branch.
    const r = await runScript(input, { OMCUSTOM_R007_MARKER_DIR: markerDir });

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.hookEventName).toBe('PostToolUse');
  });

  it('completes well under the PostToolUse budget on a large transcript', async () => {
    const sid = `perf-${Date.now()}`;
    const lines: string[] = [];
    for (let i = 0; i < 400; i += 1) {
      lines.push(...userTurn(`Question ${i}`));
      lines.push(
        ...assistantTurn([
          { type: 'text', text: `┌─ Agent: claude (default)\n└─ Task: answer ${i}` },
          { type: 'text', text: '[claude][sonnet] → Tool: Read' },
          { type: 'tool_use', id: `tu-${i}`, name: 'Read', input: { file_path: `f${i}.md` } },
        ])
      );
    }
    await writeTranscript(sid, lines);

    const started = Date.now();
    const r = await runScript(postToolUseInput(sid), testEnv());
    const elapsed = Date.now() - started;

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
    // The pre-fix implementation forked jq once per line (measured 2.8s / 8.6s on real
    // transcripts). A single-fork bounded-window read must stay far below that.
    expect(elapsed).toBeLessThan(1500);
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 11: subagent-session suppression (#1650 D)
//
// settings hooks fire inside SUBAGENT sessions too (PostToolUse on every tool the subagent
// calls). MEASURED against the CC 2.1.259 binary's own hook-input schema:
//
//   agent_id: optional — "Subagent identifier. Present only when the hook fires from within
//   a subagent (e.g., a tool called by an AgentTool worker). Absent for the main thread,
//   even in --agent sessions. Use this field (not agent_type) to distinguish subagent calls
//   from main-thread calls."
//
// and the base payload builder literally emits `agent_id: o?.agentId` on EVERY hook event.
// So `agent_id` is the platform-documented discriminator — the ONLY one that works here,
// because the base builder also sets `transcript_path: Lp(e.id)` from the SESSION id, and a
// subagent shares its parent's session id (measured: every agent-*.jsonl line carries
// `sessionId` == the parent's UUID). A subagent's PostToolUse therefore resolves to the
// PARENT's transcript, so neither the transcript's `isSidechain` flag nor an `agent-*.jsonl`
// path pattern can see the difference — the file being read really is the orchestrator's.
// Without the gate the advisor analyses the ORCHESTRATOR's last turn and injects the advisory
// into the SUBAGENT (the hook-feedback encroachment of R020 8항).
//
// SubagentStart/SubagentStop are EXEMPT: their schemas make `agent_id` a REQUIRED field that
// names the TARGET subagent (`uoe = Ae().and({hook_event_name:"SubagentStop", agent_id, ...})`),
// so it is not an in-subagent marker there. Gating on it would kill the #1545 wiring.
// ════════════════════════════════════════════════════════════════

/** Build a payload as it arrives when the hook fires from INSIDE a subagent (#1650 D). */
function inSubagentInput(
  sessionId: string,
  hookEventName = 'PostToolUse',
  agentId = 'adf9db6'
): string {
  return JSON.stringify({
    session_id: sessionId,
    hook_event_name: hookEventName,
    agent_id: agentId,
    agent_type: 'general-purpose',
  });
}

describe('r007-r008-drift-advisor.sh — Fixture 11: subagent-session suppression (#1650 D)', () => {
  /** A transcript whose last turn violates R007 — the advisory bait. */
  async function violatingTranscript(sid: string) {
    await writeTranscript(sid, [
      ...userTurn('Do the thing'),
      ...assistantTurn([{ type: 'text', text: 'No header on this orchestrator turn.' }]),
    ]);
  }

  it('D-POS: fires for a main-thread PostToolUse (no agent_id in payload)', async () => {
    const sid = `d-pos-${Date.now()}`;
    await violatingTranscript(sid);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.additionalContext).toContain(
      'R007 에이전트 식별 헤더 누락 1건'
    );
  });

  it('D-NEG: stays SILENT on the identical transcript when agent_id marks a subagent call', async () => {
    const sid = `d-neg-${Date.now()}`;
    await violatingTranscript(sid);

    const r = await runScript(inSubagentInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('D-NEG2: stays silent for a subagent UserPromptSubmit-shaped payload with agent_id', async () => {
    const sid = `d-neg2-${Date.now()}`;
    await violatingTranscript(sid);

    const r = await runScript(inSubagentInput(sid, 'UserPromptSubmit'), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('D-EXEMPT: SubagentStop still fires even though its schema always carries agent_id (#1545)', async () => {
    // SubagentStop fires on the MAIN thread and its agent_id names the completed subagent.
    // Gating on agent_id here would silently delete the autonomous-loop coverage of #1545.
    const sid = `d-exempt-${Date.now()}`;
    await violatingTranscript(sid);

    const r = await runScript(inSubagentInput(sid, 'SubagentStop'), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.hookEventName).toBe('SubagentStop');
  });

  it('D-EXEMPT2: SubagentStart is likewise exempt (agent_id is a required target id there)', async () => {
    const sid = `d-exempt2-${Date.now()}`;
    await violatingTranscript(sid);

    const r = await runScript(inSubagentInput(sid, 'SubagentStart'), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.hookEventName).toBe('SubagentStart');
  });

  it('source guard: the gate keys on agent_id, not agent_type (#1650 D)', async () => {
    const src = await Bun.file(SCRIPT).text();
    expect(src).toContain('.agent_id');
    // agent_type is explicitly NOT a discriminator: the platform schema says it is also
    // present on the MAIN thread of a `--agent` session (without agent_id).
    expect(src).not.toMatch(/\$agent_type/);
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 12: single-spawn announce counting (#1650 E)
//
// `$an_spawn_item` only counts the NUMBERED parallel form (`[N] type:model → desc`), so a
// SINGLE spawn written in the bare `type:model → desc` form (R008 §"Agent Tool Format", which
// explicitly exempts single spawns from the `[N]` prefix) contributed nothing and the Agent
// tool_use was scored a violation. This adds a third spawn tier for that line shape.
//
// Double-count guard: when the turn ALSO carries the Core-Rule `→ Tool: Agent` prefix line
// (the form R008 v1.1.61 now mandates), the spawn-notation lines are descriptive companions
// of the SAME call — exactly like `→ Target:` is the companion of `→ Tool:`. The spawn
// contribution is therefore reduced by the number of `→ Tool: Agent` lines (floored at 0)
// instead of being added on top, so an inflated announce count cannot mask a genuine omission
// elsewhere in the same turn.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 12: single-spawn announce (#1650 E)', () => {
  it('E1: stays silent on a bare single-spawn line with one Agent tool_use', async () => {
    const sid = `e1-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Delegate the commit'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (secretary-routing)\n└─ Task: delegate commit' },
        { type: 'text', text: 'mgr-gitnerd:sonnet → 커밋 위임' },
        { type: 'tool_use', id: 'e1-a', name: 'Agent', input: { subagent_type: 'mgr-gitnerd' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('E1b: counts several bare single-spawn lines under one Spawning header', async () => {
    // Three agents announced with the un-numbered form. Pre-fix only the header counted (1),
    // so two of the three spawns were scored as violations.
    const sid = `e1b-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Delegate three'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (secretary-routing)\n└─ Task: three spawns' },
        {
          type: 'text',
          text: [
            '[secretary][opus] → Spawning:',
            'mgr-updater:sonnet → 룰 갱신',
            'mgr-gitnerd:sonnet → 커밋',
            'qa-engineer:sonnet → 검증',
          ].join('\n'),
        },
        { type: 'tool_use', id: 'e1b-1', name: 'Agent', input: {} },
        { type: 'tool_use', id: 'e1b-2', name: 'Agent', input: {} },
        { type: 'tool_use', id: 'e1b-3', name: 'Agent', input: {} },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('E2: still fires when a spawn has no announce line at all', async () => {
    const sid = `e2-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Delegate the commit'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (secretary-routing)\n└─ Task: silent spawn' },
        { type: 'tool_use', id: 'e2-a', name: 'Agent', input: { subagent_type: 'mgr-gitnerd' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.additionalContext).toContain('R008 도구 식별 접두사 누락 1건');
  });

  it('E3: stays silent when the Core-Rule prefix AND the bare line describe the same spawn', async () => {
    const sid = `e3-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Delegate the commit'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (secretary-routing)\n└─ Task: delegate commit' },
        {
          type: 'text',
          text: '[claude][opus] → Tool: Agent\nmgr-gitnerd:sonnet → 커밋 위임',
        },
        { type: 'tool_use', id: 'e3-a', name: 'Agent', input: { subagent_type: 'mgr-gitnerd' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('E4: the companion line must NOT inflate the count and mask a separate omission', async () => {
    // `→ Tool: Agent` + the bare companion line describe ONE call. A second, entirely
    // unannounced Read must still be reported. The pre-fix additive formula would have
    // scored announce=2 against ntools=2 and stayed silent.
    const sid = `e4-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Delegate and read'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (secretary-routing)\n└─ Task: delegate + read' },
        {
          type: 'text',
          text: '[claude][opus] → Tool: Agent\nmgr-gitnerd:sonnet → 커밋 위임',
        },
        { type: 'tool_use', id: 'e4-a', name: 'Agent', input: { subagent_type: 'mgr-gitnerd' } },
        { type: 'tool_use', id: 'e4-b', name: 'Read', input: { file_path: 'a.md' } },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.additionalContext).toContain('R008 도구 식별 접두사 누락 1건');
  });

  it('E5: a markdown list marker before the line is NOT a spawn announce (anchor guard)', async () => {
    // `- mgr-x:sonnet → desc` is prose in a bullet list, not an announce line. The anchor
    // allows leading WHITESPACE only, so this must not be counted.
    const sid = `e5-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Delegate the commit'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (secretary-routing)\n└─ Task: bullet prose' },
        { type: 'text', text: '- mgr-gitnerd:sonnet → 커밋 위임 (계획 항목)' },
        { type: 'tool_use', id: 'e5-a', name: 'Agent', input: {} },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    const parsed = parseAdvisoryOutput(r.stdout);
    expect(parsed.hookSpecificOutput.additionalContext).toContain('R008 도구 식별 접두사 누락 1건');
  });

  it('E6: the numbered [N] form still wins over the single-spawn tier', async () => {
    // Regression pin for N4: `[N] type:model → desc` lines match BOTH the numbered regex and
    // (were the anchor looser) the single-spawn one. The numbered tier must remain the unit.
    const sid = `e6-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('Review both files'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (secretary-routing)\n└─ Task: parallel review' },
        {
          type: 'text',
          text: [
            '[secretary][opus] → Spawning:',
            '[1] lang-golang-expert:sonnet → Go code review',
            '[2] lang-python-expert:sonnet → Python code review',
          ].join('\n'),
        },
        { type: 'tool_use', id: 'e6-1', name: 'Agent', input: {} },
        { type: 'tool_use', id: 'e6-2', name: 'Agent', input: {} },
      ]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('source guard: single-spawn tier is anchored and the overlap is subtracted', async () => {
    const src = await Bun.file(SCRIPT).text();
    const lines = src.split('\n');
    const single = lines.find((l) => l.includes('as $an_spawn_single'));
    expect(single).toBeDefined();
    expect(single).toContain('test("^');
    // The overlap with the Core-Rule `→ Tool: Agent` prefix must be SUBTRACTED, not added.
    expect(src).toContain('$an_tool_agent');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 13: stdin guard — non-JSON / non-object input degrades silently
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 13: stdin guard', () => {
  it('exits 0 with empty stdout on non-JSON stdin', async () => {
    const r = await runScript('this is not json at all\n', testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
    expect(r.stderr).not.toContain('[R007/R008 Advisory]');
  });

  it('exits 0 with empty stdout on empty stdin', async () => {
    const r = await runScript('', testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('exits 0 with empty stdout on a JSON array (valid JSON, wrong shape)', async () => {
    const r = await runScript('[1,2,3]', testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('exits 0 with empty stdout on a bare JSON string', async () => {
    const r = await runScript('"just a string"', testEnv());

    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 14: api-request-blob records are not conversation lines (#1876)
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 14: api-request-blob exclusion (#1876)', () => {
  let blobRoot: string;
  let blobTranscriptDir: string;
  let blobMarkerDir: string;

  beforeEach(async () => {
    blobRoot = await mkdtemp(join(tmpdir(), 'drift-advisor-blob-'));
    blobTranscriptDir = join(blobRoot, 'transcripts');
    blobMarkerDir = join(blobRoot, 'markers');
    await mkdir(blobTranscriptDir, { recursive: true });
    await mkdir(blobMarkerDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(blobRoot, { recursive: true, force: true });
  });

  /** Real blob shape: top-level keys are only hash/message/sessionId/type (no isSidechain). */
  function blobLine(role: 'assistant' | 'user', content: unknown, idx: number): string {
    return JSON.stringify({
      type: 'api-request-blob',
      hash: `hash-${idx}`,
      sessionId: 'blob-session',
      message: { role, content },
    });
  }

  async function runOn(sid: string, lines: string[]): Promise<ScriptResult> {
    await writeFile(join(blobTranscriptDir, `${sid}.jsonl`), `${lines.join('\n')}\n`);
    return runScript(postToolUseInput(sid), {
      OMCUSTOM_TRANSCRIPT_BASE: blobTranscriptDir,
      OMCUSTOM_R007_MARKER_DIR: blobMarkerDir,
    });
  }

  const dupBlocks = [
    { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: two calls' },
    { type: 'text', text: '[claude][sonnet] → Tool: Read' },
    { type: 'tool_use', id: 'bl-1', name: 'Read', input: { file_path: 'a.md' } },
    { type: 'tool_use', id: 'bl-2', name: 'Grep', input: { pattern: 'x' } },
  ];

  it('B1: a trailing assistant blob duplicating the turn does not change the R008 miss count', async () => {
    const base = [...userTurn('Do two things'), ...assistantTurn(dupBlocks)];
    const without = await runOn('blob-neg', base);
    const withBlob = await runOn('blob-pos', [...base, blobLine('assistant', dupBlocks, 1)]);

    const ctxWithout = parseAdvisoryOutput(without.stdout).hookSpecificOutput.additionalContext;
    const ctxWith = parseAdvisoryOutput(withBlob.stdout).hookSpecificOutput.additionalContext;
    expect(ctxWithout).toContain('R008 도구 식별 접두사 누락 1건');
    expect(ctxWith).toContain('R008 도구 식별 접두사 누락 1건');
    expect(ctxWith).toBe(ctxWithout);
  });

  it('B2: a user blob between the two halves of one assistant turn is not a turn boundary', async () => {
    const half1 = assistantTurn([
      { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: split turn' },
      { type: 'text', text: '[claude][sonnet] → Tool: Read' },
      { type: 'tool_use', id: 'sp-1', name: 'Read', input: { file_path: 'a.md' } },
    ]);
    const half2 = assistantTurn([
      { type: 'text', text: 'Result analysis follows.' },
      { type: 'text', text: '[claude][sonnet] → Tool: Grep' },
      { type: 'tool_use', id: 'sp-2', name: 'Grep', input: { pattern: 'x' } },
    ]);
    const base = [...userTurn('Go'), ...half1, ...toolResultLine('sp-1'), ...half2];
    const without = await runOn('blobuser-neg', base);
    const withBlob = await runOn('blobuser-pos', [
      ...userTurn('Go'),
      ...half1,
      blobLine('user', 'a blob user prompt (string content)', 2),
      ...toolResultLine('sp-1'),
      ...half2,
    ]);

    // Whole turn: first text is the R007 header, 2 announces == 2 tool_use → silent.
    expect(without.exitCode).toBe(0);
    expect(without.stdout.trim()).toBe('');
    expect(withBlob.exitCode).toBe(0);
    expect(withBlob.stdout.trim()).toBe(without.stdout.trim());
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 15: #1947 item 3 — notification-turn R008 miss
//
// Observation (#1947): the orchestrator's Bash calls lacked the `[claude][opus] → Tool:` prefix in
// the turn right after a subagent completion notification. Question: does this advisor flag that
// shape on each wired event? The shape is a role=user message carrying a `<task-notification>` /
// `<system-reminder>` and NO tool_result block (a turn boundary per the script's `$bi` test),
// followed by an assistant turn that is only a tool_use (no text block). Measured on this tree:
// it fires on UserPromptSubmit, SubagentStop and PostToolUse; no script change was needed.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 15: notification-turn R008 miss (#1947)', () => {
  const NOTIFICATION =
    '<task-notification><task-id>a1</task-id><status>completed</status></task-notification>';
  const SYSTEM_REMINDER = '<system-reminder>Background agent finished</system-reminder>';

  /** A notification as the user line, in the two content shapes the script's boundary test accepts. */
  function notificationLine(shape: 'string' | 'blocks', text: string): string[] {
    if (shape === 'string') return userTurn(text);
    return [
      JSON.stringify({
        type: 'user',
        uuid: nextUuid(),
        isSidechain: false,
        message: { role: 'user', content: [{ type: 'text', text }] },
      }),
    ];
  }

  const EVENTS: ReadonlyArray<readonly [string, (sid: string) => string]> = [
    ['UserPromptSubmit', (sid) => promptInput(sid)],
    ['SubagentStop', (sid) => subagentStopInput(sid)],
    ['PostToolUse', (sid) => postToolUseInput(sid)],
  ];

  for (const [event, makeInput] of EVENTS) {
    for (const shape of ['string', 'blocks'] as const) {
      for (const [label, text] of [
        ['task-notification', NOTIFICATION],
        ['system-reminder', SYSTEM_REMINDER],
      ] as const) {
        it(`${event}: fires on ${label} (${shape} content) followed by a tool_use-only turn (positive)`, async () => {
          const sid = `n1947-pos-${event}-${shape}-${label}-${Date.now()}`;
          await writeTranscript(sid, [
            ...userTurn('start the work'),
            ...assistantTurn([
              { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: spawn' },
              { type: 'text', text: '[claude][opus] → Tool: Agent' },
              { type: 'tool_use', id: 'n-1', name: 'Agent', input: { prompt: 'x' } },
            ]),
            ...notificationLine(shape, text),
            // Turn right after the notification: tool_use only, no text block at all.
            ...assistantTurn([
              { type: 'tool_use', id: 'n-2', name: 'Bash', input: { command: 'git status' } },
            ]),
          ]);

          const r = await runScript(makeInput(sid), testEnv());

          expect(r.exitCode).toBe(0);
          const parsed = parseAdvisoryOutput(r.stdout);
          expect(parsed.hookSpecificOutput.hookEventName).toBe(event);
          const ctx = parsed.hookSpecificOutput.additionalContext;
          expect(ctx).toContain('R008 도구 식별 접두사 누락 1건');
          expect(ctx).toContain('미접두 도구: Bash');
          // #1950: a turn with NO text block still yields r007=0 (`$ftext` empty → 0), so it is NOT
          // reported as a missing header; it is reported through the separate text-less signal.
          expect(ctx).not.toContain('R007 에이전트 식별 헤더 누락');
          expect(ctx).toContain('text 블록이 없는 응답 턴 1건');
          expect(ctx).toContain('R007 헤더 확인 불가');
        });
      }
    }

    it(`${event}: stays silent when the same turn carries the header and the prefix line (negative)`, async () => {
      const sid = `n1947-neg-${event}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('start the work'),
        ...assistantTurn([
          { type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: spawn' },
          { type: 'text', text: '[claude][opus] → Tool: Agent' },
          { type: 'tool_use', id: 'n-1', name: 'Agent', input: { prompt: 'x' } },
        ]),
        ...notificationLine('string', NOTIFICATION),
        ...assistantTurn([
          { type: 'text', text: '[claude] 통지 처리\n[claude][opus] → Tool: Bash' },
          { type: 'tool_use', id: 'n-2', name: 'Bash', input: { command: 'git status' } },
        ]),
      ]);

      const r = await runScript(makeInput(sid), testEnv());

      expect(r.exitCode).toBe(0);
      expect(r.stdout.trim()).toBe('');
    });
  }

  it('boundary is the notification: a compliant pre-notification turn does not mask the unprefixed call after it', async () => {
    // Two announce lines BEFORE the notification must not be counted for the post-notification turn.
    const sid = `n1947-mask-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('start'),
      ...assistantTurn([
        {
          type: 'text',
          text: '┌─ Agent: claude (default)\n[claude][opus] → Tool: Bash\n[claude][opus] → Tool: Bash',
        },
        { type: 'tool_use', id: 'm-1', name: 'Bash', input: { command: 'a' } },
        { type: 'tool_use', id: 'm-2', name: 'Bash', input: { command: 'b' } },
      ]),
      ...notificationLine('string', NOTIFICATION),
      ...assistantTurn([{ type: 'tool_use', id: 'm-3', name: 'Bash', input: { command: 'c' } }]),
    ]);

    const r = await runScript(postToolUseInput(sid), testEnv());

    expect(r.exitCode).toBe(0);
    expect(parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext).toContain(
      'R008 도구 식별 접두사 누락 1건'
    );
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 16: #1950 — text-less turn is a separate signal (r007_textless), not r007_missing
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 16: text-less turn signal (#1950)', () => {
  const EVENTS: ReadonlyArray<readonly [string, (sid: string) => string]> = [
    ['UserPromptSubmit', (sid) => promptInput(sid)],
    ['SubagentStop', (sid) => subagentStopInput(sid)],
    ['PostToolUse', (sid) => postToolUseInput(sid)],
  ];
  const TEXTLESS = 'text 블록이 없는 응답 턴 1건';

  for (const [event, makeInput] of EVENTS) {
    it(`${event}: text-less turn (tool_use only, prefix irrelevant) emits the text-less line only (positive)`, async () => {
      const sid = `n1950-pos-${event}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...assistantTurn([{ type: 'tool_use', id: 't-1', name: 'Read', input: {} }]),
      ]);

      const r = await runScript(makeInput(sid), testEnv());

      expect(r.exitCode).toBe(0);
      const ctx = parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext;
      expect(ctx).toContain(TEXTLESS);
      expect(ctx).toContain('위반으로 단정하지 않습니다');
      expect(ctx).not.toContain('R007 에이전트 식별 헤더 누락');
    });

    it(`${event}: header + prefix present emits nothing (negative)`, async () => {
      const sid = `n1950-neg-${event}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...assistantTurn([
          { type: 'text', text: '┌─ Agent: claude (default)\n[claude][opus] → Tool: Read' },
          { type: 'tool_use', id: 't-2', name: 'Read', input: {} },
        ]),
      ]);

      const r = await runScript(makeInput(sid), testEnv());

      expect(r.exitCode).toBe(0);
      expect(r.stdout.trim()).toBe('');
    });

    it(`${event}: text without a header reports r007_missing only, not the text-less line (negative pair)`, async () => {
      const sid = `n1950-mix-${event}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...assistantTurn([
          { type: 'text', text: 'Sure, working on it.\n[claude][opus] → Tool: Read' },
          { type: 'tool_use', id: 't-3', name: 'Read', input: {} },
        ]),
      ]);

      const r = await runScript(makeInput(sid), testEnv());

      expect(r.exitCode).toBe(0);
      const ctx = parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext;
      expect(ctx).toContain('R007 에이전트 식별 헤더 누락 1건');
      expect(ctx).not.toContain('text 블록이 없는 응답 턴');
    });
  }

  it('whitespace-only text block is text (r007_missing), not text-less; thinking-only turn emits nothing', async () => {
    const sidWs = `n1950-ws-${Date.now()}`;
    await writeTranscript(sidWs, [
      ...userTurn('go'),
      ...assistantTurn([
        { type: 'text', text: '  \n ' },
        { type: 'tool_use', id: 't-4', name: 'Read', input: {} },
      ]),
    ]);
    const ws = await runScript(promptInput(sidWs), testEnv());
    const wsCtx = parseAdvisoryOutput(ws.stdout).hookSpecificOutput.additionalContext;
    expect(wsCtx).toContain('R007 에이전트 식별 헤더 누락 1건');
    expect(wsCtx).not.toContain('text 블록이 없는 응답 턴');

    const sidTh = `n1950-th-${Date.now()}`;
    await writeTranscript(sidTh, [
      ...userTurn('go'),
      ...assistantTurn([{ type: 'thinking', thinking: 'hmm' }]),
    ]);
    const th = await runScript(promptInput(sidTh), testEnv());
    expect(th.exitCode).toBe(0);
    expect(th.stdout.trim()).toBe('');
  });

  it('empty first text block followed by header-less prose is text-less only, not r007_missing (#1959 positive)', async () => {
    const sid = `n1959-pos-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('go'),
      ...assistantTurn([
        { type: 'text', text: '' },
        { type: 'text', text: 'Sure, working on it.' },
        { type: 'tool_use', id: 't-1959', name: 'Read', input: {} },
      ]),
    ]);
    const r = await runScript(promptInput(sid), testEnv());
    expect(r.exitCode).toBe(0);
    const ctx = parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext;
    expect(ctx).toContain('text 블록이 없는 응답 턴 1건');
    expect(ctx).not.toContain('R007 에이전트 식별 헤더 누락');
  });

  it('empty first text block followed by a short-form [agent] header is NOT text-less (#1959 negative)', async () => {
    const sid = `n1959-neg-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('go'),
      ...assistantTurn([
        { type: 'text', text: '' },
        { type: 'text', text: '[claude] reading...\n[claude][opus] → Tool: Read' },
        { type: 'tool_use', id: 't-1959b', name: 'Read', input: {} },
      ]),
    ]);
    const r = await runScript(promptInput(sid), testEnv());
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('empty first text block followed by a header block is NOT text-less (L1 negative)', async () => {
    const sid = `n1950-l1-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('go'),
      ...assistantTurn([
        { type: 'text', text: '' },
        { type: 'text', text: '┌─ Agent: claude (default)\n[claude][opus] → Tool: Read' },
        { type: 'tool_use', id: 't-l1', name: 'Read', input: {} },
      ]),
    ]);
    const r = await runScript(promptInput(sid), testEnv());
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });

  it('empty-only text block with a tool_use is text-less (L1 positive)', async () => {
    const sid = `n1950-l1p-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('go'),
      ...assistantTurn([
        { type: 'text', text: '' },
        { type: 'tool_use', id: 't-l1p', name: 'Read', input: {} },
      ]),
    ]);
    const r = await runScript(promptInput(sid), testEnv());
    expect(parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext).toContain(TEXTLESS);
  });

  it('redacted_thinking-only turn emits nothing; with a tool_use it is text-less (L2)', async () => {
    const sid = `n1950-l2-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('go'),
      ...assistantTurn([{ type: 'redacted_thinking', data: 'xx' }]),
    ]);
    const r = await runScript(promptInput(sid), testEnv());
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');

    const sid2 = `n1950-l2b-${Date.now()}`;
    await writeTranscript(sid2, [
      ...userTurn('go'),
      ...assistantTurn([
        { type: 'redacted_thinking', data: 'xx' },
        { type: 'tool_use', id: 't-l2', name: 'Read', input: {} },
      ]),
    ]);
    const r2 = await runScript(promptInput(sid2), testEnv());
    expect(parseAdvisoryOutput(r2.stdout).hookSpecificOutput.additionalContext).toContain(TEXTLESS);
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 17: #1962 — non-string `.text` must not silence the whole verdict.
// Semantics: a text block whose `.text` is not a string (number/array/object) counts as an
// EMPTY text block (same as text: ""), so existing empty-block semantics decide the verdict.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 17: non-string .text (#1962)', () => {
  const SHAPES: ReadonlyArray<readonly [string, unknown]> = [
    ['number', 42],
    ['array', ['x']],
    ['object', { a: 1 }],
  ];
  const TEXTLESS = 'text 블록이 없는 응답 턴 1건';
  const R007_MISSING = 'R007 에이전트 식별 헤더 누락';
  const R008_MISSING = 'R008 도구 식별 접두사 누락';
  const tu = (id: string) => ({ type: 'tool_use', id, name: 'Read', input: {} });

  for (const [shape, bad] of SHAPES) {
    it(`first block ${shape} + header-less prose: text-less signal still emitted (positive)`, async () => {
      const sid = `n1962-a-${shape}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...assistantTurn([
          { type: 'text', text: bad },
          { type: 'text', text: 'Sure, working on it.' },
          tu('t-1962a'),
        ]),
      ]);
      const r = await runScript(promptInput(sid), testEnv());
      expect(r.exitCode).toBe(0);
      const ctx = parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext;
      expect(ctx).toContain(TEXTLESS);
      expect(ctx).toContain(R008_MISSING);
      expect(ctx).not.toContain(R007_MISSING);
    });

    it(`first block ${shape} + valid header and prefix in a string block: silent (negative)`, async () => {
      const sid = `n1962-b-${shape}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...assistantTurn([
          { type: 'text', text: bad },
          { type: 'text', text: '[claude] go\n[claude][opus] → Tool: Read' },
          tu('t-1962b'),
        ]),
      ]);
      const r = await runScript(promptInput(sid), testEnv());
      expect(r.exitCode).toBe(0);
      expect(r.stdout.trim()).toBe('');
    });

    it(`only a ${shape} text block + tool_use: text-less (no text at all) (positive)`, async () => {
      const sid = `n1962-c-${shape}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...assistantTurn([{ type: 'text', text: bad }, tu('t-1962c')]),
      ]);
      const r = await runScript(promptInput(sid), testEnv());
      expect(r.exitCode).toBe(0);
      const ctx = parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext;
      expect(ctx).toContain(TEXTLESS);
      expect(ctx).not.toContain(R007_MISSING);
    });

    it(`string header first, then ${shape} block, tool_use unprefixed: r008 still reported (positive)`, async () => {
      const sid = `n1962-d-${shape}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...assistantTurn([
          { type: 'text', text: '┌─ Agent: claude (default)' },
          { type: 'text', text: bad },
          tu('t-1962d'),
        ]),
      ]);
      const r = await runScript(promptInput(sid), testEnv());
      expect(r.exitCode).toBe(0);
      const ctx = parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext;
      expect(ctx).toContain(R008_MISSING);
      expect(ctx).not.toContain(TEXTLESS);
      expect(ctx).not.toContain(R007_MISSING);
    });

    it(`string header + prefix with a trailing ${shape} block: silent (negative)`, async () => {
      const sid = `n1962-e-${shape}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...assistantTurn([
          { type: 'text', text: '┌─ Agent: claude (default)\n[claude][opus] → Tool: Read' },
          { type: 'text', text: bad },
          tu('t-1962e'),
        ]),
      ]);
      const r = await runScript(promptInput(sid), testEnv());
      expect(r.exitCode).toBe(0);
      expect(r.stdout.trim()).toBe('');
    });

    it(`empty first block, ${shape} middle block, then headed string block: silent (negative)`, async () => {
      const sid = `n1962-f-${shape}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...assistantTurn([
          { type: 'text', text: '' },
          { type: 'text', text: bad },
          { type: 'text', text: '[claude] go\n[claude][opus] → Tool: Read' },
          tu('t-1962f'),
        ]),
      ]);
      const r = await runScript(promptInput(sid), testEnv());
      expect(r.exitCode).toBe(0);
      expect(r.stdout.trim()).toBe('');
    });

    it(`empty first block, ${shape} middle block, then header-less string: text-less (positive)`, async () => {
      const sid = `n1962-g-${shape}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...assistantTurn([
          { type: 'text', text: '' },
          { type: 'text', text: bad },
          { type: 'text', text: 'Sure, working on it.' },
          tu('t-1962g'),
        ]),
      ]);
      const r = await runScript(promptInput(sid), testEnv());
      expect(r.exitCode).toBe(0);
      const ctx = parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext;
      expect(ctx).toContain(TEXTLESS);
      expect(ctx).not.toContain(R007_MISSING);
    });
  }

  it('string first block without header is still r007_missing, next to a non-string block (unchanged semantics)', async () => {
    const sid = `n1962-h-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('go'),
      ...assistantTurn([
        { type: 'text', text: 'plain prose' },
        { type: 'text', text: 42 },
        tu('t-1962h'),
      ]),
    ]);
    const r = await runScript(promptInput(sid), testEnv());
    expect(r.exitCode).toBe(0);
    const ctx = parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext;
    expect(ctx).toContain(R007_MISSING);
    expect(ctx).not.toContain(TEXTLESS);
  });

  it('all-string turn with header and prefix stays silent (string control)', async () => {
    const sid = `n1962-i-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('go'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n[claude][opus] → Tool: Read' },
        tu('t-1962i'),
      ]),
    ]);
    const r = await runScript(promptInput(sid), testEnv());
    expect(r.exitCode).toBe(0);
    expect(r.stdout.trim()).toBe('');
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 18: #1962 correction — non-string tool_use.name / assistant-line uuid (array/object)
// must not silence the turn's verdicts. Semantics: array/object name or uuid counts as "" (empty);
// string/number/bool values keep their previous handling.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 18: non-string tool name / uuid (#1962)', () => {
  const R007_MISSING = 'R007 에이전트 식별 헤더 누락';
  const R008_MISSING = 'R008 도구 식별 접두사 누락';
  const HDR = { type: 'text', text: '┌─ Agent: claude (default)' };
  const HDR_PFX = { type: 'text', text: '┌─ Agent: claude (default)\n[claude][opus] → Tool: Read' };
  const BAD: ReadonlyArray<readonly [string, unknown]> = [
    ['array', ['a']],
    ['object', { a: 1 }],
  ];
  const withUuid = (lines: string[], uuid: unknown): string[] => {
    const first = JSON.parse(lines[0]);
    first.uuid = uuid;
    return [JSON.stringify(first), ...lines.slice(1)];
  };

  for (const [shape, bad] of BAD) {
    it(`${shape} tool_use.name, unprefixed: r008 still reported (positive)`, async () => {
      const sid = `n1962-n1-${shape}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...assistantTurn([HDR, { type: 'tool_use', id: 't-n1', name: bad, input: {} }]),
      ]);
      const r = await runScript(promptInput(sid), testEnv());
      expect(r.exitCode).toBe(0);
      expect(parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext).toContain(
        R008_MISSING
      );
    });

    it(`${shape} tool_use.name next to a valid prefix: silent (negative)`, async () => {
      const sid = `n1962-n2-${shape}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...assistantTurn([HDR_PFX, { type: 'tool_use', id: 't-n2', name: bad, input: {} }]),
      ]);
      const r = await runScript(promptInput(sid), testEnv());
      expect(r.exitCode).toBe(0);
      expect(r.stdout.trim()).toBe('');
    });

    it(`${shape} assistant-line uuid + header-less prose: r007 still reported (positive)`, async () => {
      const sid = `n1962-u1-${shape}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...withUuid(assistantTurn([{ type: 'text', text: 'plain prose' }]), bad),
      ]);
      const r = await runScript(promptInput(sid), testEnv());
      expect(r.exitCode).toBe(0);
      expect(parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext).toContain(
        R007_MISSING
      );
    });

    it(`${shape} assistant-line uuid + compliant turn: silent (negative)`, async () => {
      const sid = `n1962-u2-${shape}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...withUuid(
          assistantTurn([HDR_PFX, { type: 'tool_use', id: 't-u2', name: 'Read', input: {} }]),
          bad
        ),
      ]);
      const r = await runScript(promptInput(sid), testEnv());
      expect(r.exitCode).toBe(0);
      expect(r.stdout.trim()).toBe('');
    });
  }

  it('string tool_use.name unprefixed: r008 reported with the tool name (string control)', async () => {
    const sid = `n1962-s1-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('go'),
      ...assistantTurn([HDR, { type: 'tool_use', id: 't-s1', name: 'Read', input: {} }]),
    ]);
    const r = await runScript(promptInput(sid), testEnv());
    const ctx = parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext;
    expect(ctx).toContain(R008_MISSING);
    expect(ctx).toContain('Read');
  });

  it('number tool_use.name keeps its previous handling: r008 still reported (control)', async () => {
    const sid = `n1962-s2-${Date.now()}`;
    await writeTranscript(sid, [
      ...userTurn('go'),
      ...assistantTurn([HDR, { type: 'tool_use', id: 't-s2', name: 5, input: {} }]),
    ]);
    const r = await runScript(promptInput(sid), testEnv());
    expect(parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext).toContain(
      R008_MISSING
    );
  });

  it('string and number uuid: unchanged — header-less turn still reported (control)', async () => {
    for (const [i, u] of [
      ['str', 'turn-1962-str'],
      ['num', 7],
    ] as const) {
      const sid = `n1962-s3-${i}-${Date.now()}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...withUuid(assistantTurn([{ type: 'text', text: 'plain prose' }]), u),
      ]);
      const r = await runScript(promptInput(sid), testEnv());
      expect(r.exitCode).toBe(0);
      expect(parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext).toContain(
        R007_MISSING
      );
    }
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 19: #2137 — R008 is judged per response
//
// Measured on CC 2.1.358: responses written with their prefixes were recorded without a `text`
// block. Tool calls of such a response are "cannot be checked", not "missing". A response = the
// assistant records of the turn with the same `.message.id`; all fixtures above carry no id, so
// they also pin that a record without one keeps the old verdict.
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 19: per-response R008 verdict (#2137)', () => {
  const HEADER = '┌─ Agent: claude (default)\n└─ Task: x';
  const MISSING = 'R008 도구 식별 접두사 누락';
  const UNVERIFIABLE = '[R008 확인 불가]';
  const unverifiable = (n: number): string =>
    `[R008 확인 불가] text 블록이 없는 응답의 도구 호출 ${n}건`;
  const text = (value: unknown): object => ({ type: 'text', text: value });
  const tool = (name: string): object => ({ type: 'tool_use', id: `t-${name}`, name, input: {} });
  const prefix = (name: string): string => `[claude][opus] → Tool: ${name}`;
  const thinking = { type: 'thinking', thinking: '' };

  /** One response: one record per block, all with the same `.message.id` (`undefined`: no id). */
  function response(id: unknown, blocks: object[]): string[] {
    return assistantTurn(blocks).map((line) => {
      const record = JSON.parse(line);
      record.message.id = id;
      return JSON.stringify(record);
    });
  }

  let runs = 0;
  /** The advisory of one turn made of `lines`; '' when the hook stays silent. */
  async function advisory(lines: string[], env: Record<string, string> = {}): Promise<string> {
    runs += 1;
    const sid = `n2137-${runs}`;
    await writeTranscript(sid, [...userTurn('go'), ...lines]);
    const r = await runScript(postToolUseInput(sid), { ...testEnv(), ...env });
    expect(r.exitCode).toBe(0);
    if (r.stdout.trim() === '') return '';
    return parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext;
  }

  it('R1: every response has text: the output is exactly the one from before #2137', async () => {
    const ctx = await advisory([
      ...response('m1', [text(`${HEADER}\n${prefix('Read')}`), tool('Read'), tool('Grep')]),
      ...toolResultLine('t-Read'),
      ...response('m2', [thinking, text('next step'), tool('Bash')]),
    ]);
    expect(ctx).toBe(
      '[R007/R008 Advisory] 직전 응답에서 R008 도구 식별 접두사 누락 2건 (미접두 도구: Grep, Bash) 감지. 이번 메시지에서 호출할 모든 도구의 [agent][model] → Tool: 접두사를 첫 호출 전에 모두 나열하십시오. 다음 호출 하나에만 붙이면 부족합니다.'
    );
  });

  it('R2: a compliant response, then text-less ones: unverifiable only, nothing claimed missing', async () => {
    const ctx = await advisory([
      ...response('m1', [text(`${HEADER}\n${prefix('Read')}`), tool('Read')]),
      ...toolResultLine('t-Read'),
      ...response('m2', [thinking, thinking, tool('Bash'), tool('Grep')]),
      ...toolResultLine('t-Bash'),
      ...response('m3', [tool('Edit')]),
    ]);
    expect(ctx).toBe(
      `[R007/R008 Advisory] ${unverifiable(3)} — R008 접두사 확인 불가 (플랫폼 미기록일 수 있어 위반으로 단정하지 않습니다). 도구 접두사는 text 블록에 쓰십시오.`
    );
  });

  it('R3: a fully text-less turn: both "cannot be checked" statements, no violation', async () => {
    const ctx = await advisory(response('m1', [thinking, tool('Bash'), tool('Read')]));
    expect(ctx).toContain('[R007 확인 불가] text 블록이 없는 응답 턴 1건');
    expect(ctx).toContain(unverifiable(2));
    expect(ctx).not.toContain('누락');
  });

  it('R4: a real miss next to a text-less response is reported and names the right tool', async () => {
    const ctx = await advisory([
      ...response('m1', [text(HEADER), tool('Grep')]),
      ...toolResultLine('t-Grep'),
      ...response('m2', [thinking, tool('Bash'), tool('Edit')]),
    ]);
    expect(ctx).toContain(`${MISSING} 1건 (미접두 도구: Grep)`);
    expect(ctx).toContain(unverifiable(2));
  });

  for (const [label, id] of [
    ['absent', undefined],
    ['empty', ''],
    ['number', 7],
    ['object', { a: 1 }],
  ] as const) {
    it(`R5: records with an unusable id (${label}) keep the old verdict`, async () => {
      const ctx = await advisory([
        ...response('m1', [text(`${HEADER}\n${prefix('Read')}`), tool('Read')]),
        ...toolResultLine('t-Read'),
        ...response(id, [tool('Bash')]),
      ]);
      expect(ctx).toContain(`${MISSING} 1건 (미접두 도구: Bash)`);
      expect(ctx).not.toContain(UNVERIFIABLE);
    });
  }

  it('R6: Skill calls of a text-less response are exempt, not unverifiable', async () => {
    const head = response('m1', [text(`${HEADER}\n${prefix('Read')}`), tool('Read')]);
    expect(await advisory([...head, ...response('m2', [tool('Skill')])])).toBe('');
    expect(await advisory([...head, ...response('m2', [tool('Skill'), tool('Bash')])])).toContain(
      unverifiable(1)
    );
  });

  it('R6b: a Skill call in a response with text is not named or counted as missing', async () => {
    const ctx = await advisory(response('m1', [text(HEADER), tool('Bash'), tool('Skill')]));
    expect(ctx).toContain(`${MISSING} 1건 (미접두 도구: Bash)`);
    expect(await advisory(response('m1', [text(HEADER), tool('Skill')]))).toBe('');
  });

  it('R7: text anywhere in a response makes all its calls checkable, also across a tool_result', async () => {
    const ctx = await advisory([
      ...response('m1', [tool('Read')]),
      ...toolResultLine('t-Read'),
      ...response('m1', [text(`${HEADER}\nprose`), tool('Bash')]),
    ]);
    expect(ctx).toContain(`${MISSING} 2건 (미접두 도구: Read, Bash)`);
    expect(ctx).not.toContain(UNVERIFIABLE);
  });

  for (const [label, value] of [
    ['empty', ''],
    ['number', 5],
  ] as const) {
    it(`R8: a text block whose .text is ${label} is no text`, async () => {
      const ctx = await advisory([
        ...response('m1', [text(`${HEADER}\n${prefix('Read')}`), tool('Read')]),
        ...response('m2', [text(value), tool('Bash')]),
      ]);
      expect(ctx).toContain(unverifiable(1));
      expect(ctx).not.toContain(MISSING);
    });
  }

  it('R9: a response with a string content record is not modelled and keeps the old verdict', async () => {
    const [stringRecord] = response('m2', [thinking]).map((line) => {
      const record = JSON.parse(line);
      record.message.content = 'plain string';
      return JSON.stringify(record);
    });
    const ctx = await advisory([
      ...response('m1', [text(`${HEADER}\n${prefix('Read')}`), tool('Read')]),
      stringRecord,
      ...response('m2', [tool('Bash')]),
    ]);
    expect(ctx).toContain(`${MISSING} 1건 (미접두 도구: Bash)`);
    expect(ctx).not.toContain(UNVERIFIABLE);
  });

  it('R10: stays silent when the pooled prefixes cover the text-less calls too', async () => {
    const all = [HEADER, prefix('Read'), prefix('Bash')].join('\n');
    const ctx = await advisory([
      ...response('m1', [text(all), tool('Read')]),
      ...response('m2', [tool('Bash')]),
    ]);
    expect(ctx).toBe('');
  });

  it('R11: the R007 verdict and the reverse signal stand next to an unverifiable count', async () => {
    const r007 = await advisory([
      ...response('m1', [text(`no header\n${prefix('Read')}`), tool('Read')]),
      ...response('m2', [tool('Bash')]),
    ]);
    expect(r007).toContain('R007 에이전트 식별 헤더 누락 1건 감지.');
    expect(r007).toContain(unverifiable(1));
    expect(r007).not.toContain(MISSING);

    const reverse = await advisory(response('m1', [text(`${HEADER}\n${prefix('Read')}`)]), {
      OMCUSTOM_R008_REVERSE: 'on',
    });
    expect(reverse).toContain('[R009 Self-Check #6]');
    expect(reverse).not.toContain(UNVERIFIABLE);
  });

  it('R12: an unverifiable-only advisory is given once per turn', async () => {
    await writeTranscript('n2137-dedup', [
      ...userTurn('go'),
      ...response('m1', [text(`${HEADER}\n${prefix('Read')}`), tool('Read')]),
      ...response('m2', [tool('Bash')]),
    ]);
    const first = await runScript(postToolUseInput('n2137-dedup'), testEnv());
    const second = await runScript(postToolUseInput('n2137-dedup'), testEnv());
    expect(first.stdout).toContain(UNVERIFIABLE);
    expect(second.stdout).toBe('');
    expect(second.exitCode).toBe(0);
  });

  it('R13: a whitespace-only text block is text: header and prefix are missing', async () => {
    const ctx = await advisory(response('m1', [text(' \n'), tool('Bash')]));
    expect(ctx).toContain('R007 에이전트 식별 헤더 누락 1건');
    expect(ctx).toContain(`${MISSING} 1건 (미접두 도구: Bash)`);
    expect(ctx).not.toContain(UNVERIFIABLE);
  });

  /** Valid JSON that is no record: a line that is no object, a `.message` that is none. */
  const noRecords = [
    ...['7', '"x"', 'null', 'true', '[]', '[{"message":{"role":"user","content":"x"}}]'],
    ...['text', ['a'], 7, null, true].flatMap((message) =>
      ['assistant', 'user'].map((type) => JSON.stringify({ type, message }))
    ),
  ];
  for (const line of noRecords) {
    it(`R14: ignores the line ${line}`, async () => {
      const head = response('m1', [text(HEADER)]);
      const rest = response('m1', [tool('Bash')]);
      const expected = await advisory([...head, ...rest]);
      expect(expected).toContain(`${MISSING} 1건 (미접두 도구: Bash)`);
      expect(await advisory([line, ...head, line, ...rest, line])).toBe(expected);
    });
  }

  it('R15: a record whose content is null or a number does not stop the verdict', async () => {
    for (const content of [null, 7]) {
      const odd = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content } });
      const ctx = await advisory([
        ...response('m1', [text(HEADER)]),
        odd,
        ...response('m1', [tool('Bash')]),
      ]);
      expect(ctx).toContain(`${MISSING} 1건 (미접두 도구: Bash)`);
    }
  });

  it('R16: a very long tool name is cut: valid JSON, a short stderr line, exit 0', async () => {
    const allowed = 'a'.repeat(128);
    const ctx = await advisory(
      response('m1', [text(HEADER), tool(allowed), tool('N'.repeat(1_048_576))])
    );
    expect(ctx).toContain(`${MISSING} 2건 (미접두 도구: ${allowed}, ${'N'.repeat(128)}…)`);
    expect(ctx.length).toBeLessThan(1000);
  });

  it('R17: a very long list of names stops and says how many it leaves out', async () => {
    // One record with all the blocks: one record per call would not fit the 200-line window.
    const oneRecord = (blocks: object[]): string[] => {
      const record = JSON.parse(response('m1', [text(HEADER)])[0]);
      record.message.content = [text(HEADER), ...blocks];
      return [JSON.stringify(record)];
    };
    const names = Array.from({ length: 2000 }, (_, i) => `tool_${i}`);
    const ctx = await advisory(oneRecord(names.map(tool)));
    expect(ctx).toContain(`${MISSING} 2000건`);
    const list = ctx.match(/미접두 도구: (.*?) 외 (\d+)건\)/);
    const shown = list?.[1]?.split(', ') ?? [];
    expect(shown.length).toBeGreaterThan(500);
    expect(shown).toEqual(names.slice(0, shown.length));
    expect(shown.length + Number(list?.[2])).toBe(2000);
    expect(ctx.length).toBeLessThan(9000);

    // 199 names of a usual length, the most one call per line can give, are all shown.
    const usual = Array.from({ length: 199 }, (_, i) => `mcp__server__tool_${i}`);
    const all = await advisory(oneRecord(usual.map(tool)));
    expect(all).toContain(`(미접두 도구: ${usual.join(', ')})`);
  });

  it('R18: exits 0 when a command fails on the way: no advisory, no error code', async () => {
    const bin = join(tmpRoot, 'bin');
    await mkdir(bin);
    const jq = Bun.which('jq');
    await writeFile(
      join(bin, 'jq'),
      `#!/bin/bash\ncase "$1" in -cn) exit 5 ;; esac\nexec '${jq}' "$@"\n`,
      { mode: 0o755 }
    );
    await writeTranscript('jq-fails', [
      ...userTurn('go'),
      ...response('m1', [text(HEADER), tool('Bash')]),
    ]);
    const r = await runScript(postToolUseInput('jq-fails'), {
      ...testEnv(),
      PATH: `${bin}:${process.env.PATH}`,
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain(MISSING);
  });

  it('R19: blank lines at the end are lines of the 200-line window', async () => {
    // The boundary and the prefixes are outside the window: nothing can be judged.
    const long = [
      ...response('m1', [text(`${HEADER}\n${prefix('Bash')}`)]),
      ...Array.from({ length: 210 }, () => '{}'),
      ...response('m2', [text('next'), tool('Bash')]),
    ];
    for (const tail of [['{}'], [''], ['', '', '']]) {
      expect(await advisory([...long, ...tail])).toBe('');
    }
    // A short transcript is judged with and without them.
    const short = response('m1', [text(HEADER), tool('Bash')]);
    expect(await advisory([...short, '', ''])).toBe(await advisory(short));
    expect(await advisory(short)).toContain(`${MISSING} 1건`);
  });

  it('R19b: a transcript without a boundary is judged up to 199 lines, with or without a last newline', async () => {
    const end = response('m1', [text(HEADER), tool('Bash')]);
    for (const [size, last, expected] of [
      [199, '\n', '0\t1\t0\t0\n'],
      [199, '', '0\t1\t0\t0\n'],
      [200, '\n', ''],
      [200, '', ''],
    ] as const) {
      const lines = [...Array.from({ length: size - end.length }, () => '{}'), ...end];
      await writeFile(join(transcriptDir, 'edge.jsonl'), lines.join('\n') + last);
      const r = await runScript(postToolUseInput('edge'), {
        ...testEnv(),
        OMCUSTOM_R007_COUNTS: 'on',
      });
      expect([size, last, r.stdout]).toEqual([size, last, expected]);
    }
  });

  it('R20: reads a transcript_path with a backslash, a tab or a newline', async () => {
    const lines = [...userTurn('go'), ...response('m1', [text(HEADER), tool('Bash')])];
    for (const name of ['plain', 'a\\b', 'a\tb', 'a\nb', 'a\\tb', 'a%s\\\\n', 'a\\0b']) {
      const dir = join(tmpRoot, 'paths', name);
      await mkdir(dir, { recursive: true });
      const path = join(dir, 't.jsonl');
      await writeFile(path, `${lines.join('\n')}\n`);
      const input = {
        session_id: 'odd-path',
        hook_event_name: 'PostToolUse',
        transcript_path: path,
      };
      const r = await runScript(JSON.stringify(input), {
        OMCUSTOM_TRANSCRIPT_BASE: '',
        OMCUSTOM_R007_COUNTS: 'on',
      });
      expect([name, r.stdout]).toEqual([name, '0\t1\t0\t0\n']);
    }
  });

  it('R21: a header or an arrow on the border of a read block is still read', async () => {
    const blocksOf = (text: string): object => ({
      role: 'assistant',
      id: 'm1',
      content: [{ type: 'text', text }],
    });
    const withArrow = (pad: string): object => ({
      type: 'assistant',
      uuid: 'border',
      message: blocksOf(`┌─ Agent: claude (default)\n${pad}\n[claude][opus] → Tool: Bash`),
    });
    const withHeader = (pad: string): object => ({
      type: 'assistant',
      uuid: 'border',
      cwd: pad,
      message: blocksOf('┌─ Agent: claude (default)\n[claude][opus] → Tool: Bash'),
    });
    for (const offset of BORDER_OFFSETS) {
      const arrow = lineWithMarkAt(offset, '→', withArrow);
      expect([offset, await advisory([arrow, ...response('m1', [tool('Bash')])])]).toEqual([
        offset,
        '',
      ]);
      const header = lineWithMarkAt(offset, '┌', withHeader);
      expect([offset, await advisory([header, ...response('m1', [tool('Bash')])])]).toEqual([
        offset,
        '',
      ]);
    }
  });

  it('R22: a long advisory reaches the model without a broken character', async () => {
    // The Korean instruction follows the names: their length moves it over the border of a block.
    for (const last of [115, 116, 117, 118]) {
      const names = Array.from({ length: 31 }, () => 'n'.repeat(120));
      names.push('m'.repeat(last));
      const sid = `n2137-long-${last}`;
      await writeTranscript(sid, [
        ...userTurn('go'),
        ...response('m1', [text(HEADER), ...names.map(tool)]),
      ]);
      const r = await runScript(postToolUseInput(sid), testEnv());
      const ctx = parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext;
      expect(Buffer.byteLength(ctx)).toBeGreaterThan(4095);
      expect(ctx).not.toContain('\uFFFD');
      expect(`${ctx}\n`).toBe(r.stderr);
    }
  });

  describe('counts mode (OMCUSTOM_R007_COUNTS)', () => {
    /** r008 = 1 and r008-unverifiable = 2, with a tool name that imitates the advisory text. */
    const mixed = (): string[] => [
      ...userTurn('go'),
      ...response('m1', [text(HEADER), tool('R008 도구 식별 접두사 누락 9건')]),
      ...toolResultLine('t-x'),
      ...response('m2', [thinking, tool('Bash'), tool('Edit')]),
    ];

    it('prints the four numbers alone, every time, and leaves the dedup marker alone', async () => {
      await writeTranscript('counts', mixed());
      const env = { ...testEnv(), OMCUSTOM_R007_COUNTS: 'on' };
      for (let i = 0; i < 2; i += 1) {
        const r = await runScript(postToolUseInput('counts'), env);
        expect(r).toEqual({ stdout: '0\t1\t0\t2\n', stderr: '', exitCode: 0 });
      }
      expect(await readdir(markerDir)).toEqual([]);
      expect((await runScript(postToolUseInput('counts'), testEnv())).stdout).toContain(MISSING);
    });

    it('prints zeros for a clean turn, r007 and r007-textless in their own places', async () => {
      const cases: ReadonlyArray<readonly [string, string[], string]> = [
        [
          'clean',
          response('m1', [text(`${HEADER}\n${prefix('Read')}`), tool('Read')]),
          '0\t0\t0\t0',
        ],
        ['r007', response('m1', [text(`prose\n${prefix('Read')}`), tool('Read')]), '1\t0\t0\t0'],
        ['textless', response('m1', [tool('Read')]), '0\t0\t1\t1'],
      ];
      for (const [name, lines, expected] of cases) {
        await writeTranscript(`counts-${name}`, [...userTurn('go'), ...lines]);
        const r = await runScript(postToolUseInput(`counts-${name}`), {
          ...testEnv(),
          OMCUSTOM_R007_COUNTS: 'on',
        });
        expect(r.stdout).toBe(`${expected}\n`);
      }
    });

    it('is off for every value but "on": the advisory is the normal one', async () => {
      await writeTranscript('counts-off', mixed());
      const outputs: string[] = [];
      for (const value of ['', 'off', '1']) {
        await rm(markerDir, { recursive: true, force: true });
        await mkdir(markerDir);
        const r = await runScript(postToolUseInput('counts-off'), {
          ...testEnv(),
          OMCUSTOM_R007_COUNTS: value,
        });
        outputs.push(parseAdvisoryOutput(r.stdout).hookSpecificOutput.additionalContext);
      }
      expect(new Set(outputs).size).toBe(1);
      expect(outputs[0]).toContain(unverifiable(2));
    });
  });
});

// ════════════════════════════════════════════════════════════════
// Fixture 20: the window is read from the file, SubagentStop has its own marker (v2.0.51)
// ════════════════════════════════════════════════════════════════

describe('r007-r008-drift-advisor.sh — Fixture 20: window and markers (v2.0.51)', () => {
  const COUNTS = { OMCUSTOM_R007_COUNTS: 'on' };
  const violating = (uuid: string): string[] => [
    ...userTurn('go'),
    ...assistantTurn([{ type: 'text', text: 'No header.' }], { uuid }),
  ];

  /** Fire the events in this order on one session; 1 = the advisory reached the model. */
  async function fire(sid: string, events: string[]): Promise<number[]> {
    const given: number[] = [];
    for (const event of events) {
      const r = await runScript(promptInput(sid, event), testEnv());
      expect(r.exitCode).toBe(0);
      if (r.stdout !== '') {
        expect(parseAdvisoryOutput(r.stdout).hookSpecificOutput.hookEventName).toBe(event);
      }
      given.push(r.stdout === '' ? 0 : 1);
    }
    return given;
  }

  const orders: ReadonlyArray<readonly [string[], number[]]> = [
    [
      ['SubagentStop', 'PostToolUse', 'UserPromptSubmit'],
      [1, 1, 0],
    ],
    [
      ['PostToolUse', 'SubagentStop'],
      [1, 1],
    ],
    [
      ['SubagentStop', 'SubagentStop'],
      [1, 0],
    ],
    [
      ['PostToolUse', 'PostToolUse'],
      [1, 0],
    ],
    [
      ['UserPromptSubmit', 'PostToolUse'],
      [1, 0],
    ],
  ];
  for (const [events, expected] of orders) {
    it(`gives the advisory once per marker: ${events.join(' > ')}`, async () => {
      await writeTranscript('order', violating('turn-1'));
      expect(await fire('order', events)).toEqual(expected);
    });
  }

  it('names the marker files, and a marker of an older version still counts for the main turn', async () => {
    await writeTranscript('names', violating('turn-1'));
    await writeFile(join(markerDir, '.omcustom-r007-advisor-names'), 'turn-1\n');
    expect(await fire('names', ['PostToolUse', 'SubagentStop', 'SubagentStop'])).toEqual([0, 1, 0]);
    expect((await readdir(markerDir)).sort()).toEqual([
      '.omcustom-r007-advisor-names',
      '.omcustom-r007-advisor-names-subagentstop',
    ]);
  });

  it('judges a window without a boundary up to 199 lines, whatever ends the file', async () => {
    const end = assistantTurn([
      { type: 'text', text: '┌─ Agent: claude (default)' },
      { type: 'tool_use', id: 't', name: 'Bash', input: {} },
    ]);
    for (const size of [199, 200, 201]) {
      for (const last of ['', '\n']) {
        const lines = [...Array.from({ length: size - end.length }, () => '{}'), ...end];
        await writeFile(join(transcriptDir, 'size.jsonl'), lines.join('\n') + last);
        const r = await runScript(postToolUseInput('size'), { ...testEnv(), ...COUNTS });
        expect([size, last, r.stdout]).toEqual([size, last, size < 200 ? '0\t1\t0\t0\n' : '']);
      }
    }
  });

  it('does not count NUL bytes after the last newline as a line', async () => {
    const lines = [
      ...Array.from({ length: 198 }, () => '{}'),
      ...assistantTurn([{ type: 'text', text: 'No header.' }]),
    ];
    const text = `${lines.join('\n')}\n${'\0'.repeat(64)}`;
    await writeFile(join(transcriptDir, 'nul-end.jsonl'), text);
    const r = await runScript(postToolUseInput('nul-end'), { ...testEnv(), ...COUNTS });
    expect(r.stdout).toBe('1\t0\t0\t0\n');
  });

  it('stays silent on an empty transcript', async () => {
    await writeFile(join(transcriptDir, 'empty.jsonl'), '');
    const r = await runScript(postToolUseInput('empty'), testEnv());
    expect(r).toEqual({ stdout: '', stderr: '', exitCode: 0 });
  });

  it('reads a record next to NUL bytes, as a crash leaves them', async () => {
    const nul = '\0'.repeat(64);
    const lines = violating('turn-nul');
    for (const text of [lines.join(`${nul}\n`), `${lines.join('\n')}${nul}\n${nul}`]) {
      await writeFile(join(transcriptDir, 'nul.jsonl'), text);
      const r = await runScript(postToolUseInput('nul'), { ...testEnv(), ...COUNTS });
      expect(r.stdout).toBe('1\t0\t0\t0\n');
    }
  });
});
