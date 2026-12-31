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

const ONE = '/work/one';
const TWO = '/work/two';
const DEFAULT = '/work/default';

let home: string;
let savedRoot: string | undefined;
let homedir: Mock<typeof os.homedir>;
let clock: Mock<typeof Date.now>;
/** Goes on from test to test: a list from the future would stay valid. */
let time = Date.now();

beforeEach(() => {
  home = mkdtempSync(join(os.tmpdir(), 'project-registry-'));
  mkdirSync(join(home, '.oh-my-customcode'));
  savedRoot = process.env.OMCUSTOM_PROJECT_ROOT;
  process.env.OMCUSTOM_PROJECT_ROOT = DEFAULT;
  homedir = spyOn(os, 'homedir').mockReturnValue(home);
  time += 31_000;
  clock = spyOn(Date, 'now').mockImplementation(() => time);
});

afterEach(() => {
  clock.mockRestore();
  homedir.mockRestore();
  if (savedRoot === undefined) delete process.env.OMCUSTOM_PROJECT_ROOT;
  else process.env.OMCUSTOM_PROJECT_ROOT = savedRoot;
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
