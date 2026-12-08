import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// ---------------------------------------------------------------------------
// Tier-1 checks for the canonical continuation-anchor-sweep block in auto-dev.yaml (#2051).
// The block is extracted as written, de-indented (the `PY` terminator must reach column 0),
// filled in (`<base>`, `<pre-edit-rev>`, `<target-path>`) and run in bash and `zsh -f`
// against a strict fake `git` (any argv outside `show FAKEREV:<target>` and `ls-files -z`
// exits 99). The fixture repository lives in a mkdtemp directory removed in afterAll.
// Processes run via Bun.spawnSync so a leaked mock.module('node:child_process') cannot
// replace them.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');

const AUTO_DEV_COPIES = [
  '.claude/skills/pipeline/workflows/auto-dev.yaml',
  'templates/.claude/skills/pipeline/workflows/auto-dev.yaml',
  'workflows/auto-dev.yaml',
  'templates/workflows/auto-dev.yaml',
] as const;

const BEGIN_MARK = '# BEGIN continuation-anchor-sweep (ONE Bash call)';
const END_MARK = '# END continuation-anchor-sweep';
const BASE = 'statusline.sh';
const REV = 'FAKEREV';
const TARGET = '.claude/statusline.sh';
const UNEXPECTED = 'fake git: unexpected argv';
const HEADER = 'source\tN\told-line\tnew-lines';
const SPAWN_TIMEOUT_MS = 10000;
const TEST_TIMEOUT_MS = 30000;

// Mutation (a): the prose pattern of the `prose = re.compile(...)` line.
const PROSE_PATTERN =
  'r"(?i:\\blines?\\s+)(\\d+(?:\\s*[-–~]\\s*\\d+)?)|(\\d+(?:\\s*[-–~]\\s*\\d+)?)\\s*행"';
const PROSE_NEVER = 'r"(?!)"';
// Mutation (b): the `<hex> 기준` alternative of the `pin` pattern.
const PIN_FRAGMENT = '(?::|\\s*기준)';
const PIN_REVERTED = ':';

// R012 sentence as of e8924055 (`git show e8924055:.claude/rules/SHOULD-hud-statusline.md`, line 37).
const R012_SENTENCE =
  'CHANGELOG line quoted in #2026: "Fixed the status line\'s `used_percentage` and `remaining_percentage` to count against the auto-compact window, like `/context`; for the full window, use `total_input_tokens / context_window_size`". The release number 2.1.336 comes from the #2026 issue, not from that line. CTX% = `used_percentage` holds on every CC version since this release\'s script change: `.claude/statusline.sh` reads `(.context_window.used_percentage // 0)` (line 100, 이번 릴리즈 변경 후), and its documented payload example (lines 9-20, 이번 릴리즈 변경 후) lists only `used_percentage` and `context_window_size` under `context_window`. [가설] The removed `used/total` branch was dead because no documented payload field fed it; this is inferred from that example and from the CHANGELOG naming the full-window fields `total_input_tokens / context_window_size`, not from a captured payload.';

// forms.md: P1-P8 positive (lines 1-8), N1-N4 negative (lines 9-12).
const FORMS = [
  '`statusline.sh` reads x (line 100, y)',
  'statusline.sh (lines 9-20)',
  'statusline.sh (lines 9–20, z)',
  'statusline.sh 100행',
  'statusline.sh 9–20행',
  'line 100 of the script statusline.sh',
  'statusline.sh (4aa642ab 기준 line 100)',
  'statusline.sh:100',
  'line 100 without the basename',
  'statusline.sh 실행 진행',
  'statusline.sh prints 3 lines of output',
  'statusline.sh v2.1.336',
];

const CONTEXT_LINE = '        (.context_window.used_percentage // 0),';

function readText(rel: string): string {
  return readFileSync(resolve(REPO_ROOT, rel), 'utf8');
}

