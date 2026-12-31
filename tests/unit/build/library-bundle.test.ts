import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// ---------------------------------------------------------------------------
// #2006: the library bundle (dist/index.js) must keep `yaml` external instead of
// inlining it, the CLI bundle is unchanged, and package.json must not advertise
// type declarations that the build does not emit.
// ---------------------------------------------------------------------------

const REPO_ROOT = resolve(import.meta.dir, '../../..');
// Catches `yaml` inside the bundle, which adds about 234,000 bytes. Without it: 527,977 bytes for
// v2.0.52, which brings the messages of both languages and the new modules (measured 2026-12-31).
const MAX_LIBRARY_BUNDLE_BYTES = 600_000;

interface PackageJson {
  types?: unknown;
  scripts: Record<string, string>;
  dependencies: Record<string, string>;
  engines: { node: string };
  exports: Record<string, Record<string, unknown> | string>;
}

const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf-8')) as PackageJson;

/** Splits the `build` script into its `&&`-separated commands. */
function buildSegments(): string[] {
  return pkg.scripts.build.split('&&').map((segment) => segment.trim());
}

function findSegment(entry: string): string {
  const segment = buildSegments().find((candidate) => candidate.includes(`bun build ${entry} `));
  if (segment === undefined) {
    throw new Error(`build script has no "bun build ${entry}" segment`);
  }
  return segment;
}

function externalPackages(segment: string): string[] {
  return [...segment.matchAll(/--external[ =]([^\s]+)/g)].map((match) => match[1] as string);
}

describe('library bundle configuration (#2006)', () => {
  test('library segment externalises yaml', () => {
    expect(externalPackages(findSegment('src/index.ts'))).toContain('yaml');
  });

  test('CLI segment has no --external', () => {
    expect(findSegment('src/cli/index.ts')).not.toContain('--external');
  });

  test('every --external package is declared in dependencies', () => {
    const externals = buildSegments().flatMap(externalPackages);
    expect(externals.length).toBeGreaterThan(0);
    for (const name of externals) {
      expect(Object.keys(pkg.dependencies)).toContain(name);
    }
  });

  test('package.json has no top-level types field', () => {
    expect('types' in pkg).toBe(false);
  });

  test('package.json exports["."] has no types condition', () => {
    const rootExport = pkg.exports['.'];
    expect(typeof rootExport).toBe('object');
    expect(rootExport).not.toHaveProperty('types');
  });
});

describe('engines.node', () => {
  test('names a lowest version that every direct dependency accepts', () => {
    const lowest = /^>=(\d+\.\d+\.\d+)$/.exec(pkg.engines.node)?.[1] ?? '';
    expect(lowest).not.toBe('');
    const refusals = Object.keys(pkg.dependencies).flatMap((name) => {
      const file = join(REPO_ROOT, 'node_modules', name, 'package.json');
      const manifest = JSON.parse(readFileSync(file, 'utf-8')) as { engines?: { node?: string } };
      const range = manifest.engines?.node ?? '*';
      return Bun.semver.satisfies(lowest, range) ? [] : [`${name} needs ${range}`];
    });
    expect(refusals).toEqual([]);
  });
});

describe('library bundle smoke (Bun.build, yaml external)', () => {
  let outdir: string;
  let outputText = '';
  let outputBytes = 0;

  beforeAll(async () => {
    outdir = mkdtempSync(join(tmpdir(), 'library-bundle-test-'));
    const result = await Bun.build({
      entrypoints: [join(REPO_ROOT, 'src/index.ts')],
      outdir,
      target: 'node',
      external: ['yaml'],
    });
    if (!result.success) {
      throw new Error(`Bun.build failed: ${result.logs.map(String).join('\n')}`);
    }
    const entry = result.outputs.find((output) => output.kind === 'entry-point');
    if (entry === undefined) {
      throw new Error('Bun.build produced no entry-point output');
    }
    outputText = readFileSync(entry.path, 'utf-8');
    outputBytes = Buffer.byteLength(outputText);
  });

  afterAll(() => {
    rmSync(outdir, { recursive: true, force: true });
  });

  test('bundle imports "yaml" instead of inlining it', () => {
    expect(outputText).toMatch(/from\s*["']yaml["']/);
  });

  test(`bundle is smaller than ${MAX_LIBRARY_BUNDLE_BYTES} bytes`, () => {
    expect(outputBytes).toBeLessThan(MAX_LIBRARY_BUNDLE_BYTES);
  });
});
