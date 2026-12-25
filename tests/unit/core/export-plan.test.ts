/**
 * What `sync --export` leaves out, decided without a write: local files, and nothing else. A link of
 * a local name may lead anywhere, also to a folder that holds the exported ones.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, posix } from 'node:path';
import { type ExportPlan, planExport } from '../../../src/core/export-plan.js';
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

/** What the plan names as left out, with the reason. */
async function leftOut(project: string): Promise<Record<string, string>> {
  const { notExported } = await planExport(project, join(dirname(project), 'target'));
  return Object.fromEntries(notExported.map(({ path, reason }) => [path, reason]));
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
      expect((await readdir(join(target, '.claude'))).sort()).toEqual([
        'agents',
        'rules',
        'skills',
      ]);
    });
  }

  it('one that leads to a folder below stays local together with that folder', async () => {
    const project = await makeProject();
    await symlink('../private', join(project, '.claude/agent-memory'));
    await symlink('../../private/notes.md', join(project, '.claude/agents/way-in.md'));
    await symlink('../../notes/n.md', join(project, '.claude/agents/other.md'));
    expect(await copied(project)).toEqual([...FILES].sort());
    expect(await leftOut(project)).toEqual({
      '.claude/agents/other.md': 'notShared',
      '.claude/agents/way-in.md': 'local',
    });
  });
});

describe('a link to a place of the project that is not exported', () => {
  const SECRET = 'FAKE_TOKEN=not-a-real-one';
  /** Files that no export may hold, a link to each in another way, and the text of the links. */
  const LINKS: Record<string, string> = {
    '.claude/agents/env.md': '../../.env',
    '.claude/skills/tool': '../../tools/skill',
    '.claude/skills/s/chain.md': '../../../tools/hop.md',
    'guides/tools': '../tools',
    'guides/g/env.md': '../../.env',
  };
  async function withPrivateFiles(): Promise<string> {
    const project = await makeProject();
    for (const path of ['.env', 'tools/skill/.env.local', 'tools/skill/SKILL.md']) {
      await mkdir(dirname(join(project, path)), { recursive: true });
      await writeFile(join(project, path), SECRET);
    }
    await symlink('../.env', join(project, 'tools/hop.md'));
    for (const [path, to] of Object.entries(LINKS)) await symlink(to, join(project, path));
    return project;
  }

  it('is left out and named; not one byte of the place gets into the snapshot', async () => {
    const project = await withPrivateFiles();
    expect(await leftOut(project)).toEqual({
      '.claude/agents/env.md': 'secret',
      '.claude/skills/tool': 'notShared',
      '.claude/skills/s/chain.md': 'secret',
      'guides/tools': 'notShared',
      'guides/g/env.md': 'secret',
    });

    const target = join(dirname(project), 'target');
    expect((await exportSnapshot(project, target)).success).toBe(true);

    for (const entry of await readdir(target, { recursive: true })) {
      const found = await lstat(join(target, entry));
      expect(found.isSymbolicLink()).toBe(false);
      if (found.isFile())
        expect(await readFile(join(target, entry), 'utf-8')).not.toContain('FAKE');
    }
  });

  it('also in a guides/ that is itself a link to a folder of the project', async () => {
    const project = await makeProject(['.claude/agents/a.md', 'docs/one.md', 'docs/g/two.md']);
    await writeFile(join(project, '.env'), SECRET);
    await symlink('docs', join(project, 'guides'));
    await symlink('../.env', join(project, 'docs/env.md'));
    await symlink('../one.md', join(project, 'docs/g/one.md'));
    expect(await copied(project)).toEqual([
      '.claude/agents/a.md',
      'guides/g/two.md',
      'guides/one.md',
    ]);
    expect(await leftOut(project)).toEqual({ 'guides/env.md': 'secret' });
    const { entries } = await planExport(project, join(dirname(project), 'target'));
    expect(entries.get('guides/g/one.md')).toEqual({ link: '../one.md' });
  });

  it.each([
    ['guides', '.', 'the project folder'],
    ['guides', '../project', 'the project folder by its name'],
    ['guides', 'conf', 'a folder that holds .claude/'],
    ['guides', '.claude/..', 'the folder above .claude/'],
  ])('%s -> %s, %s: refused as a whole', async (name, to) => {
    const project = await makeProject(['conf/claude/agents/a.md', 'conf/other.md']);
    await writeFile(join(project, '.env'), SECRET);
    await symlink('conf/claude', join(project, '.claude'));
    await symlink(to, join(project, name));
    expect(await copied(project)).toEqual(['.claude/agents/a.md']);
    expect(await leftOut(project)).toEqual({ [name]: 'loop' });
  });

  it('a link that spells a local folder in another case, where the file system allows it', async () => {
    const project = await makeProject([...FILES, '.claude/agent-memory/m.md']);
    const to = '../Agent-Memory/m.md';
    if (!existsSync(join(project, '.claude/Agent-Memory/m.md'))) return;
    await symlink(to, join(project, '.claude/agents/memory.md'));
    expect(await copied(project)).toEqual([...FILES].sort());
    expect(await leftOut(project)).toEqual({ '.claude/agents/memory.md': 'local' });
  });

  it('folders written in another case, where the file system allows it: links in them stay', async () => {
    const project = await makeProject(['.CLAUDE/rules/ok.md', 'Guides/one.md']);
    if (!existsSync(join(project, '.claude/rules/ok.md'))) return;
    await symlink('ok.md', join(project, '.CLAUDE/rules/ref.md'));
    await symlink('../../Guides/one.md', join(project, '.CLAUDE/rules/guide.md'));
    const { entries, notExported } = await planExport(project, join(dirname(project), 'target'));
    expect(notExported).toEqual([]);
    expect(entries.get('.claude/rules/ref.md')).toEqual({ link: 'ok.md' });
    expect(entries.get('.claude/rules/guide.md')).toEqual({ link: '../../guides/one.md' });
  });

  it('.claude that leads to the project: nothing is written', async () => {
    const project = await makeProject(['guides/index.yaml', 'agents/a.md']);
    await writeFile(join(project, '.env'), SECRET);
    await symlink('.', join(project, '.claude'));
    const result = await exportSnapshot(project, join(dirname(project), 'target'));
    expect(result.success).toBe(false);
    expect(result.error).toContain('.claude is a link that cannot be exported');
    expect(await readdir(dirname(project))).toEqual(['project']);
  });
});

