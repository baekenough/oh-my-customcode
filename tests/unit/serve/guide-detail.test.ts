/**
 * serve: a guide that the list shows can be opened, also without README.md and index.md, and
 * nothing outside the guide's own folder is shown.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { getGuide, getGuides } from '../../../packages/serve/src/lib/server/data.js';

let base: string;
let root: string;

function put(path: string, text = `# ${path}`): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'guide-detail-'));
  root = join(base, 'project');
  mkdirSync(join(root, 'guides'), { recursive: true });
  writeFileSync(join(base, 'secret.md'), 'secret');
  mkdirSync(join(base, 'outside'));
  writeFileSync(join(base, 'outside/README.md'), 'secret');
});

afterEach(() => rmSync(base, { recursive: true, force: true }));

describe('getGuide', () => {
  it('shows README.md, else index.md, else the file that is asked for', async () => {
    put('guides/both/README.md', '---\ntitle: T\n---\nreadme');
    put('guides/both/index.md');
    put('guides/both/a.md');
    put('guides/second/index.md', 'index');
    put('guides/second/a.md');
    expect(await getGuide(root, 'both')).toEqual({
      name: 'both',
      file: 'README.md',
      files: ['a.md', 'index.md', 'README.md'],
      frontmatter: { title: 'T' },
      body: 'readme',
    });
    expect(await getGuide(root, 'second')).toMatchObject({ file: 'index.md' });
    expect(await getGuide(root, 'both', 'a.md')).toMatchObject({ file: 'a.md' });
  });

  it('shows the first file when both are missing, and names all files', async () => {
    for (const file of ['10-c.md', '2-b.md', '1-a.md', 'index.yaml', '.hidden.md', 'deep/x.md']) {
      put(`guides/plain/${file}`, file);
    }
    const files = ['1-a.md', '2-b.md', '10-c.md'];
    expect(await getGuide(root, 'plain')).toMatchObject({ file: '1-a.md', files, body: '1-a.md' });
    expect(await getGuide(root, 'plain', '10-c.md')).toMatchObject({ files, body: '10-c.md' });
  });

  it('opens a guide without any Markdown file', async () => {
    put('guides/html/page.html');
    expect(await getGuide(root, 'html')).toMatchObject({ file: '', files: [], body: '' });
  });

  it('opens names with special characters', async () => {
    put('guides/100% a#b?/ü & c.md', 'odd');
    expect(await getGuide(root, '100% a#b?', 'ü & c.md')).toMatchObject({ body: 'odd' });
  });

  it('refuses a file that is not one of the listed files', async () => {
    put('guides/plain/a.md');
    put('guides/plain/deep/x.md');
    put('guides/plain/notes.txt');
    put('guides/other/b.md');
    const refused = ['', '.', '..', 'none.md', 'notes.txt', 'deep/x.md', './a.md', 'a.md\0'];
    refused.push('../other/b.md', '../../../secret.md', join(base, 'secret.md'));
    for (const file of refused) expect(await getGuide(root, 'plain', file)).toBeNull();
  });

  it('refuses a name that is not a folder of guides/', async () => {
    put('guides/plain/deep/README.md');
    put('guides/file.md');
    put('README.md');
    const refused = ['', '.', '..', 'none', 'file.md', 'plain/deep', 'plain/..', 'plain\0'];
    refused.push('../../outside', join(base, 'outside'));
    for (const name of refused) expect(await getGuide(root, name)).toBeNull();
  });

  it('does not follow a file link out of the guide', async () => {
    put('guides/other/b.md');
    put('guides/plain/a.md', 'own');
    const plain = join(root, 'guides/plain');
    symlinkSync(join(base, 'secret.md'), join(plain, 'README.md'));
    symlinkSync('../other/b.md', join(plain, 'neighbour.md'));
    symlinkSync('nowhere.md', join(plain, 'broken.md'));
    symlinkSync('a.md', join(plain, 'z.md'));
    expect(await getGuide(root, 'plain')).toMatchObject({ files: ['a.md', 'z.md'], body: 'own' });
    expect(await getGuide(root, 'plain', 'z.md')).toMatchObject({ body: 'own' });
    expect(await getGuide(root, 'plain', 'neighbour.md')).toBeNull();
  });

  it('works when guides/ itself is a link', async () => {
    put('real/plain/a.md', 'own');
    rmSync(join(root, 'guides'), { recursive: true });
    symlinkSync('real', join(root, 'guides'));
    expect(await getGuide(root, 'plain')).toMatchObject({ body: 'own' });
  });
});

describe('getGuides', () => {
  it('lists exactly the guides that can be opened, with the file that opens', async () => {
    put('guides/b/README.md');
    put('guides/a/second.md');
    put('guides/a/first.md');
    put('guides/c/page.html');
    put('guides/file.md');
    symlinkSync('b', join(root, 'guides/inside'));
    symlinkSync(join(base, 'outside'), join(root, 'guides/outside'));
    symlinkSync('nowhere', join(root, 'guides/broken'));
    const guides = await getGuides(root);
    expect(guides.map(({ name, file }) => [name, file])).toEqual([
      ['a', 'first.md'],
      ['b', 'README.md'],
      ['c', ''],
      ['inside', 'README.md'],
    ]);
    for (const { name, file } of guides) {
      expect(await getGuide(root, name)).toMatchObject({ file });
    }
    expect(await getGuide(root, 'outside')).toBeNull();
  });
});
