/** serve: its copy of src/core/project-lock.ts is the same code, and both keep each other out. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as serve from '../../../packages/serve/src/lib/server/project-lock.js';
import * as core from '../../../src/core/project-lock.js';

const REPO = join(import.meta.dir, '../../..');
const ORIGINAL = 'src/core/project-lock.ts';
const COPY = 'packages/serve/src/lib/server/project-lock.ts';

const withoutIndentation = (path: string): string =>
  readFileSync(join(REPO, path), 'utf8').replace(/^[ \t]+/gm, '');

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'serve-project-lock-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it('is the same code as the original, apart from the indentation', () => {
  expect(withoutIndentation(COPY)).toBe(withoutIndentation(ORIGINAL));
});

it('needs nothing but Node', () => {
  const imports = [...withoutIndentation(COPY).matchAll(/ from '([^']+)'/g)].map(
    ([, name]) => name
  );
  expect(imports.length).toBeGreaterThan(0);
  expect(imports.filter((name) => !name.startsWith('node:'))).toEqual([]);
});

const PAIRS = [
  { holder: 'the CLI', first: core, other: 'the web UI', second: serve },
  { holder: 'the web UI', first: serve, other: 'the CLI', second: core },
];
for (const { holder, first, other, second } of PAIRS) {
  describe(`${holder} works in a project`, () => {
    it(`keeps ${other} out until it has finished`, async () => {
      let runs = 0;
      const run = () => second.withProjectLock(root, 'second', async () => ++runs);
      await first.withProjectLock(root, 'first', async () => {
        const error = await run().catch((err: unknown) => err);
        expect(error).toBeInstanceOf(second.ProjectBusyError);
        expect(error).toMatchObject({ reason: 'running', record: { command: 'first' } });
      });
      expect(runs).toBe(0);
      expect(await run()).toBe(1);
      expect(readdirSync(root)).toEqual([]);
    });
  });
}

it('refuses a project where an init was interrupted, and leaves the marker', async () => {
  writeFileSync(join(root, core.INIT_MARKER), '{}');
  const run = serve.withProjectLock(root, 'web', async () => 'ran');
  await expect(run).rejects.toBeInstanceOf(serve.InterruptedInitError);
  expect(readdirSync(root)).toEqual([core.INIT_MARKER]);
});
