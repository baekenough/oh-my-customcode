/**
 * `.husky/pre-commit` source lockfile gate (#2082), test step verdict (#2146), bun version
 * check and test time limit.
 *
 * Runs the real hook, `scripts/sync-source-lockfile.ts` and `src/` against a throwaway
 * repository. The hook judges the content being committed, not the working tree. A `bun`
 * shim on PATH forwards only the lockfile script to the real bun and stubs the rest.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { endRecorded, psOf, readPid } from '../../helpers/wait-for.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');
const HOOK = join(REPO_ROOT, '.husky', 'pre-commit');
const SLOW_STEP = 'SHIM-TEST-STEP';
const LOCKFILE = '.omcustom.lock.json';
const RULE = '.claude/rules/a.md';
/** The row of bun's coverage table that the hook and CI judge. */
const ALL_FILES = 'All files | 99.00 | 99.00 |';

const BUN_SHIM = `#!/bin/sh
if [ -d "$HOME" ]; then echo "$1 $HOME $OMCUSTOM_TEST_HOME" >> "$HOME_LOG"; fi
case "$*" in
  *scripts/sync-source-lockfile.ts*)
    if [ -n "$INTERRUPT_CHECK" ]; then kill -TERM "$PPID"; exit 0; fi
    exec "${process.execPath}" "$@"
    ;;
esac
if [ "$1" = "--version" ]; then echo "\${STUB_BUN_VERSION-1.4.5}"; exit 0; fi
if [ "$1" = "test" ]; then
  echo "${SLOW_STEP}"
  if [ -n "$STUB_TEST_SCRIPT" ]; then exec sh "$STUB_TEST_SCRIPT"; fi
  printf '%s\\n' "\${STUB_TEST_OUTPUT-${ALL_FILES}}"
  exit "\${STUB_TEST_EXIT:-0}"
fi
exit 0
`;

/** Fails `git checkout-index` only, to make the export fail. */
const GIT_SHIM = `#!/bin/sh
if [ "$1" = "checkout-index" ]; then exit 128; fi
exec "${Bun.which('git')}" "$@"
`;

/** Changes what `git rev-parse --local-env-vars` does; every other git call is real. */
const gitEnvVarsShim = (action: string) => `#!/bin/sh
if [ "$*" = "rev-parse --local-env-vars" ]; then ${action}; fi
exec "${Bun.which('git')}" "$@"
`;

let base: string;
let repo: string;
let scratch: string;
let env: Record<string, string>;

function run(
  cmd: string[],
  options: { cwd?: string; stdin?: string; extraEnv?: Record<string, string> } = {}
): { exitCode: number; output: string } {
  const proc = Bun.spawnSync(cmd, {
    cwd: options.cwd ?? repo,
    env: { ...env, ...options.extraEnv },
    stdin: Buffer.from(options.stdin ?? ''),
  });
  return { exitCode: proc.exitCode, output: proc.stdout.toString() + proc.stderr.toString() };
}

function must(cmd: string[], options: { stdin?: string } = {}): string {
  const { exitCode, output } = run(cmd, options);
  if (exitCode !== 0) {
    throw new Error(`${cmd.join(' ')} exited ${exitCode}: ${output}`);
  }
  return output;
}

/** git executes the hook file itself (`core.hooksPath`, or a copy in .git/hooks). */
const runHook = (extraEnv: Record<string, string> = {}, cwd: string = repo) =>
  run([HOOK], { cwd, extraEnv });
const commit = (...args: string[]) => run(['git', 'commit', '-m', 'change', ...args]);
const write = (file: string, body: string) => writeFileSync(join(repo, file), body);
const rebuildLockfile = () => must([process.execPath, 'run', 'scripts/sync-source-lockfile.ts']);
const head = () => must(['git', 'rev-parse', 'HEAD']).trim();
/** Temporary directories the hook left behind. */
const leftovers = () => readdirSync(scratch).filter((n) => n.startsWith('omcustom-lockcheck.'));

function expectBlocked(result: { exitCode: number; output: string }): void {
  expect(result.output).toContain(`${LOCKFILE} is out of date`);
  expect(result.output).toContain("run 'bun run build', then stage .omcustom.lock.json");
  expect(result.output).not.toContain(SLOW_STEP);
  expect(result.exitCode).not.toBe(0);
}

