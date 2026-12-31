/**
 * serve: the parts of the narrow layout that a class or attribute edit can break without an error.
 * How it looks and how the keyboard works there was checked in a browser.
 */
import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROUTES = join(import.meta.dir, '../../../packages/serve/src/routes');
const source = (path: string): string => readFileSync(join(ROUTES, path), 'utf8');

describe('navigation below md', () => {
  const layout = source('+layout.svelte');

  it('has a button that names its state and the element it opens', () => {
    const button = /<button\s+bind:this=\{menuButton\}[\s\S]*?<\/button>/.exec(layout)?.[0] ?? '';
    expect(button).toContain('aria-expanded={menuOpen}');
    expect(button).toContain('aria-controls="site-navigation"');
    expect(layout.match(/id="site-navigation"/g)).toHaveLength(1);
  });

  it('closes after a choice', () => {
    const links = layout.match(/<a\s[\s\S]*?<\/a>/g) ?? [];
    expect(links).toHaveLength(2);
    for (const link of links) expect(link).toContain('onclick={() => (menuOpen = false)}');
  });
});

for (const page of ['agents', 'skills', 'rules']) {
  it(`the table of ${page} scrolls in its own box`, () => {
    expect(source(`${page}/+page.svelte`)).toMatch(
      /class="[^"]*\boverflow-x-auto\b[^"]*">\s*<table class="[^"]*\bmax-md:min-w-/
    );
  });
}
