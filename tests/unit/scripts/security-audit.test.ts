import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// ---------------------------------------------------------------------------
// #2016: the audit step of .github/workflows/security-audit.yml lives in
// .github/scripts/security-audit.sh so it can be tested. These tests run the real
// script with stub `bun` / `sleep` executables placed first on PATH:
//   - the `bun` stub replays queued responses (resp-N / rc-N, last one repeats)
//     and appends one line per call to `calls.log`
//   - the `sleep` stub records its argument and returns immediately
// Processes are spawned with Bun.spawnSync and an explicit env.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const SCRIPT_PATH = join(REPO_ROOT, '.github/scripts/security-audit.sh');
const WORKFLOW_PATH = join(REPO_ROOT, '.github/workflows/security-audit.yml');
const IGNORE_ID = 'GHSA-587h-7wmj-h5pm';
const ESC = String.fromCharCode(27);

const BUN_STUB = `#!/usr/bin/env bash
dir="$STUB_DIR"
n=$(( $(wc -l < "$dir/calls.log" 2>/dev/null || echo 0) + 1 ))
printf '%s\\n' "$*" >> "$dir/calls.log"
[ -f "$dir/resp-$n" ] || n=$(ls "$dir"/resp-* | sed 's/.*resp-//' | sort -n | tail -1)
cat "$dir/resp-$n"
exit "$(cat "$dir/rc-$n")"
`;

const SLEEP_STUB = `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$STUB_DIR/sleeps.log"
`;

interface StubResponse {
  output: string;
  rc: number;
}

interface RunResult {
  exitCode: number;
  stdout: string;
  bunCalls: string[];
  sleeps: string[];
}

let stubDir: string;

function readLines(file: string): string[] {
  try {
    return readFileSync(join(stubDir, file), 'utf-8').split('\n').filter(Boolean);
  } catch {
    return [];
  }
}

