/**
 * Tests for .claude/skills/homework/scripts/count-r007-r008.sh (#1683 찐빠 #2).
 *
 * count-r007-r008.sh is a retrospective self-counting tool that REUSES
 * `.claude/hooks/scripts/r007-r008-drift-advisor.sh`'s own verdict logic instead of
 * re-implementing R007/R008 detection — it drives the advisor once per detected turn via a
 * synthetic hook stdin payload (`{session_id, hook_event_name: "UserPromptSubmit"}`, with
 * OMCUSTOM_TRANSCRIPT_BASE set to the folder that holds the window of the turn: the last 200 lines of
 * the transcript up to the end of that turn) and reads the numbers of its counts mode
 * (`OMCUSTOM_R007_COUNTS=on`), not its advisory text. Because the advisor itself always produces the verdict, the self-count is
 * guaranteed to match what the hook would have fired — not by careful copying, but by
 * construction.
 *
 * The first tests build synthetic transcripts (positive/negative pairs, per R023 "Conditional-
 * Output Verification") in the REAL Claude Code transcript schema the advisor actually parses
 * (measured in r007-r008-drift-advisor.test.ts / the advisor's own header comment): no
 * top-level `role`/`content` — role lives at `.message.role`, content blocks at
 * `.message.content`, and each assistant TURN spans one JSONL line per content block.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPT_REL = join('.claude', 'skills', 'homework', 'scripts', 'count-r007-r008.sh');
const SCRIPT = join(REPO_ROOT, SCRIPT_REL);
const ADVISOR_REL = join('.claude', 'hooks', 'scripts', 'r007-r008-drift-advisor.sh');
const ADVISOR = join(REPO_ROOT, ADVISOR_REL);

interface RunResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/** Run count-r007-r008.sh with the given positional args. */
function runCounter(args: string[], env: Record<string, string> = {}): Promise<RunResult> {
  return new Promise((done) => {
    const child = spawn('bash', [SCRIPT, ...args], {
      cwd: tmpdir(),
      env: { ...process.env, ...env },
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
  });
}

// ── Real-schema transcript line builders (one content block per JSONL line) ──────────────

let uuidSeq = 0;
function nextUuid(): string {
  uuidSeq += 1;
  return `count-uuid-${uuidSeq}`;
}

function assistantTurn(blocks: object[]): string[] {
  return blocks.map((block) =>
    JSON.stringify({
      type: 'assistant',
      uuid: nextUuid(),
      parentUuid: null,
      isSidechain: false,
      message: { role: 'assistant', content: [block] },
    })
  );
}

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

/** A tool_result line: role=="user" but NOT a turn boundary (the assistant turn continues). */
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
 * A sidechain user record (subagent transcript) with bare-string content — this SHAPE matches
 * a real turn boundary (role=="user", string content) and must NOT be treated as one, since
 * isSidechain:true records are excluded from boundary detection entirely (mirrors the
 * advisor's own `(.isSidechain // false) != true` filter).
 */
function sidechainUserTurn(text: string): string[] {
  return [
    JSON.stringify({
      type: 'user',
      uuid: nextUuid(),
      isSidechain: true,
      message: { role: 'user', content: text },
    }),
  ];
}

/** A sidechain assistant record (subagent turn) with a tool_use and NO header/prefix. */
function sidechainAssistantTurn(blocks: object[]): string[] {
  return blocks.map((block) =>
    JSON.stringify({
      type: 'assistant',
      uuid: nextUuid(),
      parentUuid: null,
      isSidechain: true,
      message: { role: 'assistant', content: [block] },
    })
  );
}

let tmpRoot: string;

async function writeTranscript(name: string, lines: string[]): Promise<string> {
  const path = join(tmpRoot, `${name}.jsonl`);
  await writeFile(path, `${lines.join('\n')}\n`);
  return path;
}

// ════════════════════════════════════════════════════════════════
// File existence & syntax
// ════════════════════════════════════════════════════════════════

describe('count-r007-r008.sh — file existence', () => {
  it('exists in the homework skill and is executable', async () => {
    expect(existsSync(SCRIPT)).toBe(true);
    const { statSync } = await import('node:fs');
    const mode = statSync(SCRIPT).mode;
    const executableBits = mode & 0o111;
    expect(executableBits).not.toBe(0);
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

  it('ships byte-identical under templates/', async () => {
    // verify-template-sync.sh checks skill scripts for existence only.
    const source = await readFile(SCRIPT);
    const copy = await readFile(join(REPO_ROOT, 'templates', SCRIPT_REL));
    expect(copy.equals(source)).toBe(true);
  });

  it('drives the real advisor script rather than re-implementing its jq verdict', async () => {
    expect(existsSync(ADVISOR)).toBe(true);
    const src = await Bun.file(SCRIPT).text();
    expect(src).toContain('.claude/hooks/scripts/r007-r008-drift-advisor.sh');
    // Must invoke the advisor (bash "$ADVISOR" or similar) — not copy its jq verdict program.
    expect(src).toMatch(/"\$ADVISOR"/);
    expect(src).not.toContain('JQ_LAST_TURN');
  });

  it('prints usage and exits non-zero with no arguments', async () => {
    const r = await runCounter([]);
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain('Usage');
  });

  it('exits non-zero for a missing transcript file', async () => {
    const r = await runCounter([join(tmpdir(), 'does-not-exist.jsonl')]);
    expect(r.exitCode).not.toBe(0);
  });
});

// ════════════════════════════════════════════════════════════════
// Positive/negative pair (R023 "Conditional-Output Verification")
// ════════════════════════════════════════════════════════════════

describe('count-r007-r008.sh — positive/negative pair', () => {
  beforeEach(async () => {
    tmpRoot = join(
      tmpdir(),
      `count-r007-r008-test-${Date.now()}-${Math.random().toString(36).slice(2)}`
    );
    await mkdir(tmpRoot, { recursive: true });
  });

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true });
  });

  it('counts 0 R007/R008 violations for a fully compliant turn', async () => {
    // Header + R008 "→ Tool:" prefix on the SAME text block, immediately followed by the
    // tool_use it announces — matches the advisor's Core Rule format exactly (R008
    // "Core Rule" / "Required-Parameter Completeness Check").
    const path = await writeTranscript('positive', [
      ...userTurn('Please run the check.'),
      ...assistantTurn([
        {
          type: 'text',
          text: '┌─ Agent: claude (default)\n[claude][fable] → Tool: Bash',
        },
        { type: 'tool_use', id: 'tu-pos', name: 'Bash', input: {} },
      ]),
    ]);

    const r = await runCounter([path, '--json']);

    expect(r.exitCode).toBe(0);
    const parsed = JSON.parse(r.stdout.trim());
    expect(parsed.turns).toBe(1);
    expect(parsed.r007_missing).toBe(0);
    expect(parsed.r008_missing).toBe(0);
  });

  it('counts 1 R007 + 1 R008 violation for a turn with no header and no prefix', async () => {
    // NOTE: per the advisor's own jq (r007-r008-drift-advisor.sh, `$r007`), a turn with
    // ZERO text blocks at all scores r007=0 (nothing to check, not a violation) — so to
    // actually trigger r007=1 the turn needs a NON-EMPTY text block that fails BOTH header
    // patterns (`^┌─ Agent:` / `^\[.+\]`), same as the advisor's own Fixture 2 tests. This is
    // "no *effective* header/prefix" — the faithful way to reproduce a real "forgot the
    // header" turn against the actual advisor, not a literal empty-content turn.
    const path = await writeTranscript('negative', [
      ...userTurn('Please run the check.'),
      ...assistantTurn([
        { type: 'text', text: 'Sure, I can help with that.' },
        { type: 'tool_use', id: 'tu-neg', name: 'Bash', input: {} },
      ]),
    ]);

    const r = await runCounter([path, '--json']);

    expect(r.exitCode).toBe(0);
    const parsed = JSON.parse(r.stdout.trim());
    expect(parsed.turns).toBe(1);
    expect(parsed.r007_missing).toBe(1);
    expect(parsed.r008_missing).toBe(1);
  });

  it('produces the same human-readable counts without --json', async () => {
    const path = await writeTranscript('negative-human', [
      ...userTurn('Please run the check.'),
      ...assistantTurn([
        { type: 'text', text: 'Sure, I can help with that.' },
        { type: 'tool_use', id: 'tu-neg2', name: 'Bash', input: {} },
      ]),
    ]);

    const r = await runCounter([path]);

    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('turns scanned:       1');
    expect(r.stdout).toContain('R007 header missing: 1');
    expect(r.stdout).toContain('R008 prefix missing: 1');
  });

  it('scans multiple turns across a tool_result continuation boundary', async () => {
    const path = await writeTranscript('multi-turn', [
      ...userTurn('first'),
      ...assistantTurn([
        {
          type: 'text',
          text: '┌─ Agent: claude (default)\n[claude][fable] → Tool: Bash',
        },
        { type: 'tool_use', id: 'tu-a', name: 'Bash', input: {} },
      ]),
      ...toolResultLine('tu-a'),
      ...userTurn('second'),
      ...assistantTurn([
        { type: 'text', text: 'No header at all.' },
        { type: 'tool_use', id: 'tu-b', name: 'Read', input: {} },
      ]),
    ]);

    const r = await runCounter([path, '--json']);

    expect(r.exitCode).toBe(0);
    const parsed = JSON.parse(r.stdout.trim());
    expect(parsed.turns).toBe(2);
    expect(parsed.r007_missing).toBe(1);
    expect(parsed.r008_missing).toBe(1);
  });

  it('excludes isSidechain:true records from boundary detection (no spurious cutpoint, no double count)', async () => {
    // A compliant orchestrator turn, then interleaved isSidechain:true records: a sidechain
    // user record with bare-string content (shape-matches a real boundary) and a sidechain
    // assistant record with a tool_use and NO header/prefix (would score a violation if
    // attributed to the orchestrator), then a normal tool_result continuation. Without the
    // sidechain filter, the sidechain user record creates a spurious cutpoint that splits the
    // single orchestrator turn into two, and the advisor is re-invoked a second time on a
    // window that (per its OWN internal isSidechain filter) re-resolves to the SAME
    // preceding orchestrator turn — a double count of `turns` for one real turn.
    const withSidechainLines = [
      ...userTurn('first'),
      ...assistantTurn([
        {
          type: 'text',
          text: '┌─ Agent: claude (default)\n[claude][fable] → Tool: Bash',
        },
        { type: 'tool_use', id: 'tu-sc', name: 'Bash', input: {} },
      ]),
      ...sidechainUserTurn('subagent sub-prompt'),
      ...sidechainAssistantTurn([{ type: 'tool_use', id: 'tu-sc-sub', name: 'Read', input: {} }]),
      ...toolResultLine('tu-sc'),
    ];

    const withoutSidechainLines = withSidechainLines.filter(
      (line) => JSON.parse(line).isSidechain !== true
    );

    const withPath = await writeTranscript('sidechain-with', withSidechainLines);
    const withoutPath = await writeTranscript('sidechain-without', withoutSidechainLines);

    const withResult = await runCounter([withPath, '--json']);
    const withoutResult = await runCounter([withoutPath, '--json']);

    expect(withResult.exitCode).toBe(0);
    expect(withoutResult.exitCode).toBe(0);

    const withParsed = JSON.parse(withResult.stdout.trim());
    const withoutParsed = JSON.parse(withoutResult.stdout.trim());

    // Only the orchestrator turn is counted — no spurious cutpoint from the sidechain records,
    // no attribution of the sidechain assistant's header-less tool_use as a violation.
    expect(withParsed.turns).toBe(1);
    expect(withParsed.r007_missing).toBe(0);
    expect(withParsed.r008_missing).toBe(0);

    // Same transcript minus the sidechain records must yield IDENTICAL counts.
    expect(withParsed).toEqual(withoutParsed);
  });
  it('excludes api-request-blob records from boundary detection (#1876 M2)', async () => {
    // 7 lines: prompt -> header + UNprefixed Read -> role=user blob with bare-string content
    // (shape-matches a boundary) -> tool_result -> prefixed Grep. The blob must not split the
    // single turn: expected turns 1 / r008 1 (2 tool_use, 1 announce), same as without the blob.
    const blob = JSON.stringify({
      type: 'api-request-blob',
      hash: 'h-1',
      sessionId: 'blob-session',
      message: { role: 'user', content: 'request copy' },
    });
    const lines = [
      ...userTurn('go'),
      ...assistantTurn([{ type: 'text', text: '┌─ Agent: claude (default)\n└─ Task: t' }]),
      ...assistantTurn([{ type: 'tool_use', id: 'tu-b1', name: 'Read', input: {} }]),
      blob,
      ...toolResultLine('tu-b1'),
      ...assistantTurn([{ type: 'text', text: '[claude][fable] → Tool: Grep' }]),
      ...assistantTurn([{ type: 'tool_use', id: 'tu-b2', name: 'Grep', input: {} }]),
    ];
    expect(lines.length).toBe(7);
    const withBlob = await writeTranscript('blob-with', lines);
    const without = await writeTranscript(
      'blob-without',
      lines.filter((l) => l !== blob)
    );

    const a = JSON.parse((await runCounter([withBlob, '--json'])).stdout.trim());
    const b = JSON.parse((await runCounter([without, '--json'])).stdout.trim());

    expect(b.turns).toBe(1);
    expect(b.r008_missing).toBe(1);
    expect(a).toEqual(b);
  });
});

// ════════════════════════════════════════════════════════════════
// Separate metric: tool_use right after a tool_result with no text block (#1907 P3 / #1906 C)
//
// One counted event = one SEGMENT (the run of consecutive assistant records between two
// role=="user" records) that is opened by a user record holding a tool_result block and whose
// first text/tool_use content block (thinking and other blocks ignored) is a tool_use. The
// metric is separate from r007_missing / r008_missing and does not call the advisor.
// ════════════════════════════════════════════════════════════════

const HEADER_TEXT = '┌─ Agent: claude (default)\n[claude][fable] → Tool: Bash';

/** One assistant record carrying several content blocks (the splitter helper uses one each). */
function assistantRecord(blocks: object[]): string {
  return JSON.stringify({
    type: 'assistant',
    uuid: nextUuid(),
    parentUuid: null,
    isSidechain: false,
    message: { role: 'assistant', content: blocks },
  });
}

/** A bare-string user record flagged api-request-blob (shape-matches a boundary, must be ignored). */
function blobUserLine(text: string): string {
  return JSON.stringify({
    type: 'api-request-blob',
    hash: 'h-nt',
    message: { role: 'user', content: text },
  });
}

/** A meta line with no `.message` at all (progress/attachment style event). */
function metaLine(): string {
  return JSON.stringify({ type: 'progress', uuid: nextUuid(), data: { note: 'meta' } });
}

/** Top-level role/content shape (NOT the real schema): must not be treated as a conversation line. */
function topLevelAssistantLine(blocks: object[]): string {
  return JSON.stringify({ type: 'assistant', role: 'assistant', content: blocks });
}

const toolUse = (id: string): object => ({ type: 'tool_use', id, name: 'Bash', input: {} });
const thinking: object = { type: 'thinking', thinking: 'x', signature: 's' };
const textBlock = (text: string): object => ({ type: 'text', text });

describe('count-r007-r008.sh — tool_use after tool_result with no text (separate metric)', () => {
  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'count-r007-r008-notext-'));
  });

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true });
  });

  async function measure(name: string, lines: string[]): Promise<Record<string, number>> {
    const r = await runCounter([await writeTranscript(name, lines), '--json']);
    expect(r.exitCode).toBe(0);
    return JSON.parse(r.stdout.trim());
  }

  const FIELD = 'tool_use_after_tool_result_no_text';

  it('POSITIVE: tool_result -> assistant record that is only a tool_use is counted once', async () => {
    const parsed = await measure('pos', [
      ...userTurn('go'),
      ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a')]),
      ...toolResultLine('a'),
      ...assistantTurn([toolUse('b')]),
    ]);
    expect(parsed[FIELD]).toBe(1);
    // existing fields are untouched by the new metric: same values the pre-change script gave
    // for this transcript (measured with the HEAD copy of the script, turns 1 / r007 0 / r008 1)
    expect(parsed.turns).toBe(1);
    expect(parsed.r007_missing).toBe(0);
    expect(parsed.r008_missing).toBe(1);
  });

  it('NEGATIVE text-first: tool_result -> text then tool_use is not counted', async () => {
    const parsed = await measure('neg-text', [
      ...userTurn('go'),
      ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a')]),
      ...toolResultLine('a'),
      ...assistantTurn([textBlock('[claude][fable] → Tool: Read'), toolUse('b')]),
    ]);
    expect(parsed[FIELD]).toBe(0);
  });

  it('NEGATIVE plain-prompt: a plain user prompt followed by a bare tool_use is not counted', async () => {
    const parsed = await measure('neg-prompt', [
      ...userTurn('go'),
      ...assistantTurn([toolUse('a')]),
    ]);
    expect(parsed[FIELD]).toBe(0);
  });

  it('thinking-skipped: tool_result -> thinking -> tool_use is counted (thinking is not text)', async () => {
    const parsed = await measure('thinking', [
      ...userTurn('go'),
      ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a')]),
      ...toolResultLine('a'),
      ...assistantTurn([thinking, toolUse('b')]),
    ]);
    expect(parsed[FIELD]).toBe(1);
  });

  // A text block counts only when `.text` is a string with a non-whitespace character (#1910
  // item 4). turns / r007_missing / r008_missing are pinned to the values the HEAD script gave
  // for the SAME transcripts before the change (the advisor is not touched by that change).
  const opening = (): string[] => [
    ...userTurn('go'),
    ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a')]),
    ...toolResultLine('a'),
  ];

  it('POSITIVE empty text: tool_result -> text("") -> tool_use is counted (empty text is absent)', async () => {
    const parsed = await measure('empty-text', [
      ...opening(),
      ...assistantTurn([textBlock('')]),
      ...assistantTurn([toolUse('b')]),
    ]);
    expect(parsed[FIELD]).toBe(1);
    expect(parsed.turns).toBe(1);
    expect(parsed.r007_missing).toBe(0);
    expect(parsed.r008_missing).toBe(1);
  });

  it('POSITIVE whitespace-only text is absent too (interpretation: no marker can be in it)', async () => {
    const parsed = await measure('ws-text', [
      ...opening(),
      ...assistantTurn([textBlock('  \n ')]),
      ...assistantTurn([toolUse('b')]),
    ]);
    expect(parsed[FIELD]).toBe(1);
    expect(parsed.turns).toBe(1);
    expect(parsed.r007_missing).toBe(0);
    expect(parsed.r008_missing).toBe(1);
  });

  it('POSITIVE same record: [text(""), tool_use] in one record is counted', async () => {
    const parsed = await measure('same-record-empty', [
      ...opening(),
      assistantRecord([textBlock(''), toolUse('b')]),
    ]);
    expect(parsed[FIELD]).toBe(1);
    expect(parsed.turns).toBe(1);
    expect(parsed.r007_missing).toBe(0);
    expect(parsed.r008_missing).toBe(1);
  });

  it('POSITIVE text block without a .text key is absent', async () => {
    const parsed = await measure('no-text-key', [
      ...opening(),
      ...assistantTurn([{ type: 'text' }]),
      ...assistantTurn([toolUse('b')]),
    ]);
    expect(parsed[FIELD]).toBe(1);
    expect(parsed.turns).toBe(1);
    expect(parsed.r007_missing).toBe(0);
    expect(parsed.r008_missing).toBe(1);
  });

  // R0-1 L7: the `type == "string"` guard. Without it jq raises on `test()` of a non-string and the
  // script exits non-zero; with it the block is absent like an empty text.
  for (const [label, nonString] of [
    ['number', 5],
    ['true', true],
    ['array', ['x']],
    ['object', { a: 1 }],
  ] as const) {
    it(`POSITIVE non-string .text (${label}) is absent: counted once, exit 0`, async () => {
      const parsed = await measure(`non-string-${label}`, [
        ...opening(),
        ...assistantTurn([{ type: 'text', text: nonString }]),
        ...assistantTurn([toolUse('b')]),
      ]);
      expect(parsed[FIELD]).toBe(1);
    });
  }

  it('NEGATIVE non-empty text after the tool_result is still not counted', async () => {
    const parsed = await measure('nonempty-control', [
      ...opening(),
      ...assistantTurn([textBlock('[claude][fable] → Tool: Read')]),
      ...assistantTurn([toolUse('b')]),
    ]);
    expect(parsed[FIELD]).toBe(0);
    expect(parsed.turns).toBe(1);
    expect(parsed.r007_missing).toBe(0);
    expect(parsed.r008_missing).toBe(0);
  });

  it('NEGATIVE empty block first, then non-empty text: the non-empty text decides (not counted)', async () => {
    const parsed = await measure('empty-then-text', [
      ...opening(),
      ...assistantTurn([textBlock('')]),
      ...assistantTurn([textBlock('[claude][fable] → Tool: Read')]),
      ...assistantTurn([toolUse('b')]),
    ]);
    expect(parsed[FIELD]).toBe(0);
    expect(parsed.turns).toBe(1);
    expect(parsed.r007_missing).toBe(0);
    expect(parsed.r008_missing).toBe(0);
  });

  it('script keeps the non-whitespace conjunct on text blocks (source pin)', async () => {
    const src = await Bun.file(SCRIPT).text();
    expect(src).toContain('test("\\\\S")');
  });

  it('split-record: text in an earlier record of the same segment suppresses the event', async () => {
    const parsed = await measure('split', [
      ...userTurn('go'),
      ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a')]),
      ...toolResultLine('a'),
      // three separate records: thinking, text, tool_use (one content block per JSONL line)
      ...assistantTurn([thinking]),
      ...assistantTurn([textBlock('[claude][fable] → Tool: Read')]),
      ...assistantTurn([toolUse('b')]),
    ]);
    expect(parsed[FIELD]).toBe(0);
  });

  it('same-record order: [text, tool_use] in one record is not counted, [thinking, tool_use] is', async () => {
    const textFirst = await measure('same-record-text', [
      ...userTurn('go'),
      ...toolResultLine('x'),
      assistantRecord([textBlock('hello'), toolUse('b')]),
    ]);
    const thinkingFirst = await measure('same-record-thinking', [
      ...userTurn('go'),
      ...toolResultLine('x'),
      assistantRecord([thinking, toolUse('b')]),
    ]);
    expect(textFirst[FIELD]).toBe(0);
    expect(thinkingFirst[FIELD]).toBe(1);
  });

  it('parallel tool_use / parallel tool_results: one segment is one event', async () => {
    const parsed = await measure('parallel', [
      ...userTurn('go'),
      ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a'), toolUse('b')]),
      ...toolResultLine('a'),
      ...toolResultLine('b'),
      ...assistantTurn([toolUse('c'), toolUse('d')]),
    ]);
    expect(parsed[FIELD]).toBe(1);
  });

  it('prompt-after-tool_result: the segment opened by a later plain prompt is not counted', async () => {
    const parsed = await measure('prompt-reset', [
      ...userTurn('go'),
      ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a')]),
      ...toolResultLine('a'),
      ...userTurn('interrupt with a new prompt'),
      ...assistantTurn([toolUse('b')]),
    ]);
    expect(parsed[FIELD]).toBe(0);
  });

  it('mixed user record: [text, tool_result] opens a tool_result segment', async () => {
    const mixed = JSON.stringify({
      type: 'user',
      uuid: nextUuid(),
      isSidechain: false,
      message: {
        role: 'user',
        content: [
          { type: 'text', text: 'note' },
          { type: 'tool_result', tool_use_id: 'a', content: 'ok' },
        ],
      },
    });
    const parsed = await measure('mixed', [
      ...userTurn('go'),
      ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a')]),
      mixed,
      ...assistantTurn([toolUse('b')]),
    ]);
    expect(parsed[FIELD]).toBe(1);
  });

  it('role-filter: lines without .message.role never count and never break a segment', async () => {
    const topLevel = await measure('top-level-role', [
      ...userTurn('go'),
      ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a')]),
      ...toolResultLine('a'),
      topLevelAssistantLine([toolUse('b')]),
    ]);
    const withMeta = await measure('meta-between', [
      ...userTurn('go'),
      ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a')]),
      ...toolResultLine('a'),
      metaLine(),
      ...assistantTurn([toolUse('b')]),
    ]);
    expect(topLevel[FIELD]).toBe(0);
    expect(withMeta[FIELD]).toBe(1);
  });

  it('sidechain / api-request-blob records are ignored (not counted, do not reset the segment)', async () => {
    const sidechainEvent = await measure('sidechain-event', [
      ...userTurn('go'),
      ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a')]),
      ...sidechainUserTurn('sub prompt'),
      ...sidechainAssistantTurn([toolUse('sub')]),
      ...toolResultLine('a'),
    ]);
    const blobBetween = await measure('blob-between', [
      ...userTurn('go'),
      ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a')]),
      ...toolResultLine('a'),
      blobUserLine('request copy'),
      ...assistantTurn([toolUse('b')]),
    ]);
    const sidechainUserBetween = await measure('sidechain-user-between', [
      ...userTurn('go'),
      ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a')]),
      ...toolResultLine('a'),
      ...sidechainUserTurn('sub prompt'),
      ...assistantTurn([toolUse('b')]),
    ]);
    expect(sidechainEvent[FIELD]).toBe(0);
    expect(blobBetween[FIELD]).toBe(1);
    expect(sidechainUserBetween[FIELD]).toBe(1);
  });

  it('prints the metric in the human-readable output too', async () => {
    const path = await writeTranscript('human', [
      ...userTurn('go'),
      ...assistantTurn([textBlock(HEADER_TEXT), toolUse('a')]),
      ...toolResultLine('a'),
      ...assistantTurn([toolUse('b')]),
    ]);
    const r = await runCounter([path]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('tool_use after tool_result, no text: 1');
    expect(r.stdout).toContain('R007 header missing: 0');
    expect(r.stdout).toContain('R008 prefix missing: 1');
  });
});

