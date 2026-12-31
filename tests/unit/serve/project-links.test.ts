/**
 * serve: with a selected project (`?project=`) every link of the navigation, the lists and the
 * detail pages keeps it, also a link in the text of a guide to its neighbour.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { guideLink } from '../../../packages/serve/src/lib/guide-link.js';
import { projectLink } from '../../../packages/serve/src/lib/project-link.js';
import { getRule } from '../../../packages/serve/src/lib/server/data.js';
import { buildGraphData } from '../../../packages/serve/src/lib/server/graph-builder.js';
import { renderMarkdown } from '../../../packages/serve/src/lib/server/markdown.js';
import { type Page, pageLinks, renderPages, splitProject } from '../../helpers/serve-page-links.js';

const REPO = join(import.meta.dir, '../../..');

const FILES: Record<string, string> = {
  '.claude/agents/my-agent.md':
    '---\nname: my-agent\nskills: [my-skill, "omcustom:odd", odd, gone]\n---\nText',
  '.claude/skills/my-skill/SKILL.md': '---\nname: my-skill\n---\nText',
  '.claude/skills/odd/SKILL.md':
    '---\nname: omcustom:odd\nroutes_to: [my-skill, both, plain, gone]\n---\nText',
  '.claude/skills/no-skill/notes.md': 'x',
  '.claude/rules/MUST-my-rule.md': '# Rule\nR001',
  '.claude/rules/SHOULD-my-rule.md': '# Second\nR002',
  '.claude/agents/both.md': '---\nname: both\n---\nText',
  '.claude/skills/both/SKILL.md': '---\nname: both\n---\nText',
  'guides/both/README.md': 'x',
  'guides/plain/a.md': 'See [b](b%20&%20c.md).',
  'guides/plain/b & c.md': 'b',
  'guides/100% a#b/README.md': '[next](./next.md) [out](../plain/a.md)',
  'guides/100% a#b/next.md': 'next',
};

const PAGES: Array<[Page, string[]]> = [
  [['+layout'], ['/', '/agents', '/skills', '/guides', '/rules', '/evaluations', '/graph']],
  [['+error'], ['/']],
  [['agents'], ['/agents/create', '/agents/both', '/agents/my-agent']],
  [['skills'], ['/skills/create', '/skills/both', '/skills/my-skill', '/skills/odd']],
  [['guides'], ['/guides/create', '/guides/100%25%20a%23b', '/guides/both', '/guides/plain']],
  [['rules'], ['/rules/MUST-my-rule', '/rules/SHOULD-my-rule']],
  [['graph'], ['#after-graph']],
  [
    ['agents/[name]', { name: 'my-agent' }],
    ['/agents', '/skills/my-skill', '/skills/odd', '/skills/odd'],
  ],
  [['skills/[name]', { name: 'my-skill' }], ['/skills']],
  [
    ['guides/[name]', { name: 'plain' }],
    ['/guides', '?file=a.md', '?file=b+%26+c.md', '?file=b+%26+c.md'],
  ],
  [['rules/[name]', { name: 'my-rule' }], ['/rules']],
];

let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'project-links-'));
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

for (const project of ['second-one', 'a&b=c #1', null]) {
  it(`links with the project ${project}`, () => {
    const found = pageLinks(
      root,
      project,
      PAGES.map(([page]) => page)
    );
    for (const [[component], links] of PAGES) {
      expect([component, found[component].map(splitProject)]).toEqual([
        component,
        links.map((link) => ({ link, project: link.startsWith('#') ? null : project })),
      ]);
    }
  });
}

it('a guide with README.md shows no list of files and links its neighbour in the text', () => {
  const page: Page = ['guides/[name]', { name: '100% a#b' }];
  expect(pageLinks(root, null, [page])[page[0]]).toEqual(['/guides', '?file=next.md']);
});

it('a rule opens by its file, also when another one has the same name', async () => {
  expect(await getRule(root, 'SHOULD-my-rule')).toMatchObject({
    id: 'R002',
    file: 'SHOULD-my-rule',
  });
  expect(await getRule(root, 'my-rule')).toMatchObject({ name: 'my-rule' });
  expect(await getRule(root, 'none')).toBeNull();
});

it('the lines of the graph end at the right node', async () => {
  // `both` is an agent, a skill and a guide.
  const { nodes, edges } = await buildGraphData(root);
  expect(new Set(nodes.map(({ id }) => id)).size).toBe(nodes.length);
  expect(nodes.filter(({ label }) => label === 'both').map(({ id }) => id)).toEqual([
    'agent:both',
    'skill:both',
    'guide:both',
  ]);
  expect(edges.map(({ source, target }) => `${source} > ${target}`).sort()).toEqual([
    'agent:my-agent > skill:my-skill',
    'agent:my-agent > skill:omcustom:odd',
    'agent:my-agent > skill:omcustom:odd',
    'skill:omcustom:odd > agent:both',
    'skill:omcustom:odd > guide:plain',
    'skill:omcustom:odd > skill:my-skill',
  ]);
});

it('the layout of every page says that the project is not known', () => {
  const notice = 'not found. Showing default project.';
  const show = (projectNotFound: boolean): string =>
    renderPages(root, { selectedProject: 'nobody', projectNotFound }, [['+layout']])['+layout']
      .body;
  expect(show(true)).toContain(notice);
  expect(show(true)).toContain('nobody</code>');
  expect(show(false)).not.toContain(notice);
});

it('the page for a new skill warns when the folder is taken, whatever its name: says', () => {
  const page = 'skills/create';
  const show = (name: string): string =>
    renderPages(root, { selectedProject: null }, [[page, {}, { success: true, name }]])[page].body;
  expect(show('odd')).toContain('A skill with this name already exists.');
  expect(show('omcustom-odd')).not.toContain('already exists');
});

it('all links to the definitions of this repository can be opened', () => {
  const agents = readdirSync(join(REPO, '.claude/agents')).filter((file) => file.endsWith('.md'));
  const pages: Page[] = [['agents'], ['skills'], ['guides'], ['rules']];
  for (const file of agents) pages.push(['agents/[name]', { name: file.slice(0, -3) }]);
  const before = readdirSync(REPO).sort();
  expect(pageLinks(REPO, null, pages).skills.length).toBeGreaterThan(1);
  // The child process must not take the repository as its home: Bun would write its cache there.
  expect(readdirSync(REPO).sort()).toEqual(before);
});

it('projectLink adds a query only when there is one', () => {
  expect(projectLink('/agents', undefined)).toBe('/agents');
  expect(projectLink('/agents', '')).toBe('/agents');
  expect(projectLink('/agents', 'x', { file: 'a b' })).toBe('/agents?project=x&file=a+b');
});

describe('links in the text of a guide', () => {
  const files = ['a.md', 'ü b.md'];
  const link = (href: string): string | null => guideLink(href, files, 'x');

  it('opens a neighbour in the page of the guide', () => {
    expect(link('a.md')).toBe('?project=x&file=a.md');
    expect(link('././a.md#part#2')).toBe('?project=x&file=a.md#part#2');
    expect(link('%C3%BC%20b.md')).toBe('?project=x&file=%C3%BC+b.md');
  });

  it('keeps web addresses and links inside the text', () => {
    for (const href of ['https://a.b/a.md', '//a.b/a.md', 'mailto:a@b.c', '#part']) {
      expect(link(href)).toBe(href);
    }
  });

  it('has no address for other paths', () => {
    for (const href of [
      '',
      'none.md',
      '../plain/a.md',
      '%2e%2e%2fa.md',
      '/a.md',
      'x/',
      '100%.md',
    ]) {
      expect(link(href)).toBeNull();
    }
  });

  it('shows only the text of a link without an address', () => {
    const html = renderMarkdown('[**bold** & <b>](../x.md) [ok](a.md "T")', link);
    expect(html).toBe(
      '<p><strong>bold</strong> &amp; &lt;b&gt; <a href="?project=x&amp;file=a.md" title="T">ok</a></p>\n'
    );
  });
});

it('every Markdown table is in a box that scrolls', () => {
  const html = renderMarkdown('| a |\n|---|\n| [x](y.md) |\n\nText');
  expect(html).toStartWith('<div class="table-scroll"><table>');
  expect(html).toContain('<td><a href="y.md">x</a></td>');
  expect(html).toEndWith('</table>\n</div>\n<p>Text</p>\n');
});
