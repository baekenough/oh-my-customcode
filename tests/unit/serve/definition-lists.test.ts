/**
 * serve: what the lists and detail pages show for files that people write by hand: fields left
 * out, one value instead of a list, links to nothing, and a project without any definition.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  getAgent,
  getAgents,
  getGuides,
  getRule,
  getRules,
  getSkill,
  getSkills,
} from '../../../packages/serve/src/lib/server/data.js';

const ROUTES = join(import.meta.dir, '../../../packages/serve/src/routes');

// chmod does not restrict root.
const isRoot = process.getuid?.() === 0;

let root: string;

function put(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'definition-lists-'));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

it('a project without definitions has empty lists and no detail page', async () => {
  for (const list of [getAgents, getSkills, getGuides, getRules]) {
    expect(await list(root)).toEqual([]);
  }
  for (const detail of [getAgent, getSkill, getRule]) {
    expect(await detail(root, 'none')).toBeNull();
  }
});

describe('rules', () => {
  it('are sorted by priority, then by ID, and a file without a priority comes last', async () => {
    put('.claude/rules/MAY-c.md', '# C\nR005');
    put('.claude/rules/notes.md', '# Notes');
    put('.claude/rules/SHOULD-b.md', '# B\nR003');
    // The names are in another order than the IDs, and the folder is read in any order.
    for (const [index, name] of ['u', 'r', 't', 'q', 's', 'p'].entries()) {
      put(`.claude/rules/MUST-${name}.md`, `# ${name}\nR01${index}`);
    }
    put('.claude/rules/draft.txt', 'R000');
    const shown = (await getRules(root)).map(({ priority, id, name }) => [priority, id, name]);
    expect(shown).toEqual([
      ['MUST', 'R010', 'u'],
      ['MUST', 'R011', 'r'],
      ['MUST', 'R012', 't'],
      ['MUST', 'R013', 'q'],
      ['MUST', 'R014', 's'],
      ['MUST', 'R015', 'p'],
      ['SHOULD', 'R003', 'b'],
      ['MAY', 'R005', 'c'],
      ['UNKNOWN', '', 'notes'],
    ]);
  });

  it('are described by their frontmatter, or else by their first heading', async () => {
    put('.claude/rules/MUST-a.md', '---\ndescription: From the field\n---\n# Heading');
    put('.claude/rules/MUST-b.md', 'Text\n\n## The **second** rule\n');
    put('.claude/rules/MUST-c.md', 'Only text');
    const described = Object.fromEntries(
      (await getRules(root)).map(({ name, description }) => [name, description])
    );
    expect(described).toEqual({ a: 'From the field', b: 'The second rule', c: '' });
  });
});

it('a link to nothing does not hide the other definitions', async () => {
  put('.claude/agents/real.md', '# Text');
  put('.claude/skills/real/SKILL.md', '# Text');
  put('.claude/rules/MUST-real.md', '# Text');
  for (const link of ['agents/gone.md', 'skills/gone', 'rules/MUST-gone.md']) {
    symlinkSync(join(root, 'nothing'), join(root, '.claude', link));
  }
  for (const list of [getAgents, getSkills, getRules]) {
    expect((await list(root)).map(({ name }) => name)).toEqual(['real']);
  }
  expect(await getAgent(root, 'gone')).toBeNull();
  expect(await getSkill(root, 'gone')).toBeNull();
});

describe('the detail page and the list', () => {
  it('show the same agent, also when fields are missing or not a list', async () => {
    put('.claude/agents/plain.md', 'Only text');
    put(
      '.claude/agents/short.md',
      '---\nmodel: opus\ntools: Read\nskills: [one, 2]\ndomain: backend\n---\nText'
    );
    const [plain, short] = await getAgents(root);
    expect(plain).toMatchObject({ name: 'plain', description: '', model: 'sonnet', tools: [] });
    expect(short).toMatchObject({ model: 'opus', tools: ['Read'], skills: ['one', '2'] });
    expect(await getAgent(root, 'plain')).toEqual(plain);
    expect(await getAgent(root, 'short')).toEqual(short);
  });

  it('show the same skill, which opens by its folder and not by its name', async () => {
    put('.claude/skills/plain/SKILL.md', 'Only text');
    put('.claude/skills/review/SKILL.md', '---\nname: omcustom:zz\ncontext: fork\n---\nText');
    const [named, plain] = await getSkills(root);
    expect(plain).toMatchObject({ name: 'plain', folder: 'plain', scope: 'core' });
    expect(named).toMatchObject({ name: 'omcustom:zz', folder: 'review', contextFork: true });
    expect(await getSkill(root, 'plain')).toEqual(plain);
    expect(await getSkill(root, 'review')).toEqual(named);
    expect(await getSkill(root, 'omcustom:zz')).toBeNull();
  });
});

/** As the page gets it: SvelteKit decodes each part of the path, so an encoded slash is a slash. */
const page = (route: string, name: string) =>
  import(join(ROUTES, route, '[name]/+page.server.ts')).then(({ load }) =>
    load({
      params: { name: decodeURIComponent(name) },
      url: new URL('http://localhost/'),
      parent: async () => ({ root: join(root, 'project'), selectedProject: 'mine' }),
    })
  );

