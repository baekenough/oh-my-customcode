/**
 * How CI splits the suite: .github/scripts/select-tests.ts picks the files of each job and
 * .github/scripts/ci-test.sh runs them. The job that judges both runs is tested in
 * tests/unit/core/ci-workflow.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import {
  LIST,
  parseList,
  selectTests,
  testFilesIn,
} from '../../../.github/scripts/select-tests.js';
import { defined, envWithoutGit } from '../../helpers/git-env.js';

const ROOT = resolve(import.meta.dir, '../../..');
const PRELOAD = 'tests/helpers/default-timeout.ts';

/**
 * What a listed file may load of the modules that the coverage report counts, and the tests of the
 * coverage job that run every line of it which the whole suite runs. Compared per module with the
 * table of the last unsplit CI run (53020085976) on 2027-01-01. Before you add a module, compare
 * its row with and without the listed files. Several tests: only together do they run every line.
 */
const COVERED_BY: Record<string, string[]> = {
  'src/utils/home.ts': ['tests/unit/utils/home.test.ts'],
  'tests/helpers/git-env.ts': ['tests/unit/helpers/git-env.test.ts'],
  'tests/helpers/auto-dev.ts': ['tests/unit/skills/auto-dev-index.test.ts'],
  'tests/helpers/fake-agy.ts': ['tests/unit/skills/herdr-delegate-2073b.test.ts'],
  'tests/helpers/herdr-stub.ts': ['tests/unit/skills/herdr-delegate-2073b.test.ts'],
  'tests/helpers/skill-env.ts': ['tests/unit/skills/herdr-delegate-2073b.test.ts'],
  'tests/helpers/herdr-fake-clock.ts': ['tests/unit/skills/herdr-delegate-2118-codex.test.ts'],
  'tests/helpers/herdr-trust-lab.ts': [
    'tests/unit/skills/herdr-delegate-2118-program.test.ts',
    'tests/unit/skills/herdr-delegate-2118-agy.test.ts',
    'tests/unit/skills/herdr-delegate-2118-codex.test.ts',
  ],
  'tests/helpers/kill-at.ts': ['tests/unit/core/project-lock.test.ts'],
  'tests/helpers/package-copy.ts': ['tests/e2e/hook-names.test.ts'],
  'tests/helpers/silent-locale.ts': ['tests/unit/core/herdr-idle-advisor-2146.test.ts'],
  'tests/helpers/wait-for.ts': ['tests/unit/helpers/wait-for.test.ts'],
};

/**
 * Listed files that load modules of src/, and the tests of the coverage job that together run every
 * line of them that these files run. Measured line by line on 2027-01-02 at 6f122442. The tests
 * below check only that every module still has a test there, not its lines: before you add a file,
 * or take lines out of a test in `coveredBy`, measure again.
 */
const SRC_LOADERS = {
  files: [
    'tests/unit/core/dry-run-plan.test.ts',
    'tests/unit/core/reinstall-kill.test.ts',
    'tests/unit/core/update-kill.test.ts',
  ],
  coveredBy: [
    'tests/e2e/no-lost-text.test.ts',
    'tests/unit/core/domain-and-counts.test.ts',
    'tests/unit/core/dry-run-plan-random.test.ts',
    'tests/unit/core/installer.test.ts',
    'tests/unit/core/reinstall.test.ts',
    'tests/unit/core/replaced-files-links.test.ts',
    'tests/unit/core/replaced-files.test.ts',
    'tests/unit/core/settings-file.test.ts',
    'tests/unit/core/update-sweep.test.ts',
  ],
};

const listed = parseList(readFileSync(join(ROOT, LIST), 'utf8'));
// Not only the tracked files: a new test must not fail here before `git add`. CI has no others.
const testFiles = testFilesIn(
  execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
    cwd: ROOT,
    encoding: 'utf8',
  }).split('\0')
);

