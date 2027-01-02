import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { AUTO_DEV_TREES, readAutoDev } from '../../helpers/auto-dev.js';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

// ---------------------------------------------------------------------------
// Tier-1 checks for the canonical ci-coverage-floor block in auto-dev (#2049).
// verify-build item 6 runs the lines between the markers as written (no substitution, no
// de-indent) from the repository root. The block must count EVERY `THRESHOLD=` line of the
// `Run tests with coverage and check threshold` step of the `test` job in
// .github/workflows/ci.yml, print the value when there is exactly one and it is all digits,
// and otherwise exit 3 with one HALT line on stderr. A project without this gate (no ci.yml, or
// neither the step nor any assignment) gets exit 4 with one N/A line (#2148 K14). Fixtures live in mkdtemp directories
// removed in afterAll; processes run via Bun.spawnSync.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');

const BEGIN_MARK = '# BEGIN ci-coverage-floor (ONE Bash call)';
const END_MARK = '# END ci-coverage-floor';
const CI_REL = '.github/workflows/ci.yml';
const HALT_PREFIX = '[verify-build] HALT: ';
const SPAWN_TIMEOUT_MS = 25_000;
const TEST_TIMEOUT_MS = 30000;

// Mutation A: count only numeric assignments (the pre-advisory form).
const COUNT_FRAGMENT = 'step && /^[[:space:]]*THRESHOLD=/ {';
const COUNT_NUMERIC_ONLY = 'step && /^[[:space:]]*THRESHOLD=[0-9]+[[:space:]]*$/ {';
// Mutation B: drop the all-digits check of the single value.
const DIGIT_FRAGMENT = 'n != 1 || v !~ /^[0-9]+$/';
const DIGIT_DROPPED = 'n != 1';

function readText(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
}