describe('a detail page', () => {
  it('shows the fields of an agent, and which of its skills can be opened', async () => {
    put('project/.claude/skills/review/SKILL.md', '---\nname: omcustom:review\n---\nText');
    put(
      'project/.claude/agents/mine.md',
      '---\nname: mine\nmodel: opus\ntools: [Read, Bash]\nskills: ["omcustom:review", gone]\n---\nText'
    );
    const { displayMeta, skills } = await page('agents', 'mine');
    expect(displayMeta).toEqual([
      { key: 'model', value: 'opus' },
      { key: 'tools', value: 'Read, Bash' },
      { key: 'skills', value: 'omcustom:review, gone' },
    ]);
    expect(skills).toEqual([
      { name: 'omcustom:review', folder: 'review' },
      { name: 'gone', folder: undefined },
    ]);
  });

  it('shows the fields of a skill, also a value that is no text', async () => {
    put(
      'project/.claude/skills/mine/SKILL.md',
      '---\nname: mine\nuser-invocable: false\nroutes_to: [a, b]\n---\nText'
    );
    expect((await page('skills', 'mine')).displayMeta).toEqual([
      { key: 'user-invocable', value: 'false' },
      { key: 'routes_to', value: 'a, b' },
    ]);
  });

  it('links the files of a guide in the selected project, and nothing else', async () => {
    put('project/guides/mine/README.md', '[next](next.md) [out](../other/README.md)');
    put('project/guides/mine/next.md', 'Text');
    const { renderedBody } = await page('guides', 'mine');
    expect(renderedBody).toBe('<p><a href="?project=mine&amp;file=next.md">next</a> out</p>\n');
  });
});