describe('selectTests', () => {
  const all = ['a.test.ts', 'b.test.ts', 'packages/p/c.spec.tsx'];

  it('puts every file into exactly one job, and a file that is not listed into the coverage job', () => {
    expect(selectTests(all, ['b.test.ts'], 'plain')).toEqual(['b.test.ts']);
    expect(selectTests(all, ['b.test.ts'], 'coverage')).toEqual([
      'a.test.ts',
      'packages/p/c.spec.tsx',
    ]);
    expect(selectTests(all, ['b.test.ts'], 'all')).toEqual(all);
  });

  it.each([
    ['a listed file that does not exist', all, ['b.test.ts', 'gone.test.ts'], 'gone.test.ts'],
    ['a file listed twice', all, ['b.test.ts', 'b.test.ts'], 'listed twice: b.test.ts'],
    ['an empty list', all, [], 'no test file is listed'],
    ['nothing left for the coverage job', all, all, 'no test file is left'],
  ])('fails in every mode with %s', (_name, files, list, message) => {
    for (const mode of ['coverage', 'plain', 'all']) {
      expect(() => selectTests(files, list, mode)).toThrow(message);
    }
  });

  it('fails with an unknown or a missing mode', () => {
    expect(() => selectTests(all, ['b.test.ts'], 'covered')).toThrow('Unknown mode: covered');
    expect(() => selectTests(all, ['b.test.ts'], '')).toThrow('Unknown mode: (none)');
  });

  it('knows the names that bun collects', () => {
    const names = ['a.test.ts', 'a_test.js', 'a.spec.mts', 'a_spec.jsx'];
    expect(testFilesIn([...names, 'test.ts', 'a.test.txt', 'atest.ts', 'a.test.ts.snap'])).toEqual(
      names
    );
  });

  it('reads one path per line, without comments and empty lines', () => {
    expect(parseList('# note\n\na.test.ts\r\n  b.test.ts  \n#c.test.ts\n')).toEqual([
      'a.test.ts',
      'b.test.ts',
    ]);
  });
});