describe('count-r007-r008.sh — text-less turns (#1950) and notification sub-count (#1954)', () => {
  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'count-r007-r008-textless-'));
  });

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true });
  });

  async function measure(name: string, lines: string[]): Promise<Record<string, number>> {
    const r = await runCounter([await writeTranscript(name, lines), '--json']);
    expect(r.exitCode).toBe(0);
    return JSON.parse(r.stdout.trim());
  }

  const NOTIF = '<task-notification><task-id>a1</task-id></task-notification>';
  const toolOnly = (id: string) =>
    assistantTurn([{ type: 'tool_use', id, name: 'Read', input: {} }]);

  it('POSITIVE: a text-less turn counts as r007_textless and NOT as r007_missing', async () => {
    const p = await measure('tl-pos', [...userTurn('go'), ...toolOnly('a')]);
    expect(p.r007_textless).toBe(1);
    expect(p.r007_missing).toBe(0);
    expect(p.r007_textless_after_notification).toBe(0);
  });

  it('NEGATIVE: a turn with a header counts 0 text-less', async () => {
    const p = await measure('tl-neg', [
      ...userTurn('go'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n[claude][opus] → Tool: Read' },
        { type: 'tool_use', id: 'a', name: 'Read', input: {} },
      ]),
    ]);
    expect(p.r007_textless).toBe(0);
    expect(p.r007_missing).toBe(0);
  });

  it('NEGATIVE: text without a header is r007_missing only, not r007_textless', async () => {
    const p = await measure('tl-mixed', [
      ...userTurn('go'),
      ...assistantTurn([
        { type: 'text', text: 'Sure.\n[claude][opus] → Tool: Read' },
        { type: 'tool_use', id: 'a', name: 'Read', input: {} },
      ]),
    ]);
    expect(p.r007_missing).toBe(1);
    expect(p.r007_textless).toBe(0);
  });

  it('POSITIVE: empty first text block + header-less prose counts r007_textless only (#1959)', async () => {
    const p = await measure('tl-empty-first', [
      ...userTurn('go'),
      ...assistantTurn([
        { type: 'text', text: '' },
        { type: 'text', text: 'prose without header' },
        { type: 'tool_use', id: 'a', name: 'Read', input: {} },
      ]),
    ]);
    expect(p.r007_textless).toBe(1);
    expect(p.r007_missing).toBe(0);
  });

  it('NEGATIVE: empty first text block + header block counts 0 text-less (#1959)', async () => {
    for (const [name, text] of [
      ['full', '┌─ Agent: claude (default)\n[claude][opus] → Tool: Read'],
      ['short', '[claude] reading\n[claude][opus] → Tool: Read'],
    ] as const) {
      const p = await measure(`tl-empty-first-neg-${name}`, [
        ...userTurn('go'),
        ...assistantTurn([
          { type: 'text', text: '' },
          { type: 'text', text },
          { type: 'tool_use', id: 'a', name: 'Read', input: {} },
        ]),
      ]);
      expect(p.r007_textless).toBe(0);
      expect(p.r007_missing).toBe(0);
    }
  });

  it('POSITIVE: text-less turn right after a task-notification boundary is also counted in the sub-count', async () => {
    const p = await measure('tl-notif', [
      ...userTurn('go'),
      ...assistantTurn([
        { type: 'text', text: '┌─ Agent: claude (default)\n[claude][opus] → Tool: Agent' },
        { type: 'tool_use', id: 'a', name: 'Agent', input: {} },
      ]),
      ...userTurn(NOTIF),
      ...toolOnly('b'),
    ]);
    expect(p.r007_textless).toBe(1);
    expect(p.r007_textless_after_notification).toBe(1);
  });

  it('NEGATIVE: text-less turn after a plain prompt is not in the sub-count; a notification quoted mid-string is not a notification', async () => {
    const plain = await measure('tl-plain', [...userTurn('go'), ...toolOnly('a')]);
    expect(plain.r007_textless).toBe(1);
    expect(plain.r007_textless_after_notification).toBe(0);

    const quoted = await measure('tl-quoted', [
      ...userTurn(`This session is being continued. It quoted ${NOTIF} earlier.`),
      ...toolOnly('b'),
    ]);
    expect(quoted.r007_textless).toBe(1);
    expect(quoted.r007_textless_after_notification).toBe(0);
  });

  it('prints both metrics in the human-readable output', async () => {
    const path = await writeTranscript('tl-human', [...userTurn(NOTIF), ...toolOnly('a')]);
    const r = await runCounter([path]);
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('R007 unverifiable (text-less turns): 1');
    expect(r.stdout).toContain('of which after a notification:     1');
  });
});

