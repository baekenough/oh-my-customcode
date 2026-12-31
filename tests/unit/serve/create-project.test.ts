/**
 * serve: a page that creates something saves into the project that it shows (#2148). The registry
 * is read from the home folder, so every call runs in a process with a home folder of its own.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { projectAction } from '../../../packages/serve/src/lib/definition.js';
import { projectSlug } from '../../../packages/serve/src/lib/server/projects.js';

const REPO = join(import.meta.dir, '../../..');
const ROUTES = join(REPO, 'packages/serve/src/routes');

const KINDS = [
  { route: 'agents', file: '.claude/agents/my-new-one.md', field: 'content' },
  { route: 'skills', file: '.claude/skills/my-new-one/SKILL.md', field: 'content' },
  { route: 'guides', file: 'guides/my-new-one/README.md', field: 'body' },
];
const TEXT = '---\nname: my-new-one\ndescription: x\nmodel: opus\ntools: []\n---\n\nText\n';

// Runs one step of a page and prints what the page gets: its data, a refusal, an error or a redirect.
const CALL = `
const [file, step, address, fields] = process.argv.slice(2);
const page = await import(file);
const url = new URL(address, 'http://localhost');
const body = new FormData();
for (const [key, value] of Object.entries(JSON.parse(fields))) body.set(key, value);
const request = { formData: async () => body };
const layout = await import(${JSON.stringify(join(ROUTES, '+layout.server.ts'))});
const event = { url, request, parent: async () => layout.load({ url }) };
let result;
try {
  const value = await (step === 'load' ? page.load(event) : page.actions[step](event));
  result = value.data ? { status: value.status, ...value.data } : value;
} catch (thrown) {
  result = { status: thrown.status, location: thrown.location, error: thrown.body?.message };
}
console.log(JSON.stringify(result));
`;

let base: string;
let home: string;
/** The project of the server and the one that the address selects. */
let main: string;
let other: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'create-project-')));
  home = join(base, 'home');
  main = join(base, 'main-app');
  other = join(base, 'other-app');
  for (const dir of [join(home, '.oh-my-customcode'), main, other]) {
    mkdirSync(dir, { recursive: true });
  }
  register(main, other);
  writeFileSync(join(base, 'call.ts'), CALL);
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

function register(...paths: string[]): void {
  const entry = { version: '1.0.0', installedAt: '', updatedAt: '' };
  const projects = Object.fromEntries(paths.map((path) => [path, entry]));
  writeFileSync(join(home, '.oh-my-customcode/projects.json'), JSON.stringify({ projects }));
}

function call(route: string, step: string, address: string, fields: Record<string, string> = {}) {
  const file = join(ROUTES, route, 'create/+page.server.ts');
  const { stdout, stderr } = spawnSync(
    process.execPath,
    [join(base, 'call.ts'), file, step, address, JSON.stringify(fields)],
    {
      encoding: 'utf8',
      cwd: REPO,
      env: {
        ...process.env,
        HOME: home,
        OMCUSTOM_REGISTRY_DIR: '',
        OMCUSTOM_PROJECT_ROOT: main,
        PATH: `${join(base, 'bin')}:${process.env.PATH}`,
      },
    }
  );
  if (!stdout) throw new Error(stderr);
  return JSON.parse(stdout.trim().split('\n').pop() ?? '');
}