/** The local modules that `file` loads, itself included; types and packages from npm are left out */
function modulesOf(file: string, seen = new Set<string>()): Set<string> {
  if (seen.has(file)) return seen;
  seen.add(file);
  const loader = file.endsWith('x') ? 'tsx' : 'ts';
  const source = readFileSync(join(ROOT, file), 'utf8').replace(/^#!.*/, '');
  for (const { path } of new Bun.Transpiler({ loader }).scanImports(source)) {
    if (/^(node:|bun$|bun:)/.test(path)) continue;
    const found = relative(ROOT, Bun.resolveSync(path, dirname(join(ROOT, file))));
    if (/^[^/]+$|(^|\/)node_modules\/|\.json$/.test(found)) continue;
    modulesOf(found, seen);
  }
  return seen;
}

describe('the list of tests without coverage', () => {
  it('is valid for this repository', () => {
    const plain = selectTests(testFiles, listed, 'plain');
    const covered = selectTests(testFiles, listed, 'coverage');
    expect([...plain, ...covered].sort()).toEqual([...testFiles].sort());
  });

  // A module that no test of the coverage job loads has no row there, so the percentages would not
  // show the loss. Imports whose path is computed are not seen here.
  it('holds only files that load no counted module but the ones with tests in the coverage job', () => {
    const allowed = new Set([PRELOAD, ...Object.keys(COVERED_BY)]);
    const ofSrcLoaders = new Set(SRC_LOADERS.coveredBy.flatMap((test) => [...modulesOf(test)]));
    const isCovered = (file: string, path: string) =>
      allowed.has(path) || (SRC_LOADERS.files.includes(file) && ofSrcLoaders.has(path));
    const others = listed.flatMap((file) =>
      [...modulesOf(file)]
        .filter((path) => path !== file && !path.startsWith('.github/') && !isCovered(file, path))
        .map((path) => `${file} loads ${path}`)
    );
    expect(others).toEqual([]);
  });

  it('leaves the tests that cover the modules of src/ in the coverage job', () => {
    const covered = selectTests(testFiles, listed, 'coverage');
    expect(SRC_LOADERS.coveredBy.filter((test) => !covered.includes(test))).toEqual([]);
    expect(SRC_LOADERS.files.filter((file) => !listed.includes(file))).toEqual([]);
  });

  it('leaves the tests of these modules in the coverage job', () => {
    const covered = new Set(selectTests(testFiles, listed, 'coverage'));
    for (const [path, tests] of Object.entries(COVERED_BY)) {
      for (const test of tests) {
        expect([test, covered.has(test)]).toEqual([test, true]);
        expect([...modulesOf(test)]).toContain(path);
      }
    }
  });
});

describe('ci-test.sh', () => {
  let dir = '';
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'ci-test-'));
    mkdirSync(join(dir, 'bin'));
    // The selection and the run, both with what the test case says
    writeFileSync(
      join(dir, 'bin/bun'),
      `#!/bin/sh
if [ "$1" = --no-install ]; then printf '%b' "$STUB_FILES"; exit "$STUB_SELECT_EXIT"; fi
[ -d "$HOME" ] && printf '%s\\n' "$HOME" "$OMCUSTOM_TEST_HOME" > "$RUNNER_TEMP/homes"
printf '%s\\0' "$@" > "$RUNNER_TEMP/args"
printf '%s\\n' "$STUB_OUTPUT"
exit "$STUB_EXIT"
`,
      { mode: 0o755 }
    );
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const TABLE = 'All files      |   98.06 |   98.31 |';
  const RAN = ' 7 pass\n 0 fail\nRan 7 tests across 2 files. [1.00s]';

  function run(mode: string, output: string, stub: Record<string, string> = {}) {
    const temp = mkdtempSync(join(dir, 'run-'));
    const outputs = join(temp, 'outputs');
    writeFileSync(outputs, '');
    const { status, stdout } = spawnSync('bash', ['.github/scripts/ci-test.sh', mode], {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
        RUNNER_TEMP: temp,
        GITHUB_OUTPUT: outputs,
        STUB_FILES: './a.test.ts\\0./b\\n--c.test.ts\\0',
        STUB_SELECT_EXIT: '0',
        STUB_OUTPUT: output,
        STUB_EXIT: '0',
        ...stub,
      },
    });
    const read = (name: string) => readFileSync(join(temp, name), 'utf8');
    const args = () => read('args').split('\0').slice(0, -1);
    return { status, stdout, outputs: read('outputs'), args, read, temp };
  }

  it.each(['coverage', 'all'])('%s: measures coverage and passes both percentages on', (mode) => {
    const result = run(mode, `(pass) x\n${TABLE}\n${RAN}`);
    expect([result.status, result.outputs]).toEqual([0, 'func=98.06\nline=98.31\nran=yes\n']);
    expect(result.args()).toEqual([
      'test',
      '--parallel',
      '--coverage',
      '--',
      './a.test.ts',
      './b\n--c.test.ts',
    ]);
  });

  it.each(['coverage', 'plain', 'all'])('%s: gives the tests a HOME of their own', (mode) => {
    const { read, temp } = run(mode, mode === 'plain' ? RAN : `${TABLE}\n${RAN}`);
    expect(read('homes')).toBe(`${temp}/home\n${temp}/home\n`);
  });

  it('plain: runs with the settings of bunfig.toml except coverage', () => {
    const result = run('plain', RAN);
    expect([result.status, result.outputs]).toEqual([0, 'ran=yes\n']);
    expect(result.args()).toEqual([
      'test',
      '--parallel',
      expect.stringMatching(/^--config=\/.*\/bunfig-plain\.toml$/),
      '--',
      './a.test.ts',
      './b\n--c.test.ts',
    ]);
    const original = readFileSync(join(ROOT, 'bunfig.toml'), 'utf8');
    expect(result.read('bunfig-plain.toml')).toBe(
      original.replace('\ncoverage = true\n', '\ncoverage = false\n')
    );
  });

  it.each([
    ['a failed run', 'coverage', `${TABLE}\n${RAN}`, { STUB_EXIT: '3' }, 3],
    ['a failed selection', 'coverage', `${TABLE}\n${RAN}`, { STUB_SELECT_EXIT: '1' }, 1],
    ['an empty selection', 'coverage', `${TABLE}\n${RAN}`, { STUB_FILES: '' }, 1],
    ['fewer files than selected', 'plain', ' 7 pass\nRan 7 tests across 1 file. [1.00s]', {}, 1],
    ['no test', 'plain', ' 0 pass\nRan 0 tests across 2 files. [1.00s]', {}, 1],
    ['skipped tests only', 'plain', ' 0 pass\n 7 skip\nRan 7 tests across 2 files. [1.00s]', {}, 1],
    ['no summary', 'plain', '(pass) x', {}, 1],
    ['no coverage line', 'coverage', RAN, {}, 1],
    ['two coverage lines', 'coverage', `${TABLE}\n${TABLE}\n${RAN}`, {}, 1],
    ['coverage in the run without it', 'plain', `${TABLE}\n${RAN}`, {}, 1],
  ])('fails, and reports no run, with %s', (_name, mode, output, stub, status) => {
    const result = run(mode, output, stub);
    expect(result.outputs).not.toContain('ran=');
    expect(result.status).toBe(status);
  });
});

