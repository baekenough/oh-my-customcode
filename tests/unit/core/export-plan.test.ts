/**
 * What `sync --export` leaves out, decided without a write: local files, and nothing else. A link of
 * a local name may lead anywhere, also to a folder that holds the exported ones.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, mkdtemp, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { planExport } from '../../../src/core/export-plan.js';
import { exportSnapshot } from '../../../src/core/sync.js';

const FILES = [
  '.claude/agents/a.md',
  '.claude/rules/r.md',
  '.claude/skills/s/SKILL.md',
  'guides/g/README.md',
  'guides/index.yaml',
];
const LOCAL_FILES = ['private/notes.md', 'notes/n.md'];

let root: string;
let count = 0;
beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-export-plan-')));
});
afterAll(() => rm(root, { recursive: true }));

async function makeProject(files: readonly string[] = [...FILES, ...LOCAL_FILES]): Promise<string> {
  const project = join(root, `case-${++count}`, 'project');
  for (const path of files) {
    await mkdir(dirname(join(project, path)), { recursive: true });
    await writeFile(join(project, path), path);
  }
  return project;
}

/** The files of the project that the plan copies, by project-relative path. */
async function copied(project: string): Promise<string[]> {
  const { entries } = await planExport(project, join(dirname(project), 'target'));
  const paths = [...entries].filter(([, entry]) => 'source' in entry).map(([path]) => path);
  return paths.sort();
}

/** Where the local link leads, and whether the exported files stay in the snapshot. */
const TARGETS: [string, string][] = [
  ['..', 'the project'],
  ['.', '.claude itself'],
  ['../..', 'the folder above the project'],
  ['../guides', 'guides'],
  ['../../project/.claude', '.claude through its own name'],
];

describe('a link of a local name that leads to a folder with the exported ones', () => {
  for (const name of ['agent-memory', 'agent-memory-local', 'outputs']) {
    it.each(TARGETS)(`.claude/${name} -> %s (%s): only the link stays out`, async (to) => {
      const project = await makeProject();
      await symlink(to, join(project, '.claude', name));
      expect(await copied(project)).toEqual([...FILES].sort());

      const target = join(dirname(project), 'target');
      const result = await exportSnapshot(project, target);
      expect(result.error).toBeUndefined();
      expect(result.success).toBe(true);
      expect(await readdir(join(target, '.claude'))).toEqual(['agents', 'rules', 'skills']);
    });
  }

  it('one that leads to a folder below stays local together with that folder', async () => {
    const project = await makeProject();
    await symlink('../private', join(project, '.claude/agent-memory'));
    await symlink('../../private/notes.md', join(project, '.claude/agents/way-in.md'));
    await symlink('../../notes/n.md', join(project, '.claude/agents/other.md'));
    expect(await copied(project)).toEqual([...FILES, '.claude/agents/other.md'].sort());
  });
});

describe('an export that would hold nothing of a folder', () => {
  it.each([
    ['.claude', ['.claude/agent-memory/m.md', 'guides/index.yaml']],
    ['guides', ['.claude/agents/a.md', 'guides/index.yaml']],
  ])('%s with local files only: named, not written, and a failure', async (name, files) => {
    const project = await makeProject(files);
    // Every file of guides/ is local when a link of a local name leads to each of them
    if (name === 'guides') {
      await symlink('../guides/index.yaml', join(project, '.claude/outputs'));
    }
    const target = join(dirname(project), 'target');

    const result = await exportSnapshot(project, target);

    expect(result.success).toBe(false);
    expect(result.error).toContain(`not one file of ${name} would be in the snapshot`);
    expect(await readdir(dirname(project))).toEqual(['project']);
  });

  it('a folder without any file is no failure', async () => {
    const project = await makeProject(['.claude/agents/a.md']);
    await mkdir(join(project, 'guides/empty'), { recursive: true });
    expect((await exportSnapshot(project, join(dirname(project), 'target'))).success).toBe(true);
  });
});

describe('random links', () => {
  /** A small generator with a seed, so that a failure can be run again. */
  function randomNumbers(seed: number): () => number {
    let state = seed;
    return () => {
      state = (state * 1103515245 + 12345) % 2147483648;
      return state / 2147483648;
    };
  }
  const NAMES = ['.claude/agent-memory', '.claude/outputs', '.claude/skills/s/outputs'];
  const PLACES = ['', '.claude', 'guides', 'private', 'notes', '.claude/agents', 'guides/g', '..'];

  it.each(
    Array.from({ length: 60 }, (_, i) => i + 1)
  )('seed %i: a file is left out only when a local link leads to it or to its folder', async (seed) => {
    const random = randomNumbers(seed);
    const project = await makeProject();
    const local: string[] = [];
    const links: Record<string, string> = {};
    for (const name of NAMES) {
      if (random() < 0.3) continue;
      const place = PLACES[Math.floor(random() * PLACES.length)] ?? '';
      links[name] = place;
      await symlink(join(project, place), join(project, name));
      // These hold an exported folder, so only the link is local
      if (!['', '.claude', 'guides', '..'].includes(place)) local.push(place);
    }
    const expected = FILES.filter((path) => !local.some((dir) => path.startsWith(`${dir}/`)));
    expect({ links, files: await copied(project) }).toEqual({ links, files: expected.sort() });
  });
});
