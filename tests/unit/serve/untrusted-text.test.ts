/**
 * serve: the text of an agent, a skill, a rule or a guide can come from the repository of somebody
 * else, and its page shows it with {@html}. No markup of the text may become markup of the page.
 * What gets through is read here with an HTML parser of its own, not with the rules of markdown.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  getAgents,
  getGuide,
  getGuides,
  getRules,
  getSkills,
} from '../../../packages/serve/src/lib/server/data.js';
import { renderMarkdown } from '../../../packages/serve/src/lib/server/markdown.js';
import { type Page, renderPages } from '../../helpers/serve-page-links.js';

const REPO = join(import.meta.dir, '../../..');
const SERVE = join(REPO, 'packages/serve');

/** The elements that Markdown makes, with the attributes that each may have. */
const ALLOWED: Record<string, string[]> = {
  a: ['href', 'title', 'rel'],
  img: ['src', 'alt', 'title'],
  code: ['class'],
  div: ['class'],
  ol: ['start'],
  th: ['align'],
  td: ['align'],
  input: ['checked', 'disabled', 'type'],
};
for (const name of 'p h1 h2 h3 h4 h5 h6 ul li strong em del br hr pre blockquote table thead tbody tr'.split(
  ' '
)) {
  ALLOWED[name] = [];
}

/** The entities that matter in an address, as a browser reads them. */
const ENTITIES: Record<string, string> = { amp: '&', colon: ':', tab: '\t', newline: '\n' };
const decode = (value: string): string =>
  value.replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));?/gi, (whole, hex, dec, name) =>
    hex || dec
      ? String.fromCodePoint(hex ? Number.parseInt(hex, 16) : Number(dec))
      : (ENTITIES[name.toLowerCase()] ?? whole)
  );

/** What a browser would find in the HTML and must not: elements, attributes and addresses. */
function findings(html: string): string[] {
  const found: string[] = [];
  const address = (element: string, value: string, schemes: string[]): void => {
    const { protocol, host } = new URL(decode(value), 'http://server');
    if (!schemes.includes(protocol)) found.push(`${element} to ${protocol}`);
    if (element === 'img' && host !== 'server') found.push(`img from ${host}`);
  };
  new HTMLRewriter()
    .on('*', {
      element(element) {
        const allowed = ALLOWED[element.tagName];
        if (!allowed) {
          found.push(element.tagName);
          return;
        }
        for (const [name, value] of element.attributes) {
          if (!allowed.includes(name)) found.push(`${element.tagName} ${name}`);
          if (name === 'href') address('a', value, ['http:', 'https:', 'mailto:']);
          if (name === 'src') address('img', value, ['http:', 'https:']);
        }
      },
    })
    .onDocument({
      comments() {
        found.push('comment');
      },
    })
    .transform(html);
  // An open tag at the end is none for the parser above, but the HTML of the page goes on after it.
  if (/<[^>]*$/.test(html)) found.push('open tag');
  return found;
}

/** Each of them does something in the browser when the text is shown as it is. */
const HARMFUL: Record<string, string> = {
  'a script': '<script>alert(1)</script>',
  'a script in a sentence': 'Text <script>alert(1)</script> text',
  'a script in capitals': '<ScRiPt >alert(1)</sCrIpT>',
  'an open script': '<script src=//evil.example/x.js',
  'an image with a handler': 'Text <img src=x onerror=alert(1)>',
  'an image as a block': '<img src=x onerror=alert(1)>',
  'an SVG with a handler': '<svg><g onload=alert(1)></g></svg>',
  'a frame': '<iframe srcdoc="<script>alert(1)</script>"></iframe>',
  'an object': '<object data="x.swf"></object><embed src="x">',
  'a base': '<base href="https://evil.example/">',
  'a form': '<form action="https://evil.example/"><button>Save</button></form>',
  'a style': '<style>body { display: none }</style>',
  'a style attribute': '<div style="position:fixed;inset:0">Cover</div>',
  'a refresh': '<meta http-equiv="refresh" content="0;url=https://evil.example/">',
  'markup after a comment': '<!-- a --><img src=x onerror=alert(1)>',
  'markup after a comment in a sentence': 'Text <!-- a --><img src=x onerror=alert(1)>',
  'markup after an empty comment': '<!--><img src=x onerror=alert(1)>-->',
  'markup after a comment that ends early': '<!-- a --!><img src=x onerror=alert(1)> -->',
  'a tag from two halves': '<<!-- a -->script>alert(1)</script>',
  'a tag in a table': '| a |\n|---|\n| <img src=x onerror=alert(1)> |',
  'a tag in a heading': '# <img src=x onerror=alert(1)>',
  'a tag in a list': '- [ ] <img src=x onerror=alert(1)>',
  'a tag in the text of a link': '[<img src=x onerror=alert(1)>](a.md)',
  'an open tag after <pre>': 'x <pre> <img src=x onerror=alert(1) ',
  'an open tag after <script>': 'x <script> <img src=x onerror=alert(1) ',
  'CDATA and instructions': '<![CDATA[<img src=x onerror=alert(1)>]]> <?php echo 1 ?>',
  'a javascript: link': '[x](javascript:alert(1))',
  'a javascript: link in capitals': '[x](JaVaScRiPt:alert(1))',
  'a javascript: link with a line end': '[x](<java&#10;script:alert(1)>)',
  'a javascript: link with a named tab': '[x](java&Tab;script:alert(1))',
  'a javascript: link with a number': '[x](javascript&#58;alert(1))',
  'a javascript: link with a hexadecimal number': '[x](&#x6A;avascript:alert(1))',
  'a javascript: link with an entity': '[x](javascript&colon;alert(1))',
  'a javascript: link by reference': '[x][y]\n\n[y]: javascript:alert(1)',
  'a javascript: autolink': '<javascript:alert(1)>',
  'a vbscript: link': '[x](vbscript:msgbox(1))',
  'a data: link': '[x](data:text/html,<script>alert(1)</script>)',
  'a file: link': '[x](file:///etc/hosts)',
  'a blob: link': '[x](blob:http://127.0.0.1/1)',
  'a data: image': '![x](data:image/svg+xml,<svg/onload=alert(1)>)',
  'a javascript: image': '![x](javascript:alert(1))',
  'an image from the network': '![x](https://evil.example/seen.png)',
  'an image from the network without a scheme': '![x](//evil.example/seen.png)',
};