function expectPassed(result: { exitCode: number; output: string }): void {
  expect(result.output).toContain(`${LOCKFILE} is up to date`);
  expect(result.output).toContain(SLOW_STEP);
  expect(result.exitCode).toBe(0);
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'pre-commit-lockfile-')));
  repo = join(base, 'repo');
  scratch = join(base, 'tmp');
  const bin = join(base, 'bin');
  for (const dir of ['.claude/rules', 'guides', 'scripts', 'templates']) {
    mkdirSync(join(repo, dir), { recursive: true });
  }
  mkdirSync(bin);
  mkdirSync(scratch);
  writeFileSync(join(bin, 'bun'), BUN_SHIM);
  chmodSync(join(bin, 'bun'), 0o755);
  cpSync(join(REPO_ROOT, 'src'), join(repo, 'src'), { recursive: true });
  cpSync(
    join(REPO_ROOT, 'scripts', 'sync-source-lockfile.ts'),
    join(repo, 'scripts', 'sync-source-lockfile.ts')
  );

  // Inherited GIT_* variables (exported to a running pre-commit hook) would redirect git.
  env = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] => !entry[0].startsWith('GIT_') && entry[1] !== undefined
    )
  );
  env.HOME = base;
  env.HOME_LOG = join(base, 'home.log');
  delete env.OMCUSTOM_TEST_HOME;
  env.XDG_CONFIG_HOME = base;
  env.TMPDIR = scratch;
  env.GIT_CONFIG_GLOBAL = '/dev/null';
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.PATH = `${bin}${delimiter}${env.PATH}`;

  must(['git', 'init', '--quiet']);
  must(['git', 'config', 'user.name', 'fixture']);
  must(['git', 'config', 'user.email', 'fixture@example.invalid']);
  write('package.json', '{ "version": "1.0.0" }\n');
  write('templates/manifest.json', '{ "version": "1.0.0" }\n');
  write('.gitignore', 'ignored.md\n');
  write('notes.txt', 'notes\n');
  write(RULE, 'one\n');
  write('guides/g.md', 'guide\n');
  rebuildLockfile();
  must(['git', 'add', '-A']);
  must(['git', 'commit', '--quiet', '-m', 'base']);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('.husky/pre-commit lockfile check', () => {
  test('passes on a fresh lockfile and removes its temporary directory', () => {
    expectPassed(runHook());
    expect(leftovers()).toEqual([]);
  });

  test('fails on a stale staged lockfile before the test step and names the fix', () => {
    write(RULE, 'two\n');
    must(['git', 'add', RULE]);

    expectBlocked(runHook());
    expect(leftovers()).toEqual([]);
  });

  test('fails when the rebuilt lockfile is not staged, passes once it is', () => {
    write(RULE, 'two\n');
    must(['git', 'add', RULE]);
    rebuildLockfile();

    const unstaged = runHook();
    expectBlocked(unstaged);
    // Nothing else is dirty, so the fix is only to stage the rebuilt lockfile.
    expect(unstaged.output).not.toContain('set aside');

    must(['git', 'add', LOCKFILE]);
    expectPassed(runHook());
  });

  test('an unrelated commit passes with unstaged and untracked inputs', () => {
    write('notes.txt', 'changed\n');
    must(['git', 'add', 'notes.txt']);
    write('guides/g.md', 'being edited\n');
    write('guides/new.md', 'untracked\n');
    write('package.json', '{ "version": "9.9.9" }\n');
    rebuildLockfile();

    expectPassed(runHook());
  });

  test.each([
    ['an unstaged change', RULE],
    ['an untracked file', '.claude/rules/new.md'],
  ])('fails when the staged lockfile records %s', (_label, file) => {
    write(file, 'two\n');
    rebuildLockfile();
    must(['git', 'add', LOCKFILE]);

    const result = runHook();

    expectBlocked(result);
    expect(result.output).toContain(`  ${file}`);
  });

  test('an intent-to-add file is not part of the commit', () => {
    write('.claude/rules/planned.md', 'later\n');
    must(['git', 'add', '-N', '.claude/rules/planned.md']);

    expectPassed(runHook());
  });

  test('handles a path with a space and lists it on one line', () => {
    const spaced = '.claude/rules/with space.md';
    write(spaced, 'one\n');
    rebuildLockfile();
    must(['git', 'add', spaced, LOCKFILE]);
    expectPassed(runHook());

    write(spaced, 'two\n');
    rebuildLockfile();
    must(['git', 'add', LOCKFILE]);
    const result = runHook();

    expectBlocked(result);
    expect(result.output).toContain(`\n  ${spaced}\n`);
  });

  describe('partial staging with git add -p', () => {
    const lines = (first: string, last: string) =>
      [first, ...Array.from({ length: 20 }, (_, i) => `line ${i}`), last, ''].join('\n');
    let staged: string;

    beforeEach(() => {
      write(RULE, lines('top', 'bottom'));
      rebuildLockfile();
      must(['git', 'add', RULE, LOCKFILE]);
      must(['git', 'commit', '--quiet', '--no-verify', '-m', 'two hunks']);
      write(RULE, lines('TOP', 'BOTTOM'));
      must(['git', 'add', '-p', RULE], { stdin: 'y\nn\n' });
      staged = must(['git', 'show', `:${RULE}`]);
      expect(staged).toBe(lines('TOP', 'bottom'));
    });

    test('passes with a lockfile that matches the index', () => {
      const workingTree = readFileSync(join(repo, RULE), 'utf8');
      write(RULE, staged);
      rebuildLockfile();
      write(RULE, workingTree);
      must(['git', 'add', LOCKFILE]);

      expectPassed(runHook());
    });

    test('fails with a lockfile built from the working tree', () => {
      rebuildLockfile();
      must(['git', 'add', LOCKFILE]);

      expectBlocked(runHook());
    });
  });

  describe('under git commit (GIT_INDEX_FILE)', () => {
    beforeEach(() => {
      must(['git', 'config', 'core.hooksPath', join(REPO_ROOT, '.husky')]);
    });

    test.each([[[]], [['-a']]])('git commit %p judges the committed content', (flags) => {
      write(RULE, 'two\n');
      must(['git', 'add', RULE]);
      const before = head();
      expectBlocked(commit(...flags));
      expect(head()).toBe(before);

      rebuildLockfile();
      must(['git', 'add', LOCKFILE]);
      expectPassed(commit(...flags));
      expect(head()).not.toBe(before);
    });

    test.each([
      [[]],
      [['--only']],
    ])('git commit %p <file> ignores a stale change staged outside the commit', (flags) => {
      write(RULE, 'two\n');
      must(['git', 'add', RULE]);
      write('notes.txt', 'changed\n');

      expectPassed(commit(...flags, 'notes.txt'));
      expect(must(['git', 'show', '--name-only', '--format=', 'HEAD']).trim()).toBe('notes.txt');
    });

    test('git commit <file> fails without the lockfile and passes with it', () => {
      write(RULE, 'two\n');
      expectBlocked(commit(RULE));

      rebuildLockfile();
      expectBlocked(commit(RULE));
      expectPassed(commit(RULE, LOCKFILE));
    });

    test('a lockfile recording a force-added file outside the commit fails', () => {
      write('.claude/rules/ignored.md', 'local\n');
      must(['git', 'add', '-f', '.claude/rules/ignored.md']);
      rebuildLockfile();

      expectBlocked(commit('--only', LOCKFILE));
    });
  });

  test.each([
    ['the temporary directory cannot be created', { TMPDIR: '/nonexistent/dir' }],
    ['checkout-index fails', { GIT_SHIM: '1' }],
    ['the check is interrupted', { INTERRUPT_CHECK: '1' }],
  ])('fails closed when %s', (_label, extraEnv: Record<string, string>) => {
    if (extraEnv.GIT_SHIM) {
      writeFileSync(join(base, 'bin', 'git'), GIT_SHIM);
      chmodSync(join(base, 'bin', 'git'), 0o755);
    }

    const result = runHook(extraEnv);

    expect(result.output).toContain(`${LOCKFILE} was not checked`);
    expect(result.output).not.toContain(SLOW_STEP);
    expect(result.exitCode).toBe(1);
    expect(leftovers()).toEqual([]);
  });

  test.each([
    ['fails', 'exit 128'],
    ['prints nothing', 'exit 0'],
  ])('fails closed when `git rev-parse --local-env-vars` %s', (_label, action) => {
    writeFileSync(join(base, 'bin', 'git'), gitEnvVarsShim(action));
    chmodSync(join(base, 'bin', 'git'), 0o755);

    const result = runHook();

    expect(result.output).toContain(`${LOCKFILE} was not checked`);
    expect(result.output).not.toContain(SLOW_STEP);
    expect(result.exitCode).toBe(1);
    expect(leftovers()).toEqual([]);
  });

  test('worktree mode exits before the lockfile check', () => {
    const worktree = join(base, 'worktree');
    must(['git', 'worktree', 'add', '--quiet', worktree]);
    writeFileSync(join(worktree, RULE), 'stale\n');

    const { exitCode, output } = runHook({}, worktree);

    expect(exitCode).toBe(0);
    expect(output).toContain('worktree mode');
    expect(output).not.toContain(`Checking ${LOCKFILE}`);
  });
});

