/**
 * #2085: the fallback transcript directory of r007-r008-drift-advisor.sh and session-reflection.sh
 * is computed from `${CLAUDE_PROJECT_DIR:-$PWD}` (every character outside [A-Za-z0-9-] becomes
 * `-`) instead of one developer's hardcoded project slug.
 * #2094: the R008 advisory asks for the prefixes of every call in the message, before the first one.
 *
 * Every run gets its own HOME, state dir and marker dir under one mkdtemp sandbox.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../../..');
const SCRIPTS_DIR = join(ROOT, 'templates/.claude/hooks/scripts');
const ADVISOR = join(SCRIPTS_DIR, 'r007-r008-drift-advisor.sh');
const REFLECTION = join(SCRIPTS_DIR, 'session-reflection.sh');

interface ScriptResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

let sandbox: string;
let home: string;
let stateDir: string;

beforeEach(async () => {
  // realpath: bash derives PWD from getcwd, which resolves the symlinked macOS temp dir.
  sandbox = realpathSync(await mkdtemp(join(tmpdir(), 'omcc-slug-2085-')));
  home = join(sandbox, 'home');
  stateDir = join(sandbox, 'state');
  await mkdir(home, { recursive: true });
  await mkdir(stateDir, { recursive: true, mode: 0o700 });
});

afterEach(async () => {
  await waitForWorkers();
  await rm(sandbox, { recursive: true, force: true });
});

/** The naming rule of `~/.claude/projects/<slug>`. */
function slugOf(projectDir: string): string {
  return projectDir.replace(/[^A-Za-z0-9-]/g, '-');
}

/** Process env without the variables that would steer the hooks away from the fallback path. */
function hookEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key === 'CLAUDE_PROJECT_DIR' || key.startsWith('OMCUSTOM_')) continue;
    env[key] = value;
  }
  return {
    ...env,
    HOME: home,
    OMCUSTOM_STATE_DIR: stateDir,
    OMCUSTOM_R007_MARKER_DIR: stateDir,
    ...extra,
  };
}