/** Here `marked` escapes or encodes; this must stay so. */
const ESCAPED: Record<string, string> = {
  'a javascript: link after a blank': '[x](<  javascript:alert(1)>)',
  'a javascript: link after a control character': '[x](\u0001javascript:alert(1))',
  'a javascript: link with a tab': '[x](<java\tscript:alert(1)>)',
  'an image from the network with backslashes': '![x](<\\\\\\\\evil.example/seen.png>)',
  'the title of a link': `[x](a.md 'T" onmouseover="alert(1)')`,
  'the title of a link with an entity': '[x](a.md "T&quot; onmouseover=&quot;alert(1)")',
  'the address of a link': '[x](<a.md" onmouseover="alert(1)>)',
  'the title of an image': `![x](a.png 'T" onerror="alert(1)')`,
  'the text of an image': '![x" onerror="alert(1)](a.png)',
  'the address of an image': '![x](<a.png" onerror="alert(1)>)',
  'the language of a code block':
    '```a"onmouseover="alert(1)"><img/src=x/onerror=alert(1)>\nx\n```',
  'the text of a code block': '```\n</code></pre><script>alert(1)</script>\n```',
  'code in a sentence': '`<script>alert(1)</script>`',
};

describe('the parser of this test', () => {
  it('finds what a browser would run', () => {
    const html =
      '<p onclick="x">a</p><script></script><a href="java&Tab;script&colon;x">b</a><!-- c --><img src="//d/"><img src=x ';
    expect(findings(html)).toEqual([
      'p onclick',
      'script',
      'a to javascript:',
      'comment',
      'img from d',
      'open tag',
    ]);
  });
});

describe('text of a project', () => {
  let root: string;
  const KINDS = [
    { route: 'agents', file: (name: string) => `.claude/agents/${name}.md` },
    { route: 'skills', file: (name: string) => `.claude/skills/${name}/SKILL.md` },
    { route: 'rules', file: (name: string) => `.claude/rules/${name}.md` },
    { route: 'guides', file: (name: string) => `guides/${name}/README.md` },
  ];
  const texts = Object.entries({ ...HARMFUL, ...ESCAPED });

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'untrusted-text-'));
    for (const { file } of KINDS) {
      for (const [index, [, text]] of texts.entries()) {
        const path = join(root, file(`t${index}`));
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, `---\nname: t${index}\n---\n${text}`);
      }
    }
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  for (const { route } of KINDS) {
    for (const [index, [what]] of texts.entries()) {
      it(`${route}: ${what} stays text`, async () => {
        const { load } = await import(join(SERVE, 'src/routes', route, '[name]/+page.server.ts'));
        const { renderedBody } = await load({
          params: { name: `t${index}` },
          url: new URL('http://localhost/'),
          parent: async () => ({ root, selectedProject: null }),
        });
        expect(findings(renderedBody)).toEqual([]);
      });
    }
  }

  it('is on no page in another way: name, description, fields and links', () => {
    const bad = '<img src=x onerror=alert(1)>';
    const pages: Page[] = [];
    const fields = `name: ${bad}\ndescription: ${bad}\nmodel: ${bad}\nscope: ${bad}\ndomain: ${bad}`;
    for (const { route, file } of KINDS) {
      const name = 'fields';
      const path = join(root, file(name));
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, `---\n${fields}\n${bad}: ${bad}\nskills: ["${bad}"]\n---\n${bad}`);
      pages.push([route], [`${route}/[name]`, { name }]);
    }
    for (const [component, { body }] of Object.entries(
      renderPages(root, { selectedProject: bad }, pages)
    )) {
      expect([component, body.includes('onerror')]).toEqual([component, true]);
      expect([component, body.includes('<img')]).toEqual([component, false]);
    }
  });
});

