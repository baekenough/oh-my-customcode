/** The HOME that the preload tests/helpers/default-timeout.ts gives every test file */
import { describe, expect, it } from 'bun:test';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../../..');
const PRELOAD = join(ROOT, 'tests/helpers/default-timeout.ts');
const home = process.env.HOME ?? '';
const PRINT_HOME = ['-c', 'printf %s "$HOME"'];

describe('the HOME of the tests', () => {
  it('is an existing folder of this run and not the HOME of the user', () => {
    expect(home).not.toBe(userInfo().homedir);
    expect(basename(home)).toStartWith('omcustom-test-home-');
    expect(dirname(home)).toBe(resolve(process.env.OMCUSTOM_TEST_HOME || tmpdir()));
    expect(statSync(home).isDirectory()).toBe(true);
  });

  it('is what a child process sees', () => {
    expect(execFileSync('sh', PRINT_HOME, { encoding: 'utf8' })).toBe(home);
    const child = Bun.spawnSync(['sh', ...PRINT_HOME], { env: process.env });
    expect(child.stdout.toString()).toBe(home);
  });

  // A serial run loads the preload once, so its afterAll must not run before the last file is done.
  it.each([
    ['serial', []],
    ['parallel', ['--parallel=2']],
  ])('stays until the end of every file and is then removed: %s', (_name, args) => {
    const dir = mkdtempSync(join(tmpdir(), 'test-home-'));
    try {
      const temp = join(dir, 'temp');
      mkdirSync(temp);
      writeFileSync(join(dir, 'bunfig.toml'), `[test]\npreload = [${JSON.stringify(PRELOAD)}]\n`);
      const files = ['a', 'b', 'c'].map((name) => `./${name}.test.ts`);
      for (const file of files) {
        writeFileSync(
          join(dir, file),
          `import { afterAll, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
const write = () => execFileSync('sh', ['-c', ': > "$HOME/x"']);
afterAll(() => { write(); console.log('kept to the end'); });
test('x', write);
`
        );
      }
      const env = { ...process.env, TMPDIR: temp, OMCUSTOM_TEST_HOME: temp };
      const run = spawnSync(process.execPath, ['test', ...args, ...files], {
        cwd: dir,
        encoding: 'utf8',
        env,
      });
      // With --parallel, bun passes the output of the files on to stderr.
      const kept = `${run.stdout}${run.stderr}`.match(/^kept to the end$/gm);
      expect([run.status, kept?.length]).toEqual([0, 3]);
      expect(readdirSync(temp)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // bun reads only the bunfig.toml of the working folder.
  it('is also set by `bun test` in every package with tests', () => {
    const tests = [...new Bun.Glob('packages/*/src/**/*.test.ts').scanSync(ROOT)];
    const packages = [...new Set(tests.map((path) => path.split('/').slice(0, 2).join('/')))];
    expect(packages.length).toBeGreaterThan(0);
    for (const dir of ['.', ...packages]) {
      const config = join(ROOT, dir, 'bunfig.toml');
      expect([dir, existsSync(config)]).toEqual([dir, true]);
      const { test } = Bun.TOML.parse(readFileSync(config, 'utf8')) as {
        test: { preload: string[] };
      };
      const preloads = test.preload.map((path) => resolve(ROOT, dir, path));
      expect(preloads).toContain(PRELOAD);
    }
  });
});