describe('.husky/pre-commit test step', () => {
  const summary = (fail: number) => `${ALL_FILES}\n 12 pass\n ${fail} fail`;
  const testStep = (exit: number, output: string) =>
    runHook({ STUB_TEST_EXIT: String(exit), STUB_TEST_OUTPUT: output });

  test('passes on exit 0 and logs the exit code', () => {
    const result = testStep(0, summary(0));

    expect(result.output).toContain('\nTest exit code: 0\n');
    expect(result.output).toContain('Coverage check passed');
    expect(result.exitCode).toBe(0);
  });

  test.each([
    ['" 0 fail" in the output, as with a leaked process.exitCode', 0],
    ['failed tests', 2],
  ])('fails on a non-zero exit with %s', (_label, fail) => {
    const result = testStep(1, summary(fail));

    expect(result.output).toContain('\nTest exit code: 1\n');
    expect(result.output).toContain('Tests failed');
    expect(result.output).not.toContain('All pre-commit checks passed');
    expect(result.exitCode).toBe(1);
  });

  test('fails without the "All files" coverage line, as CI does', () => {
    const result = testStep(0, ' 12 pass\n 0 fail');

    expect(result.output).toContain('coverage was not checked');
    expect(result.output).not.toContain('All pre-commit checks passed');
    expect(result.exitCode).toBe(1);
  });
});

