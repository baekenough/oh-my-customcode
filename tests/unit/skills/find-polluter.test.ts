import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const script = resolve(
  import.meta.dir,
  '../../../.claude/skills/systematic-debugging/find-polluter.sh'
);
let cwd: string;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), 'find-polluter-'));
});

afterEach(() => {
  rmSync(cwd, { recursive: true, force: true });
});

function run(cmd: string[], path = process.env.PATH) {
  const env = { HOME: cwd, TMPDIR: cwd, PATH: path, NO_COLOR: '1' };
  const result = Bun.spawnSync(cmd, { cwd, env });
  return { code: result.exitCode, output: result.stdout.toString() + result.stderr.toString() };
}

function poll(runner = './runner', path?: string, pattern = 'TARGET') {
  return run(['/bin/bash', script, runner, pattern, '5'], path);
}

function fakeRunner(body: string, candidate = 'a.test.ts', victim = 'b.test.ts') {
  writeFileSync(join(cwd, candidate), '');
  writeFileSync(join(cwd, victim), 'TARGET');
  writeFileSync(join(cwd, 'runner'), `#!/bin/bash\n${body}\n`, { mode: 0o755 });
}

describe('find-polluter.sh with bun test', () => {
  test('identifies the file that changed shared state before the victim', () => {
    const files = ['a.test.ts', 'b.test.ts', 'c.test.ts'];
    const define = (file: string, name: string, body: string) =>
      writeFileSync(
        join(cwd, file),
        `import { test, expect } from 'bun:test'; test('${name}', () => { ${body} });`
      );

    // Discover Bun's file order on this filesystem before assigning the roles.
    for (const file of files) define(file, 'harmless', '');
    const order = run(['bun', 'test']);
    expect(order.code).toBe(0);
    for (const file of files) expect(order.output).toContain(`${file}:`);
    files.sort((a, b) => order.output.indexOf(a) - order.output.indexOf(b));
    const [polluter, , victim] = files;
    define(polluter, 'sets state', 'globalThis.dirty = true;');
    define(victim, 'TARGET', 'expect(globalThis.dirty).toBeUndefined();');
    const result = poll('bun test');
    expect(result.code).toBe(0);
    expect(result.output).toContain(`POLLUTER FOUND: ./${polluter}`);
  });

  test('recognizes (fail) when the only file fails in isolation', () => {
    writeFileSync(
      join(cwd, 'b.test.ts'),
      "import { test, expect } from 'bun:test'; test('TARGET', () => expect(1).toBe(0));"
    );
    const result = poll('bun test');
    expect(result.code).toBe(0);
    expect(result.output).toContain('not a pollution issue');
    expect(result.output).not.toContain('pollution confirmed');
  });
});

