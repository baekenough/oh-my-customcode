/**
 * No command gives anybody access to a file who had none: a rewritten, merged, restored or replaced
 * file is at least as private as the user's was, and so are the folders and the backups.
 */

import { describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as fsPromises from 'node:fs/promises';
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
} from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { mergeJsonFile } from '../../../src/core/file-preservation.js';
import { stricterMode, writeSettingsFile } from '../../../src/core/project-path.js';
import { exportSnapshot } from '../../../src/core/sync.js';
import { readSortedDirectory } from '../../../src/utils/fs.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import {
  backupFolders,
  type Command,
  contentsBelow,
  filesBelow,
  isAsPrivate,
  LOCKFILE,
  lab,
  put,
  readersOf,
  useLossLab,
} from '../../helpers/loss-lab.js';

const SLOW_TEST_MS = 180_000;
const LOCAL = '.claude/settings.local.json';
const SHARED = '.claude/settings.json';
const STATUSLINE = '.claude/statusline.sh';

/** Every kind of file that can hold a text of the user and that a command writes. */
const FILES = [
  SHARED,
  LOCAL,
  '.mcp.json',
  '.omcustomrc.json',
  LOCKFILE,
  '.gitignore',
  'CLAUDE.md',
  '.claude/agent-memory/x/MEMORY.md',
  '.claude/agent-memory-local/x/MEMORY.md',
  '.claude/agents/lang-python-expert.md',
  '.claude/rules/MUST-safety.md',
  '.claude/rules/index.yaml',
  '.claude/skills/dev-review/SKILL.md',
  '.claude/hooks/hooks.json',
  '.claude/hooks/scripts/stuck-detector.sh',
  STATUSLINE,
  'guides/agent-eval/README.md',
  '.claude/agents/my-own.md',
];
const isScript = (path: string): boolean => path.endsWith('.sh');
const modeOf = async (project: string, path: string): Promise<number> =>
  (await fsPromises.stat(join(project, path))).mode & 0o777;

const textOf = (path: string): string => `FAKE_TEXT(${path})`;

/** A project of an older version, with a text of the user in every file above. */
async function projectWithTexts(): Promise<string> {
  const project = await lab.project('older');
  for (const path of FILES) {
    const before = await readFile(join(project, path), 'utf-8').catch(() => null);
    if (!path.endsWith('.json')) {
      await put(project, path, `${before ?? ''}\n# ${textOf(path)}\n`);
      continue;
    }
    const data = { ...JSON.parse(before ?? '{}'), _note: textOf(path) };
    // Something to merge, and something to retire
    if (path === LOCAL) delete data.statusLine;
    if (path === '.mcp.json') {
      data.mcpServers = { 'ontology-rag': { command: 'uv', args: ['run', 'ontology-rag'] } };
    }
    await put(project, path, JSON.stringify(data, null, 2));
  }
  return project;
}

/** Run something with another umask, as a shell sets it for the command. */
async function withUmask<T>(umask: number, run: () => Promise<T>): Promise<T> {
  const before = process.umask(umask);
  try {
    return await run();
  } finally {
    process.umask(before);
  }
}

const COMMANDS: [string, () => Command][] = [
  ['init', () => lab.init],
  ['init --from-snapshot', () => lab.snapshot],
  ['update', () => lab.update()],
  ['update --force', () => lab.update({ force: true })],
  [
    'update --force-overwrite-all --backup',
    () => lab.update({ forceOverwriteAll: true, backup: true }),
  ],
];

/** Files that somebody can read now who could not read the text in them before. */
async function opened(project: string, readers: ReadonlyMap<string, string>): Promise<string[]> {
  const found: string[] = [];
  for (const [path, content] of await contentsBelow(project)) {
    for (const [, from = ''] of content.matchAll(/FAKE_TEXT\(([^)]+)\)/g)) {
      if (!(await isAsPrivate(project, path, readers.get(from) ?? ''))) found.push(path);
    }
    const before = readers.get(path);
    if (before !== undefined && !(await isAsPrivate(project, path, before))) found.push(path);
  }
  return found;
}

