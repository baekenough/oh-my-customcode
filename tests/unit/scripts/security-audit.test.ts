import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { silentUtf8Locale } from '../../helpers/silent-locale.js';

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

function runAudit(responses: StubResponse[], extra: Record<string, string> = {}): RunResult {
  for (const [index, response] of responses.entries()) {
    writeFileSync(join(stubDir, `resp-${index + 1}`), `${response.output}\n`);
    writeFileSync(join(stubDir, `rc-${index + 1}`), String(response.rc));
  }
  const proc = Bun.spawnSync(['bash', SCRIPT_PATH], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      PATH: `${stubDir}:${process.env.PATH ?? ''}`,
      STUB_DIR: stubDir,
      ...extra,
    },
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
    const colored = `${ESC}[31m2${ESC}[0m${ESC}[1m vulnerabilities${ESC}[0m (2 high)`;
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

  // #2146: bun 1.4.2 writes the singular for exactly one finding ("1 vulnerability (1 high)").
  const ONE = 'bun audit v1.4.2 (744846f84)\nlodash  <4.17.21\n\n1 vulnerability (1 high)';
  const coloured = (count: string, noun: string, severity = 'high'): string =>
    `${ESC}[31m${count}${ESC}[0m${ESC}[1m ${noun}${ESC}[0m (${count} ${severity})`;
  const FOUND = '::error::Security vulnerabilities found. Please update dependencies.';

  test.each([
    ['one finding', ONE],
    ['two findings', 'lodash  high\n2 vulnerabilities (2 high)'],
    ['one finding in ANSI colours', coloured('1', 'vulnerability')],
    ['two findings in ANSI colours', coloured('2', 'vulnerabilities')],
  ])('%s with exit 1: reported as found, exit 1, one attempt', (_name, output) => {
    const result = runAudit([{ output, rc: 1 }]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(FOUND);
    expect(result.stdout).not.toContain('did not complete');
    expect(result.bunCalls).toHaveLength(1);
    expect(result.sleeps).toHaveLength(0);
  });

  // Exit 0 of `bun audit --audit-level=high` means no finding at or above that level.
  test.each([
    ['none', 'No vulnerabilities found (checked 556 packages) [199.00ms]'],
    ['one lower-severity finding', '1 vulnerability (1 moderate)'],
    ['several lower-severity findings', '3 vulnerabilities (3 moderate)'],
    ['one, in ANSI colours', coloured('1', 'vulnerability', 'moderate')],
  ])('exit 0 with a completion line (%s): exit 0', (_name, output) => {
    const result = runAudit([{ output, rc: 0 }]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain('::error::');
    expect(result.bunCalls).toHaveLength(1);
  });

  // The words alone, without a count before them, are no audit result.
  test.each([
    ['vulnerability (database unavailable)'],
    ['error: cannot load vulnerabilities (timeout)'],
  ])('no count before the word (%s): fails closed with either exit code', (output) => {
    const zero = runAudit([{ output, rc: 0 }]);
    expect(zero.exitCode).toBe(1);
    expect(zero.stdout).toContain('exited 0 without an audit result');
    const one = runAudit([{ output, rc: 1 }]);
    expect(one.exitCode).toBe(1);
    expect(one.stdout).toContain('::error::Security audit did not complete (exit 1)');
  });

  test('a request failure next to a finding line is still a failed request', () => {
    const result = runAudit([{ output: `${ONE}\nerror: audit request failed`, rc: 1 }]);
    expect(result.exitCode).toBe(1);
    expect(result.sleeps).toEqual(['10', '20']);
    expect(result.stdout).toContain('::error::Audit request failed after 3 attempts');
  });

  // Completion evidence is a whole line: a cut-off line or a sentence with the words is none, and
  // exit 0 next to a high or critical summary is a contradiction. Q numbers are the rows of the
  // v2.0.51 verification; each is paired with a valid control.
  type Outcome = 'pass' | 'found' | 'no-result' | 'not-run' | 'incomplete' | 'contradiction';
  const MESSAGE: Record<Exclude<Outcome, 'pass'>, string> = {
    found: FOUND,
    'no-result': '::error::bun audit exited 0 without an audit result',
    'not-run': '::error::bun audit exited 0 but says the audit was skipped, aborted or not run',
    incomplete: '::error::Security audit did not complete',
    contradiction: '::error::bun audit exited 0 but its summary names high or critical',
  };
  const utf8 = silentUtf8Locale() ?? 'C';
  function judge(rc: number, output: string, outcome: Outcome): void {
    rmSync(join(stubDir, 'calls.log'), { force: true });
    const result = runAudit([{ output, rc }], { LC_ALL: utf8 });
    expect({ output, exit: result.exitCode }).toEqual({ output, exit: outcome === 'pass' ? 0 : 1 });
    const errors = result.stdout.split('\n').filter((line) => line.startsWith('::error::'));
    expect(errors).toHaveLength(outcome === 'pass' ? 0 : 1);
    if (outcome !== 'pass') {
      expect(errors[0]).toStartWith(MESSAGE[outcome]);
    }
    expect(result.bunCalls).toHaveLength(1);
  }

  const SAMPLE = 'example: 1 vulnerability (1 high) is sample output; audit not started';
  const CLEAN = 'No vulnerabilities found (checked 556 packages) [168.00ms]';
  const BELOW =
    'No vulnerabilities found (checked 556 packages, 2 below --audit-level=high) [176.00ms]';

  test.each<[string, [number, string, Outcome], [number, string, Outcome]]>([
    ['Q23', [0, '1 vulnerability (', 'no-result'], [0, '1 vulnerability (1 low)', 'pass']],
    ['Q24', [0, SAMPLE, 'not-run'], [0, '1 vulnerability (1 moderate)', 'pass']],
    [
      'Q25',
      [0, '4 vulnerabilities (2 low,', 'no-result'],
      [0, '4 vulnerabilities (2 low, 2 moderate)', 'pass'],
    ],
    [
      'Q26',
      [0, 'fixture: 2 vulnerabilities (2 high) expected in example', 'no-result'],
      [0, '2 vulnerabilities (1 moderate, 1 low)', 'pass'],
    ],
    ['Q27', [0, 'No vulnerabilities found (checked', 'no-result'], [0, CLEAN, 'pass']],
    [
      'Q28',
      [0, 'help: No vulnerabilities found is a possible message', 'no-result'],
      [0, BELOW, 'pass'],
    ],
    [
      'Q29',
      [0, '1 vulnerability (1 high)', 'contradiction'],
      [1, '1 vulnerability (1 high)', 'found'],
    ],
    ['Q31', [2, '1 vulnerability (', 'incomplete'], [2, '1 vulnerability (1 high)', 'found']],
    ['Q32', [2, SAMPLE, 'incomplete'], [1, '1 vulnerability (1 high)', 'found']],
    [
      'Q33',
      [7, '4 vulnerabilities (2 low,', 'incomplete'],
      [7, '4 vulnerabilities (2 low, 1 high, 1 critical)', 'found'],
    ],
    [
      'Q34',
      [0, `${ESC}[31m1${ESC}[0m vulnerability (1 hi`, 'no-result'],
      [0, coloured('1', 'vulnerability', 'low'), 'pass'],
    ],
    // U+2185 is inside [0-9] in bash 3.2 under en_US.UTF-8.
    ['Q35', [0, '\u2185 vulnerability (test)', 'no-result'], [0, CLEAN, 'pass']],
    [
      'Q35 as a whole line',
      [0, '\u2185 vulnerability (\u2185 low)', 'no-result'],
      [0, '1 vulnerability (1 low)', 'pass'],
    ],
  ])('%s: rejected, its valid control accepted', (_row, bad, control) => {
    judge(...bad);
    judge(...control);
  });

  test.each([
    ['critical among lower ones', '4 vulnerabilities (2 low, 1 high, 1 critical)'],
    ['critical alone', '1 vulnerability (1 critical)'],
    ['in ANSI colours', coloured('1', 'vulnerability')],
    ['after a success line', `${CLEAN}\n2 vulnerabilities (1 high, 1 low)`],
  ])('exit 0 with a summary naming high or critical (%s): contradiction', (_name, output) => {
    judge(0, output, 'contradiction');
  });

  // The tail in brackets may change without breaking the evidence.
  test.each([
    ['no tail', 'No vulnerabilities found'],
    ['one package', 'No vulnerabilities found (checked 1 package) [3ms]'],
    ['no packages', 'No vulnerabilities found (checked 0 packages) [2.00ms]'],
    [
      'below the level and ignored',
      'No vulnerabilities found (checked 4 packages, 2 below --audit-level=high, 1 ignored) [2.00ms]',
    ],
    ['ignored only', 'No vulnerabilities found (checked 4 packages, 1 ignored) [2.00ms]'],
    ['a slow answer', 'No vulnerabilities found (checked 1 package) [2.21s]'],
    ['CR and blanks at the end', `${CLEAN}  \r`],
    ['two severities', '2 vulnerabilities (1 moderate, 1 low)'],
    [
      'summary between other lines',
      'pkg  <1.0\n\n1 vulnerability (1 low)\n\nTo update: bun update',
    ],
  ])('accepted evidence line (%s): exit 0', (_name, output) => {
    judge(0, output, 'pass');
  });

  // Forms bun 1.4.2 printed against a local registry (#2146). Anything else is no completion:
  // other words in the brackets, another severity, counts that do not add up, or a line that says
  // the audit was skipped, aborted or not run.
  const SKIPPED_WARN =
    'warn: http://127.0.0.1:1 did not answer the audit request (ConnectionRefused); skipped @x/e';
  const NOT_FOUND_LINE = 'No vulnerabilities found';
  test.each<[string, string]>([
    ['A17', `Usage: bun audit\nExample output:\n${NOT_FOUND_LINE}\nHelp only. Audit not started.`],
    ['A18', 'Example output:\n2 vulnerabilities (1 moderate, 1 low)\nAudit was not run.'],
    ['A19', 'No vulnerabilities found (example only, audit skipped)'],
    ['A20', 'No vulnerabilities found [demo only]'],
    ['A21', '1 vulnerability (1 example)'],
    ['A22', '3 vulnerabilities (1 low)'],
    ['A23', '1 vulnerability (1 hig)'],
    ['A24', `warn: audit skipped because registry is offline\n${NOT_FOUND_LINE}`],
    ['A25', `${NOT_FOUND_LINE}\nerror: audit aborted before first request`],
    ['A35', '1 vulnerability (1 low) [example only, skipped]'],
    ['A37', `${ESC}[32m${CLEAN}${ESC}[0m\nwarn: audit was skipped for all packages`],
    ['a skipped counter', 'No vulnerabilities found (checked 1 package, 1 skipped) [3.00ms]'],
    ['an unknown counter', 'No vulnerabilities found (checked 1 package, 1 pending) [3.00ms]'],
    ['info as a severity', '1 vulnerability (1 info)'],
  ])('%s: exit 0 without a completion', (_row, output) => {
    const skipped = /audit.*(skipped|aborted|not run|not started)|(skipped|aborted).*audit/i;
    const result = runAudit([{ output, rc: 0 }]);
    expect(result.exitCode).toBe(1);
    expect(result.stdout).toContain(
      skipped.test(output)
        ? '::error::bun audit exited 0 but says the audit was skipped, aborted or not run'
        : '::error::bun audit exited 0 without an audit result'
    );
  });

  test.each<[string, number, string]>([
    ['A31', 23, '1 vulnerability (1 example)'],
    ['A32', 2, 'Example output:\n1 vulnerability (1 high)\nAudit was not run.'],
    ['counts that do not add up', 1, '3 vulnerabilities (1 high)'],
  ])('%s: a failed bun without a summary it can have printed did not complete', (_row, rc, output) => {
    judge(rc, output, 'incomplete');
  });

  // The same words in the real outputs they sit next to.
  test('a real partial answer is a failed request, and a finding next to "skipped" stays found', () => {
    const partial = runAudit([
      {
        output: `No vulnerabilities found (checked 1 package, 1 skipped) [3.00ms]\n${SKIPPED_WARN}`,
        rc: 0,
      },
    ]);
    expect(partial.exitCode).toBe(1);
    expect(partial.stdout).toContain('::error::Audit request failed after 3 attempts');
    rmSync(join(stubDir, 'calls.log'), { force: true });
    // An advisory title may hold such a word; the line does not speak of the audit.
    judge(
      1,
      'pkg: authorization check skipped\n  high: check not run\n1 vulnerability (1 high)',
      'found'
    );
  });

  // The layout bun 1.4.2 printed for a finding: advisory lines are indented, titles are free text.
  test('a real finding whose advisory title says "audit" and "skipped" stays found', () => {
    const output = [
      'bun audit v1.4.2 (744846f84)',
      '',
      'a@1.0.0',
      '  (direct dependency)',
      '  high: check skipped, audit aborted (<2.0.0) - https://github.com/advisories/GHSA-aaaa',
      '',
      '1 vulnerability (1 high)',
      '',
      '  bun audit fix           upgrade the vulnerable packages within their ranges',
    ].join('\n');
    judge(1, output, 'found');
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