function countOf(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

/** Lines strictly between the markers, as written; null when a marker is not unique. */
function rawBlock(text: string): string | null {
  const lines = text.split('\n');
  const begins = lines.filter((l) => l.includes(BEGIN_MARK)).length;
  const ends = lines.filter((l) => l.includes(END_MARK)).length;
  if (begins !== 1 || ends !== 1) {
    return null;
  }
  const begin = lines.findIndex((l) => l.includes(BEGIN_MARK));
  const end = lines.findIndex((l) => l.includes(END_MARK));
  return end > begin ? `${lines.slice(begin + 1, end).join('\n')}\n` : null;
}

const RAW = rawBlock(readAutoDev('.claude'));
const BLOCK = RAW ?? '';

const created: string[] = [];

afterAll(() => {
  for (const dir of created) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function childEnv(): Record<string, string> {
  return defined(envWithoutGit({ alsoDrop: ['BASH_ENV', 'ENV', 'SHELLOPTS', 'BASHOPTS'] }));
}

/** A scratch root whose .github/workflows/ci.yml holds `ciText` (null: no ci.yml at all). */
function rootWith(ciText: string | null): string {
  const root = mkdtempSync(join(tmpdir(), 'omcc-ci-floor-'));
  created.push(root);
  if (ciText !== null) {
    mkdirSync(join(root, '.github', 'workflows'), { recursive: true });
    writeFileSync(join(root, CI_REL), ciText);
  }
  return root;
}

interface Shell {
  name: string;
  bin: string;
  argv: (script: string) => string[];
}

const SHELLS: Shell[] = [
  { name: 'bash', bin: 'bash', argv: (s) => ['bash', '-c', s] },
  { name: 'zsh -f', bin: 'zsh', argv: (s) => ['zsh', '-f', '-c', s] },
];

interface Outcome {
  code: number | null;
  stdout: string;
  stderr: string;
}

function run(sh: Shell, block: string, cwd: string): Outcome {
  const proc = Bun.spawnSync(sh.argv(block), {
    cwd,
    env: childEnv(),
    timeout: SPAWN_TIMEOUT_MS,
    killSignal: 'SIGKILL',
  });
  // SIGKILL, so that a block that hangs cannot choose an exit code: it is a failure in every test
  expect(proc.signalCode ?? null).toBeNull();
  return { code: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

function expectHalt(r: Outcome, n: number): void {
  expect(r.code).toBe(3);
  expect(r.stdout).toBe('');
  expect(r.stderr.startsWith(`${HALT_PREFIX}${n} THRESHOLD= assignments`)).toBe(true);
  expect(r.stderr.trimEnd().split('\n')).toHaveLength(1);
}

// The real ci.yml, and variants of it with the single numeric assignment line replaced.
const REAL_CI = readText(CI_REL);
const ASSIGN_RE = /^( *)THRESHOLD=(\d+)[ \t]*$/gm;
const REAL_MATCHES = [...REAL_CI.matchAll(ASSIGN_RE)];
const REAL_LINE = REAL_MATCHES[0]?.[0] ?? '';
const INDENT = REAL_MATCHES[0]?.[1] ?? '';
const REAL_VALUE = REAL_MATCHES[0]?.[2] ?? '';

function variant(replacement: string[]): string {
  return REAL_CI.replace(`${REAL_LINE}\n`, replacement.map((l) => `${l}\n`).join(''));
}

const EXPR = `${INDENT}THRESHOLD=\${CI_FLOOR:-95}`;
const NUMERIC = `${INDENT}THRESHOLD=98`;

// Synthetic scope fixture: assignments outside the test job's coverage step must be ignored.
const SCOPE_CI = `name: CI
on:
  push:
    branches: [develop]
jobs:
  other:
    runs-on: macos-latest
    steps:
      - name: Run tests with coverage and check threshold
        run: |
          THRESHOLD=70
  test:
    name: Test
    runs-on: macos-latest
    steps:
      - name: Install dependencies
        run: |
          bun install --frozen-lockfile
          THRESHOLD=50
      - name: Run tests with coverage and check threshold
        shell: bash
        run: |
          echo "THRESHOLD=$THRESHOLD"
          # THRESHOLD=10 in a comment
          THRESHOLD=98
          FUNC_OK=1
      - name: After coverage
        run: |
          THRESHOLD=60
  later:
    runs-on: macos-latest
    steps:
      - name: Run tests with coverage and check threshold
        run: |
          THRESHOLD=80
`;

// A project that uses the pipeline without this repository's coverage gate.
const GENERAL_CI = `name: CI
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - name: Test
        run: npm test
`;

describe('ci-coverage-floor block extraction (#2049)', () => {
  test('block is present once and runs one `command awk`', () => {
    expect(RAW).not.toBeNull();
    expect(countOf(BLOCK, "command awk '")).toBe(1);
    expect(BLOCK).toContain(CI_REL);
  });

  for (const rel of AUTO_DEV_TREES.slice(1)) {
    test(`${rel} carries a block byte-identical to ${AUTO_DEV_TREES[0]}`, () => {
      expect(rawBlock(readAutoDev(rel))).toBe(RAW);
    });
  }

  test('the real ci.yml holds exactly one numeric THRESHOLD= line (fixture precondition)', () => {
    expect(REAL_MATCHES).toHaveLength(1);
    expect(countOf(REAL_CI, `${REAL_LINE}\n`)).toBe(1);
  });
});

for (const sh of SHELLS) {
  const available = Bun.which(sh.bin) !== null;
  if (!available) {
    console.warn(`[ci-coverage-floor] ${sh.bin} not found on PATH: ${sh.name} skipped`);
  }
  describe.skipIf(!available)(`ci-coverage-floor block in ${sh.name}`, () => {
    test(
      'repository root: prints the ci.yml Test floor and exits 0',
      () => {
        const r = run(sh, BLOCK, REPO_ROOT);
        expect(r.stderr).toBe('');
        expect(r.code).toBe(0);
        expect(r.stdout).toBe(`${REAL_VALUE}\n`);
      },
      TEST_TIMEOUT_MS
    );

    test(
      'no assignment in the step -> HALT 0, rc 3',
      () => {
        expectHalt(run(sh, BLOCK, rootWith(variant([]))), 0);
      },
      TEST_TIMEOUT_MS
    );

    test(
      'two numeric assignments -> HALT 2, rc 3',
      () => {
        expectHalt(run(sh, BLOCK, rootWith(variant([NUMERIC, NUMERIC]))), 2);
      },
      TEST_TIMEOUT_MS
    );

    test(
      'numeric then the CI_FLOOR:-95 expansion -> HALT 2, rc 3',
      () => {
        expectHalt(run(sh, BLOCK, rootWith(variant([NUMERIC, EXPR]))), 2);
      },
      TEST_TIMEOUT_MS
    );

    test(
      'the CI_FLOOR:-95 expansion then numeric -> HALT 2, rc 3',
      () => {
        expectHalt(run(sh, BLOCK, rootWith(variant([EXPR, NUMERIC]))), 2);
      },
      TEST_TIMEOUT_MS
    );

    test(
      'single `THRESHOLD=98 # c` -> HALT 1 (value not all digits), rc 3',
      () => {
        expectHalt(run(sh, BLOCK, rootWith(variant([`${INDENT}THRESHOLD=98 # c`]))), 1);
      },
      TEST_TIMEOUT_MS
    );

    test(
      'single CI_FLOOR:-95 expansion -> HALT 1 (value not all digits), rc 3',
      () => {
        expectHalt(run(sh, BLOCK, rootWith(variant([EXPR]))), 1);
      },
      TEST_TIMEOUT_MS
    );

    test(
      'assignments outside the test job coverage step are ignored -> 98, rc 0',
      () => {
        const r = run(sh, BLOCK, rootWith(SCOPE_CI));
        expect(r.stderr).toBe('');
        expect(r.code).toBe(0);
        expect(r.stdout).toBe('98\n');
      },
      TEST_TIMEOUT_MS
    );

    test(
      'project without the gate: no ci.yml, or a general ci.yml -> N/A, rc 4, no value',
      () => {
        const other = [
          'MIN_THRESHOLD=80',
          'echo 1 # THRESHOLD= off',
          'echo "THRESHOLD=80"',
          'echo "example THRESHOLD=80"',
        ];
        const variants = other.map((command) => GENERAL_CI.replace('npm test', command));
        for (const ci of [null, GENERAL_CI, ...variants]) {
          const r = run(sh, BLOCK, rootWith(ci));
          expect(r.code).toBe(4);
          expect(r.stdout).toBe('');
          expect(r.stderr).toStartWith('[verify-build] N/A: ');
          expect(r.stderr.trimEnd().split('\n')).toHaveLength(1);
        }
      },
      TEST_TIMEOUT_MS
    );

    test(
      'a renamed step still halts while an assignment is left -> HALT 0, rc 3',
      () => {
        const step = 'Run tests with coverage and check threshold';
        expect(REAL_CI).toContain(step);
        expectHalt(run(sh, BLOCK, rootWith(REAL_CI.replaceAll(step, 'Run tests'))), 0);
      },
      TEST_TIMEOUT_MS
    );

    test(
      'a subfolder of the repository reads the same floor',
      () => {
        const r = run(sh, BLOCK, join(REPO_ROOT, 'tests'));
        expect([r.code, r.stdout]).toEqual([0, `${REAL_VALUE}\n`]);
      },
      TEST_TIMEOUT_MS
    );
  });
}

describe('ci-coverage-floor mutation proofs', () => {
  const bash = SHELLS[0] as Shell;

  test(
    'mutation A (numeric-only counting): the mixed fixtures are no longer HALT',
    () => {
      expect(countOf(BLOCK, COUNT_FRAGMENT)).toBe(1);
      const mutant = BLOCK.replace(COUNT_FRAGMENT, COUNT_NUMERIC_ONLY);
      expect(mutant).not.toBe(BLOCK);
      for (const lines of [
        [NUMERIC, EXPR],
        [EXPR, NUMERIC],
      ]) {
        const root = rootWith(variant(lines));
        expectHalt(run(bash, BLOCK, root), 2);
        const m = run(bash, mutant, root);
        expect(m.code).toBe(0);
        expect(m.stdout).toBe('98\n');
      }
    },
    TEST_TIMEOUT_MS
  );

  test(
    'mutation B (all-digits check dropped): `THRESHOLD=98 # c` is no longer HALT',
    () => {
      expect(countOf(BLOCK, DIGIT_FRAGMENT)).toBe(1);
      const mutant = BLOCK.replace(DIGIT_FRAGMENT, DIGIT_DROPPED);
      expect(mutant).not.toBe(BLOCK);
      const root = rootWith(variant([`${INDENT}THRESHOLD=98 # c`]));
      expectHalt(run(bash, BLOCK, root), 1);
      const m = run(bash, mutant, root);
      expect(m.code).toBe(0);
      expect(m.stdout).toBe('98 # c\n');
    },
    TEST_TIMEOUT_MS
  );
});