describe('names that are never exported', () => {
  const SECRET_NAMES = [
    '.env',
    '.env.local',
    '.ENV.Production',
    'server.pem',
    'Server.KEY',
    'store.p12',
    'store.pfx',
    'id_rsa',
    'ID_ED25519',
    'id_ecdsa',
    'id_dsa',
  ];
  const HARMLESS_NAMES = [
    '.env.example',
    '.env.Sample',
    '.env.local.template',
    '.environment.md',
    'keys.md',
    'monkey',
    'id_rsa.md',
    '.gitignore',
    '.github',
  ];
  const DEPTHS = ['.claude', '.claude/skills/s', 'guides', 'guides/g/deep'];

  it('secrets: left out and named at any depth, also as folders; similar names are exported', async () => {
    const files = DEPTHS.flatMap((dir) => HARMLESS_NAMES.map((name) => `${dir}/${name}`));
    const secrets = DEPTHS.flatMap((dir) => SECRET_NAMES.map((name) => `${dir}/${name}`));
    const inFolders = ['.claude/.git/config', 'guides/g/.Git/HEAD', 'guides/.env.d/x'];
    const project = await makeProject([...FILES, ...files, ...secrets, ...inFolders]);
    expect(await copied(project)).toEqual([...FILES, ...files].sort());
    const folders = ['.claude/.git', 'guides/g/.Git', 'guides/.env.d'];
    expect(await leftOut(project)).toEqual(
      Object.fromEntries([...secrets, ...folders].map((path) => [path, 'secret']))
    );
  });

  it('local names in any case and Unicode form', async () => {
    const local = [
      '.claude/Settings.Local.json',
      '.claude/Agent-Memory/m/mem.md',
      '.claude/AGENT-MEMORY-LOCAL/m/mem.md',
      '.claude/Outputs/log.txt',
      '.claude/skills/s/OutPuts/log.txt',
    ];
    const project = await makeProject([...FILES, ...local]);
    expect(await copied(project)).toEqual([...FILES].sort());
  });

  it.each([
    ['.git', 'the git folder'],
    ['.git/hooks', 'a folder in it'],
    ['conf/.GIT', 'another one, in another case'],
    ['conf/.env.d', 'a folder with the name of a secret'],
  ])('guides -> %s, %s: refused', async (to) => {
    const project = await makeProject(['.claude/agents/a.md', `${to}/config`]);
    await symlink(to, join(project, 'guides'));
    expect(await copied(project)).toEqual(['.claude/agents/a.md']);
    expect(await leftOut(project)).toEqual({ guides: 'secret' });
  });

  it('in a root that is a link as well: .claude -> my-claude, with everything else in it', async () => {
    const project = await makeProject([
      'my-claude/rules/ok.md',
      'my-claude/.env',
      'my-claude/Agent-Memory/m.md',
    ]);
    await symlink('my-claude', join(project, '.claude'));
    await symlink('../Agent-Memory/m.md', join(project, 'my-claude/rules/memory.md'));
    expect(await copied(project)).toEqual(['.claude/rules/ok.md']);
    expect(await leftOut(project)).toEqual({
      '.claude/.env': 'secret',
      '.claude/rules/memory.md': 'local',
    });
  });

  it('a link that goes through a secret or a local folder in another spelling', async () => {
    const project = await makeProject([
      ...FILES,
      '.claude/Agent-Memory/x',
      'caf\u00e9/x',
      '.Env.d/x',
    ]);
    const toRule = join(project, '.claude/rules/r.md');
    await symlink(toRule, join(project, '.claude/Agent-Memory/hop.md'));
    // The same folder in another Unicode form, or one of its own where the forms are told apart
    await mkdir(join(project, 'cafe\u0301'), { recursive: true });
    await symlink(toRule, join(project, 'cafe\u0301/hop.md'));
    await symlink(toRule, join(project, '.Env.d/hop.md'));
    await symlink('../caf\u00e9', join(project, '.claude/outputs'));
    const links: Record<string, string> = {
      'case.md': '../Agent-Memory/hop.md',
      'form.md': '../../cafe\u0301/hop.md',
      'secret.md': '../../.Env.d/hop.md',
    };
    for (const [name, to] of Object.entries(links)) {
      await symlink(to, join(project, '.claude/agents', name));
    }
    expect(await leftOut(project)).toEqual({
      '.claude/agents/case.md': 'local',
      '.claude/agents/form.md': 'local',
      '.claude/agents/secret.md': 'secret',
    });
  });

  it.skipIf(process.platform === 'win32')('a link to a pipe has a reason of its own', async () => {
    const project = await makeProject();
    execFileSync('mkfifo', [join(project, '.claude/pipe')]);
    await symlink('../pipe', join(project, '.claude/agents/pipe.md'));
    expect(await leftOut(project)).toEqual({ '.claude/agents/pipe.md': 'special' });
  });

  it('only secrets in guides/: a failure that says why', async () => {
    const project = await makeProject(['.claude/agents/a.md', 'guides/.env']);
    const result = await exportSnapshot(project, join(dirname(project), 'target'));
    expect(result.error).toContain('have the name of a secret');
    expect(await readdir(dirname(project))).toEqual(['project']);
  });
});

