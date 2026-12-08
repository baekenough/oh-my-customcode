import { afterAll, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// ---------------------------------------------------------------------------
// Tier-1 checks for the canonical required-checks-verdict block in auto-dev.yaml (#2033).
// The block is extracted as written, de-indented, filled in (`<N>`, `<polls>`) and run in
// bash and `zsh -f` against a strict fake `gh` (any argv outside the two expected forms
// exits 99) and a fake `sleep`. No network, no real gh. Processes run via Bun.spawnSync so a
// leaked mock.module('node:child_process') cannot replace them.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');

const AUTO_DEV_COPIES = [
  '.claude/skills/pipeline/workflows/auto-dev.yaml',
  'templates/.claude/skills/pipeline/workflows/auto-dev.yaml',
  'workflows/auto-dev.yaml',
  'templates/workflows/auto-dev.yaml',
] as const;

const BEGIN_MARK = '# BEGIN required-checks-verdict (ONE Bash call)';
const END_MARK = '# END required-checks-verdict';
const PR = '2031';
const API_PATH = 'repos/{owner}/{repo}/branches/develop/protection/required_status_checks';
const JQ_EXPR = '.contexts | unique';
const MUTATED_FRAGMENT = '$got != $want or $p > 0';
const MUTANT_FRAGMENT = '$p > 0';
const UNEXPECTED = 'fake gh: unexpected argv';
const MISSING_FIXTURE = 'fake gh: missing fixture';
const ARG_SEP = '\u001f';

function readText(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
}

function countOf(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

function extractBlock(text: string): string {
  const lines = text.split('\n');
  expect(lines.filter((l) => l.includes(BEGIN_MARK))).toHaveLength(1);
  expect(lines.filter((l) => l.includes(END_MARK))).toHaveLength(1);
  const begin = lines.findIndex((l) => l.includes(BEGIN_MARK));
  const end = lines.findIndex((l) => l.includes(END_MARK));
  expect(begin).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(begin);
  const body = lines.slice(begin + 1, end);
  const indent = Math.min(
    ...body.filter((l) => l.trim() !== '').map((l) => l.match(/^ */)?.[0].length ?? 0)
  );
  return body.map((l) => l.slice(indent)).join('\n');
}

const BLOCK = extractBlock(readText(AUTO_DEV_COPIES[0]));

function assemble(block: string, polls: number, tail = ''): string {
  expect(countOf(block, '<N>')).toBe(1);
  expect(countOf(block, '<polls>')).toBe(1);
  return `${block.replace('<N>', PR).replace('<polls>', String(polls))}\n${tail}`;
}

interface Shell {
  name: string;
  bin: string;
  argv: string[];
}

const SHELLS: Shell[] = [
  { name: 'bash', bin: 'bash', argv: ['bash', '-s'] },
  { name: 'zsh -f', bin: 'zsh', argv: ['zsh', '-f', '-s'] },
];

function commandExists(bin: string): boolean {
  return Bun.spawnSync(['sh', '-c', 'command -v "$1"', 'sh', bin]).exitCode === 0;
}

function childEnv(extra: Record<string, string>): Record<string, string> {
  // Strip every inherited GIT_* (hooks export GIT_INDEX_FILE etc.) and shell startup hooks.
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (
      value === undefined ||
      key.startsWith('GIT_') ||
      key === 'BASH_ENV' ||
      key === 'ENV' ||
      key === 'SHELLOPTS' ||
      key === 'BASHOPTS'
    ) {
      continue;
    }
    env[key] = value;
  }
  return { ...env, ...extra };
}

type Entry = [bucket: string, name: string];

function checksJson(...entries: Entry[]): string {
  return `${JSON.stringify(entries.map(([bucket, name]) => ({ bucket, name })))}\n`;
}

function pollLine(i: number, polls: number, rc: number, body: string): string {
  return `poll ${i}/${polls} gh_rc=${rc} ${body}\n`;
}

const DEFAULT_PROTECTION = JSON.stringify({
  url: 'https://example.invalid/protection',
  strict: true,
  contexts: ['Test', 'Lint', 'Test', 'Typecheck'],
});

const PASS_ALL = checksJson(['pass', 'Lint'], ['pass', 'Test'], ['pass', 'Typecheck']);
const PENDING_LINT = checksJson(['pending', 'Lint'], ['pass', 'Test'], ['pass', 'Typecheck']);
const NO_CHECKS_TEXT = "no checks reported on the 'release/v2.0.34' branch\n";

const HALT_UNREADABLE = '[ci-check] HALT: required-check names unreadable';
const HALT_NOT_LIST = '[ci-check] HALT: required-check names are not a non-empty string list';

interface Scenario {
  id: string;
  polls: number;
  /** null = the protection endpoint answers 404. */
  protection: string | null;
  checks: Array<{ body: string; rc: number }>;
  tail?: string;
  /** Exit code of the whole shell run (the block runs in a subshell). */
  code: number;
  stdout: string;
  /** Required stderr prefix; '' means stderr must be empty. Otherwise exactly one line. */
  stderrPrefix: string;
  /** Expected number of `gh pr checks` calls. */
  calls: number;
  sleeps?: string[];
}

const SCENARIOS: Scenario[] = [
  {
    id: '1 all pass',
    polls: 3,
    protection: DEFAULT_PROTECTION,
    checks: [{ body: PASS_ALL, rc: 0 }],
    code: 0,
    stdout: pollLine(
      1,
      3,
      0,
      'PASS n=3/3 names_match=true pass=3 fail_or_cancel=0 pending=0 skipping='
    ),
    stderrPrefix: '',
    calls: 1,
  },
  {
    id: '2 one fail',
    polls: 3,
    protection: DEFAULT_PROTECTION,
    checks: [
      { body: checksJson(['pass', 'Lint'], ['fail', 'Test'], ['pass', 'Typecheck']), rc: 1 },
    ],
    code: 1,
    stdout: pollLine(
      1,
      3,
      1,
      'FAIL n=3/3 names_match=true pass=2 fail_or_cancel=1 pending=0 skipping='
    ),
    stderrPrefix: '',
    calls: 1,
  },
  {
    id: '3 one cancel',
    polls: 3,
    protection: DEFAULT_PROTECTION,
    checks: [
      { body: checksJson(['pass', 'Lint'], ['cancel', 'Test'], ['pass', 'Typecheck']), rc: 1 },
    ],
    code: 1,
    stdout: pollLine(
      1,
      3,
      1,
      'FAIL n=3/3 names_match=true pass=2 fail_or_cancel=1 pending=0 skipping='
    ),
    stderrPrefix: '',
    calls: 1,
  },
  {
    id: '4 one skipping',
    polls: 3,
    protection: DEFAULT_PROTECTION,
    checks: [
      { body: checksJson(['skipping', 'Lint'], ['pass', 'Test'], ['pass', 'Typecheck']), rc: 0 },
    ],
    code: 3,
    stdout: pollLine(
      1,
      3,
      0,
      'SKIPPED-REQUIRED n=3/3 names_match=true pass=2 fail_or_cancel=0 pending=0 skipping=Lint'
    ),
    stderrPrefix: '',
    calls: 1,
  },
  {
    id: '4b skipping + fail (fail wins)',
    polls: 3,
    protection: DEFAULT_PROTECTION,
    checks: [
      { body: checksJson(['skipping', 'Lint'], ['fail', 'Test'], ['pass', 'Typecheck']), rc: 1 },
    ],
    code: 1,
    stdout: pollLine(
      1,
      3,
      1,
      'FAIL n=3/3 names_match=true pass=1 fail_or_cancel=1 pending=0 skipping=Lint'
    ),
    stderrPrefix: '',
    calls: 1,
  },
  {
    id: '5 one pending, polls=1',
    polls: 1,
    protection: DEFAULT_PROTECTION,
    checks: [{ body: PENDING_LINT, rc: 8 }],
    code: 2,
    stdout: pollLine(
      1,
      1,
      8,
      'PENDING n=3/3 names_match=true pass=2 fail_or_cancel=0 pending=1 skipping='
    ),
    stderrPrefix: '[ci-check] UNRESOLVED: still pending after 1 polls',
    calls: 1,
    sleeps: [],
  },
  {
    id: '6 missing name',
    polls: 1,
    protection: DEFAULT_PROTECTION,
    checks: [{ body: checksJson(['pass', 'Lint'], ['pass', 'Test']), rc: 0 }],
    code: 2,
    stdout: pollLine(
      1,
      1,
      0,
      'PENDING n=2/3 names_match=false pass=2 fail_or_cancel=0 pending=0 skipping='
    ),
    stderrPrefix: '[ci-check] UNRESOLVED: still pending after 1 polls',
    calls: 1,
  },
  {
    id: '6b extra name',
    polls: 1,
    protection: DEFAULT_PROTECTION,
    checks: [
      {
        body: checksJson(
          ['pass', 'Extra'],
          ['pass', 'Lint'],
          ['pass', 'Test'],
          ['pass', 'Typecheck']
        ),
        rc: 0,
      },
    ],
    code: 2,
    stdout: pollLine(
      1,
      1,
      0,
      'PENDING n=4/3 names_match=false pass=4 fail_or_cancel=0 pending=0 skipping='
    ),
    stderrPrefix: '[ci-check] UNRESOLVED: still pending after 1 polls',
    calls: 1,
  },
  {
    id: '7 duplicate name (Lint twice, all pass)',
    polls: 1,
    protection: DEFAULT_PROTECTION,
    checks: [
      {
        body: checksJson(
          ['pass', 'Lint'],
          ['pass', 'Lint'],
          ['pass', 'Test'],
          ['pass', 'Typecheck']
        ),
        rc: 0,
      },
    ],
    code: 2,
    stdout: pollLine(
      1,
      1,
      0,
      'PENDING n=4/3 names_match=false pass=4 fail_or_cancel=0 pending=0 skipping='
    ),
    stderrPrefix: '[ci-check] UNRESOLVED: still pending after 1 polls',
    calls: 1,
  },
  {
    id: '8 no checks reported text (rc 1)',
    polls: 1,
    protection: DEFAULT_PROTECTION,
    checks: [{ body: NO_CHECKS_TEXT, rc: 1 }],
    code: 2,
    stdout: pollLine(1, 1, 1, `PENDING not-a-json-array: ${NO_CHECKS_TEXT.trimEnd()}`),
    stderrPrefix: '[ci-check] UNRESOLVED: still pending after 1 polls',
    calls: 1,
  },
  {
    id: '8b empty check list',
    polls: 1,
    protection: DEFAULT_PROTECTION,
    checks: [{ body: '[]\n', rc: 0 }],
    code: 2,
    stdout: pollLine(
      1,
      1,
      0,
      'PENDING n=0/3 names_match=false pass=0 fail_or_cancel=0 pending=0 skipping='
    ),
    stderrPrefix: '[ci-check] UNRESOLVED: still pending after 1 polls',
    calls: 1,
  },
  {
    id: '9 protection 404',
    polls: 3,
    protection: null,
    checks: [],
    code: 4,
    stdout: '',
    stderrPrefix: `${HALT_UNREADABLE}:`,
    calls: 0,
  },
  {
    id: '10 protection contexts empty',
    polls: 3,
    protection: '{"contexts":[]}',
    checks: [],
    code: 4,
    stdout: '',
    stderrPrefix: `${HALT_NOT_LIST}: []`,
    calls: 0,
  },
  {
    id: '10b protection without .contexts',
    polls: 3,
    protection: '{"strict":true}',
    checks: [],
    code: 4,
    stdout: '',
    stderrPrefix: `${HALT_UNREADABLE}:`,
    calls: 0,
  },
  {
    id: '10c protection contexts not strings',
    polls: 3,
    protection: '{"contexts":[1]}',
    checks: [],
    code: 4,
    stdout: '',
    stderrPrefix: `${HALT_NOT_LIST}: [1]`,
    calls: 0,
  },
  {
    id: '10d contexts with a backslash escape (not a string list)',
    polls: 3,
    protection: '{"contexts":[1,"a\\nb"]}',
    checks: [],
    code: 4,
    stdout: '',
    stderrPrefix: `${HALT_NOT_LIST}: [1,"a\\nb"]`,
    calls: 0,
  },
  {
    id: '11 two JSON values',
    polls: 1,
    protection: DEFAULT_PROTECTION,
    checks: [{ body: PASS_ALL + PASS_ALL, rc: 0 }],
    code: 2,
    stdout: pollLine(1, 1, 0, `PENDING not-a-json-array: ${PASS_ALL.trimEnd()}`),
    stderrPrefix: '[ci-check] UNRESOLVED: still pending after 1 polls',
    calls: 1,
  },
  {
    id: '12 fail + pending (pending precedence)',
    polls: 1,
    protection: DEFAULT_PROTECTION,
    checks: [
      { body: checksJson(['pending', 'Lint'], ['fail', 'Test'], ['pass', 'Typecheck']), rc: 8 },
    ],
    code: 2,
    stdout: pollLine(
      1,
      1,
      8,
      'PENDING n=3/3 names_match=true pass=1 fail_or_cancel=1 pending=1 skipping='
    ),
    stderrPrefix: '[ci-check] UNRESOLVED: still pending after 1 polls',
    calls: 1,
  },
  {
    id: '13 polls=2: pending then pass',
    polls: 2,
    protection: DEFAULT_PROTECTION,
    checks: [
      { body: PENDING_LINT, rc: 8 },
      { body: PASS_ALL, rc: 0 },
    ],
    code: 0,
    stdout:
      pollLine(
        1,
        2,
        8,
        'PENDING n=3/3 names_match=true pass=2 fail_or_cancel=0 pending=1 skipping='
      ) +
      pollLine(2, 2, 0, 'PASS n=3/3 names_match=true pass=3 fail_or_cancel=0 pending=0 skipping='),
    stderrPrefix: '',
    calls: 2,
    sleeps: ['30'],
  },
  {
    id: '14 line after the block still runs (subshell)',
    polls: 3,
    protection: DEFAULT_PROTECTION,
    checks: [
      { body: checksJson(['pass', 'Lint'], ['fail', 'Test'], ['pass', 'Typecheck']), rc: 1 },
    ],
    tail: 'echo after',
    code: 0,
    stdout: `${pollLine(
      1,
      3,
      1,
      'FAIL n=3/3 names_match=true pass=2 fail_or_cancel=1 pending=0 skipping='
    )}after\n`,
    stderrPrefix: '',
    calls: 1,
  },
];

const created: string[] = [];

afterAll(() => {
  for (const dir of created) {
    rmSync(dir, { recursive: true, force: true });
  }
});

interface Outcome {
  code: number | null;
  stdout: string;
  stderr: string;
  ghCalls: string[][];
  sleeps: string[];
}

function fakeGh(state: string): string {
  return String.raw`#!/bin/bash
S='${state}'
( IFS=$'\037'; printf '%s\n' "$*" ) >> "$S/gh.log"
if [ "$#" -eq 4 ] && [ "$1" = api ] && [ "$2" = '${API_PATH}' ] && [ "$3" = --jq ]; then
  if [ -e "$S/protection.404" ]; then
    echo 'gh: Not Found (HTTP 404)' >&2
    exit 1
  fi
  jq -c "$4" "$S/protection.json"
  exit $?
fi
if [ "$#" -eq 6 ] && [ "$1" = pr ] && [ "$2" = checks ] && [ "$3" = ${PR} ] && [ "$4" = --required ] && [ "$5" = --json ] && [ "$6" = bucket,name ]; then
  k=0
  [ -f "$S/counter" ] && k=$(cat "$S/counter")
  k=$((k + 1))
  printf '%s' "$k" > "$S/counter"
  if [ ! -f "$S/checks.$k.json" ]; then
    echo '${MISSING_FIXTURE}' >&2
    exit 98
  fi
  cat "$S/checks.$k.json"
  exit "$(cat "$S/checks.$k.rc")"
fi
echo '${UNEXPECTED}' >&2
exit 99
`;
}

function fakeSleep(state: string): string {
  return String.raw`#!/bin/bash
printf '%s\n' "$*" >> '${state}/sleep.log'
exit 0
`;
}

function readLines(path: string): string[] {
  return existsSync(path)
    ? readFileSync(path, 'utf8')
        .split('\n')
        .filter((l) => l !== '')
    : [];
}

function runScenario(sh: Shell, block: string, sc: Scenario): Outcome {
  const root = mkdtempSync(join(tmpdir(), 'rcv-'));
  created.push(root);
  try {
    const bin = join(root, 'bin');
    const state = join(root, 'state');
    const home = join(root, 'home');
    const tmp = join(root, 'tmp');
    const work = join(root, 'work');
    for (const d of [bin, state, home, tmp, work]) {
      mkdirSync(d);
    }
    writeFileSync(join(bin, 'gh'), fakeGh(state));
    writeFileSync(join(bin, 'sleep'), fakeSleep(state));
    chmodSync(join(bin, 'gh'), 0o755);
    chmodSync(join(bin, 'sleep'), 0o755);
    if (sc.protection === null) {
      writeFileSync(join(state, 'protection.404'), '');
    } else {
      writeFileSync(join(state, 'protection.json'), sc.protection);
    }
    sc.checks.forEach((c, idx) => {
      writeFileSync(join(state, `checks.${idx + 1}.json`), c.body);
      writeFileSync(join(state, `checks.${idx + 1}.rc`), String(c.rc));
    });
    const proc = Bun.spawnSync(sh.argv, {
      cwd: work,
      stdin: Buffer.from(assemble(block, sc.polls, sc.tail)),
      env: childEnv({
        PATH: `${bin}:${process.env.PATH ?? ''}`,
        HOME: home,
        TMPDIR: tmp,
      }),
      timeout: 60000,
    });
    return {
      code: proc.exitCode,
      stdout: proc.stdout.toString(),
      stderr: proc.stderr.toString(),
      ghCalls: readLines(join(state, 'gh.log')).map((l) => l.split(ARG_SEP)),
      sleeps: readLines(join(state, 'sleep.log')),
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const API_CALL = ['api', API_PATH, '--jq', JQ_EXPR];
const CHECKS_CALL = ['pr', 'checks', PR, '--required', '--json', 'bucket,name'];

function scenarioById(id: string): Scenario {
  const sc = SCENARIOS.find((s) => s.id.split(' ')[0] === id);
  if (!sc) {
    throw new Error(`unknown scenario ${id}`);
  }
  return sc;
}

describe('required-checks-verdict block extraction (#2033)', () => {
  test('block is extracted once per copy with both placeholders exactly once', () => {
    expect(countOf(BLOCK, '<N>')).toBe(1);
    expect(countOf(BLOCK, '<polls>')).toBe(1);
    expect(BLOCK.startsWith('( pr=<N>; polls=<polls>')).toBe(true);
    expect(BLOCK).toContain(MUTATED_FRAGMENT);
  });

  test('block substitution leaves no placeholder behind', () => {
    const script = assemble(BLOCK, 7);
    expect(script).toContain(`pr=${PR}; polls=7`);
    expect(script).not.toContain('<N>');
    expect(script).not.toContain('<polls>');
  });

  for (const rel of AUTO_DEV_COPIES.slice(1)) {
    test(`${rel} carries a block byte-identical to ${AUTO_DEV_COPIES[0]}`, () => {
      expect(extractBlock(readText(rel))).toBe(BLOCK);
    });
  }
});

for (const sh of SHELLS) {
  const available = commandExists(sh.bin);
  if (!available) {
    console.warn(`[required-checks-verdict] ${sh.bin} not found on PATH: ${sh.name} cases skipped`);
  }
  describe.skipIf(!available)(`required-checks-verdict block in ${sh.name} (fake gh)`, () => {
    for (const sc of SCENARIOS) {
      test(`${sc.id}`, () => {
        const r = runScenario(sh, BLOCK, sc);
        expect(r.stdout + r.stderr).not.toContain(UNEXPECTED);
        expect(r.stdout + r.stderr).not.toContain(MISSING_FIXTURE);
        expect(r.code).toBe(sc.code);
        expect(r.stdout).toBe(sc.stdout);
        if (sc.stderrPrefix === '') {
          expect(r.stderr).toBe('');
        } else {
          expect(r.stderr.startsWith(sc.stderrPrefix)).toBe(true);
          expect(r.stderr.trimEnd().split('\n')).toHaveLength(1);
        }
        expect(r.ghCalls).toEqual([
          API_CALL,
          ...Array.from({ length: sc.calls }, () => CHECKS_CALL),
        ]);
        expect(r.sleeps).toEqual(sc.sleeps ?? []);
      });
    }
  });
}

describe('required-checks-verdict mutation proof', () => {
  test('the mutated fragment occurs exactly once in the block', () => {
    expect(countOf(BLOCK, MUTATED_FRAGMENT)).toBe(1);
  });

  const mutated = BLOCK.replace(MUTATED_FRAGMENT, MUTANT_FRAGMENT);

  test('the mutant differs from the block', () => {
    expect(mutated).not.toBe(BLOCK);
    expect(countOf(mutated, MUTATED_FRAGMENT)).toBe(0);
  });

  for (const sh of SHELLS) {
    describe.skipIf(!commandExists(sh.bin))(sh.name, () => {
      for (const id of ['6', '6b', '7']) {
        test(`scenario ${id}: original exits 2, mutant (names check removed) exits 0`, () => {
          const sc = scenarioById(id);
          const original = runScenario(sh, BLOCK, sc);
          expect(original.code).toBe(2);
          const mutant = runScenario(sh, mutated, sc);
          expect(mutant.code).toBe(0);
          expect(mutant.stdout).toContain('names_match=false');
          expect(mutant.stdout).toContain(' PASS n=');
        });
      }
    });
  }
});

describe('required-checks-verdict mutation proof B (FAIL and SKIPPED-REQUIRED branches swapped)', () => {
  const ORIGINAL_ORDER =
    'elif $f > 0 then "FAIL" elif any(.[]; .bucket == "skipping") then "SKIPPED-REQUIRED"';
  const SWAPPED_ORDER =
    'elif any(.[]; .bucket == "skipping") then "SKIPPED-REQUIRED" elif $f > 0 then "FAIL"';

  test('the swapped fragment occurs exactly once in the block and the mutant differs', () => {
    expect(countOf(BLOCK, ORIGINAL_ORDER)).toBe(1);
    const mutantB = BLOCK.replace(ORIGINAL_ORDER, SWAPPED_ORDER);
    expect(mutantB).not.toBe(BLOCK);
    expect(countOf(mutantB, ORIGINAL_ORDER)).toBe(0);
    expect(countOf(mutantB, SWAPPED_ORDER)).toBe(1);
  });

  for (const sh of SHELLS) {
    describe.skipIf(!commandExists(sh.bin))(sh.name, () => {
      test('scenario 4b: original exits 1 (FAIL), mutant B exits 3 (SKIPPED-REQUIRED)', () => {
        const sc = scenarioById('4b');
        const original = runScenario(sh, BLOCK, sc);
        expect(original.code).toBe(1);
        expect(original.stdout).toContain(' FAIL n=3/3');
        const mutantB = BLOCK.replace(ORIGINAL_ORDER, SWAPPED_ORDER);
        const mutant = runScenario(sh, mutantB, sc);
        expect(mutant.code).toBe(3);
        expect(mutant.stdout).toContain(' SKIPPED-REQUIRED n=3/3');
      });
    });
  }
});

describe('required-checks-verdict mutation proof C (HALT lines reverted from printf to echo, #2041)', () => {
  const FIXED = String.raw`{ printf '%s\n' "[ci-check] HALT:`;
  const REVERTED = '{ echo "[ci-check] HALT:';
  const mutantC = BLOCK.split(FIXED).join(REVERTED);

  test('the fixed fragment occurs twice in the block, the reverted one never, and the mutant flips both', () => {
    expect(countOf(BLOCK, FIXED)).toBe(2);
    expect(countOf(BLOCK, REVERTED)).toBe(0);
    expect(mutantC).not.toBe(BLOCK);
    expect(countOf(mutantC, FIXED)).toBe(0);
    expect(countOf(mutantC, REVERTED)).toBe(2);
  });

  for (const sh of SHELLS) {
    describe.skipIf(!commandExists(sh.bin))(sh.name, () => {
      test('scenario 10d: original keeps one stderr line, mutant C splits it under zsh only', () => {
        const sc = scenarioById('10d');
        const original = runScenario(sh, BLOCK, sc);
        expect(original.code).toBe(4);
        expect(original.stderr).toBe(`${sc.stderrPrefix}\n`);
        const mutant = runScenario(sh, mutantC, sc);
        expect(mutant.code).toBe(4);
        expect(mutant.stderr.trimEnd().split('\n')).toHaveLength(sh.bin === 'zsh' ? 2 : 1);
      });
    });
  }
});
