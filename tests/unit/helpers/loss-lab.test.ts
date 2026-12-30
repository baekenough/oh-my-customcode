/**
 * The cleanup of the loss lab (#2146). The cases run `bun test` on small fixture files in a child
 * process with a TMPDIR of its own: they need tests and hooks that really fail or time out.
 *
 * Root ignores directory permissions, so the cases that depend on unlocking replace `rm` with one
 * that refuses a tree holding a directory without the owner bits, whoever runs it.
 */

import * as hooks from 'bun:test';
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import { existsSync } from 'node:fs';
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as lossLab from '../../helpers/loss-lab.js';

const source = (path: string): string => JSON.stringify(join(import.meta.dir, '../../..', path));

const CHILD_MS = 120_000;
const folders: string[] = [];

/** Also what a broken cleanup left behind locked; links are not followed. */
async function unlock(dir: string): Promise<void> {
  await chmod(dir, 0o700);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) await unlock(join(dir, entry.name));
  }
}

afterEach(async () => {
  for (const folder of folders.splice(0)) {
    await unlock(folder);
    await rm(folder, { recursive: true, force: true });
  }
}, CHILD_MS);

/** What every fixture starts with; `report` is read back after the child has ended. */
const PREAMBLE = `
import * as hooks from 'bun:test';
import { describe, expect, spyOn, test } from 'bun:test';
import { existsSync, writeFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import * as initModule from ${source('src/cli/init.ts')};
import { registryDir } from ${source('src/core/registry.ts')};
import { lab, useLossLab } from ${source('tests/helpers/loss-lab.ts')};

const here = import.meta.dir;
const outside = join(here, 'outside');
const report = {};
const save = () => writeFileSync(join(here, 'report.json'), JSON.stringify(report));
const mode = async (path) => (await fsp.stat(path)).mode & 0o777;
/** A folder outside the lab that links point at: nothing may change it */
async function makeOutside() {
  await fsp.mkdir(outside, { recursive: true });
  await fsp.writeFile(join(outside, 'kept'), 'kept');
  await fsp.chmod(outside, 0o500);
}
const outsideState = async () => [await mode(outside), await fsp.readFile(join(outside, 'kept'), 'utf-8')];
/** Locked folders inside locked folders, with a link out of the deepest one */
async function lockTree(base) {
  await fsp.mkdir(join(base, 'a/closed/deeper'), { recursive: true });
  await fsp.mkdir(join(base, 'a/readonly'));
  await fsp.writeFile(join(base, 'a/readonly/file'), 'x');
  await fsp.symlink(outside, join(base, 'a/closed/deeper/link'));
  await fsp.chmod(join(base, 'a/closed/deeper'), 0o000);
  await fsp.chmod(join(base, 'a/closed'), 0o000);
  await fsp.chmod(join(base, 'a/readonly'), 0o555);
  await fsp.chmod(join(base, 'a'), 0o555);
}
`;