describe('a definition that cannot be read', () => {
  const KINDS = [
    { route: 'agents', list: getAgents, file: 'agents/broken.md', other: 'agents/fine.md' },
    {
      route: 'skills',
      list: getSkills,
      file: 'skills/broken/SKILL.md',
      other: 'skills/fine/SKILL.md',
    },
    { route: 'rules', list: getRules, file: 'rules/MUST-broken.md', other: 'rules/MUST-fine.md' },
  ];
  const REASONS = [
    ['a link to nothing', (path: string) => symlinkSync(join(root, 'nothing'), path)],
    ['a folder', (path: string) => mkdirSync(path)],
    [
      'a file without permission',
      (path: string) => {
        writeFileSync(path, 'Text');
        chmodSync(path, 0);
      },
    ],
  ] as const;

  for (const [what, make] of REASONS) {
    const test = it.skipIf(isRoot && what === 'a file without permission');

    for (const { route, list, file, other } of KINDS) {
      test(`${route}: ${what} is not listed and not found`, async () => {
        put(`project/.claude/${other}`, 'Text');
        const path = join(root, 'project/.claude', file);
        mkdirSync(dirname(path), { recursive: true });
        make(path);
        expect((await list(join(root, 'project'))).map(({ name }) => name)).toEqual(['fine']);
        await expect(page(route, 'broken')).rejects.toMatchObject({ status: 404 });
        expect((await page(route, 'fine')).renderedBody).toContain('Text');
      });
    }

    test(`guides: ${what} in place of README.md opens the next file`, async () => {
      put('project/guides/broken/a.md', 'other file');
      make(join(root, 'project/guides/broken/README.md'));
      expect(await getGuides(join(root, 'project'))).toMatchObject([{ file: 'a.md' }]);
      const { guide, renderedBody } = await page('guides', 'broken');
      expect(guide.files).toEqual(['a.md']);
      expect(renderedBody).toContain('other file');
    });
  }

  it('does not hide another rule with the same name', async () => {
    mkdirSync(join(root, 'project/.claude/rules'), { recursive: true });
    for (const priority of ['MUST', 'SHOULD', 'MAY']) {
      const path = `project/.claude/rules/${priority}-twice.md`;
      if (priority === 'SHOULD') put(path, 'Text');
      else symlinkSync(join(root, 'nothing'), join(root, path));
    }
    expect((await page('rules', 'twice')).rule.file).toBe('SHOULD-twice');
  });

  it('is not chosen by the order of the folder: the higher priority opens', async () => {
    for (const priority of ['MAY', 'SHOULD', 'MUST']) {
      put(`project/.claude/rules/${priority}-twice.md`, 'Text');
    }
    expect((await page('rules', 'twice')).rule.file).toBe('MUST-twice');
    expect((await page('rules', 'MAY-twice')).rule.file).toBe('MAY-twice');
  });
});

describe('the name in the address of a detail page', () => {
  beforeEach(() => {
    // Every place that a name could lead to has a file that must stay unseen.
    for (const path of ['secret', 'project/secret', 'project/.claude/secret']) {
      put(`${path}.md`, 'secret');
      put(`${path}/SKILL.md`, 'secret');
      put(`${path}/README.md`, 'secret');
    }
    for (const folder of ['project/.claude', 'project/.claude/skills', 'project/guides']) {
      put(`${folder}/SKILL.md`, 'secret');
      put(`${folder}/README.md`, 'secret');
    }
    put('project/.claude/agents/.md', 'secret');
    // Joined to a folder, an absolute path becomes a path below it.
    for (const kind of ['agents', 'skills', 'rules']) {
      put(`project/.claude/${kind}/etc/secret.md`, 'secret');
      put(`project/.claude/${kind}/etc/secret/SKILL.md`, 'secret');
    }
    put('project/guides/etc/secret/README.md', 'secret');
    put('project/.claude/agents/a b.md', 'mine');
    put('project/.claude/skills/a b/SKILL.md', 'mine');
    put('project/.claude/rules/a b.md', 'mine');
    put('project/guides/a b/README.md', 'mine');
  });

  for (const route of ['agents', 'skills', 'guides', 'rules']) {
    const refused = [
      ['a path upwards', '../secret'],
      ['a path out of the project', '../../../secret'],
      ['an encoded slash', '..%2F..%2F..%2Fsecret'],
      ['an encoded path upwards', '%2E%2E%2Fsecret'],
      ['a path back to the folder', 'x/../a b'],
      ['the folder above', '..'],
      ['the folder itself', '.'],
      ['no name', ''],
      ['a NUL', 'a b%00'],
    ];
    for (const [what, name] of refused) {
      it(`${route}: ${what} is not found`, async () => {
        await expect(page(route, name)).rejects.toMatchObject({ status: 404 });
      });
    }

    it(`${route}: an absolute path is not found`, async () => {
      for (const place of ['/etc/secret', '%2Fetc%2Fsecret', join(root, 'secret')]) {
        await expect(page(route, place)).rejects.toMatchObject({ status: 404 });
      }
    });

    it(`${route}: a plain name opens, also with a space`, async () => {
      expect((await page(route, 'a%20b')).renderedBody).toContain('mine');
    });
  }
});
