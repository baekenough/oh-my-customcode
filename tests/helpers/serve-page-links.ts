/**
 * Renders pages of packages/serve as the server does, with their own load functions, and returns
 * the links of each. A link to a detail page that cannot be opened is an error. The work happens in
 * a child process, because the Svelte plugin of Bun is global there. Its HOME is a new temporary
 * folder, never the project folder: that can be this repository, and Bun writes its cache to HOME.
 */
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ROUTES = join(import.meta.dir, '../../packages/serve/src/routes');

/** `+layout`, `+error` or a route such as `agents/[name]`. */
export type Page = [component: string, params?: Record<string, string>, form?: object];

const SCRIPT = `
  const { join } = require('node:path');
  const { readFileSync } = require('node:fs');
  const [routes, input] = process.argv.slice(1);
  const { pages, root, ...selection } = JSON.parse(input);
  const { compile } = await import(Bun.resolveSync('svelte/compiler', routes));
  const { render } = await import(Bun.resolveSync('svelte/server', routes));
  const layoutData = { projects: [], root, ...selection };
  const page = { url: new URL('http://localhost/agents'), status: 404, error: null, data: layoutData };
  Bun.plugin({
    name: 'svelte-ssr',
    setup(build) {
      build.module('$app/state', () => ({ exports: { page }, loader: 'object' }));
      build.module('$app/forms', () => ({ exports: { enhance: () => {} }, loader: 'object' }));
      build.onLoad({ filter: /\\.css$/ }, () => ({ contents: '', loader: 'js' }));
      build.onLoad({ filter: /\\.svelte$/ }, ({ path }) => ({
        contents: compile(readFileSync(path, 'utf8'), { generate: 'server', filename: path }).js.code,
        loader: 'js',
      }));
    },
  });
  // Opens the detail page that a link leads to with its real load function.
  const open = async (href, component, params) => {
    const here = '/' + component.replace('[name]', () => encodeURIComponent(params.name));
    const url = new URL(href, new URL(here, 'http://localhost/'));
    const [, kind, name] = url.pathname.split('/');
    // Other addresses come from the text of a definition.
    if (!/^(\\?|\\/(agents|skills|guides|rules)\\/)/.test(href)) return;
    if (!name || name === 'create') return;
    const { load } = await import(join(routes, kind, '[name]', '+page.server.ts'));
    try {
      await load({ params: { name: decodeURIComponent(name) }, url, parent: async () => layoutData });
    } catch (error) {
      throw new Error('Broken link ' + href + ' in ' + here + ': ' + (error.body?.message ?? error));
    }
  };
  const found = {};
  for (const [component, params = {}, form = null] of pages) {
    const special = component.startsWith('+');
    let data = layoutData;
    if (!special) {
      const { load } = await import(join(routes, component, '+page.server.ts'));
      const own = await load({ params, url: new URL('http://localhost/'), parent: async () => layoutData });
      data = { ...layoutData, ...own };
    }
    const file = special ? component + '.svelte' : join(component, '+page.svelte');
    const { default: Page } = await import(join(routes, file));
    const { body } = render(Page, { props: { data, form, children: () => {} } });
    const links = [...body.matchAll(/<a\\s[^>]*?href="([^"]*)"/g)].map(([, href]) =>
      href.replaceAll('&amp;', '&')
    );
    for (const href of special ? [] : links) await open(href, component, params);
    found[component] = { links, body };
  }
  console.log(JSON.stringify(found));
`;

/** The HTML and the `href` of every link, by component. */
export function renderPages(
  root: string,
  selection: { selectedProject: string | null; projectNotFound?: boolean },
  pages: Page[]
): Record<string, { links: string[]; body: string }> {
  const home = mkdtempSync(join(tmpdir(), 'serve-pages-home-'));
  try {
    const result = spawnSync(
      process.execPath,
      ['-e', SCRIPT, ROUTES, JSON.stringify({ pages, root, ...selection })],
      {
        cwd: root,
        env: {
          PATH: process.env.PATH,
          HOME: home,
          USERPROFILE: home,
          OMCUSTOM_STATE_DIR: home,
          OMCUSTOM_PROJECT_ROOT: root,
        },
        encoding: 'utf8',
        timeout: 20_000,
      }
    );
    if (result.status !== 0) throw new Error(result.stderr);
    return JSON.parse(result.stdout);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

/** The `href` of every link, by component. */
export function pageLinks(
  root: string,
  selectedProject: string | null,
  pages: Page[]
): Record<string, string[]> {
  const rendered = renderPages(root, { selectedProject }, pages);
  return Object.fromEntries(Object.entries(rendered).map(([page, { links }]) => [page, links]));
}

/** The project that a link of this UI carries, and the link without it. */
export function splitProject(href: string): { link: string; project: string | null } {
  const [path, query = ''] = href.split('?');
  const search = new URLSearchParams(query);
  const project = search.get('project');
  search.delete('project');
  return { link: search.size > 0 ? `${path}?${search}` : path, project };
}
