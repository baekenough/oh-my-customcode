/**
 * serve: the list of projects follows the registry while the server runs, and a broken registry
 * leaves the default project usable. In this process, with a home folder of its own; the list is
 * kept for 30 seconds, so the clock is moved instead of waiting.
 */
import { afterEach, beforeEach, expect, it, type Mock, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import { join } from 'node:path';
import { selectProject } from '../../../packages/serve/src/lib/server/projects.js';
import { serverEnv } from '../../../src/cli/serve.js';
import { registryDir } from '../../../src/core/registry.js';

const ONE = '/work/one';
const TWO = '/work/two';
const DEFAULT = '/work/default';

let home: string;
const NAMES = ['HOME', 'OMCUSTOM_REGISTRY_DIR', 'OMCUSTOM_PROJECT_ROOT'] as const;
let saved: Array<string | undefined>;
let homedir: Mock<typeof os.homedir>;
let clock: Mock<typeof Date.now>;
/** Goes on from test to test: a list from the future would stay valid. */
let time = Date.now();

beforeEach(() => {
  home = mkdtempSync(join(os.tmpdir(), 'project-registry-'));
  mkdirSync(join(home, '.oh-my-customcode'));
  saved = NAMES.map((name) => process.env[name]);
  process.env.HOME = home;
  delete process.env.OMCUSTOM_REGISTRY_DIR;
  process.env.OMCUSTOM_PROJECT_ROOT = DEFAULT;
  homedir = spyOn(os, 'homedir').mockReturnValue(home);
  time += 31_000;
  clock = spyOn(Date, 'now').mockImplementation(() => time);
});

afterEach(() => {
  clock.mockRestore();
  homedir.mockRestore();
  for (const [index, name] of NAMES.entries()) {
    const value = saved[index];
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(home, { recursive: true, force: true });
});

const write = (text: string): void =>
  writeFileSync(join(home, '.oh-my-customcode/projects.json'), text);
const register = (...paths: string[]): void =>
  write(JSON.stringify({ projects: Object.fromEntries(paths.map((path) => [path, {}])) }));

it('a project that is registered later can be selected after 30 seconds', async () => {
  register(TWO);
  expect((await selectProject('one')).projectNotFound).toBe(true);

  register(TWO, ONE);
  time += 29_000;
  expect((await selectProject('one')).projectNotFound).toBe(true);
  time += 1_000;
  const { projects, root, projectNotFound } = await selectProject('one');
  expect(projects.map(({ path }) => path)).toEqual([ONE, TWO]);
  expect([root, projectNotFound]).toEqual([ONE, false]);
});

/** The registry is where the CLI has it: `registryDir` of the CLI says where it goes here. */
for (const [what, place] of [
  ['OMCUSTOM_REGISTRY_DIR names a folder', { OMCUSTOM_REGISTRY_DIR: 'elsewhere' }],
  ['OMCUSTOM_REGISTRY_DIR is empty', { OMCUSTOM_REGISTRY_DIR: '' }],
  ['HOME is another folder', { HOME: 'other-home' }],
  ['HOME is empty', { HOME: '' }],
] as const) {
  it(`the registry is found where the CLI has it when ${what}`, async () => {
    register(TWO); // in the home folder, where nobody may look when the variable is set
    for (const [name, value] of Object.entries(place)) {
      process.env[name] = value === '' ? '' : join(home, value);
    }
    const dir = registryDir();
    if (what === 'HOME is empty') {
      // The home folder of the system, here the one of the test
      expect(dir).toBe(join(home, '.oh-my-customcode'));
    }
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'projects.json'), JSON.stringify({ projects: { [ONE]: {} } }));
    expect((await selectProject(null)).projects.map(({ path }) => path)).toEqual([ONE]);
  });
}

it('the CLI passes the folder of the registry on to the server', () => {
  process.env.OMCUSTOM_REGISTRY_DIR = '/work/registry';
  expect(serverEnv(DEFAULT, 4321).OMCUSTOM_REGISTRY_DIR).toBe('/work/registry');
});

it('the projects are sorted by name, then by path, whatever their versions', async () => {
  // The version in the folder of the server says nothing: that can be any project of the user.
  const { version } = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'));
  const versions = {
    '/work/zoo': '1.0.0',
    '/work/b/app': '1.0.0',
    '/z/bar': '1.0.0',
    '/work/a/app': version,
    '/work/Cat': version,
  };
  const entries = Object.entries(versions).map(([path, v]) => [path, { version: v }]);
  write(JSON.stringify({ projects: Object.fromEntries(entries) }));

  const { projects, ambiguous, root } = await selectProject('app');
  expect(projects.map(({ path }) => path)).toEqual([
    '/work/a/app',
    '/work/b/app',
    '/z/bar',
    '/work/Cat',
    '/work/zoo',
  ]);
  // The choices that the error names are in the same order.
  expect(ambiguous?.match(/\(\S+\)/g)).toEqual(['(/work/a/app)', '(/work/b/app)']);
  expect(root).toBe(DEFAULT);
});

for (const [what, text] of [
  ['is missing', undefined],
  ['is cut off', `{"projects": {"${ONE}": {`],
  ['is no object', '[]'],
  ['has no projects', '{"projects": null}'],
] as const) {
  it(`without a selection the default project is shown when the registry ${what}`, async () => {
    if (text !== undefined) write(text);
    expect(await selectProject(null)).toMatchObject({
      projects: [],
      root: DEFAULT,
      selectedProject: null,
      projectNotFound: false,
    });
    expect((await selectProject('one')).projectNotFound).toBe(true);
  });
}