describe('ordinary text', () => {
  it('keeps its Markdown', () => {
    const text = [
      '# Title & more',
      '**bold** *em* ~~del~~ `a<b>` [next](b.md "T") <https://a.example/?x=1&y=2> a@b.example',
      '- [x] done\n- open\n\n3. three',
      '| a | b |\n|:--|--:|\n| 1 | `x` |',
      '```bash\nhc launch <name> "$X" && echo\n```',
      '> quote',
      '![plan](plan.png)',
    ].join('\n\n');
    expect(renderMarkdown(text)).toBe(
      `<h1>Title &amp; more</h1>
<p><strong>bold</strong> <em>em</em> <del>del</del> <code>a&lt;b&gt;</code> <a href="b.md" title="T">next</a> <a rel="noopener noreferrer" href="https://a.example/?x=1&amp;y=2">https://a.example/?x=1&amp;y=2</a> <a href="mailto:a@b.example">a@b.example</a></p>
<ul>
<li><input checked="" disabled="" type="checkbox"> done</li>
<li>open</li>
</ul>
<ol start="3">
<li>three</li>
</ol>
<div class="table-scroll"><table>
<thead>
<tr>
<th align="left">a</th>
<th align="right">b</th>
</tr>
</thead>
<tbody><tr>
<td align="left">1</td>
<td align="right"><code>x</code></td>
</tr>
</tbody></table>
</div>
<pre><code class="language-bash">hc launch &lt;name&gt; &quot;$X&quot; &amp;&amp; echo
</code></pre>
<blockquote>
<p>quote</p>
</blockquote>
<p><img src="plan.png" alt="plan"></p>
`
    );
  });

  it('of this repository has nothing but Markdown, and shows no comment', async () => {
    const texts: Array<[string, string]> = [];
    for (const list of [getAgents, getSkills, getRules]) {
      for (const { name, body } of await list(REPO)) texts.push([name, body]);
    }
    for (const { name } of await getGuides(REPO)) {
      for (const file of (await getGuide(REPO, name))?.files ?? []) {
        texts.push([`${name}/${file}`, (await getGuide(REPO, name, file))?.body ?? '']);
      }
    }
    expect(texts.length).toBeGreaterThan(100);
    for (const [name, text] of texts) {
      const html = renderMarkdown(text);
      // A comment that is quoted as code is shown.
      const outsideCode = html.replace(/<code[^>]*>[^<]*<\/code>/g, '');
      expect([name, findings(html), outsideCode.includes('&lt;!--')]).toEqual([name, [], false]);
    }
  });

  it('shows tags as they are written, and hides comments', () => {
    expect(renderMarkdown('Returns Result<T> &amp; more')).toBe(
      '<p>Returns Result&lt;T&gt; &amp; more</p>\n'
    );
    expect(renderMarkdown('<details open>\nMore\n</details>\n\nText')).toBe(
      '<p>&lt;details open&gt;\nMore\n&lt;/details&gt;</p>\n<p>Text</p>\n'
    );
    expect(renderMarkdown('<!-- one\n\n## two\n-->\n\nText <!-- three -->end')).toBe(
      '<p>Text end</p>\n'
    );
    expect(renderMarkdown('<!-- one -->\n<!-- two --> rest\n')).toBe('<p>rest</p>\n');
  });

  it('shows only the text of a link or an image that is not allowed', () => {
    expect(renderMarkdown('[**a** & b](javascript:x) ![pic](data:image/png;base64,AA)')).toBe(
      '<p><strong>a</strong> &amp; b pic</p>\n'
    );
  });

  it('judges the address that the page gives, not only the one in the text', () => {
    expect(renderMarkdown('[a](b.md)', () => 'javascript:alert(1)')).toBe('<p>a</p>\n');
  });

  it('leads to an image from the network, and loads it only then', () => {
    expect(renderMarkdown('![a "b"](https://a.example/x.png?a=1&amp;b=2 "T")')).toBe(
      '<p><a rel="noopener noreferrer" href="https://a.example/x.png?a=1&amp;b=2" title="T">a &quot;b&quot;</a></p>\n'
    );
    expect(renderMarkdown('![](//a.example/x.png)')).toContain('>//a.example/x.png</a>');
    expect(renderMarkdown('[a](b.md) ![c](//a.example/x.png)')).toContain('>c</a>');
    // A badge: the image is in a link already.
    expect(renderMarkdown('[![build](https://a.example/x.svg)](https://b.example/)')).toBe(
      '<p><a rel="noopener noreferrer" href="https://b.example/">build</a></p>\n'
    );
  });
});

describe('the policy of the pages', () => {
  const source = (path: string): string => readFileSync(join(SERVE, path), 'utf8');

  it('allows the one style attribute of SvelteKit by the hash of its present text', () => {
    // Another version can change it; then the hash in vite.config.ts has to follow.
    const root = source('node_modules/@sveltejs/kit/src/runtime/components/root.svelte');
    const style = /id="svelte-announcer"[^>]*?style="([^"]*)"/.exec(root)?.[1] ?? '';
    const hash = createHash('sha256').update(style).digest('base64');
    expect(source('vite.config.ts')).toContain(`'sha256-${hash}'`);
  });
});