const readersIn = async (project: string): Promise<Map<string, string>> => {
  const readers = new Map<string, string>();
  for (const path of await filesBelow(project)) readers.set(path, await readersOf(project, path));
  return readers;
};

describe('the mode of a file that takes the place of another', () => {
  it('is the stricter one', () => {
    const cases = [
      [0o600, 0o644, 0o600],
      [0o640, 0o644, 0o640],
      [0o644, 0o600, 0o600],
      [0o664, 0o644, 0o644],
      [0o755, 0o644, 0o644],
      // A script stays executable for those who can read it
      [0o600, 0o755, 0o700],
      [0o640, 0o755, 0o750],
      [0o644, 0o755, 0o755],
      // The same bits stay, also of a read-only file; otherwise the owner can write
      [0o444, 0o444, 0o444],
      [0o444, 0o644, 0o644],
      [0o000, 0o644, 0o600],
      [0o100644, 0o100755, 0o755],
    ];
    const octal = (mode: number): string => mode.toString(8);
    expect(cases.map(([old = 0, next = 0]) => octal(stricterMode(old, next)))).toEqual(
      cases.map(([, , expected = 0]) => octal(expected))
    );
  });
});

describe.skipIf(process.platform === 'win32')('private files and folders', () => {
  useLossLab();

  it.each(
    COMMANDS.flatMap(([name, make]) =>
      [0o600, 0o640].map((mode) => ({ name, make, mode, bits: mode.toString(8) }))
    )
  )(
    '$name keeps files with the mode $bits as private, and their backups',
    async ({ make, mode }) => {
      const project = await projectWithTexts();
      const expected: Record<string, number> = {};
      for (const path of FILES) {
        expected[path] = isScript(path) ? mode | ((mode & 0o444) >> 2) : mode;
        await chmod(join(project, path), expected[path] ?? mode);
      }
      const readers = await readersIn(project);

      expect((await make()(project)).failure).toBeNull();

      const modes: Record<string, number> = {};
      for (const path of FILES) {
        // Of the user's own files, init puts back only settings and memory
        const isThere = await lstat(join(project, path)).catch(() => null);
        modes[path] = isThere === null ? (expected[path] ?? 0) : await modeOf(project, path);
      }
      expect(modes).toEqual(expected);
      expect(await opened(project, readers)).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it.each(
    COMMANDS.flatMap(([name, make]) =>
      [0o700, 0o750].map((mode) => ({ name, make, mode, bits: mode.toString(8) }))
    )
  )(
    '$name keeps folders with the mode $bits closed, and the files of them too',
    async ({ make, mode }) => {
      const project = await projectWithTexts();
      const folders: string[] = [];
      for (const entry of await readdir(project, { recursive: true, withFileTypes: true })) {
        if (entry.isDirectory()) folders.push(join(entry.parentPath, entry.name));
      }
      for (const folder of folders) await chmod(folder, mode);
      const readers = await readersIn(project);

      expect((await make()(project)).failure).toBeNull();

      const wider: string[] = [];
      for (const folder of folders) {
        const found = await lstat(folder).catch(() => null);
        if (found !== null && (found.mode & 0o777 & ~mode) !== 0) wider.push(folder);
      }
      expect(wider).toEqual([]);
      expect(await opened(project, readers)).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it(
    'only the owner can enter a backup folder',
    async () => {
      for (const command of [lab.init, lab.update({ force: true, backup: true })]) {
        const project = await projectWithTexts();
        await chmod(join(project, '.claude/agents'), 0o750);
        expect((await command(project)).failure).toBeNull();
        const folders = await backupFolders(project);
        expect(folders.length).toBeGreaterThan(0);
        for (const folder of folders) {
          expect(await modeOf(project, folder)).toBe(0o700);
          // The folders in it are as they were, also when somebody moves them out of it
          expect(await modeOf(project, `${folder}/claude/agents`)).toBe(0o750);
          // Those of single files are only for the owner too
          const retired = `${folder}/retired/claude/agents`;
          if (existsSync(join(project, retired)))
            expect(await modeOf(project, retired)).toBe(0o700);
        }
      }
    },
    SLOW_TEST_MS
  );

  it(
    'a private script is not written again by every update',
    async () => {
      const project = await lab.project('older');
      await chmod(join(project, STATUSLINE), 0o600);
      expect((await lab.update({ force: true })(project)).failure).toBeNull();
      expect(await modeOf(project, STATUSLINE)).toBe(0o700);
      const before = await lstat(join(project, STATUSLINE));
      // Nor does a run say that it would be
      const { output } = await lab.update({ dryRun: true })(project);
      expect(output.join('\n')).not.toContain('statusline.sh');
      for (const options of [{}, { force: true }]) {
        expect((await lab.update(options)(project)).failure).toBeNull();
      }
      expect((await lstat(join(project, STATUSLINE))).ino).toBe(before.ino);
    },
    SLOW_TEST_MS
  );

  it(
    'settings that cannot be merged: the new file is as private as the old one',
    async () => {
      const project = await lab.project('installed');
      await put(project, LOCAL, '{ FAKE_TEXT, not JSON');
      await chmod(join(project, LOCAL), 0o600);
      expect((await lab.init(project)).failure).toContain('settings.local.json');
      expect(await readFile(join(project, LOCAL), 'utf-8')).toContain('statusLine');
      expect(await modeOf(project, LOCAL)).toBe(0o600);
    },
    SLOW_TEST_MS
  );

  const lost: [string, string, number][] = [LOCAL, SHARED].flatMap((path) => [
    [path, 'broken', 0o600] as [string, string, number],
    [path, 'unreadable', 0o000] as [string, string, number],
  ]);
  it.skipIf(process.getuid?.() === 0).each(lost)(
    '%s that is %s: init says so, and what is there afterwards is only for the owner',
    async (path, _how, mode) => {
      for (const umask of [0o022, 0o002]) {
        const project = await lab.project('installed');
        await put(project, path, '{ FAKE_TEXT, not JSON');
        await chmod(join(project, path), mode);
        const { failure } = await withUmask(umask, () => lab.init(project));
        expect(failure).toContain(basename(path));
        // settings.json stays as it was, no new one takes its place (#2143)
        expect(await modeOf(project, path)).toBe(path === SHARED ? mode : 0o600);
      }
    },
    SLOW_TEST_MS
  );

  it('settings merged over a file that more people can read are for the owner only', async () => {
    const project = await lab.project('empty');
    await put(project, SHARED, '{"a": 1}');
    await put(project, 'old.json', '{"b": 2}');
    await chmod(join(project, SHARED), 0o644);
    await chmod(join(project, 'old.json'), 0o600);
    await mergeJsonFile(join(project, 'old.json'), join(project, SHARED));
    expect(JSON.parse(await readFile(join(project, SHARED), 'utf-8'))).toEqual({ a: 1, b: 2 });
    expect(await modeOf(project, SHARED)).toBe(0o600);
  });

  it('settings with the same content as before still get the stricter mode', async () => {
    const project = await lab.project('empty');
    await put(project, SHARED, '{}');
    await chmod(join(project, SHARED), 0o644);
    await writeSettingsFile(join(project, SHARED), '{}', { mode: 0o600 });
    expect(await modeOf(project, SHARED)).toBe(0o600);
  });
});

describe.skipIf(process.platform === 'win32')('the umask of the user', () => {
  useLossLab();
  const AGENT = '.claude/agents/arch-documenter.md';
  /** Files and folders that were not there before, with the bits that `umask` takes away. */
  async function tooOpen(project: string, before: ReadonlySet<string>): Promise<string[]> {
    const found: string[] = [];
    for (const entry of await readdir(project, { recursive: true, withFileTypes: true })) {
      const full = join(entry.parentPath, entry.name);
      if (before.has(full) || entry.isSymbolicLink()) continue;
      if (((await lstat(full)).mode & 0o077) !== 0) found.push(full);
    }
    return found;
  }
  const pathsIn = async (project: string): Promise<Set<string>> =>
    new Set((await readdir(project, { recursive: true })).map((path) => join(project, path)));

  it.each([
    ['init', () => lab.init, 'empty'],
    ['init --from-snapshot', () => lab.snapshot, 'empty'],
    ['update', () => lab.update(), 'installed'],
    ['update --force', () => lab.update({ force: true }), 'installed'],
  ] as [string, () => Command, 'empty' | 'installed'][])(
    '077: %s makes new files and folders for the owner only, in folders that are open',
    async (_name, make, state) => {
      const project = await lab.project(state);
      await mkdir(join(project, 'tests'), { recursive: true });
      for (const path of [AGENT, STATUSLINE, '.claude/rules/index.yaml', LOCAL]) {
        await rm(join(project, path), { force: true });
      }
      const before = await pathsIn(project);

      const { failure } = await withUmask(0o077, () => make()(project));

      expect(failure).toBeNull();
      expect(await tooOpen(project, before)).toEqual([]);
      expect(existsSync(join(project, AGENT))).toBe(true);
      // The owner can run the scripts
      expect(await modeOf(project, STATUSLINE)).toBe(0o700);
      // A second run has nothing to correct
      const inode = (await lstat(join(project, STATUSLINE))).ino;
      expect((await withUmask(0o077, () => lab.update()(project))).failure).toBeNull();
      expect((await lstat(join(project, STATUSLINE))).ino).toBe(inode);
    },
    SLOW_TEST_MS
  );

  it(
    '077: files that were open before stay as they were; 002: nothing gets writable for the group',
    async () => {
      const project = await projectWithTexts();
      const umasks = [0o077, 0o002];
      for (const umask of umasks) {
        expect(
          (await withUmask(umask, () => lab.update({ force: true })(project))).failure
        ).toBeNull();
        expect(await modeOf(project, AGENT)).toBe(0o644);
        expect(await modeOf(project, STATUSLINE)).toBe(0o755);
      }
    },
    SLOW_TEST_MS
  );
});

describe.skipIf(process.platform === 'win32')('the folders of an export', () => {
  useLossLab();
  const FOLDERS = ['.', '.claude', '.claude/rules', 'guides'];
  const modesOf = async (dir: string): Promise<string[]> =>
    Promise.all(FOLDERS.map(async (path) => (await modeOf(dir, path)).toString(8)));

  it('are as closed as those of the project, whatever the umask, and again in the next export', async () => {
    const project = await lab.project('installed');
    for (const umask of [0o022, 0o002]) {
      const target = join(dirname(project), `target-${umask}`);
      const run = (): Promise<{ error?: string }> =>
        withUmask(umask, () => exportSnapshot(project, target));
      for (const path of FOLDERS) await chmod(join(project, path), 0o755);
      expect((await run()).error).toBeUndefined();
      expect(await modesOf(target)).toEqual(['755', '755', '755', '755']);

      // Private since then: the next export closes them, and a file with the same content as well
      await chmod(join(project, '.claude'), 0o700);
      await chmod(join(project, '.claude/rules'), 0o750);
      await chmod(join(project, '.claude/rules/MUST-safety.md'), 0o600);
      expect((await run()).error).toBeUndefined();
      expect(await modesOf(target)).toEqual(['755', '700', '750', '755']);
      expect(await modeOf(target, '.claude/rules/MUST-safety.md')).toBe(0o600);
      expect(await backupFolders(target)).toEqual([]);

      const fresh = join(dirname(project), `fresh-${umask}`);
      await chmod(project, 0o700);
      expect((await withUmask(umask, () => exportSnapshot(project, fresh))).error).toBeUndefined();
      expect(await modesOf(fresh)).toEqual(['700', '700', '750', '700']);
      await chmod(join(project, '.claude/rules/MUST-safety.md'), 0o644);
    }
  });

  /** What a user of the group and any other user can read below `dir`, by path. */
  const readable = async (dir: string): Promise<string[]> => {
    const found: string[] = [];
    for (const path of await filesBelow(dir)) {
      if ((await readersOf(dir, path)) !== '') found.push(path);
    }
    return found;
  };

  it.each(['022', '002'])(
    'umask %s: a private project and a target folder that is open: the folder stays, all in it is private',
    async (bits) => {
      const umask = Number.parseInt(bits, 8);
      const project = await lab.project('installed');
      const run = (target: string, force = false): Promise<{ error?: string }> =>
        withUmask(umask, () => exportSnapshot(project, target, { force }));
      const earlier = join(dirname(project), 'earlier');
      expect((await run(earlier)).error).toBeUndefined();
      expect(await readable(earlier)).not.toEqual([]);
      const empty = join(dirname(project), 'empty');
      await mkdir(empty);
      // Somebody's own folder and git repository, with a file that the export has to save
      const own = join(dirname(project), 'own');
      await put(own, '.claude/agents/arch-documenter.md', 'MINE');
      execFileSync('git', ['init', '-q'], { cwd: own, env: envWithoutGit() });
      const ownFile = join(own, 'notes.md');
      await put(own, 'notes.md', 'MINE');
      await chmod(project, 0o700);

      for (const target of [earlier, empty, own]) {
        await chmod(target, 0o755);
        expect((await run(target, true)).error).toBeUndefined();
        expect(await modeOf(target, '.')).toBe(0o755);
        expect(await modeOf(target, '.claude')).toBe(0o700);
        expect(await modeOf(target, 'guides')).toBe(0o700);
        expect(await modeOf(target, LOCKFILE)).toBe(0o600);
        const others = (path: string): boolean => join(target, path) !== ownFile;
        const open = (await readable(target)).filter((path) => !path.startsWith('.git/'));
        expect(open.filter(others)).toEqual([]);
      }
      expect(await modeOf(own, '.gitignore')).toBe(0o600);
      expect((await lstat(ownFile)).mode & 0o044).not.toBe(0);
    },
    SLOW_TEST_MS
  );

  it('are as closed as every folder on the way to them, also behind a link', async () => {
    const project = await lab.project('installed');
    await mkdir(join(project, 'docs'));
    await rename(join(project, 'guides'), join(project, 'docs/guides'));
    await symlink('docs/guides', join(project, 'guides'));
    await chmod(project, 0o750);
    await chmod(join(project, 'docs'), 0o700);
    const target = join(dirname(project), 'target');
    await mkdir(target);
    expect((await exportSnapshot(project, target)).error).toBeUndefined();
    expect(await modeOf(target, '.claude')).toBe(0o750);
    expect(await modeOf(target, 'guides')).toBe(0o700);
    expect(await modeOf(target, LOCKFILE)).toBe(0o640);
  });
});

describe('init and what the settings and the agent memory lead to as links', () => {
  useLossLab();

  it.each([
    ['../notes', 'another folder of the project'],
    ['../../elsewhere', 'a folder outside'],
    ['../hop', 'through another link'],
    ['../missing', 'nothing'],
  ])(
    'agent memory -> %s, %s: stays a link, nothing is copied into .claude/',
    async (to) => {
      const project = await lab.project('installed');
      await put(project, 'notes/n.md', 'FAKE_PRIVATE');
      await put(dirname(project), 'elsewhere/n.md', 'FAKE_PRIVATE');
      await symlink('notes', join(project, 'hop'));
      const memory = join(project, '.claude/agent-memory');
      await rm(memory, { recursive: true, force: true });
      await symlink(to, memory);
      const before = await contentsBelow(dirname(project));

      expect((await lab.init(project)).failure).toBeNull();

      expect(await readlink(memory)).toBe(to);
      const after = await contentsBelow(dirname(project));
      const holding = (contents: Map<string, string>): string[] =>
        [...contents].filter(([, text]) => text.includes('FAKE_PRIVATE')).map(([path]) => path);
      expect(holding(after)).toEqual(holding(before));
    },
    SLOW_TEST_MS
  );

  it.each(['notes', '../guides/mine', '../hop'])(
    'agent memory -> %s, which moves into the backup: the content is restored',
    async (to) => {
      const project = await lab.project('installed');
      const memory = join(project, '.claude/agent-memory');
      await rm(memory, { recursive: true, force: true });
      await symlink('.claude/notes', join(project, 'hop'));
      await put(resolve(memory, '..', to === '../hop' ? 'notes' : to), 'n.md', 'MY NOTES');
      await symlink(to, memory);

      expect((await lab.init(project)).failure).toBeNull();

      expect((await lstat(memory)).isDirectory()).toBe(true);
      expect(await readFile(join(memory, 'n.md'), 'utf-8')).toBe('MY NOTES');
    },
    SLOW_TEST_MS
  );

  it(
    'settings.json that is a link stays one, and its file is not copied',
    async () => {
      const project = await lab.project('installed');
      const content = '{"env":{"FAKE":"PRIVATE"}}';
      await put(project, 'conf/shared.json', content);
      await rm(join(project, SHARED), { force: true });
      await symlink('../conf/shared.json', join(project, SHARED));

      expect((await lab.init(project)).failure).toBeNull();

      expect(await readlink(join(project, SHARED))).toBe('../conf/shared.json');
      expect(await readFile(join(project, 'conf/shared.json'), 'utf-8')).toContain('PRIVATE');
    },
    SLOW_TEST_MS
  );

  it(
    'settings that lead outside become regular files with the merged content, and are named',
    async () => {
      const project = await lab.project('installed');
      const outside = join(dirname(project), 'outside');
      for (const path of [SHARED, LOCAL]) {
        const file = join(outside, basename(path));
        await put(outside, basename(path), '{"env":{"FAKE":"FROM_OUTSIDE"}}');
        await chmod(file, 0o600);
        await rm(join(project, path), { force: true });
        await symlink(file, join(project, path));
      }
      const before = await contentsBelow(outside);

      const { failure, output } = await lab.init(project);

      expect(failure).toBeNull();
      expect(await contentsBelow(outside)).toEqual(before);
      for (const path of [SHARED, LOCAL]) {
        expect((await lstat(join(project, path))).isFile()).toBe(true);
        expect(await readFile(join(project, path), 'utf-8')).toContain('FROM_OUTSIDE');
        expect(await modeOf(project, path)).toBe(0o600);
        const names = (line: string): boolean =>
          line.includes(path) && line.includes(join(outside, basename(path)));
        expect(output.filter(names)).toHaveLength(1);
      }
    },
    SLOW_TEST_MS
  );
});

describe('the order that the file system lists a folder in', () => {
  useLossLab();

  it('is never the order of what a command says or writes', async () => {
    const real = fsPromises.readdir;
    const project = await lab.project('installed');
    for (const name of ['z', 'a', 'm']) {
      await symlink('nowhere', join(project, `.claude/rules/${name}.md`));
      await put(project, `guides/${name}/one.md`, name);
    }
    await mkdir(join(project, 'plain'));
    const { listFiles } = await import('../../../src/utils/fs.js');
    const { planExport } = await import('../../../src/core/export-plan.js');
    const seen = async (): Promise<unknown> => {
      const plan = await planExport(project, join(dirname(project), 'target'));
      return [
        (await readSortedDirectory(join(project, 'guides'))).map(({ name }) => name),
        (await listFiles(join(project, 'guides'), { recursive: true })).slice(0, 50),
        [...plan.entries.keys()],
        plan.folders,
        plan.notExported,
      ];
    };
    const reversed = spyOn(fsPromises, 'readdir').mockImplementation((async (
      ...args: Parameters<typeof real>
    ) => ((await real(...args)) as unknown[]).reverse()) as unknown as typeof real);
    let other: unknown;
    try {
      other = await seen();
      expect(reversed).toHaveBeenCalled();
    } finally {
      reversed.mockRestore();
    }
    expect(other).toEqual(await seen());
  });
});