describe('what the lockfile of a snapshot says', () => {
  /** Paths of the lockfile that are not in the snapshot, or not with that content. */
  async function unknownEntries(target: string): Promise<string[]> {
    const { files } = JSON.parse(await readFile(join(target, '.omcustom.lock.json'), 'utf-8'));
    const wrong: string[] = [];
    for (const [path, { templateHash, size }] of Object.entries<Record<string, unknown>>(files)) {
      const content = await readFile(join(target, path)).catch(() => null);
      const hash = content && createHash('sha256').update(content).digest('hex');
      if (hash !== templateHash || content?.length !== size) wrong.push(path);
    }
    return wrong;
  }

  it('only what is in the snapshot, also behind its links', async () => {
    const secret = 'FAKE_TOKEN=not-a-real-one';
    const project = await makeProject([
      ...FILES,
      'tools/mine/priv/secret.md',
      '.claude/agent-memory/m1/MEMORY.md',
      '.claude/rules/agent-memory/nested.md',
      '.claude/skills/s/outputs/report.md',
      '.claude/hooks/settings.local.json',
      '.claude/skills/s/.env',
      '.claude/settings.local.json',
    ]);
    await writeFile(join(project, '.env'), secret);
    const links: Record<string, string> = {
      '.claude/contexts': '../tools/mine',
      '.claude/rules/env-link.md': '../../.env',
      '.claude/rules/local-link.json': '../settings.local.json',
      '.claude/rules/mem-link.md': '../agent-memory/m1/MEMORY.md',
      '.claude/skills/alias': 's',
      '.claude/rules/again.md': 'r.md',
    };
    for (const [path, to] of Object.entries(links)) await symlink(to, join(project, path));
    const target = join(dirname(project), 'target');

    expect((await exportSnapshot(project, target)).error).toBeUndefined();

    expect(await unknownEntries(target)).toEqual([]);
    const text = await readFile(join(target, '.omcustom.lock.json'), 'utf-8');
    expect(Object.keys(JSON.parse(text).files)).toEqual([
      '.claude/agents/a.md',
      '.claude/rules/again.md',
      '.claude/rules/r.md',
      '.claude/skills/alias/SKILL.md',
      '.claude/skills/s/SKILL.md',
      'guides/g/README.md',
      'guides/index.yaml',
    ]);
    expect(text).not.toContain(createHash('sha256').update(secret).digest('hex'));
  });

  it('nothing of a root that is refused: guides -> .', async () => {
    const project = await makeProject(['.claude/rules/ok.md', '.env', '.git/config']);
    await symlink('.', join(project, 'guides'));
    const target = join(dirname(project), 'target');
    expect((await exportSnapshot(project, target)).success).toBe(true);
    const { files } = JSON.parse(await readFile(join(target, '.omcustom.lock.json'), 'utf-8'));
    expect(Object.keys(files)).toEqual(['.claude/rules/ok.md']);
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

  /** Links of ordinary names, and where they may lead: exported, private, another link, outside. */
  const ORDINARY = ['.claude/agents/in.md', '.claude/skills/s/x', 'guides/way', 'guides/g/y.md'];
  const PRIVATE = ['.env', 'private/deep/.env.local', 'private/notes.md'];
  /** Files with private names below the exported folders, of which each project gets some. */
  const NAMED = [
    '.claude/agents/.ENV',
    '.claude/skills/s/.git/config',
    '.claude/Settings.Local.json',
    '.claude/agents/Outputs/o.md',
    'guides/g/Id_Rsa',
    'guides/tls.Pem',
  ];

  /** Whether an entry is a copy of an exported file from its own place, or a link to one. */
  function isShared(plan: ExportPlan, project: string, path: string): boolean {
    const entry = plan.entries.get(path);
    if (entry === undefined) return false;
    if ('source' in entry) return FILES.includes(path) && entry.source === join(project, path);
    const to = posix.join(posix.dirname(path), entry.link);
    return plan.folders.has(to) || 'source' in (plan.entries.get(to) ?? {});
  }

  it.each(
    Array.from({ length: 60 }, (_, i) => i + 1)
  )('seed %i: no link brings a private file into the snapshot, and none is unnamed', async (seed) => {
    const random = randomNumbers(seed * 7919);
    const named = NAMED.filter(() => random() < 0.5);
    const project = await makeProject([...FILES, ...LOCAL_FILES, ...PRIVATE, ...named]);
    const places = [...PLACES, ...PRIVATE, ...FILES, ...ORDINARY, ...named];
    const links: Record<string, string> = {};
    for (const name of [...NAMES, ...ORDINARY]) {
      if (random() < 0.4) continue;
      const place = places[Math.floor(random() * places.length)] ?? '';
      links[name] = place;
      await symlink(join(project, place), join(project, name));
    }

    const plan = await planExport(project, join(dirname(project), 'target'));

    const wrong = [...plan.entries.keys()].filter((path) => !isShared(plan, project, path));
    // A link in a folder that is left out is not named again
    const isNamed = (path: string): boolean =>
      plan.notExported.some((left) => path === left.path || path.startsWith(`${left.path}/`));
    for (const name of ORDINARY) {
      if (links[name] !== undefined && plan.entries.has(name) === isNamed(name)) wrong.push(name);
    }
    expect({ links, wrong }).toEqual({ links, wrong: [] });
  });
});