for (const { route, file, field } of KINDS) {
  const save = (query: string, root: string) =>
    call(route, 'save', `/${route}/create?/save${query}`, {
      name: 'my-new-one',
      [field]: TEXT,
      outside: '',
      root,
    });

  describe(`${route}: the selected project`, () => {
    it('gets the file, and the page stays in it', () => {
      const shown = call(route, 'load', `/${route}/create?project=other-app`);
      expect(shown.root).toBe(other);
      expect(join(shown.folder, file.split(`${route}/`)[1])).toBe(join(other, file));

      expect(save('&project=other-app', shown.root)).toEqual({
        status: 303,
        location: `/${route}/my-new-one?project=${projectSlug(other)}`,
      });
      expect(readFileSync(join(other, file), 'utf8')).toBe(TEXT);
      expect(readdirSync(main)).toEqual([]);
    });

    it('is the one of the server without a selection', () => {
      expect(call(route, 'load', `/${route}/create`).root).toBe(main);
      expect(save('', main)).toEqual({ status: 303, location: `/${route}/my-new-one` });
      expect(readFileSync(join(main, file), 'utf8')).toBe(TEXT);
      expect(readdirSync(other)).toEqual([]);
    });

    it('decides alone whether a name is taken', () => {
      mkdirSync(dirname(join(main, file)), { recursive: true });
      writeFileSync(join(main, file), 'mine');
      expect(save('', main).status).toBe(409);
      expect(save('&project=other-app', other).status).toBe(303);
      expect(readFileSync(join(main, file), 'utf8')).toBe('mine');
      expect(save('&project=other-app', other).status).toBe(409);
    });

    it('is never replaced by the default when it is not known', () => {
      for (const [step, address] of [
        ['load', `/${route}/create?project=nobody`],
        ['analyze', `/${route}/create?/analyze&project=nobody`],
        ['save', `/${route}/create?/save&project=nobody`],
      ]) {
        const fields = { input: 'Go', name: 'my-new-one', [field]: TEXT, outside: '', root: main };
        const result = call(route, step, address, fields);
        expect(result.status).toBe(404);
        expect(result.error).toContain('nobody');
      }
      expect(readdirSync(main)).toEqual([]);
    });

    it('is refused when its folder has gone', () => {
      renameSync(other, join(base, 'moved'));
      expect(call(route, 'load', `/${route}/create?project=other-app`).status).toBe(404);
      expect(save('&project=other-app', other).status).toBe(404);
      expect(existsSync(other)).toBe(false);
      expect(readdirSync(main)).toEqual([]);
    });

    it('is refused when the address means another folder than the page showed', () => {
      // The name alone selects another project of this name when the first is no longer registered.
      const twin = join(base, 'elsewhere/other-app');
      mkdirSync(twin, { recursive: true });
      register(main, twin);
      const refused = save('&project=other-app', other);
      expect(refused.status).toBe(409);
      expect(refused.error).toContain(twin);
      expect(readdirSync(twin)).toEqual([]);
      expect(readdirSync(other)).toEqual([]);
    });

    it('is the folder in which Claude is asked', () => {
      mkdirSync(join(base, 'bin'));
      writeFileSync(
        join(base, 'bin/claude'),
        `#!/bin/bash\npwd -P > "${base}/asked-in"\ncat > /dev/null\n`
      );
      chmodSync(join(base, 'bin/claude'), 0o755);
      const address = `/${route}/create?/analyze&project=other-app`;
      expect(call(route, 'analyze', address, { input: 'Go code' }).success).toBe(true);
      expect(readFileSync(join(base, 'asked-in'), 'utf8').trim()).toBe(other);
    });

    it('is named on the page and kept in its forms and links', () => {
      const page = readFileSync(join(ROUTES, route, 'create/+page.svelte'), 'utf8');
      expect(page).toContain(
        'Project: <code class="font-mono text-zinc-300 break-all">{data.root}'
      );
      expect(page).toContain('{outside || data.folder}/');
      expect(page).toContain('<input type="hidden" name="root" value={data.root} />');
      for (const step of ['analyze', 'save']) {
        expect(page).toContain(`action={projectAction('${step}', data.selectedProject)}`);
        expect(projectAction(step, 'other-app')).toBe(`?/${step}&project=other-app`);
        expect(projectAction(step, null)).toBe(`?/${step}`);
      }
      const links = [...page.matchAll(/href=(\S+[^>\n]*?\}|"[^"]*")/g)].map((match) => match[1]);
      expect(links).toEqual(Array(2).fill(`{projectLink('/${route}', data.selectedProject)}`));
    });
  });
}
