/**
 * The pre-commit hook and CI run `scripts/sync-source-lockfile.ts` on an export of the commit that
 * has no `node_modules`. So everything that the script loads has to be a module of the runtime or a
 * file of this repository.
 */

import { describe, expect, it } from 'bun:test';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';

const ROOT = join(import.meta.dir, '../../..');
const ENTRY = 'scripts/sync-source-lockfile.ts';

/** The source of an import: TypeScript files are imported by the name of their output. */
function sourceOf(path: string): string {
  const source = path.replace(/\.js$/, '.ts');
  return existsSync(source) ? source : path;
}

/** Every file that `entry` loads, also with a dynamic import, and the packages by importing file. */
async function loadedBy(entry: string): Promise<{ files: Set<string>; packages: string[] }> {
  const scanner = new Bun.Transpiler({ loader: 'ts' });
  const files = new Set<string>();
  const packages: string[] = [];
  const pending = [join(ROOT, entry)];
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    const name = relative(ROOT, file);
    if (files.has(name)) continue;
    files.add(name);
    if (!file.endsWith('.ts')) continue;
    for (const { path } of scanner.scanImports(await readFile(file, 'utf-8'))) {
      if (path.startsWith('.')) pending.push(sourceOf(join(dirname(file), path)));
      else if (!path.startsWith('node:')) packages.push(`${name}: ${path}`);
    }
  }
  return { files, packages };
}

describe('scripts/sync-source-lockfile.ts', () => {
  it('loads no package, only node: modules and files of the repository', async () => {
    const { files, packages } = await loadedBy(ENTRY);
    expect(packages).toEqual([]);
    expect([...files]).toContain('src/core/lockfile.ts');
    expect([...files]).toContain('src/utils/parse.ts');
    // What the hook exports: the script itself, src/ and package.json
    const outside = [...files].filter((path) => !/^(src\/|package\.json$)/.test(path));
    expect(outside).toEqual([ENTRY]);
  });

  it('the search does find a package that is loaded', async () => {
    const { packages } = await loadedBy('src/core/rules-index-merge.ts');
    expect(packages).toContain('src/core/rules-index-merge.ts: yaml');
  });
});
