import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * CTX% rendering of .claude/statusline.sh (#2026).
 *
 * Claude Code 2.1.336 documents `context_window.used_percentage` as the only
 * context-usage field the status line should read; the script no longer
 * special-cases the legacy `context_window.used` / `context_window.total` pair.
 *
 * Isolation notes (observed in statusline.sh):
 * - Every run gets OMCUSTOM_STATE_DIR = a per-test sandbox (#2048), so nothing below
 *   reaches the real per-user state directory.
 * - The script writes no `.claude-cost-*` file any more: the cost bridge went with the session
 *   cost cap hook, its only reader. The cost itself is still shown.
 * - The script writes `<state dir>/statusline-pr-${project_name}` only when it finds a git
 *   branch (`${current_dir}/.git/HEAD`) and `gh` exists. The fixture directory is a
 *   fresh mkdtemp dir that is not a git repo, so no branch is found, `gh` is never
 *   called, and no network access happens. The PR-cache name is still removed by
 *   exact name after each test as a guard.
 */

const scriptPath = resolve(import.meta.dir, '../../..', '.claude/statusline.sh');

const ESC = '\u001b';
const RESET = `${ESC}[0m`;
const GREEN = `${ESC}[0;32m`;
const YELLOW = `${ESC}[0;33m`;
const RED = `${ESC}[0;31m`;

let projectDir: string;
let projectName: string;
let prCacheFile: string;
let debugFile: string;
let stateDir: string;

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined) {
      env[key] = value;
    }
  }
  delete env.NO_COLOR;
  delete env.BASH_ENV;
  delete env.STATUSLINE_DEBUG;
  delete env.STATUSLINE_EXTRA_PROVIDERS;
  env.TERM = 'xterm-256color';
  env.OMCUSTOM_STATE_DIR = stateDir;
  return env;
}

function run(contextWindow?: Record<string, unknown>): string {
  const payload: Record<string, unknown> = {
    model: { display_name: 'claude-sonnet-5-5' },
    workspace: { current_dir: projectDir },
    cost: { total_cost_usd: 0 },
  };
  if (contextWindow !== undefined) {
    payload.context_window = contextWindow;
  }
  const result = spawnSync('bash', [scriptPath], {
    input: JSON.stringify(payload),
    env: childEnv(),
    encoding: 'utf8',
  });
  expect(result.status).toBe(0);
  return result.stdout;
}

beforeEach(() => {
  projectDir = mkdtempSync(join(tmpdir(), 'omcustom-statusline-ctx-'));
  projectName = projectDir.split('/').at(-1) ?? '';
  expect(projectName).toStartWith('omcustom-statusline-ctx-');
  stateDir = mkdtempSync(join(tmpdir(), 'omcustom-statusline-ctx-state-'));
  prCacheFile = `${stateDir}/statusline-pr-${projectName}`;
  // statusline.sh appends here (the `STATUSLINE_DEBUG` state_append right after
  // `# END omcustom-state-io`, #2040) only when STATUSLINE_DEBUG is set (unset in childEnv).
  debugFile = `${stateDir}/.claude-statusline-debug-${process.pid}.jsonl`;
});

afterEach(() => {
  // STATUSLINE_DEBUG is unset for the child, so the debug file must never appear.
  expect(existsSync(debugFile)).toBe(false);
  // Only the exact names this test can have produced are removed.
  rmSync(debugFile, { force: true });
  rmSync(prCacheFile, { force: true });
  rmSync(projectDir, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

describe('statusline.sh CTX% (#2026)', () => {
  test('shows the session cost and writes no cost file', () => {
    const output = run({ used_percentage: 50 });
    expect(output).toContain('CTX:50%');
    expect(output).toContain('$0.00');
    expect(readdirSync(stateDir).filter((name) => name.startsWith('.claude-cost'))).toEqual([]);
  });

  test('does not touch the network or the PR cache for a non-git directory', () => {
    run({ used_percentage: 10 });
    expect(existsSync(join(projectDir, '.git'))).toBe(false);
    expect(existsSync(prCacheFile)).toBe(false);
  });

  test('a polluted parent env (STATUSLINE_DEBUG, STATUSLINE_EXTRA_PROVIDERS) does not reach the child', () => {
    const savedDebug = process.env.STATUSLINE_DEBUG;
    const savedProviders = process.env.STATUSLINE_EXTRA_PROVIDERS;
    process.env.STATUSLINE_DEBUG = '1';
    process.env.STATUSLINE_EXTRA_PROVIDERS = '/nonexistent/provider.sh';
    try {
      const output = run({ used_percentage: 10 });
      expect(output).toContain('CTX:10%');
      expect(output.split('\n').filter((line) => line !== '')).toHaveLength(1);
      expect(existsSync(debugFile)).toBe(false);
    } finally {
      if (savedDebug === undefined) {
        delete process.env.STATUSLINE_DEBUG;
      } else {
        process.env.STATUSLINE_DEBUG = savedDebug;
      }
      if (savedProviders === undefined) {
        delete process.env.STATUSLINE_EXTRA_PROVIDERS;
      } else {
        process.env.STATUSLINE_EXTRA_PROVIDERS = savedProviders;
      }
    }
  });

  test('positive: used_percentage 50 renders CTX:50% in green', () => {
    const output = run({ used_percentage: 50, context_window_size: 200000 });
    expect(output).toContain('CTX:50%');
    expect(output).toContain(`${GREEN}CTX:50%${RESET}`);
  });

  test('negative: no context_window renders CTX:0%', () => {
    const output = run();
    expect(output).toContain('CTX:0%');
    expect(output).toContain(`${GREEN}CTX:0%${RESET}`);
  });

  test('legacy: used/total without used_percentage is no longer special-cased (CTX:0%)', () => {
    const output = run({ used: 90, total: 100 });
    expect(output).toContain('CTX:0%');
    expect(output).not.toContain('CTX:90%');
  });

  test('used_percentage wins over a conflicting legacy used/total pair', () => {
    const output = run({ used_percentage: 50, used: 90, total: 100 });
    expect(output).toContain('CTX:50%');
    expect(output).not.toContain('CTX:90%');
  });

  test('fractional used_percentage is truncated to an integer', () => {
    const output = run({ used_percentage: 42.9 });
    expect(output).toContain('CTX:42%');
  });

  test('thresholds: 59 green, 60 yellow, 79 yellow, 80 red', () => {
    expect(run({ used_percentage: 59 })).toContain(`${GREEN}CTX:59%${RESET}`);
    expect(run({ used_percentage: 60 })).toContain(`${YELLOW}CTX:60%${RESET}`);
    expect(run({ used_percentage: 79 })).toContain(`${YELLOW}CTX:79%${RESET}`);
    expect(run({ used_percentage: 80 })).toContain(`${RED}CTX:80%${RESET}`);
  });
});