function countOf(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

/** Lines strictly between the markers, as written; null when a marker is not unique. */
function rawBlock(text: string): string[] | null {
  const lines = text.split('\n');
  const begins = lines.filter((l) => l.includes(BEGIN_MARK)).length;
  const ends = lines.filter((l) => l.includes(END_MARK)).length;
  if (begins !== 1 || ends !== 1) {
    return null;
  }
  const begin = lines.findIndex((l) => l.includes(BEGIN_MARK));
  const end = lines.findIndex((l) => l.includes(END_MARK));
  return end > begin ? lines.slice(begin + 1, end) : null;
}

function deIndent(body: string[]): string {
  const indent = Math.min(
    ...body.filter((l) => l.trim() !== '').map((l) => l.match(/^ */)?.[0].length ?? 0)
  );
  return body.map((l) => l.slice(indent)).join('\n');
}

const RAW = rawBlock(readText(AUTO_DEV_COPIES[0]));
const BLOCK = RAW === null ? '' : deIndent(RAW);

function assemble(block: string): string {
  expect(countOf(block, '<base>')).toBe(1);
  expect(countOf(block, '<pre-edit-rev>')).toBe(1);
  expect(countOf(block, '<target-path>')).toBe(1);
  return `${block
    .replace('<base>', BASE)
    .replace('<pre-edit-rev>', REV)
    .replace('<target-path>', TARGET)}\n`;
}

const created: string[] = [];

afterAll(() => {
  for (const dir of created) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function fillers(overrides: Record<number, string>): string {
  const out: string[] = [];
  for (let k = 1; k <= 120; k++) {
    out.push(overrides[k] ?? `filler ${k}`);
  }
  return `${out.join('\n')}\n`;
}

function fakeGit(root: string): string {
  return String.raw`#!/bin/bash
set -euo pipefail
if [ "$#" -eq 2 ] && [ "$1" = show ] && [ "$2" = '${REV}:${TARGET}' ]; then
  cat '${root}/old/statusline.sh'
  exit 0
fi
if [ "$#" -eq 2 ] && [ "$1" = ls-files ] && [ "$2" = -z ]; then
  printf '%s\0' '${TARGET}' rules/r012.md forms.md
  exit 0
fi
echo '${UNEXPECTED}' >&2
exit 99
`;
}

interface Fixture {
  root: string;
  env: Record<string, string>;
}

let fixture: Fixture | null = null;

function getFixture(): Fixture {
  if (fixture !== null) {
    return fixture;
  }
  const root = mkdtempSync(join(tmpdir(), 'omcc-anchor-sweep-'));
  created.push(root);
  for (const d of ['.claude', 'old', 'rules', 'bin', 'home', 'tmp']) {
    mkdirSync(join(root, d));
  }
  writeFileSync(
    join(root, TARGET),
    fillers({ 9: '# JSON input structure:', 20: '#     "gh": {', 95: CONTEXT_LINE })
  );
  writeFileSync(
    join(root, 'old', 'statusline.sh'),
    fillers({ 9: '# JSON input structure:', 20: '#     "gh": {', 100: CONTEXT_LINE })
  );
  writeFileSync(join(root, 'rules', 'r012.md'), `${R012_SENTENCE}\n`);
  writeFileSync(join(root, 'forms.md'), `${FORMS.join('\n')}\n`);
  writeFileSync(join(root, 'bin', 'git'), fakeGit(root));
  chmodSync(join(root, 'bin', 'git'), 0o755);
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
  env.PATH = `${join(root, 'bin')}:${process.env.PATH ?? ''}`;
  env.HOME = join(root, 'home');
  env.TMPDIR = join(root, 'tmp');
  fixture = { root, env };
  return fixture;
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

function run(sh: Shell, script: string): Outcome {
  const fx = getFixture();
  const proc = Bun.spawnSync(sh.argv(script), {
    cwd: fx.root,
    env: fx.env,
    timeout: SPAWN_TIMEOUT_MS,
  });
  return { code: proc.exitCode, stdout: proc.stdout.toString(), stderr: proc.stderr.toString() };
}

interface Row {
  source: string;
  n: number;
  hits: string;
  tags: string[];
}

function parseRows(stdout: string): Row[] {
  const lines = stdout.split('\n').filter((l) => l !== '');
  expect(lines[0]).toBe(HEADER);
  return lines.slice(1).map((l) => {
    const [source = '', n = '', , hits = '', ...tags] = l.split('\t');
    return { source, n: Number(n), hits, tags };
  });
}

function rowsOf(rows: Row[], source: string): Array<[number, string, string[]]> {
  return rows.filter((r) => r.source === source).map((r) => [r.n, r.hits, r.tags]);
}

function commandExists(bin: string): boolean {
  return Bun.which(bin) !== null;
}

const PROSE: string[] = ['PROSE'];

describe('continuation-anchor-sweep block extraction (#2051)', () => {
  test('block is extracted once with each placeholder exactly once', () => {
    expect(RAW).not.toBeNull();
    expect(countOf(BLOCK, '<base>')).toBe(1);
    expect(countOf(BLOCK, '<pre-edit-rev>')).toBe(1);
    expect(countOf(BLOCK, '<target-path>')).toBe(1);
    expect(BLOCK.split('\n')).toContain('PY');
  });

  for (const rel of AUTO_DEV_COPIES.slice(1)) {
    test(`${rel} carries a block byte-identical to ${AUTO_DEV_COPIES[0]}`, () => {
      expect(rawBlock(readText(rel))).toEqual(RAW);
    });
  }
});

for (const sh of SHELLS) {
  const available = commandExists(sh.bin);
  if (!available) {
    console.warn(`[continuation-anchor-sweep] ${sh.bin} not found on PATH: ${sh.name} skipped`);
  }
  describe.skipIf(!available)(`continuation-anchor-sweep block in ${sh.name} (fake git)`, () => {
    let cached: Outcome | null = null;
    const original = (): Outcome => {
      cached ??= run(sh, assemble(BLOCK));
      return cached;
    };

    test(
      'exits 0 with the header, no stderr and no unexpected git call',
      () => {
        const r = original();
        expect(r.stderr).toBe('');
        expect(r.stdout).not.toContain(UNEXPECTED);
        expect(r.code).toBe(0);
        expect(r.stdout.split('\n')[0]).toBe(HEADER);
      },
      TEST_TIMEOUT_MS
    );

    test(
      'the e8924055 R012 sentence yields prose rows 100 -> 95, 9 -> 9 and 20 -> 20',
      () => {
        expect(rowsOf(parseRows(original().stdout), 'rules/r012.md:1')).toEqual([
          [100, '95', PROSE],
          [9, '9', PROSE],
          [20, '20', PROSE],
        ]);
      },
      TEST_TIMEOUT_MS
    );

    test(
      'P1-P6 prose forms are listed with PROSE',
      () => {
        const rows = parseRows(original().stdout);
        expect(rowsOf(rows, 'forms.md:1')).toEqual([[100, '95', PROSE]]);
        expect(rowsOf(rows, 'forms.md:2')).toEqual([
          [9, '9', PROSE],
          [20, '20', PROSE],
        ]);
        expect(rowsOf(rows, 'forms.md:3')).toEqual([
          [9, '9', PROSE],
          [20, '20', PROSE],
        ]);
        expect(rowsOf(rows, 'forms.md:4')).toEqual([[100, '95', PROSE]]);
        expect(rowsOf(rows, 'forms.md:5')).toEqual([
          [9, '9', PROSE],
          [20, '20', PROSE],
        ]);
        expect(rowsOf(rows, 'forms.md:6')).toEqual([[100, '95', PROSE]]);
      },
      TEST_TIMEOUT_MS
    );

    test(
      'P7 (`<hex> 기준` before the anchor) ends with PROSE and PINNED?',
      () => {
        expect(rowsOf(parseRows(original().stdout), 'forms.md:7')).toEqual([
          [100, '95', ['PROSE', 'PINNED?']],
        ]);
      },
      TEST_TIMEOUT_MS
    );

    test(
      'P8 (`:N` form) is listed without PROSE',
      () => {
        expect(rowsOf(parseRows(original().stdout), 'forms.md:8')).toEqual([[100, '95', []]]);
      },
      TEST_TIMEOUT_MS
    );

    test(
      'N1-N4 yield no row and no source outside forms.md and rules/r012.md',
      () => {
        const rows = parseRows(original().stdout);
        for (const k of [9, 10, 11, 12]) {
          expect(rowsOf(rows, `forms.md:${k}`)).toEqual([]);
        }
        const sources = rows.map((r) => r.source.replace(/:\d+$/, ''));
        expect(sources.filter((s) => s !== 'forms.md' && s !== 'rules/r012.md')).toEqual([]);
      },
      TEST_TIMEOUT_MS
    );
  });
}

describe('continuation-anchor-sweep negative control and mutation proofs', () => {
  const bash = SHELLS[0] as Shell;

  test(
    'skipping the de-indent step makes the block exit non-zero',
    () => {
      expect(RAW).not.toBeNull();
      const notDeIndented = (RAW ?? [])
        .join('\n')
        .replace('<base>', BASE)
        .replace('<pre-edit-rev>', REV)
        .replace('<target-path>', TARGET);
      const r = run(bash, `${notDeIndented}\n`);
      expect(r.code).not.toBe(0);
      expect(r.stdout).not.toContain(HEADER);
    },
    TEST_TIMEOUT_MS
  );

  test(
    'mutation (a): prose pattern never matches -> R012 and P1-P7 rows vanish, P8 stays',
    () => {
      expect(countOf(BLOCK, PROSE_PATTERN)).toBe(1);
      const mutant = BLOCK.replace(PROSE_PATTERN, PROSE_NEVER);
      expect(mutant).not.toBe(BLOCK);
      const r = run(bash, assemble(mutant));
      expect(r.code).toBe(0);
      const rows = parseRows(r.stdout);
      expect(rowsOf(rows, 'rules/r012.md:1')).toEqual([]);
      for (const k of [1, 2, 3, 4, 5, 6, 7]) {
        expect(rowsOf(rows, `forms.md:${k}`)).toEqual([]);
      }
      expect(rowsOf(rows, 'forms.md:8')).toEqual([[100, '95', []]]);
    },
    TEST_TIMEOUT_MS
  );

  test(
    'mutation (b): pin reverted to `<hex>:` only -> P7 loses PINNED?',
    () => {
      expect(countOf(BLOCK, PIN_FRAGMENT)).toBe(1);
      const mutant = BLOCK.replace(PIN_FRAGMENT, PIN_REVERTED);
      expect(mutant).not.toBe(BLOCK);
      const r = run(bash, assemble(mutant));
      expect(r.code).toBe(0);
      expect(rowsOf(parseRows(r.stdout), 'forms.md:7')).toEqual([[100, '95', PROSE]]);
    },
    TEST_TIMEOUT_MS
  );
});