function runAudit(responses: StubResponse[]): RunResult {
  for (const [index, response] of responses.entries()) {
    writeFileSync(join(stubDir, `resp-${index + 1}`), `${response.output}\n`);
    writeFileSync(join(stubDir, `rc-${index + 1}`), String(response.rc));
  }
  const proc = Bun.spawnSync(['bash', SCRIPT_PATH], {
    cwd: REPO_ROOT,
    env: { ...process.env, PATH: `${stubDir}:${process.env.PATH ?? ''}`, STUB_DIR: stubDir },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  return {
    exitCode: proc.exitCode ?? -1,
    stdout: proc.stdout.toString() + proc.stderr.toString(),
    bunCalls: readLines('calls.log'),
    sleeps: readLines('sleeps.log'),
  };
}

beforeEach(() => {
  stubDir = mkdtempSync(join(tmpdir(), 'security-audit-test-'));
  writeFileSync(join(stubDir, 'bun'), BUN_STUB);
  writeFileSync(join(stubDir, 'sleep'), SLEEP_STUB);
  chmodSync(join(stubDir, 'bun'), 0o755);
  chmodSync(join(stubDir, 'sleep'), 0o755);
});

afterEach(() => {
  rmSync(stubDir, { recursive: true, force: true });
});

describe('.github/scripts/security-audit.sh', () => {
  test('exits 0 after one attempt when bun audit succeeds', () => {
    const result = runAudit([{ output: 'No vulnerabilities found', rc: 0 }]);
    expect(result.exitCode).toBe(0);
    expect(result.bunCalls).toHaveLength(1);
    expect(result.sleeps).toHaveLength(0);
  });

  test('passes the audit level and ignore list to bun audit', () => {
    const result = runAudit([{ output: 'No vulnerabilities found', rc: 0 }]);
    expect(result.bunCalls[0]).toBe(`audit --audit-level=high --ignore=${IGNORE_ID}`);
  });

  test('exits 1 after a single attempt when vulnerabilities are reported', () => {
    const result = runAudit([
      { output: 'lodash  high\n2 vulnerabilities (1 high, 1 moderate)', rc: 1 },
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.bunCalls).toHaveLength(1);
    expect(result.sleeps).toHaveLength(0);
    expect(result.stdout).toContain('::error::Security vulnerabilities found.');
  });

  test('detects vulnerabilities through ANSI colour codes', () => {
    const colored = `${ESC}[31m2${ESC}[0m${ESC}[1m vulnerabilities${ESC}[0m (1 high)`;
    // Guard the fixture: without stripping, "N vulnerabilities (" would not match.
    expect(colored.includes('2 vulnerabilities (')).toBe(false);
    const result = runAudit([{ output: colored, rc: 1 }]);
    expect(result.exitCode).toBe(1);
    expect(result.bunCalls).toHaveLength(1);
    expect(result.stdout).toContain('::error::Security vulnerabilities found.');
  });

  test('retries three times on "audit request failed" then exits 1', () => {
    const result = runAudit([{ output: 'error: audit request failed', rc: 1 }]);
    expect(result.exitCode).toBe(1);
    expect(result.bunCalls).toHaveLength(3);
    expect(result.sleeps).toEqual(['10', '20']);
    expect(result.stdout).toContain('::warning::Audit request failed (attempt 1/3)');
    expect(result.stdout).toContain('::warning::Audit request failed (attempt 3/3)');
    expect(result.stdout).toContain('::error::Audit request failed after 3 attempts');
  });

  test('exits 0 when a failed request is followed by a successful one', () => {
    const result = runAudit([
      { output: 'error: audit request failed (status 500)', rc: 1 },
      { output: 'No vulnerabilities found', rc: 0 },
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.bunCalls).toHaveLength(2);
    expect(result.sleeps).toEqual(['10']);
  });

  test('exits 1 without retrying on an unknown error', () => {
    const result = runAudit([{ output: 'error: something unexpected', rc: 3 }]);
    expect(result.exitCode).toBe(1);
    expect(result.bunCalls).toHaveLength(1);
    expect(result.sleeps).toHaveLength(0);
    expect(result.stdout).toContain(
      '::error::Security audit did not complete (exit 3); no audit result.'
    );
  });

  test('exits 0 on the bun 1.4.2 success output', () => {
    const result = runAudit([
      {
        output:
          'bun audit v1.4.2 (744846f84)\nNo vulnerabilities found (checked 556 packages, 8 below --audit-level=high, 1 ignored) [199.00ms]',
        rc: 0,
      },
    ]);
    expect(result.exitCode).toBe(0);
    expect(result.bunCalls).toHaveLength(1);
  });

  test('bun 1.4.2 "did not answer the audit request; skipped" with rc 0 retries then exits 1', () => {
    const result = runAudit([
      {
        output: 'bun audit v1.4.2\nwarn: registry did not answer the audit request; skipped',
        rc: 0,
      },
    ]);
    expect(result.exitCode).toBe(1);
    expect(result.bunCalls).toHaveLength(3);
    expect(result.sleeps).toEqual(['10', '20']);
    expect(result.stdout).toContain('::error::Audit request failed after 3 attempts');
  });

  test('exits 1 when rc 0 output has no completion evidence', () => {
    const result = runAudit([{ output: 'bun audit v1.4.2', rc: 0 }]);
    expect(result.exitCode).toBe(1);
    expect(result.bunCalls).toHaveLength(1);
    expect(result.stdout).toContain('exited 0 without an audit result');
  });

  test('the ignore ID appears in the script', () => {
    expect(readFileSync(SCRIPT_PATH, 'utf-8')).toContain(`--ignore=${IGNORE_ID}`);
  });
});

// ---------------------------------------------------------------------------
// WORKFLOW-CALL ASSERTIONS.
// They require the workflow's audit step to be `run: bash .github/scripts/security-audit.sh`
// with the inline body (including the ignore ID) gone.
// ---------------------------------------------------------------------------
describe('security-audit.yml wiring', () => {
  const workflow = readFileSync(WORKFLOW_PATH, 'utf-8');

  test('the workflow audit step calls the script', () => {
    expect(workflow).toContain('run: bash .github/scripts/security-audit.sh');
  });

  test('the ignore ID lives only in the script, not in the workflow', () => {
    expect(workflow).not.toContain(IGNORE_ID);
  });
});