describe('find-polluter.sh with controlled runner output', () => {
  test('captures exit 1 once per run and keeps each path in one argument', () => {
    fakeRunner(
      `echo "$#|$1|$2" >> calls
if [[ $# == 1 ]]; then echo PASS; exit 0; fi
echo "FAIL TARGET" >&2
exit 1`,
      'a space.test.ts',
      'b space.test.ts'
    );
    const result = poll();
    expect(result.code).toBe(0);
    expect(result.output).toContain('POLLUTER FOUND: ./a space.test.ts');
    expect(readFileSync(join(cwd, 'calls'), 'utf8').trim().split('\n')).toEqual([
      '0||',
      '1|./b space.test.ts|',
      '2|./a space.test.ts|./b space.test.ts',
    ]);
  });

  test('does not blame a subset that fails only a different test', () => {
    fakeRunner(`case $# in
  0) echo "FAIL TARGET";;
  1) echo "PASS TARGET"; exit 0;;
  2) echo "PASS TARGET"; echo "FAIL OTHER";;
esac
exit 1`);
    const result = poll();
    expect(result.code).toBe(0);
    expect(result.output).toContain('Polluter not found');
    expect(result.output).not.toContain('POLLUTER FOUND');
  });

  test('requires a target failure in the full suite', () => {
    fakeRunner('echo "(pass) TARGET"; echo "(fail) OTHER"; exit 1');
    const result = poll();
    expect(result.code).toBe(0);
    expect(result.output).not.toContain('pollution confirmed');
    expect(result.output).not.toContain('POLLUTER FOUND');
  });

  test('handles an empty candidate list after isolation passes', () => {
    fakeRunner('if [[ $# == 0 ]]; then echo "FAIL TARGET"; exit 1; fi; echo PASS', 'ignore.txt');
    const result = poll();
    expect(result.code).toBe(0);
    expect(result.output).toContain('Polluter not found');
  });

  for (const marker of [
    'FAIL TARGET',
    '● suite › TARGET',
    '✗ TARGET',
    '× TARGET',
    '1) group\n       TARGET:',
  ]) {
    test(`recognizes a failure in isolation with ${marker.split(' ')[0]}`, () => {
      fakeRunner(`echo '${marker}'; exit 1`);
      expect(poll().output).toContain('not a pollution issue');
    });
  }

  test('reports a missing command', () => {
    fakeRunner('exit 0');
    const result = poll('./missing');
    expect(result.code).toBe(1);
    expect(result.output).toContain('Could not start');
    expect(result.output).not.toContain('pattern');
  });

  test('stops if a subset times out even after printing a failure', () => {
    fakeRunner(`case $# in
  0) echo "FAIL TARGET"; exit 1;;
  1) echo "PASS TARGET";;
  2) echo "FAIL TARGET"; exit 124;;
esac`);
    const result = poll();
    expect(result.code).toBe(1);
    expect(result.output).toContain('timed out');
    expect(result.output).not.toContain('POLLUTER FOUND');
    expect(result.output).not.toContain('No failure');
  });

  test('runs without timeout, falls back to gtimeout, and prefers timeout', () => {
    const bin = join(cwd, 'bin');
    mkdirSync(bin);
    for (const tool of ['bash', 'find', 'sort', 'grep', 'awk']) {
      const path = Bun.which(tool);
      if (!path) throw new Error(`Missing ${tool}`);
      symlinkSync(path, join(bin, tool));
    }
    fakeRunner('echo "FAIL TARGET"; exit 1');
    const unlimited = poll('./runner', bin);
    expect(unlimited.output).toContain('without a time limit');
    expect(unlimited.output).toContain('not a pollution issue');
    writeFileSync(join(bin, 'gtimeout'), '#!/bin/bash\nexit 124\n', { mode: 0o755 });
    const limited = poll('./runner', bin);
    expect(limited.code).toBe(1);
    expect(limited.output).toContain('timed out');
    expect(limited.output).not.toContain('POLLUTER FOUND');
    writeFileSync(join(bin, 'timeout'), '#!/bin/bash\nshift\nexec "$@"\n', { mode: 0o755 });
    expect(poll('./runner', bin).output).toContain('not a pollution issue');
  });
});