describe('the real selection with the real bun, in a small repository', () => {
  let repo = '';
  const test = (body = '') =>
    `import { test } from 'bun:test';\ntest('x', async () => {${body}});\n`;
  const NAMES = [
    'tests/covered.test.ts',
    // bun would take the second line for an option, and split at it, for another file
    'tests/odd\n--timeout=1\n.test.ts',
    'tests/covered.test.ts\n./plain.test.ts',
    '--dash.test.ts',
    'routes/[name]/+page/a b.spec.mts',
    'other_test.js',
    '.hidden/d.test.tsx',
  ];
  const NEEDS_PRELOAD = test("if (!('preloaded' in globalThis)) throw new Error('no preload');");

  beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'ci-real-'));
    const put = (path: string, text: string) => {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text);
    };
    for (const path of [
      '.github/scripts/ci-test.sh',
      '.github/scripts/select-tests.ts',
      'bunfig.toml',
    ]) {
      put(path, readFileSync(join(ROOT, path), 'utf8'));
    }
    put(PRELOAD, 'Object.assign(globalThis, { preloaded: true });\n');
    for (const name of NAMES) put(name, test());
    put('tests/covered.test.ts', `import '../lib.ts';\n${test()}`);
    put('lib.ts', 'export const a = 1;\n');
    put('plain.test.ts', NEEDS_PRELOAD);
    put('tests/list.test.ts', NEEDS_PRELOAD);
    put(LIST, '# a comment\nplain.test.ts\n\ntests/list.test.ts\n');
    const env = envWithoutGit({ pinConfig: true });
    for (const args of [
      ['init', '-q'],
      ['add', '-A', '-f'],
    ]) {
      execFileSync('git', args, { cwd: repo, env });
    }
    // Not tracked, so in no job
    put('untracked.test.ts', test('throw new Error();'));
  });
  afterAll(() => rmSync(repo, { recursive: true, force: true }));

  function ciTest(mode: string) {
    const temp = mkdtempSync(join(repo, 'temp-'));
    const { status, stdout } = spawnSync('bash', ['.github/scripts/ci-test.sh', mode], {
      cwd: repo,
      encoding: 'utf8',
      env: {
        ...defined(envWithoutGit({ pinConfig: true })),
        RUNNER_TEMP: temp,
        GITHUB_OUTPUT: join(temp, 'outputs'),
      },
    });
    const outputs = readFileSync(join(temp, 'outputs'), 'utf8');
    return { status, outputs, ran: /^Ran .* files?\./m.exec(stdout)?.[0] };
  }

  it('coverage: runs every file that is not listed, whatever its name', () => {
    expect(ciTest('coverage')).toEqual({
      status: 0,
      outputs: 'func=100.00\nline=100.00\nran=yes\n',
      ran: `Ran ${NAMES.length} tests across ${NAMES.length} files.`,
    });
  });

  it('plain: runs the listed files without coverage, with the preload of bunfig.toml', () => {
    expect(ciTest('plain')).toEqual({
      status: 0,
      outputs: 'ran=yes\n',
      ran: 'Ran 2 tests across 2 files.',
    });
  });

  it('all: runs both', () => {
    const count = NAMES.length + 2;
    expect(ciTest('all')).toEqual({
      status: 0,
      outputs: 'func=100.00\nline=100.00\nran=yes\n',
      ran: `Ran ${count} tests across ${count} files.`,
    });
  });
});
