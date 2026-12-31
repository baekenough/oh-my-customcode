/**
 * serve: the save steps of the pages that create agents, skills and guides (#2148). The file or
 * folder and `name:` are the same, nothing that exists is replaced, and nothing is written outside.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const REPO = join(import.meta.dir, '../../..');
const ROUTES = join(REPO, 'packages/serve/src/routes');

interface Kind {
  route: string;
  dir: string;
  file: (name: string) => string;
  field: string;
}
const KINDS: Kind[] = [
  { route: 'agents', dir: '.claude/agents', file: (name) => `${name}.md`, field: 'content' },
  { route: 'skills', dir: '.claude/skills', file: (name) => `${name}/SKILL.md`, field: 'content' },
  { route: 'guides', dir: 'guides', file: (name) => `${name}/README.md`, field: 'body' },
];

const definition = (name: string): string =>
  `---\nname: ${name}\ndescription: "x"\nmodel: sonnet\ntools: []\n---\n\nText`;

interface Outcome {
  status: number;
  error?: string;
  location?: string;
  outside?: string;
}

let base: string;
let root: string;
let savedRoot: string | undefined;

beforeEach(() => {
  savedRoot = process.env.OMCUSTOM_PROJECT_ROOT;
  base = mkdtempSync(join(tmpdir(), 'create-pages-'));
  root = join(base, 'project');
  for (const { dir } of KINDS) mkdirSync(join(root, dir), { recursive: true });
  process.env.OMCUSTOM_PROJECT_ROOT = root;
});

afterEach(() => {
  if (savedRoot === undefined) delete process.env.OMCUSTOM_PROJECT_ROOT;
  else process.env.OMCUSTOM_PROJECT_ROOT = savedRoot;
  rmSync(base, { recursive: true, force: true });
});

/** What the page shows as the place outside the project before anything is saved. */
async function outsideOf(kind: Kind): Promise<string> {
  const url = new URL(`http://localhost/${kind.route}/create`);
  const page = await import(join(ROUTES, kind.route, 'create/+page.server.ts'));
  return (await page.load({ url })).outside;
}

/** Calls the save step as the page does and returns the refusal or the redirect. */
async function save(kind: Kind, name: string, content: string, seen = ''): Promise<Outcome> {
  const page = await import(join(ROUTES, kind.route, 'create/+page.server.ts'));
  const body = new FormData();
  body.set('name', name);
  body.set(kind.field, content);
  body.set('outside', seen);
  body.set('root', root);
  const url = new URL(`http://localhost/${kind.route}/create?/save`);
  try {
    const refused = await page.actions.save({
      request: new Request(url.href, { method: 'POST', body }),
      url,
    });
    return { status: refused.status, ...refused.data };
  } catch (thrown) {
    const { status, location } = thrown as Outcome;
    if (status !== 303) throw thrown;
    return { status, location };
  }
}

for (const kind of KINDS) {
  describe(`save step of ${kind.route}`, () => {
    const place = (name: string): string => join(root, kind.dir, kind.file(name));

    it('writes a new definition and opens it', async () => {
      const outcome = await save(kind, 'my-new-one', definition('my-new-one'));
      expect(outcome).toEqual({ status: 303, location: `/${kind.route}/my-new-one` });
      expect(readFileSync(place('my-new-one'), 'utf8')).toBe(`${definition('my-new-one')}\n`);
    });

    it('keeps a name with a path inside its folder', async () => {
      await save(kind, '../../out/side', definition('out-side'));
      expect(existsSync(place('out-side'))).toBe(true);
      expect(readdirSync(base)).toEqual(['project']);
    });

    it('refuses a name that has no letters to keep', async () => {
      const outcome = await save(kind, '새 이름', definition('x'));
      expect(outcome.status).toBe(400);
      expect(outcome.error).toContain('새 이름');
      expect(readdirSync(join(root, kind.dir))).toEqual([]);
      if (kind.route === 'skills') {
        const example = 'go-best-practices';
        expect(outcome.error).toContain(`(e.g., ${example})`);
        const page = readFileSync(join(ROUTES, 'skills/create/+page.svelte'), 'utf8');
        expect(page).toContain(`placeholder="${example}"`);
        expect(existsSync(join(REPO, 'templates', kind.dir, kind.file(example)))).toBe(true);
      }
    });

    it('does not replace an existing definition', async () => {
      mkdirSync(dirname(place('taken')), { recursive: true });
      writeFileSync(place('taken'), 'mine');
      expect((await save(kind, 'taken', definition('taken'))).status).toBe(409);
      expect(readFileSync(place('taken'), 'utf8')).toBe('mine');
    });

    it('does not write through a link', async () => {
      const target = join(base, 'elsewhere');
      const link = join(root, kind.dir, kind.file('linked').split('/')[0]);
      if (kind.route !== 'agents') mkdirSync(target);
      symlinkSync(target, link);
      expect((await save(kind, 'linked', definition('linked'))).status).toBe(409);
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(kind.route === 'agents' ? existsSync(target) : readdirSync(target)).toEqual(
        kind.route === 'agents' ? false : []
      );
    });
  });
}