describe('count-r007-r008.sh — unverifiable R008 calls and installed location (#2137)', () => {
  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'count-r007-r008-2137-'));
  });

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true });
  });

  /** One response: one record per block, all with the same `.message.id`. */
  const response = (id: string, blocks: object[]): string[] =>
    assistantTurn(blocks).map((line) => {
      const record = JSON.parse(line);
      record.message.id = id;
      return JSON.stringify(record);
    });
  const tool = (name: string): object => ({ type: 'tool_use', id: `t-${name}`, name, input: {} });
  const HEADER = { type: 'text', text: '┌─ Agent: claude (default)' };
  /** Turn 1: one miss next to two calls that cannot be checked. Turn 2: one more of those. */
  const mixed = (): string[] => [
    ...userTurn('go'),
    ...response('m1', [HEADER, tool('Grep')]),
    ...toolResultLine('t-Grep'),
    ...response('m2', [tool('Bash'), tool('Edit')]),
    ...userTurn('next'),
    ...response('m3', [tool('Read')]),
  ];
  const EXPECTED = {
    turns: 2,
    r007_missing: 0,
    r008_missing: 1,
    tool_use_after_tool_result_no_text: 1,
    r007_textless: 1,
    r007_textless_after_notification: 0,
    r008_unverifiable: 3,
    turns_not_judged: 0,
  };

  it('counts calls of text-less responses apart from r008_missing, summed over turns', async () => {
    const path = await writeTranscript('unv', mixed());
    const json = await runCounter([path, '--json']);
    expect(json.exitCode).toBe(0);
    expect(JSON.parse(json.stdout.trim())).toEqual(EXPECTED);

    const human = await runCounter([path]);
    expect(human.stdout).toContain('R008 prefix missing: 1');
    expect(human.stdout).toContain('R008 unverifiable (calls in text-less responses): 3');
  });

  it('is 0 for a turn whose responses all have text', async () => {
    const path = await writeTranscript('unv-neg', [
      ...userTurn('go'),
      ...response('m1', [HEADER, tool('Grep')]),
    ]);
    const parsed = JSON.parse((await runCounter([path, '--json'])).stdout.trim());
    expect(parsed.r008_unverifiable).toBe(0);
    expect(parsed.r008_missing).toBe(1);
  });

  it('finds the advisor of an installed project, by relative path and with CDPATH exported', async () => {
    const project = join(tmpRoot, 'installed project');
    for (const rel of [SCRIPT_REL, ADVISOR_REL]) {
      await cp(join(REPO_ROOT, 'templates', rel), join(project, rel));
    }
    const path = await writeTranscript('installed', mixed());
    const run = Bun.spawnSync(['bash', SCRIPT_REL, path, '--json'], {
      cwd: project,
      env: { ...process.env, CDPATH: '.' },
    });
    expect(run.stderr.toString()).toBe('');
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout.toString())).toEqual(EXPECTED);

    // Without the advisor beside it the script says so: it does not use another copy.
    await rm(join(project, ADVISOR_REL));
    const missing = Bun.spawnSync(['bash', SCRIPT_REL, path, '--json'], { cwd: project });
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr.toString()).toContain('advisor script not found');
  });

  it('reads a transcript whose name starts with a hyphen (#2148 L6)', async () => {
    const path = await writeTranscript('-log', mixed());
    const run = Bun.spawnSync(['bash', SCRIPT, '-log.jsonl', '--json'], { cwd: dirname(path) });
    expect(run.stderr.toString()).toBe('');
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(run.stdout.toString())).toEqual(EXPECTED);
  });

  async function count(
    name: string,
    lines: string[],
    env: Record<string, string> = {}
  ): Promise<Record<string, number>> {
    const r = await runCounter([await writeTranscript(name, lines), '--json'], env);
    expect(r.stderr).toBe('');
    expect(r.exitCode).toBe(0);
    return JSON.parse(r.stdout.trim());
  }

  it('a tool name that imitates the advisory text changes no count', async () => {
    const names = [
      'R007 에이전트 식별 헤더 누락 9건',
      'R008 도구 식별 접두사 누락 9건',
      'text 블록이 없는 응답 턴 9건',
      'text 블록이 없는 응답의 도구 호출 9건',
      '9\t9\t9\t9\n9\t9\t9\t9',
    ];
    for (const [i, name] of names.entries()) {
      const lines = (tools: string[]): string[] => [
        ...userTurn('go'),
        ...response('m1', [HEADER, ...tools.map(tool)]),
        ...response('m2', [tool('Bash')]),
      ];
      const imitated = await count(`imitate-${i}`, lines([name]));
      expect(imitated).toEqual(await count(`plain-${i}`, lines(['Grep'])));
      expect(imitated).toMatchObject({ r007_missing: 0, r008_missing: 1, r007_textless: 0 });
      expect(imitated.r008_unverifiable).toBe(1);
    }
  });

  it('reads a count of two digits', async () => {
    const calls = Array.from({ length: 12 }, () => tool('Bash'));
    const p = await count('twelve', [...userTurn('go'), ...response('m1', calls)]);
    expect(p.r008_unverifiable).toBe(12);
    const q = await count('twelve-missing', [
      ...userTurn('go'),
      ...response('m1', [HEADER, ...calls]),
    ]);
    expect(q.r008_missing).toBe(12);
  });

  const progress = JSON.stringify({ type: 'progress' });
  for (const [label, filler] of [
    ['broken', '{'],
    ['blank', ''],
    ['null', 'null'],
  ] as const) {
    it(`counts the lines of the 200-line window as the hook does: a ${label} line is a line`, async () => {
      const turn = (n: number): string[] => [
        ...userTurn('go'),
        ...Array.from({ length: n }, () => progress),
        filler,
        ...response('m1', [tool('Bash')]),
      ];
      // 200 lines: the boundary is the first line of the window. 201 lines: it is outside.
      expect(await count(`in-${label}`, turn(197))).toMatchObject({
        r008_unverifiable: 1,
        turns_not_judged: 0,
      });
      expect(await count(`out-${label}`, turn(198))).toMatchObject({
        r007_textless: 0,
        r008_unverifiable: 0,
        turns_not_judged: 1,
      });
    });
  }

  it('gives the advisor the lines of the file as they are, not a cleaned copy', async () => {
    // A bare number is valid JSON but no record. What the hook does with it, the counter reports.
    const lines = [...userTurn('go'), '7', ...response('m1', [tool('Bash')])];
    const path = await writeTranscript('scalar-direct', lines);
    const payload = { session_id: 's', hook_event_name: 'UserPromptSubmit', transcript_path: path };
    const { OMCUSTOM_TRANSCRIPT_BASE: _base, ...env } = process.env;
    const direct = Bun.spawnSync(['bash', ADVISOR], {
      stdin: Buffer.from(JSON.stringify(payload)),
      env: { ...env, OMCUSTOM_R007_COUNTS: 'on' },
    }).stdout.toString();
    const judged = direct === '' ? 0 : 1;
    expect(await count('scalar', lines)).toMatchObject({
      turns: 1,
      r008_unverifiable: judged,
      turns_not_judged: 1 - judged,
    });
  });

  it('exits non-zero when no line is a JSON object', async () => {
    const r = await runCounter([await writeTranscript('no-record', ['{', '', '7']), '--json']);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain('no parseable JSON records');
  });

  it('does not count a turn as judged because blank lines end the transcript', async () => {
    const announced = {
      type: 'text',
      text: '┌─ Agent: claude (default)\n[claude][opus] → Tool: Bash',
    };
    const lines = [
      ...userTurn('go'),
      ...response('m1', [announced]),
      ...Array.from({ length: 210 }, () => '{}'),
      ...response('m2', [{ type: 'text', text: 'next' }, tool('Bash')]),
    ];
    for (const tail of [['{}'], [''], ['', '', '']]) {
      expect(await count('tail', [...lines, ...tail])).toMatchObject({
        r007_missing: 0,
        r008_missing: 0,
        turns_not_judged: 1,
      });
    }
  });

  it('works in every legal temporary folder', async () => {
    for (const name of ['a\\b', 'a\tb', 'a\nb', 'a b%s', "a'b"]) {
      const folder = join(tmpRoot, name);
      await mkdir(folder);
      expect([name, await count('folder', mixed(), { TMPDIR: folder })]).toEqual([name, EXPECTED]);
      expect(await readdir(folder)).toEqual([]);
    }
  });

  it('reads a user record whose content is null, false, a number or an object', async () => {
    for (const content of [null, false, 7, {}]) {
      const odd = JSON.stringify({ type: 'user', message: { role: 'user', content } });
      const p = await count('odd-content', [
        ...userTurn('go'),
        ...response('m1', [HEADER, tool('Grep')]),
        odd,
        ...response('m2', [tool('Bash')]),
      ]);
      expect(p).toMatchObject({
        turns: 2,
        r008_missing: 1,
        r008_unverifiable: 1,
        r007_textless_after_notification: 0,
      });
    }
  });

  it('reads the text of a long line whole, and a last line with or without a newline', async () => {
    // U+3000 is white space, a broken one is not: a text of it alone carries no marker.
    for (const offset of [4092, 4093, 4094, 4095]) {
      const build = (pad: string): object => ({
        type: 'assistant',
        cwd: pad,
        message: { role: 'assistant', id: 'm2', content: [{ type: 'text', text: '\u3000' }] },
      });
      const pad = 'x'.repeat(offset - JSON.stringify(build('')).indexOf('\u3000'));
      const line = JSON.stringify(build(pad));
      expect(line.indexOf('\u3000')).toBe(offset);
      const p = await count('border', [
        ...userTurn('go'),
        ...response('m1', [HEADER, tool('Grep')]),
        ...toolResultLine('t-Grep'),
        line,
        ...response('m2', [tool('Bash')]),
      ]);
      expect([offset, p.tool_use_after_tool_result_no_text]).toEqual([offset, 1]);
    }
    const path = join(tmpRoot, 'no-newline.jsonl');
    await writeFile(path, mixed().join('\n'));
    expect(JSON.parse((await runCounter([path, '--json'])).stdout)).toEqual(EXPECTED);
  });

  it('says how many turns could not be judged; the other turns still count', async () => {
    const long = Array.from({ length: 210 }, () => progress);
    const lines = [...mixed(), ...userTurn('long'), ...long, ...response('m4', [tool('Read')])];
    const path = await writeTranscript('long', lines);
    expect(await count('long', lines)).toEqual({ ...EXPECTED, turns: 3, turns_not_judged: 1 });
    expect((await runCounter([path])).stdout).toContain('turns not judged by the advisor: 1');
  });

  it('does not depend on the OMCUSTOM_* variables of the session', async () => {
    const src = await Bun.file(ADVISOR).text();
    const names = new Set([...src.matchAll(/\$\{(OMCUSTOM_[A-Z0-9_]+)/g)].map((m) => m[1]));
    // A new variable of the advisor makes this test fail until the counting script handles it.
    expect([...names].sort()).toEqual([
      'OMCUSTOM_R007_ADVISOR',
      'OMCUSTOM_R007_COUNTS',
      'OMCUSTOM_R007_MARKER_DIR',
      'OMCUSTOM_R008_REVERSE',
      'OMCUSTOM_TRANSCRIPT_BASE',
    ]);
    const empty = join(tmpRoot, 'empty');
    await mkdir(empty);
    for (const [name, value] of [
      ['OMCUSTOM_R007_ADVISOR', 'off'],
      ['OMCUSTOM_R007_COUNTS', 'off'],
      ['OMCUSTOM_R007_MARKER_DIR', empty],
      ['OMCUSTOM_R008_REVERSE', 'on'],
      ['OMCUSTOM_TRANSCRIPT_BASE', empty],
    ]) {
      expect(await count('env', mixed(), { [name]: value })).toEqual(EXPECTED);
    }
    expect(await readdir(empty)).toEqual([]);
  });

  it('refuses an advisor without the counts mode, and one that gives something else', async () => {
    const project = join(tmpRoot, 'old');
    await cp(SCRIPT, join(project, SCRIPT_REL));
    await mkdir(join(project, '.claude', 'hooks', 'scripts'), { recursive: true });
    const path = await writeTranscript('old', mixed());
    const run = (): { exitCode: number; stdout: string; stderr: string } => {
      const r = Bun.spawnSync(['bash', SCRIPT_REL, path, '--json'], { cwd: project });
      return { exitCode: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
    };
    await writeFile(join(project, ADVISOR_REL), 'exit 0\n');
    expect(run()).toMatchObject({ exitCode: 1, stdout: '' });
    expect(run().stderr).toContain('older than this script');

    await writeFile(join(project, ADVISOR_REL), '# OMCUSTOM_R007_COUNTS\necho "1 2 3"\n');
    expect(run()).toMatchObject({ exitCode: 1, stdout: '' });
    expect(run().stderr).toContain('gave no counts for turn 1');
  });
});