describe('.husky/pre-commit HOME of the tests', () => {
  test('is a folder of this run, and every other step keeps the HOME of the user', () => {
    writeFileSync(join(base, 'home.log'), '');
    expectPassed(runHook());

    const calls = readFileSync(join(base, 'home.log'), 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split(' '));
    const tests = calls.filter(([command]) => command === 'test');
    expect(tests).toHaveLength(1);
    const [, home, testHome] = tests[0];
    expect(home).toStartWith(join(scratch, 'omcustom-precommit-test.'));
    expect(testHome).toBe(home);
    expect(existsSync(home)).toBe(false);

    const others = calls.filter(([command]) => command !== 'test');
    expect(others.length).toBeGreaterThan(2);
    for (const call of others) expect(call).toEqual([call[0], base, '']);
  });

  test('without it the tests do not start', () => {
    const shim = `#!/bin/sh\ncase "$1" in */home) exit 1 ;; esac\nexec "${Bun.which('mkdir')}" "$@"\n`;
    writeFileSync(join(base, 'bin', 'mkdir'), shim);
    chmodSync(join(base, 'bin', 'mkdir'), 0o755);

    const result = runHook();

    expect(result.output).toContain('Cannot create a HOME for the tests.');
    expect(result.output).not.toContain(SLOW_STEP);
    expect(result.exitCode).toBe(1);
    expect(readdirSync(scratch)).toEqual([]);
  });
});

