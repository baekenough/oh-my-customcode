/**
 * serve: `?project=` selects one project and never guesses (#2148). The registry is read from the
 * home folder, so every question is asked in a process with a home folder of its own.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO = join(import.meta.dir, '../../..');
const SERVE = join(REPO, 'packages/serve/src');
const DEFAULT = '/work/default';
const ONE = '/work/a/app';
const TWO = '/work/b/app';
const HANGUL = '/work/한글-프로젝트';
const MIXED = '/work/My App';
const ALL = [ONE, TWO, HANGUL, MIXED];

// Loads the layout for each wanted project, and says whether a page may write there.
const ASK = `
const { projects } = await import(${JSON.stringify(join(SERVE, 'routes/+layout.server.ts'))}).then(
  (m) => (globalThis.layout = m, m.load({ url: new URL('http://localhost/') })));
const { projectToWrite } = await import(${JSON.stringify(join(SERVE, 'lib/server/save-definition.ts'))});
const answers = [];
for (const wanted of JSON.parse(process.argv[2])) {
  const url = new URL('http://localhost/agents');
  if (wanted !== null) url.searchParams.set('project', wanted);
  const refusal = (await projectToWrite(url)).refusal?.error;
  try {
    const { root, selectedProject, projectNotFound } = await layout.load({ url });
    answers.push({ root, selectedProject, projectNotFound, refusal });
  } catch (thrown) { answers.push({ status: thrown.status, error: thrown.body?.message, refusal }); }
}
console.log(JSON.stringify({ slugs: Object.fromEntries(projects.map((p) => [p.path, p.slug])), answers }));
`;

interface Answer {
  root?: string;
  selectedProject?: string | null;
  projectNotFound?: boolean;
  status?: number;
  error?: string;
  refusal?: string;
}

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'project-slug-'));
  mkdirSync(join(home, '.oh-my-customcode'));
  writeFileSync(join(home, 'ask.ts'), ASK);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function ask(
  registered: string[],
  ...wanted: Array<string | null>
): { slugs: Record<string, string>; answers: Answer[] } {
  const entry = { version: '1.0.0', installedAt: '', updatedAt: '' };
  const projects = Object.fromEntries(registered.map((path) => [path, entry]));
  writeFileSync(join(home, '.oh-my-customcode/projects.json'), JSON.stringify({ projects }));
  const { stdout, stderr } = spawnSync(
    process.execPath,
    [join(home, 'ask.ts'), JSON.stringify(wanted)],
    {
      encoding: 'utf8',
      cwd: REPO,
      env: {
        ...process.env,
        HOME: home,
        OMCUSTOM_REGISTRY_DIR: '',
        OMCUSTOM_PROJECT_ROOT: DEFAULT,
      },
    }
  );
  if (!stdout) throw new Error(stderr);
  return JSON.parse(stdout.trim().split('\n').pop() ?? '');
}

describe('slug of a project', () => {
  it('is its own for folders of the same name and without Latin letters', () => {
    const { slugs } = ask(ALL);
    expect(new Set(Object.values(slugs)).size).toBe(ALL.length);
    const { answers } = ask(ALL, ...ALL.map((path) => slugs[path]));
    for (const [index, path] of ALL.entries()) {
      expect(slugs[path]).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(answers[index]).toMatchObject({
        root: path,
        selectedProject: slugs[path],
        projectNotFound: false,
      });
    }
  });

  it('does not depend on the other projects or their order', () => {
    const slug = ask([ONE]).slugs[ONE];
    expect(ask([TWO, HANGUL, ONE], slug).answers[0].root).toBe(ONE);
    expect(ask([TWO], slug).answers[0]).toMatchObject({ root: DEFAULT, projectNotFound: true });
  });
});

describe('an address with only the name', () => {
  it('selects the only project of this name, and the page gets the full slug', () => {
    const { slugs, answers } = ask(ALL, 'my-app', 'My App', '한글-프로젝트');
    expect(answers.map((answer) => answer.root)).toEqual([MIXED, MIXED, HANGUL]);
    expect(answers.map((answer) => answer.selectedProject)).toEqual([
      slugs[MIXED],
      slugs[MIXED],
      slugs[HANGUL],
    ]);
  });

  it('is an error that names the choices when several projects have the name', () => {
    const { slugs, answers } = ask(ALL, 'app');
    expect(answers[0].status).toBe(404);
    for (const path of [ONE, TWO]) {
      expect(answers[0].error).toContain(`?project=${slugs[path]} (${path})`);
    }
    expect(answers[0].refusal).toBe(answers[0].error);
  });

  it('is not known for a part of a name, and no selection means the default', () => {
    const { answers } = ask(ALL, 'ap', 'project', '한글', null, '');
    expect(answers.map((answer) => answer.projectNotFound)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(answers.every((answer) => answer.root === DEFAULT)).toBe(true);
  });
});