async function runFixture(body: string) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'loss-fixture-')));
  folders.push(dir);
  const temp = join(dir, 'tmp');
  await mkdir(temp);
  await writeFile(join(dir, 'fixture.test.ts'), PREAMBLE + body);
  const env: Record<string, string | undefined> = { ...process.env, TMPDIR: temp, NO_COLOR: '1' };
  delete env.FORCE_COLOR;
  const child = Bun.spawn([process.execPath, 'test', './fixture.test.ts'], {
    cwd: dir,
    env,
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  const output = stdout + stderr;
  const report = existsSync(join(dir, 'report.json'))
    ? JSON.parse(await readFile(join(dir, 'report.json'), 'utf-8'))
    : {};
  const left = (await readdir(temp)).filter((name) => name.startsWith('omcustom-loss-'));
  return { code, output, report, temp, left };
}

/** How bun's summary counts the run */
const counted = (output: string, what: 'pass' | 'fail'): number =>
  Number(output.match(new RegExp(`^\\s*(\\d+) ${what}$`, 'm'))?.[1] ?? 0);

describe('loss lab cleanup', () => {
  it('keeps lab creation behind shared hooks with explicit limits', () => {
    expect(lossLab).not.toHaveProperty('createLossLab');
    const setup = spyOn(hooks, 'beforeAll').mockImplementation(() => {});
    const cleanup = spyOn(hooks, 'afterAll').mockImplementation(() => {});
    try {
      lossLab.useLossLab();
      expect(setup).toHaveBeenCalledWith(expect.any(Function), 60_000);
      expect(cleanup).toHaveBeenCalledWith(expect.any(Function), 60_000);
    } finally {
      setup.mockRestore();
      cleanup.mockRestore();
    }
  });

  it(
    'removes a case folder after its test, passing or failing, and the root at the end',
    async () => {
      const run = await runFixture(`
const real = hooks.onTestFinished;
report.limits = [];
spyOn(hooks, 'onTestFinished').mockImplementation((fn, limit) => {
  report.limits.push(limit ?? null);
  real(fn, limit);
});
useLossLab();
let folder;
test('passes', async () => {
  folder = dirname(await lab.project('empty'));
  report.root = lab.root;
  report.made = existsSync(folder);
});
test('fails on purpose', async () => {
  report.afterPassing = existsSync(folder);
  folder = dirname(await lab.project('empty'));
  expect('deliberate').toBe('failure');
});
test('leaves locked folders behind', async () => {
  report.afterFailing = existsSync(folder);
  await makeOutside();
  const project = await lab.project('empty');
  folder = dirname(project);
  await lockTree(project);
});
test('looks', async () => {
  report.afterLocked = existsSync(folder);
  report.outside = await outsideState();
  // Outside every case folder: only the last cleanup can take it
  await fsp.mkdir(join(lab.root, 'given'));
  await lockTree(join(lab.root, 'given'));
  save();
});
`);
      expect(run.report).toMatchObject({
        made: true,
        afterPassing: false,
        afterFailing: false,
        afterLocked: false,
        outside: [0o500, 'kept'],
        limits: [60_000, 60_000, 60_000],
      });
      // The only failure is the deliberate one: no hook added another
      expect([counted(run.output, 'pass'), counted(run.output, 'fail')]).toEqual([3, 1]);
      expect(run.output).toContain('(fail) fails on purpose');
      expect(run.code).toBe(1);
      expect(run.report.root.startsWith(join(run.temp, 'omcustom-loss-'))).toBe(true);
      expect(existsSync(run.report.root)).toBe(false);
      expect(run.left).toEqual([]);
    },
    CHILD_MS
  );

  it(
    'unlocks without following links, and keeps other and repeated errors visible',
    async () => {
      const run = await runFixture(`
const realRm = fsp.rm;
const calls = {};
const refuse = (code, message) => Object.assign(new Error(message), { code });
/** Whether a directory in the tree lacks an owner bit; links are not followed */
async function locked(path) {
  const stats = await fsp.lstat(path);
  if (!stats.isDirectory()) return false;
  if ((stats.mode & 0o700) !== 0o700) return true;
  for (const name of await fsp.readdir(path)) if (await locked(join(path, name))) return true;
  return false;
}
spyOn(fsp, 'rm').mockImplementation(async (path, options) => {
  const name = basename(String(path));
  calls[name] = (calls[name] ?? 0) + 1;
  if (name === 'case-1' && calls[name] === 1) throw refuse('EIO', 'injected-io-error');
  if (name === 'case-2') throw refuse('ENOTEMPTY', 'injected-repeated-failure');
  const unlockable = name === 'case-3' || name.startsWith('omcustom-loss-');
  if (unlockable && (await locked(path))) throw refuse('EACCES', 'injected-locked');
  if (name === 'case-4' && calls[name] === 1) throw refuse('EPERM', 'injected-link');
  return realRm(path, options);
});
useLossLab();
test('other error', async () => {
  await lab.project('empty');
});
test('repeated failure', async () => {
  await lab.project('empty');
});
let folder;
test('locked folders', async () => {
  await makeOutside();
  const project = await lab.project('empty');
  folder = dirname(project);
  await lockTree(project);
});
test('a link where the case folder was', async () => {
  report.lockedRemoved = !existsSync(folder);
  report.afterLocked = await outsideState();
  folder = dirname(await lab.project('empty'));
  await realRm(folder, { recursive: true });
  await fsp.symlink(outside, folder);
});
test('looks', async () => {
  report.afterLink = await outsideState();
  report.calls = { ...calls };
  // Outside every case folder, so the last cleanup has to unlock it
  await fsp.mkdir(join(lab.root, 'given'));
  await lockTree(join(lab.root, 'given'));
  save();
});
`);
      expect(run.output).toContain('injected-io-error');
      expect(run.output).toContain('(fail) other error');
      expect(run.output).toContain('injected-repeated-failure');
      expect(run.output).toContain('(fail) repeated failure');
      expect([counted(run.output, 'pass'), counted(run.output, 'fail')]).toEqual([3, 2]);
      expect(run.report).toMatchObject({
        lockedRemoved: true,
        afterLocked: [0o500, 'kept'],
        afterLink: [0o500, 'kept'],
        calls: { 'case-1': 1, 'case-2': 2, 'case-3': 2, 'case-4': 2 },
      });
      expect(run.left).toEqual([]);
    },
    CHILD_MS
  );

  it(
    'leaves nothing behind when the setup fails or throws, and adds no second error',
    async () => {
      const run = await runFixture(`
const log = console.log;
const registry = registryDir();
const init = spyOn(initModule, 'initCommand');
describe('init reports a failure', () => {
  hooks.beforeAll(() => {
    init.mockResolvedValue({ success: false, failed: true, errors: ['injected-init-failure'] });
  });
  useLossLab();
  test('never runs', () => {});
});
describe('init throws', () => {
  hooks.beforeAll(() => {
    init.mockRejectedValue(new Error('injected-init-throw'));
  });
  useLossLab();
  test('never runs', () => {});
});
describe('resolving the new root throws', () => {
  const realRealpath = fsp.realpath;
  let resolve;
  hooks.beforeAll(() => {
    resolve = spyOn(fsp, 'realpath').mockImplementation(async (path) => {
      if (basename(String(path)).startsWith('omcustom-loss-')) throw new Error('injected-realpath');
      return realRealpath(path);
    });
  });
  useLossLab();
  hooks.afterAll(() => resolve.mockRestore());
  test('never runs', () => {});
});
test('looks', async () => {
  report.consoleRestored = console.log === log;
  report.registryRestored = registryDir() === registry;
  report.folders = (await fsp.readdir(process.env.TMPDIR)).filter((n) => n.startsWith('omcustom-loss-'));
  report.asked = init.mock.calls.length;
  save();
});
`);
      expect(run.output).toContain('injected-init-failure');
      expect(run.output).toContain('injected-init-throw');
      expect(run.output).toContain('injected-realpath');
      expect(run.output).not.toContain('TypeError');
      expect([counted(run.output, 'pass'), counted(run.output, 'fail')]).toEqual([1, 3]);
      expect(run.report).toEqual({
        consoleRestored: true,
        registryRestored: true,
        folders: [],
        asked: 2,
      });
      expect(run.left).toEqual([]);
    },
    CHILD_MS
  );

  it(
    'removes the folder of a setup that finishes after its hook ran out of time',
    async () => {
      const run = await runFixture(`
const log = console.log;
const registry = registryDir();
const realInit = initModule.initCommand;
spyOn(initModule, 'initCommand').mockImplementation(async (options) => {
  await Bun.sleep(1500);
  const result = await realInit(options);
  report.finished = true;
  return result;
});
const realBeforeAll = hooks.beforeAll;
describe('slow setup', () => {
  // The lab asks for a minute; give it a fifth of a second
  const short = spyOn(hooks, 'beforeAll').mockImplementation((fn) => realBeforeAll(fn, 200));
  useLossLab();
  short.mockRestore();
  test('never runs', () => {});
});
test('after the slow setup', () => {
  report.consoleRestored = console.log === log;
  report.registryRestored = registryDir() === registry;
  save();
});
`);
      expect(run.output).toContain('hook timed out');
      expect(run.output).not.toContain('TypeError');
      // afterAll waited for the setup and put back what it had replaced
      expect([counted(run.output, 'pass'), counted(run.output, 'fail')]).toEqual([1, 1]);
      expect(run.report).toEqual({
        finished: true,
        consoleRestored: true,
        registryRestored: true,
      });
      expect(run.left).toEqual([]);
    },
    CHILD_MS
  );
});