describe('.husky/pre-commit bun version check', () => {
  const INSTALL = 'curl -fsSL https://bun.com/install | bash -s "bun-v1.4.5"';
  const check = (required: string, current: string) => {
    write('.bun-version', `${required}\n`);
    return runHook({ STUB_BUN_VERSION: current });
  };

  test.each([
    ['1.4.5', '1.4.2'],
    ['1.4.5', '1.3.14'],
    ['1.10.0', '1.9.9'],
    ['1.4.5', '1.4.5-canary.1'],
    ['1.4.5-canary.10', '1.4.5-canary.9'],
    ['1.4.5-canary.1', '1.4.5-canary'],
    ['1.4.5-beta', '1.4.5-alpha'],
    ['1.4.5-alpha', '1.4.5-1'],
  ])('with .bun-version %s stops on bun %s before the long steps', (required, current) => {
    const result = check(required, current);

    expect(result.output).toContain(`bun ${current} is older than .bun-version (${required}).`);
    expect(result.output).toContain('oven-sh/bun#34069');
    expect(result.output).not.toContain('Checking types');
    expect(result.output).not.toContain(SLOW_STEP);
    expect(result.exitCode).toBe(1);
  });

  test('names both versions and the official install command', () => {
    expect(check('v1.4.5', '1.4.2').output).toContain(INSTALL);
  });

  test.each([
    ['1.4.5', '1.4.5'],
    ['1.4.5', '1.4.5+a7733435c'],
    ['1.4.5', '1.4.6'],
    ['1.4.5', '1.10.0'],
    ['1.4.5', '1.4.6-canary.1'],
    ['1.4.5-canary.1', '1.4.5'],
  ])('with .bun-version %s passes on bun %s', (required, current) => {
    const result = check(required, current);

    expect(result.output).not.toContain('is older than');
    expect(result.output).not.toContain('not checked');
    expect(result.output).toContain(SLOW_STEP);
    expect(result.exitCode).toBe(0);
  });

  test('says so and goes on without .bun-version', () => {
    const result = runHook({ STUB_BUN_VERSION: '0.0.1' });

    expect(result.output).toContain('No readable .bun-version');
    expect(result.exitCode).toBe(0);
  });

  test.each([
    ['latest', '1.4.2'],
    ['', '1.4.2'],
    ['1.4.5', ''],
  ])('with .bun-version %p and bun %p says it cannot compare and goes on', (required, current) => {
    const result = check(required, current);

    expect(result.output).toContain('Cannot compare bun');
    expect(result.exitCode).toBe(0);
  });
});

describe('.husky/pre-commit test time limit', () => {
  /** Seconds the fake clock shows once `$CLOCK_TRIGGER` exists; 0 before. */
  const DATE_SHIM = `#!/bin/sh
if [ -e "$CLOCK_TRIGGER" ]; then echo "$CLOCK_AFTER"; else echo 0; fi
`;
  /**
   * A run that never ends, with a child in its own process group that ignores TERM. The child gets
   * the path as an argument, so its command line tells it from every other process. The rename: a
   * file that is there holds the whole number.
   */
  const HANG = `trap 'printf "Interrupted while still running:\\\\n  tests/stuck.test.ts\\\\n"; exit 143' TERM
perl -e 'setpgrp(0, 0); $SIG{TERM} = "IGNORE"; my $f = shift; open F, ">", "$f.new"; print F $$; close F; rename "$f.new", $f; sleep 90' "$CHILD_PID" &
wait
`;
  const testRunDirs = () =>
    readdirSync(scratch).filter((n) => n.startsWith('omcustom-precommit-test.'));
  function fakeClock(script: string, trigger: string, after: number): Record<string, string> {
    writeFileSync(join(base, 'bin', 'date'), DATE_SHIM);
    chmodSync(join(base, 'bin', 'date'), 0o755);
    writeFileSync(join(base, 'step.sh'), script);
    return {
      STUB_TEST_SCRIPT: join(base, 'step.sh'),
      CLOCK_TRIGGER: join(base, trigger),
      CLOCK_AFTER: String(after),
      CHILD_PID: join(base, 'child.pid'),
    };
  }

  test('stops the whole process tree at 1200 s, fails and keeps the output', () => {
    const result = runHook(fakeClock(HANG, 'child.pid', 1200));
    const mark = join(base, 'child.pid');
    const child = readPid(readFileSync(mark, 'utf8'), mark);
    const command = psOf(child, 'command');
    endRecorded([child], [mark]);

    expect(command).not.toContain(mark);
    expect(result.output).toContain(SLOW_STEP);
    expect(result.output).toContain('the time limit of 1200s was reached');
    expect(
      result.output.split('Interrupted while still running:\n  tests/stuck.test.ts')
    ).toHaveLength(3);
    expect(result.output).not.toContain('All pre-commit checks passed');
    expect(result.exitCode).toBe(1);
    expect(testRunDirs()).toEqual([]);
  }, 60_000);

  test('leaves a run alone one second before the limit', () => {
    const script = `: > "$CHILD_PID"
sleep 3
echo '${ALL_FILES}'
`;
    const result = runHook(fakeClock(script, 'child.pid', 1199));

    expect(existsSync(join(base, 'child.pid'))).toBe(true);
    expect(result.output).not.toContain('time limit');
    expect(result.output).toContain('All pre-commit checks passed');
    expect(result.exitCode).toBe(0);
    expect(testRunDirs()).toEqual([]);
  }, 30_000);
});