for (const kind of KINDS) {
  describe(`${kind.route}: what is written`, () => {
    const place = (name: string): string => join(root, kind.dir, kind.file(name));

    it('is the text of the preview, with LF line ends (RA-08)', async () => {
      const text =
        kind.route === 'guides' ? '    code\n\ntext  \n\n' : `${definition('exact')}  \n\n`;
      await save(kind, 'exact', text.replaceAll('\n', '\r\n'));
      expect(readFileSync(place('exact'), 'utf8')).toBe(text);
    });

    it('never has the name of the page itself (RA-09)', async () => {
      const outcome = await save(kind, 'Create', definition('create'));
      expect(outcome.status).toBe(400);
      expect(outcome.error).toContain('reserved');
      expect(readdirSync(join(root, kind.dir))).toEqual([]);
    });

    it('refuses a name that is too long for a file', async () => {
      expect((await save(kind, 'a'.repeat(300), definition('a'.repeat(300)))).status).toBe(400);
    });

    it('goes outside the project only after the author has seen where (RA-04)', async () => {
      const shared = join(realpathSync(base), 'shared');
      mkdirSync(shared);
      rmdirSync(join(root, kind.dir));
      symlinkSync(shared, join(root, kind.dir));

      const refused = await save(kind, 'far-away', definition('far-away'));
      expect(refused.status).toBe(409);
      expect(refused.outside).toBe(shared);
      expect(refused.error).toContain(shared);
      expect(readdirSync(shared)).toEqual([]);
      expect(await outsideOf(kind)).toBe(shared);

      expect((await save(kind, 'far-away', definition('far-away'), base)).status).toBe(409);
      expect((await save(kind, 'far-away', definition('far-away'), shared)).status).toBe(303);
      expect(existsSync(join(shared, kind.file('far-away')))).toBe(true);
    });

    it('follows a link inside the project without a question', async () => {
      mkdirSync(join(root, 'inner'));
      rmdirSync(join(root, kind.dir));
      symlinkSync(join(root, 'inner'), join(root, kind.dir));
      expect(await outsideOf(kind)).toBe('');
      expect((await save(kind, 'near-by', definition('near-by'))).status).toBe(303);
      expect(existsSync(join(root, 'inner', kind.file('near-by')))).toBe(true);
    });

    it('names a link that leads nowhere', async () => {
      rmdirSync(join(root, kind.dir));
      symlinkSync(join(base, 'gone'), join(root, kind.dir));
      const outcome = await save(kind, 'lost', definition('lost'));
      expect(outcome.status).toBe(409);
      expect(outcome.error).toContain('cannot be opened');
      expect(existsSync(join(base, 'gone'))).toBe(false);
    });

    it('leaves nothing behind when the disk refuses the rest (RA-05)', async () => {
      // A real failure in the middle: the shell limits the size of a file to a few KB.
      const script = join(base, 'save.ts');
      const text = `${definition('half-way')}\n${'x'.repeat(200_000)}`;
      writeFileSync(
        script,
        `const page = await import(${JSON.stringify(join(ROUTES, kind.route, 'create/+page.server.ts'))});
const body = new FormData();
body.set('name', 'half-way');
body.set('root', ${JSON.stringify(root)});
body.set('${kind.field}', ${JSON.stringify(definition('half-way'))} + '\\n' + 'x'.repeat(200_000));
const request = { formData: async () => body };
const url = new URL('http://localhost/');
try { await page.actions.save({ request, url }); console.log('refused'); }
catch (e) { console.log(e.code ?? e.status); }`
      );
      const { stdout } = spawnSync(
        'bash',
        ['-c', `trap '' XFSZ; ulimit -f 20; exec "$0" "$1"`, process.execPath, script],
        { encoding: 'utf8', cwd: REPO, env: { ...process.env, OMCUSTOM_PROJECT_ROOT: root } }
      );
      expect(stdout.trim()).toBe('EFBIG');
      expect(readdirSync(join(root, kind.dir))).toEqual([]);
      expect((await save(kind, 'half-way', text)).status).toBe(303);
    });
  });
}

describe('frontmatter of a saved agent or skill (RA-07)', () => {
  const BAD: Array<[string, string]> = [
    ['is not closed by a whole line', '---\nname: bad-one\ndescription: x\n---oops\nbody'],
    ['is missing', 'name: bad-one'],
    ['is no valid YAML', '---\nname: bad-one\ndescription: a: b\n---\nbody'],
    ['is a list', '---\n- name: bad-one\n---\nbody'],
    ['has no description', '---\nname: bad-one\ndescription: " "\nmodel: opus\ntools: []\n---\nx'],
  ];
  for (const kind of KINDS.slice(0, 2)) {
    for (const [what, text] of BAD) {
      it(`${kind.route}: is refused when it ${what}`, async () => {
        expect((await save(kind, 'bad-one', text)).status).toBe(400);
        expect(readdirSync(join(root, kind.dir))).toEqual([]);
      });
    }
  }

  it('agents: needs a model and tools', async () => {
    const text = '---\nname: bad-one\ndescription: x\n---\nbody';
    expect((await save(KINDS[0], 'bad-one', text)).error).toContain('model, tools');
  });
});

describe('one name for the file and its frontmatter', () => {
  for (const kind of KINDS.slice(0, 2)) {
    it(`${kind.route}: another name in the text is refused`, async () => {
      const outcome = await save(kind, 'My New One', definition('My New One'));
      expect(outcome.status).toBe(400);
      expect(outcome.error).toContain('name: my-new-one');
      expect(readdirSync(join(root, kind.dir))).toEqual([]);
    });
  }

  for (const { route } of KINDS) {
    it(`${route}: the page sends the cleaned name and tells the author`, () => {
      const page = readFileSync(join(ROUTES, route, 'create/+page.svelte'), 'utf8');
      expect(page).toContain('<input type="hidden" name="name" value={savedName} />');
      expect(page).toContain('Name changed: it is saved as');
      expect(page).toContain('<input type="hidden" name="outside" value={outside} />');
      expect(page).toMatch(/\$: preview = fileText\(/);
      expect(page).toMatch(/name="(content|body)" value=\{preview\}/);
      expect(page).not.toContain('function buildFrontmatter');
    });
  }
});