describe('count-r007-r008.sh — one 200-line window per turn (#2143)', () => {
  beforeEach(() => {
    tmpRoot = mkdtempSync(join(tmpdir(), 'count-r007-r008-window-'));
  });

  afterEach(async () => {
    await rm(tmpRoot, { recursive: true, force: true });
  });

  /**
   * An advisor that keeps a copy of each file it is handed and the number of `count*` files that lie
   * in the work folder at that moment. It names OMCUSTOM_R007_COUNTS so that the script accepts it.
   */
  const RECORDER = [
    '#!/usr/bin/env bash',
    '# OMCUSTOM_R007_COUNTS',
    'sid=$(sed -n \'s/.*"session_id":"\\([^"]*\\)".*/\\1/p\')',
    'n=$(($(command ls "$SEEN" | grep -c "^given-") + 1))',
    'command cp "$OMCUSTOM_TRANSCRIPT_BASE/$sid.jsonl" "$SEEN/given-$n"',
    'command ls "$OMCUSTOM_TRANSCRIPT_BASE" | grep -c "^count" > "$SEEN/files-$n"',
    "printf '0\\t0\\t0\\t0\\n'",
    '',
  ].join('\n');

  /** Lines a text tool could damage: NUL, bytes that are no UTF-8, CR, multibyte, blank, broken. */
  const ODD: Buffer[] = [
    Buffer.from('a\0b\0'),
    Buffer.from([0xff, 0xfe, 0xc3]),
    Buffer.from('cr\r'),
    Buffer.from('┌─ 한글 → \u3000'),
    Buffer.from(''),
    Buffer.from('{'),
  ];

  /** Turns of exactly these many lines: a boundary, filler lines with their number, one tool call. */
  function turnsOf(sizes: number[]): { lines: Buffer[]; ends: number[] } {
    const lines: Buffer[] = [];
    const ends: number[] = [];
    for (const size of sizes) {
      lines.push(Buffer.from(userTurn(`turn ${ends.length}`)[0]));
      for (let i = 0; i < size - 2; i += 1) {
        lines.push(ODD[i] ?? Buffer.from(JSON.stringify({ type: 'progress', line: lines.length })));
      }
      lines.push(Buffer.from(assistantTurn([toolUse(`w${ends.length}`)])[0]));
      ends.push(lines.length);
    }
    return { lines, ends };
  }

  const joined = (lines: Buffer[], newlineAtEnd: boolean): Buffer => {
    const bytes = Buffer.concat(lines.flatMap((l) => [l, Buffer.from('\n')]));
    return newlineAtEnd ? bytes : bytes.subarray(0, bytes.length - 1);
  };

  for (const newlineAtEnd of [true, false]) {
    it(`hands the advisor the last 200 lines of each turn byte for byte, final newline: ${newlineAtEnd}`, async () => {
      // Turn ends at lines 3, 199, 399, 600, 850 and 1100: windows of 3, 199 and 200 lines.
      const { lines, ends } = turnsOf([3, 196, 200, 201, 250, 250]);
      const transcript = join(tmpRoot, 'windows.jsonl');
      await writeFile(transcript, joined(lines, newlineAtEnd));

      const project = join(tmpRoot, 'project');
      await cp(SCRIPT, join(project, SCRIPT_REL));
      await mkdir(join(project, '.claude', 'hooks', 'scripts'), { recursive: true });
      await writeFile(join(project, ADVISOR_REL), RECORDER);
      const seen = join(tmpRoot, 'seen');
      await mkdir(seen);

      const run = Bun.spawnSync(['bash', SCRIPT_REL, transcript, '--json'], {
        cwd: project,
        env: { ...process.env, SEEN: seen },
      });
      expect(run.stderr.toString()).toBe('');
      expect(run.exitCode).toBe(0);
      expect(JSON.parse(run.stdout.toString()).turns).toBe(ends.length);

      for (const [i, end] of ends.entries()) {
        const window = lines.slice(Math.max(0, end - 200), end);
        const expected = joined(window, newlineAtEnd || end < lines.length);
        const given = await readFile(join(seen, `given-${i + 1}`));
        // The size first: it names the failure without printing the whole window.
        expect([i, given.length]).toEqual([i, expected.length]);
        expect([i, given.equals(expected)]).toEqual([i, true]);
      }
      // One window file at a time, not one per turn.
      for (const i of ends.keys()) {
        expect((await readFile(join(seen, `files-${i + 1}`), 'utf8')).trim()).toBe('1');
      }
    });
  }

  /** Puts a script of the given name in front of PATH; it may call the real program as `$REAL`. */
  async function shim(name: string, body: string): Promise<Record<string, string>> {
    const bin = join(tmpRoot, `bin-${name}`);
    await mkdir(bin);
    const real = Bun.which(name) ?? name;
    await writeFile(join(bin, name), `#!/usr/bin/env bash\nREAL='${real}'\n${body}\n`, {
      mode: 0o755,
    });
    return { PATH: `${bin}:${process.env.PATH ?? ''}` };
  }

  const twoTurns = async (): Promise<string> =>
    writeTranscript('two', [
      ...userTurn('first'),
      ...assistantTurn([toolUse('a')]),
      ...userTurn('second'),
      ...assistantTurn([toolUse('b')]),
    ]);

  for (const [label, name, body, message] of [
    [
      'jq stops after part of the transcript',
      'jq',
      'for a in "$@"; do case "$a" in *two.jsonl) "$REAL" "$@" | head -n 2; exit 5 ;; esac; done\nexec "$REAL" "$@"',
      'jq could not read the transcript',
    ],
    [
      'the offsets of the lines stop early',
      'grep',
      'if [ "$1 $2" = "-a -b" ]; then "$REAL" "$@" | head -n 1; exit 0; fi\nexec "$REAL" "$@"',
      'could not find the lines of every turn',
    ],
    [
      'the copy of a window comes out short',
      'head',
      'if [ $# = 2 ] && [ "$1" = -c ]; then exec "$REAL" -c "$(($2 - 1))"; fi\nexec "$REAL" "$@"',
      'could not copy the lines of turn 1',
    ],
  ] as const) {
    it(`gives no counts and fails when ${label}`, async () => {
      const path = await twoTurns();
      const r = await runCounter([path, '--json'], await shim(name, body));
      expect(r.stdout).toBe('');
      expect(r.stderr).toContain(message);
      expect(r.exitCode).toBe(1);
    });
  }
});