function runScript(
  script: string,
  stdinJson: string,
  env: NodeJS.ProcessEnv,
  cwd: string = sandbox
): Promise<ScriptResult> {
  return new Promise((done) => {
    const child = spawn('bash', [script], { env, cwd });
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

function pendingWorkers(): string[] {
  return existsSync(stateDir)
    ? readdirSync(stateDir).filter((n) => n.startsWith('.claude-reflection-worker-'))
    : [];
}

async function waitForWorkers(timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline && pendingWorkers().length > 0) {
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** One assistant turn without the R007 header and with one unprefixed tool call. */
function transcript(
  blocks: object[] = [
    { type: 'text', text: 'No header here.' },
    { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} },
  ]
): string {
  const lines = blocks.map((block, i) =>
    JSON.stringify({
      type: 'assistant',
      uuid: `uuid-2085-${i}`,
      isSidechain: false,
      message: { role: 'assistant', content: [block] },
    })
  );
  return `${lines.join('\n')}\n`;
}

async function putTranscript(slug: string, sessionId: string): Promise<void> {
  const dir = join(home, '.claude', 'projects', slug);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${sessionId}.jsonl`), transcript());
}

function context(stdout: string): string {
  if (stdout.trim() === '') return '';
  return (
    (JSON.parse(stdout) as { hookSpecificOutput?: { additionalContext?: string } })
      .hookSpecificOutput?.additionalContext ?? ''
  );
}

// The stdin shapes r007-r008-drift-advisor.test.ts records (no transcript_path).
const promptInput = (sessionId: string): string =>
  JSON.stringify({ session_id: sessionId, prompt: 'Hello', hook_event_name: 'UserPromptSubmit' });
const postToolUseInput = (sessionId: string): string =>
  JSON.stringify({ session_id: sessionId, hook_event_name: 'PostToolUse' });
const stopInput = (sessionId: string): string =>
  JSON.stringify({ session_id: sessionId, stop_reason: 'end_turn' });

const PROJECT_NAMES: ReadonlyArray<readonly [string, string]> = [
  ['plain', 'my-project'],
  ['underscore, dot and space', '_Book_k8s.v2 demo'],
  ['non-ASCII, one dash per character', '한글-프로젝트'],
];

describe('r007-r008-drift-advisor.sh — fallback transcript path (#2085)', () => {
  for (const [label, name] of PROJECT_NAMES) {
    for (const locale of ['C', 'en_US.UTF-8']) {
      it(`reads the slug of CLAUDE_PROJECT_DIR: ${label}, LC_ALL=${locale}`, async () => {
        const project = join(sandbox, name);
        await mkdir(project, { recursive: true });
        await putTranscript(slugOf(project), 'sid-a');

        const r = await runScript(
          ADVISOR,
          promptInput('sid-a'),
          hookEnv({ CLAUDE_PROJECT_DIR: project, LC_ALL: locale })
        );

        expect(r.exitCode).toBe(0);
        expect(context(r.stdout)).toContain('[R007/R008 Advisory]');
      });
    }
  }

  it('falls back to PWD when CLAUDE_PROJECT_DIR is unset (PostToolUse shape)', async () => {
    const project = join(sandbox, 'pwd_project.x');
    await mkdir(project, { recursive: true });
    await putTranscript(slugOf(project), 'sid-b');

    const r = await runScript(ADVISOR, postToolUseInput('sid-b'), hookEnv(), project);

    expect(r.exitCode).toBe(0);
    expect(context(r.stdout)).toContain('[R007/R008 Advisory]');
  });

  it('stays silent when the transcript sits under another project slug', async () => {
    const project = join(sandbox, 'mine');
    await mkdir(project, { recursive: true });
    await putTranscript(slugOf(join(sandbox, 'other')), 'sid-c');

    const r = await runScript(
      ADVISOR,
      promptInput('sid-c'),
      hookEnv({ CLAUDE_PROJECT_DIR: project })
    );

    expect(r.exitCode).toBe(0);
    expect(r.stdout).toBe('');
  });

  it('keeps OMCUSTOM_TRANSCRIPT_BASE ahead of the computed path', async () => {
    const base = join(sandbox, 'override');
    await mkdir(base);
    await writeFile(join(base, 'sid-d.jsonl'), transcript());

    const r = await runScript(
      ADVISOR,
      promptInput('sid-d'),
      hookEnv({ OMCUSTOM_TRANSCRIPT_BASE: base })
    );

    expect(context(r.stdout)).toContain('[R007/R008 Advisory]');
  });
});

describe('session-reflection.sh — default transcript directory (#2085)', () => {
  async function run(
    sessionId: string,
    env: Record<string, string>,
    cwd?: string
  ): Promise<string> {
    const projectRoot = join(sandbox, 'reflect-out');
    await mkdir(projectRoot, { recursive: true });
    const r = await runScript(
      REFLECTION,
      stopInput(sessionId),
      hookEnv({ OMCUSTOM_PROJECT_ROOT: projectRoot, ...env }),
      cwd
    );
    expect(r.exitCode).toBe(0);
    await waitForWorkers();
    const dir = join(projectRoot, '.claude', 'outputs', 'reflections');
    if (!existsSync(dir)) return '';
    return readdirSync(dir)
      .map((n) => readFileSync(join(dir, n), 'utf-8'))
      .join('');
  }

  it('analyses the transcript under the slug of CLAUDE_PROJECT_DIR', async () => {
    const project = join(sandbox, '_my.app');
    await mkdir(project);
    await putTranscript(slugOf(project), 'sid-e');

    const log = await run('sid-e', { CLAUDE_PROJECT_DIR: project });

    expect(log).toContain('R007');
  });

  it('falls back to PWD when CLAUDE_PROJECT_DIR is unset', async () => {
    const project = join(sandbox, 'cwd_only');
    await mkdir(project);
    await putTranscript(slugOf(project), 'sid-f');

    const log = await run('sid-f', {}, project);

    expect(log).toContain('R007');
  });

  it('writes nothing when only another project has the transcript', async () => {
    const project = join(sandbox, 'mine');
    await mkdir(project);
    await putTranscript(slugOf(join(sandbox, 'other')), 'sid-g');

    const log = await run('sid-g', { CLAUDE_PROJECT_DIR: project });

    expect(log).toBe('');
  });

  it('keeps OMCUSTOM_TRANSCRIPT_BASE ahead of the computed path', async () => {
    const base = join(sandbox, 'override');
    await mkdir(base);
    await writeFile(join(base, 'sid-h.jsonl'), transcript());

    const log = await run('sid-h', { OMCUSTOM_TRANSCRIPT_BASE: base });

    expect(log).toContain('R007');
  });
});

describe('no developer home path in the hooks (#2085)', () => {
  for (const name of ['r007-r008-drift-advisor.sh', 'session-reflection.sh']) {
    for (const dir of [SCRIPTS_DIR, join(ROOT, '.claude/hooks/scripts')]) {
      it(`${join(dir, name).slice(ROOT.length + 1)} has no project-slug literal`, () => {
        const source = readFileSync(join(dir, name), 'utf-8');
        expect(source).not.toMatch(/-(Users|home)-[A-Za-z0-9_]+-/);
        expect(source).not.toMatch(/\/(Users|home)\/[a-z]/);
      });
    }
  }
});

describe('r007-r008-drift-advisor.sh — advisory covers the whole message (#2094)', () => {
  async function advisory(sessionId: string, blocks?: object[]): Promise<string> {
    const base = join(sandbox, 'wording');
    await mkdir(base, { recursive: true });
    await writeFile(join(base, `${sessionId}.jsonl`), transcript(blocks));
    const r = await runScript(
      ADVISOR,
      promptInput(sessionId),
      hookEnv({ OMCUSTOM_TRANSCRIPT_BASE: base })
    );
    return context(r.stdout);
  }

  it('R007 + R008: asks for every call of this message, listed before the first call', async () => {
    const text = await advisory('sid-w1');
    expect(text).toContain('이번 메시지에서 호출할 모든 도구');
    expect(text).toContain('첫 호출 전에');
    // The counting phrases that scripts/count-r007-r008.sh and older tests read are unchanged.
    expect(text).toContain('R007 에이전트 식별 헤더 누락 1건');
    expect(text).toContain('R008 도구 식별 접두사 누락 1건');
  });

  it('R008 only: asks for every call of this message, listed before the first call', async () => {
    const text = await advisory('sid-w2', [
      { type: 'text', text: '[claude] running' },
      { type: 'tool_use', id: 'toolu_2', name: 'Read', input: {} },
    ]);
    expect(text).not.toContain('R007 에이전트');
    expect(text).toContain('R008 도구 식별 접두사 누락 1건');
    expect(text).toContain('이번 메시지에서 호출할 모든 도구');
    expect(text).toContain('첫 호출 전에');
  });
});