describe('find-polluter.sh pattern and runner handling', () => {
  test('treats the pattern as a literal string in the output and in the files', () => {
    // As a regular expression "[api] rejects" matches "p rejects" and not the literal title.
    fakeRunner(`case $# in
  1) echo PASS; exit 0;;
esac
echo "FAIL [api] rejects expired token"; exit 1`);
    writeFileSync(join(cwd, 'a.test.ts'), 'p rejects expired token');
    writeFileSync(join(cwd, 'b.test.ts'), '[api] rejects expired token');
    const result = poll('./runner', undefined, '[api] rejects');
    expect(result.code).toBe(0);
    expect(result.output).toContain('Failing test is in: ./b.test.ts');
    expect(result.output).toContain('POLLUTER FOUND: ./a.test.ts');
  });

  test('stops with a list when the pattern is in more than one test file', () => {
    fakeRunner('echo "FAIL TARGET"; exit 1');
    writeFileSync(join(cwd, 'a.test.ts'), '// mentions TARGET');
    const result = poll();
    expect(result.code).toBe(1);
    expect(result.output).toContain('more than one test file');
    expect(result.output).toContain('  ./a.test.ts\n  ./b.test.ts\n');
    expect(result.output).not.toContain('pollution confirmed');
  });

  test('reports that no file contains the pattern', () => {
    fakeRunner('echo "FAIL TARGET"; exit 1', 'a.test.ts', 'ignore.txt');
    const result = poll();
    expect(result.code).toBe(1);
    expect(result.output).toContain('Could not find file containing test: TARGET');
    expect(result.output).not.toContain('unbound variable');
  });

  test('stops when the runner fails without naming a failed test', () => {
    fakeRunner('echo "SyntaxError while loading TARGET"; exit 1');
    const result = poll();
    expect(result.code).toBe(1);
    expect(result.output).toContain('Test runner failed (exit 1)');
  });

  test('stops when the runner is killed by a signal after printing a failure', () => {
    fakeRunner('echo "FAIL TARGET"; exit 139');
    const result = poll();
    expect(result.code).toBe(1);
    expect(result.output).toContain('Test runner failed (exit 139)');
  });

  test('reads a failed title inside color codes', () => {
    fakeRunner(`printf '\\033[31m(fail)\\033[0m TARGET\\n'; exit 1`);
    expect(poll().output).toContain('not a pollution issue');
  });

  test('does not read a Jest file line as a failed title', () => {
    fakeRunner('echo "FAIL ./TARGET.test.ts"; echo "  ✕ OTHER"; echo "  ✓ TARGET"; exit 1');
    const result = poll();
    expect(result.code).toBe(0);
    expect(result.output).toContain("No failure reported for 'TARGET'");
  });

  test('does not read the Vitest file prefix as part of the title', () => {
    fakeRunner('echo "FAIL TARGET.test.ts > suite > OTHER"; echo "PASS TARGET"; exit 1');
    const result = poll();
    expect(result.code).toBe(0);
    expect(result.output).toContain("No failure reported for 'TARGET'");
  });

  test('finds a polluter that is not the first candidate', () => {
    // Fails in the full suite, and whenever c.test.ts runs before the victim.
    fakeRunner(
      `[[ $# == 0 || " $* " == *" ./c.test.ts "*"./z.test.ts "* ]] || { echo PASS; exit 0; }
echo "FAIL TARGET"; exit 1`,
      'a.test.ts',
      'z.test.ts'
    );
    for (const file of ['b.test.ts', 'c.test.ts', 'd.test.ts']) writeFileSync(join(cwd, file), '');
    const result = poll();
    expect(result.code).toBe(0);
    expect(result.output).toContain('POLLUTER FOUND: ./c.test.ts');
  });

  test('uses no command that needs bash 4', () => {
    expect(readFileSync(script, 'utf8')).not.toMatch(/^[^#]*\b(mapfile|readarray)\b/m);
  });
});

describe('find-polluter.sh search and inputs', () => {
  test('narrows to the left more than once', () => {
    // Eight candidates, the polluter is the second one.
    fakeRunner(
      `[[ $# == 0 || " $* " == *" ./b.test.ts "*"./z.test.ts "* ]] || { echo PASS; exit 0; }
echo "FAIL TARGET"; exit 1`,
      'a.test.ts',
      'z.test.ts'
    );
    for (const name of ['b', 'c', 'd', 'e', 'f', 'g', 'h']) {
      writeFileSync(join(cwd, `${name}.test.ts`), '');
    }
    const result = poll();
    expect(result.code).toBe(0);
    expect(result.output).toContain('POLLUTER FOUND: ./b.test.ts');
  });

  test('ends with the usage text when an argument is missing', () => {
    fakeRunner('exit 0');
    for (const args of [[], ['./runner']]) {
      const result = run(['/bin/bash', script, ...args]);
      expect(result.code).toBe(1);
      expect(result.output).toContain('Usage:');
      expect(result.output).not.toContain('Collecting test files');
    }
  });

  test('leaves node_modules out of the test files', () => {
    fakeRunner('echo "FAIL TARGET"; exit 1');
    mkdirSync(join(cwd, 'node_modules/dep'), { recursive: true });
    writeFileSync(join(cwd, 'node_modules/dep/x.test.ts'), 'TARGET');
    const result = poll();
    expect(result.output).toContain('Found 2 test files');
    expect(result.output).not.toContain('more than one test file');
  });
});
