/**
 * Where `omcustom sync --export` may write (#2131): a new or empty folder and an earlier export;
 * anything else only with --force, and the project's own source folders never. Runs the real
 * command.
 */

import { describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import {
  appendFile,
  chmod,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { Command } from 'commander';
import { syncCommand } from '../../../src/cli/sync.js';
import { i18n } from '../../../src/i18n/index.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import {
  backupFolders,
  contentsBelow,
  LOCKFILE,
  lab,
  put,
  useLossLab,
} from '../../helpers/loss-lab.js';

const AGENT = '.claude/agents/lang-python-expert.md';
const GUIDE = 'guides/agent-eval/README.md';
const SLOW_TEST_MS = 60_000;

useLossLab();

/** The command as the user runs it in `project`; `code` is 0 when it does not exit itself. */
async function runExport(
  project: string,
  path: string,
  ...flags: string[]
): Promise<{ code: number; output: string }> {
  let code = 0;
  const exit = spyOn(process, 'exit').mockImplementation(((status?: number) => {
    code = status ?? 0;
    throw new Error('exit');
  }) as never);
  const cwd = process.cwd();
  process.chdir(project);
  try {
    const { output } = await lab.run(project, async () => {
      const program = new Command().exitOverride();
      syncCommand(program);
      await program
        .parseAsync(['node', 'omcustom', 'sync', '--export', path, ...flags])
        .catch((err: Error) => {
          if (err.message !== 'exit') throw err;
        });
    });
    return { code, output: output.join('\n') };
  } finally {
    process.chdir(cwd);
    exit.mockRestore();
  }
}

const holding = async (dir: string, text: string): Promise<string[]> =>
  [...(await contentsBelow(dir))].filter(([, content]) => content.includes(text)).map(([p]) => p);

async function setUp(): Promise<{ project: string; target: string }> {
  const project = await lab.project('installed');
  return { project, target: join(dirname(project), 'target') };
}

interface Row {
  state: string;
  prepare: (target: string, project: string) => Promise<void>;
  /** The key of the message, or null when the export goes ahead */
  refused: string | null;
  /** Whether --force goes ahead */
  forced?: boolean;
}

const TEXT = 'TEXT OF THE TARGET';
const makeProject = async (dir: string): Promise<void> => {
  await cp(await lab.project('installed'), dir, { recursive: true });
  await appendFile(join(dir, AGENT), TEXT);
};
const ROWS: Row[] = [
  { state: 'missing', prepare: async () => {}, refused: null },
  { state: 'missing, with missing parents', prepare: async () => {}, refused: null },
  { state: 'empty', prepare: async (target) => void (await mkdir(target)), refused: null },
  {
    state: 'an earlier export',
    prepare: async (target, project) => {
      expect((await runExport(project, target)).code).toBe(0);
      await appendFile(join(target, AGENT), TEXT);
    },
    refused: null,
  },
  { state: 'a project', prepare: makeProject, refused: 'project', forced: true },
  {
    state: 'a project without a config',
    prepare: async (target) => {
      await makeProject(target);
      await rm(join(target, '.omcustomrc.json'));
    },
    refused: 'project',
    forced: true,
  },
  {
    state: 'a project made out of an export',
    prepare: async (target, project) => {
      expect((await runExport(project, target)).code).toBe(0);
      expect((await lab.snapshot(target)).failure).toBeNull();
      await appendFile(join(target, AGENT), TEXT);
    },
    refused: 'project',
    forced: true,
  },
  {
    state: 'a project that was exported into with --force',
    prepare: async (target, project) => {
      await makeProject(target);
      expect((await runExport(project, target, '--force')).code).toBe(0);
      await appendFile(join(target, AGENT), TEXT);
    },
    refused: 'project',
    forced: true,
  },
  {
    state: 'an export of an older version',
    prepare: async (target, project) => {
      expect((await runExport(project, target)).code).toBe(0);
      const lock = JSON.parse(await Bun.file(join(target, LOCKFILE)).text());
      delete lock.snapshot;
      await put(target, LOCKFILE, JSON.stringify(lock));
      await appendFile(join(target, AGENT), TEXT);
    },
    refused: 'not-empty',
    forced: true,
  },
  {
    state: 'another folder with files',
    prepare: (target) => put(target, GUIDE, TEXT),
    refused: 'not-empty',
    forced: true,
  },
  {
    state: 'a folder whose lockfile is not JSON',
    prepare: (target) => put(target, LOCKFILE, `{ ${TEXT}`),
    refused: 'not-empty',
    forced: true,
  },
  { state: 'a file', prepare: (target) => writeFile(target, TEXT), refused: 'file' },
  {
    state: 'a broken link',
    prepare: (target) => symlink(`${target}-none`, target),
    refused: 'broken-link',
  },
  {
    state: 'a link to an empty folder',
    prepare: async (target) => {
      await mkdir(`${target}-real`);
      await symlink(`${target}-real`, target);
    },
    refused: 'link',
    forced: true,
  },
  {
    state: 'a link to a project',
    prepare: async (target) => {
      await makeProject(`${target}-real`);
      await symlink(`${target}-real`, target);
    },
    refused: 'link',
    forced: true,
  },
  {
    state: 'a link to the project itself',
    prepare: (target, project) => symlink(project, target),
    refused: 'source',
  },
];

describe('sync --export', () => {
  for (const { state, prepare, refused, forced } of ROWS) {
    it(
      `${state}: ${refused === null ? 'exports' : 'refused before any write'}`,
      async () => {
        const { project, target: base } = await setUp();
        const target = state.includes('missing parents') ? join(base, 'a/b') : base;
        await prepare(target, project);
        const before = await contentsBelow(dirname(project));

        const { code, output } = await runExport(project, target);

        if (refused === null) {
          expect(code).toBe(0);
          expect(output).toContain(`Snapshot exported: ${target} (`);
          expect(await contentsBelow(join(target, 'guides'))).toEqual(
            await contentsBelow(join(project, 'guides'))
          );
        } else {
          expect(code).toBe(1);
          expect(output).toContain(i18n.t(`cli.sync.refused.${refused}`, { path: target }));
          expect(await contentsBelow(dirname(project))).toEqual(before);
        }
      },
      SLOW_TEST_MS
    );

    if (refused === null) continue;
    it(
      `${state}, with --force: ${forced ? 'saves what it replaces' : 'refused as well'}`,
      async () => {
        const { project, target } = await setUp();
        await prepare(target, project);
        const before = await contentsBelow(dirname(project));
        const source = await contentsBelow(project);

        const { code, output } = await runExport(project, target, '--force');

        expect(await contentsBelow(project)).toEqual(source);
        if (!forced) {
          expect(code).toBe(1);
          expect(await contentsBelow(dirname(project))).toEqual(before);
          return;
        }
        expect(code).toBe(0);
        // Every content that was in the target is still in it, the lockfile and config included
        const after = new Set((await contentsBelow(dirname(project))).values());
        for (const content of before.values()) expect(after).toContain(content);
        if ([...before.values()].some((content) => content.includes(TEXT))) {
          expect(output).toContain('.omcustom-backup-');
        }
      },
      SLOW_TEST_MS
    );
  }

  it.skipIf(process.getuid?.() === 0)(
    'a folder that cannot be read: refused, also with --force',
    async () => {
      const { project, target } = await setUp();
      await put(target, GUIDE, TEXT);
      await chmod(target, 0o000);
      try {
        for (const flags of [[], ['--force']]) {
          const { code, output } = await runExport(project, target, ...flags);
          expect(code).toBe(1);
          expect(output).toContain(i18n.t('cli.sync.refused.unreadable', { path: target }));
        }
      } finally {
        await chmod(target, 0o755);
      }
      expect([...(await contentsBelow(target))]).toEqual([[GUIDE, TEXT]]);
    },
    SLOW_TEST_MS
  );

  it.each(['.', '.claude', '.claude/snapshots/new', 'guides/snapshot'])(
    'into its own source, %s: refused, also with --force',
    async (path) => {
      const { project } = await setUp();
      const before = await contentsBelow(project);
      for (const flags of [[], ['--force']]) {
        const { code, output } = await runExport(project, path, ...flags);
        expect(code).toBe(1);
        expect(output).toContain('Export refused');
        expect(await contentsBelow(project)).toEqual(before);
      }
    },
    SLOW_TEST_MS
  );

  it(
    'into a folder whose name only starts like a source folder: exports',
    async () => {
      const { project } = await setUp();
      expect((await runExport(project, 'guides-snapshot')).code).toBe(0);
    },
    SLOW_TEST_MS
  );

  it(
    'into the real place of a linked source folder: refused',
    async () => {
      const { project } = await setUp();
      await cp(join(project, 'guides'), join(project, 'docs/guides'), { recursive: true });
      await rm(join(project, 'guides'), { recursive: true });
      await symlink('docs/guides', join(project, 'guides'));
      expect((await runExport(project, 'docs/guides/new', '--force')).code).toBe(1);
      // And it is exported as a folder, not as a link
      expect((await runExport(project, 'snap')).code).toBe(0);
      expect((await lstat(join(project, 'snap/guides'))).isDirectory()).toBe(true);
    },
    SLOW_TEST_MS
  );

  it(
    'the documented ./team-snapshot: again without changes writes nothing, with changes saves',
    async () => {
      const { project } = await setUp();
      const snapshot = join(project, 'team-snapshot');
      expect((await runExport(project, './team-snapshot')).code).toBe(0);
      const first = await contentsBelow(snapshot);
      const { mtimeMs } = await lstat(join(snapshot, LOCKFILE));

      const again = await runExport(project, './team-snapshot');
      expect(again.code).toBe(0);
      expect(again.output).not.toContain('previous versions');
      expect(await contentsBelow(snapshot)).toEqual(first);
      expect((await lstat(join(snapshot, LOCKFILE))).mtimeMs).toBe(mtimeMs);

      await appendFile(join(project, AGENT), 'A NEW LINE');
      const changed = await runExport(project, './team-snapshot');
      expect(changed.code).toBe(0);
      expect(changed.output).toContain(`  - ${AGENT} -> claude/agents/lang-python-expert.md`);
      const [folder = '', ...others] = await backupFolders(snapshot);
      expect(others).toEqual([]);
      expect((await readdir(join(snapshot, folder))).sort()).toEqual([
        'claude',
        'omcustom.lock.json',
      ]);
      expect(changed.output).toContain(`(${first.size} files)`);

      // The backup does not reach a project that installs the snapshot
      const other = await lab.project('empty');
      await cp(snapshot, join(lab.root, 'given'), { recursive: true });
      await lab.run(other, async () => {
        const { installFromSnapshot } = await import('../../../src/core/snapshot.js');
        expect((await installFromSnapshot(other, join(lab.root, 'given'), {})).success).toBe(true);
      });
      expect(await backupFolders(other)).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it(
    'git ignores the backup folder in a snapshot',
    async () => {
      const { project } = await setUp();
      const git = (...args: string[]) =>
        execFileSync('git', args, { cwd: project, env: envWithoutGit() });
      git('init', '-q');
      await put(project, `snap/${GUIDE}`, TEXT);
      expect((await runExport(project, 'snap', '--force')).code).toBe(0);
      const [folder = ''] = await backupFolders(join(project, 'snap'));
      git('check-ignore', '-q', `snap/${folder}`);
    },
    SLOW_TEST_MS
  );

  it(
    'leaves out local files, also when the project is below a folder with such a name',
    async () => {
      const { project: source } = await setUp();
      const project = join(dirname(source), 'outputs', 'project');
      await mkdir(dirname(project));
      await cp(source, project, { recursive: true });
      await put(project, '.claude/agent-memory/x/MEMORY.md', 'LOCAL ONLY TEXT');
      await put(project, '.claude/outputs/report.md', 'LOCAL ONLY TEXT');
      await put(project, '.claude/skills/dev-review/outputs/a.md', 'LOCAL ONLY TEXT');
      const target = join(dirname(source), 'target');

      expect((await runExport(project, target)).code).toBe(0);

      expect(await holding(target, 'LOCAL ONLY TEXT')).toEqual([]);
      const names = [...(await contentsBelow(target)).keys()];
      expect(names).toContain(AGENT);
      expect(names.filter((name) => name.includes('settings.local'))).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it.skipIf(process.getuid?.() === 0)(
    'a file that cannot be replaced fails the export, and names what was',
    async () => {
      const { project, target } = await setUp();
      expect((await runExport(project, target)).code).toBe(0);
      for (const path of [AGENT, GUIDE]) await appendFile(join(target, path), TEXT);
      await chmod(join(target, GUIDE), 0o444);

      const { code, output } = await runExport(project, target);

      expect(code).toBe(1);
      expect(output).toContain(`${GUIDE}: it is read-only`);
      expect(output).toContain(`  - ${AGENT} -> `);
      expect(await holding(target, TEXT)).toHaveLength(2);
    },
    SLOW_TEST_MS
  );
});

describe('files of the target that the project does not have', () => {
  it(
    'stay and are named, at most ten of them, and only below the exported folders',
    async () => {
      const { project, target } = await setUp();
      const first = await runExport(project, target);
      const note = 'that are not in this project';
      expect(first.output).not.toContain(note);

      const { output: again } = await runExport(project, target);
      expect(again).not.toContain(note);

      await rm(join(project, AGENT));
      await put(target, 'README.md', 'NOT BELOW AN EXPORTED FOLDER');
      const one = await runExport(project, target);
      expect(one.code).toBe(0);
      expect(one.output).toContain(i18n.t('cli.sync.notInProject', { count: '1' }));
      expect(one.output).toContain(`  - ${AGENT}`);
      expect(one.output).not.toContain('  - README.md');
      expect((await lstat(join(target, AGENT))).isFile()).toBe(true);
      const [folder = '', ...others] = await backupFolders(target);
      expect(others).toEqual([]);
      expect(await readdir(join(target, folder))).toEqual(['omcustom.lock.json']);

      for (let i = 0; i < 12; i++) await put(target, `guides/mine/${i}.md`, TEXT);
      const many = await runExport(project, target);
      expect(many.code).toBe(0);
      expect(many.output).toContain(i18n.t('cli.sync.notInProject', { count: '13' }));
      expect(many.output).toContain('... and 3 more');
      expect(await holding(target, TEXT)).toHaveLength(12);
    },
    SLOW_TEST_MS
  );
});

describe('what an export finds in the target and did not write', () => {
  it(
    'a CLAUDE.md is named too, and private files of an older export come first',
    async () => {
      const { project, target } = await setUp();
      expect((await runExport(project, target)).code).toBe(0);
      const others = Array.from({ length: 12 }, (_, n) => `.claude/agents/a-${n}.md`);
      const secrets = ['.claude/skills/dev-review/.env', 'guides/golang/Id_Rsa'];
      for (const path of [...others, ...secrets, 'CLAUDE.md']) await put(target, path, TEXT);

      const { code, output } = await runExport(project, target);

      expect(code).toBe(0);
      expect(output).toContain(i18n.t('cli.sync.notInProject', { count: '15' }));
      const named = output.split('\n').filter((line) => line.startsWith('  - '));
      expect(named.slice(0, 2)).toEqual(secrets.map((path) => `  - ${path}`));
      for (const path of others) await rm(join(target, path));
      expect((await runExport(project, target)).output).toContain('  - CLAUDE.md');
    },
    SLOW_TEST_MS
  );
});

describe('links in the project', () => {
  /** Links of every kind, by path, with where they lead. */
  async function withLinks(): Promise<{ project: string; target: string; links: string[][] }> {
    const { project, target } = await setUp();
    const outside = join(dirname(project), 'outside');
    await put(project, 'tools/skill/SKILL.md', 'SHARED SKILL');
    await symlink('SKILL.md', join(project, 'tools/skill/ALIAS.md'));
    await put(project, 'notes/one.md', 'ONE NOTE');
    await put(project, '.claude/agent-memory/x/MEMORY.md', 'LOCAL ONLY TEXT');
    await put(outside, 'private.md', 'OUTSIDE TEXT');
    const links = [
      ['.claude/rules/same.md', 'MUST-safety.md'],
      ['.claude/rules/guide.md', '../../guides/agent-eval/README.md'],
      ['.claude/rules/absolute.md', join(project, '.claude/rules/MUST-safety.md')],
      ['.claude/skills/alias', 'dev-review'],
      ['.claude/skills/tool', '../../tools/skill'],
      ['guides/note.md', '../notes/one.md'],
      ['.claude/rules/outside.md', join(outside, 'private.md')],
      ['.claude/skills/outside', outside],
      ['.claude/rules/broken.md', 'nowhere.md'],
      ['.claude/rules/memory.md', '../agent-memory/x/MEMORY.md'],
      ['.claude/skills/loop', '../..'],
    ];
    for (const [path = '', to = ''] of links) await symlink(to, join(project, path));
    return { project, target, links };
  }
  /** Every link below `dir` with its text. */
  async function linksBelow(dir: string): Promise<Map<string, string>> {
    const found = new Map<string, string>();
    for (const [path, content] of await contentsBelow(dir)) {
      if (content.startsWith('link:')) found.set(path, await readlink(join(dir, path)));
    }
    return found;
  }
  const IN_SNAPSHOT = new Map([
    ['.claude/rules/absolute.md', 'MUST-safety.md'],
    ['.claude/rules/guide.md', '../../guides/agent-eval/README.md'],
    ['.claude/rules/same.md', 'MUST-safety.md'],
    ['.claude/skills/alias', 'dev-review'],
  ]);

  it(
    'lead to the snapshot itself, or are left out and named',
    async () => {
      const { project, target } = await withLinks();

      const { code, output } = await runExport(project, target);

      expect(code).toBe(0);
      expect(await linksBelow(target)).toEqual(IN_SNAPSHOT);
      for (const [path, link] of IN_SNAPSHOT) {
        expect(isAbsolute(link)).toBe(false);
        expect(resolve(dirname(join(target, path)), link).startsWith(target)).toBe(true);
      }
      expect(output).toContain(i18n.t('cli.sync.notExported', { count: '7' }));
      const leftOut = [
        ['.claude/skills/tool', 'notShared'],
        ['guides/note.md', 'notShared'],
        ['.claude/rules/outside.md', 'outside'],
        ['.claude/skills/outside', 'outside'],
        ['.claude/rules/broken.md', 'broken'],
        ['.claude/rules/memory.md', 'local'],
        ['.claude/skills/loop', 'loop'],
      ];
      for (const [path = '', reason] of leftOut) {
        const line = output.split('\n').find((shown) => shown.startsWith(`  - ${path} -> `));
        expect(line).toContain(i18n.t(`cli.sync.notExportedReason.${reason}`));
        await expect(lstat(join(target, path))).rejects.toThrow('ENOENT');
      }
      expect(await holding(target, 'OUTSIDE TEXT')).toEqual([]);
      expect(await holding(target, 'LOCAL ONLY TEXT')).toEqual([]);
      expect(await holding(target, 'SHARED SKILL')).toEqual([]);
      expect(await holding(target, 'ONE NOTE')).toEqual([]);
    },
    SLOW_TEST_MS
  );

  it(
    'keep working in a project that installs the snapshot, without the snapshot',
    async () => {
      const { project, target } = await withLinks();
      expect((await runExport(project, target)).code).toBe(0);
      const other = await lab.project('empty');
      await lab.run(other, async () => {
        const { installFromSnapshot } = await import('../../../src/core/snapshot.js');
        expect((await installFromSnapshot(other, target, {})).success).toBe(true);
      });
      await rm(target, { recursive: true });

      expect(await linksBelow(other)).toEqual(IN_SNAPSHOT);
      for (const path of IN_SNAPSHOT.keys()) await lstat(resolve(join(other, path)));
      expect(await readFile(join(other, '.claude/rules/same.md'), 'utf-8')).toBe(
        await readFile(join(other, '.claude/rules/MUST-safety.md'), 'utf-8')
      );
    },
    SLOW_TEST_MS
  );

  it(
    'that an earlier version exported as absolute links: replaced, or named when nothing takes their place',
    async () => {
      const { project, target, links } = await withLinks();
      expect((await runExport(project, target)).code).toBe(0);
      for (const [path = '', to = ''] of links) {
        await rm(join(target, path), { recursive: true, force: true });
        await symlink(resolve(dirname(join(project, path)), to), join(target, path));
      }
      const source = await contentsBelow(dirname(project));

      const first = await runExport(project, target);

      // The seven that are not exported stay, and the snapshot is not finished
      expect(first.code).toBe(1);
      expect(first.output).toContain(i18n.t('cli.sync.leavingLinks', { count: '7' }));
      const rest = [...(await linksBelow(target)).keys()].filter((path) => !IN_SNAPSHOT.has(path));
      expect(rest).toHaveLength(7);
      for (const path of rest) {
        expect(first.output).toContain(`  - ${path} -> /`);
        await rm(join(target, path));
      }
      expect((await runExport(project, target)).code).toBe(0);
      expect(await linksBelow(target)).toEqual(IN_SNAPSHOT);
      expect(await backupFolders(target)).toEqual([]);
      const before = await contentsBelow(target);
      expect((await runExport(project, target)).code).toBe(0);
      expect(await contentsBelow(target)).toEqual(before);
      // The project and what lies outside are as they were
      const now = await contentsBelow(dirname(project));
      for (const [path, content] of source) {
        if (!path.startsWith('target/')) expect([path, now.get(path)]).toEqual([path, content]);
      }
    },
    SLOW_TEST_MS
  );

  it(
    'that became a folder since the last export: exported as a folder',
    async () => {
      const { project, target } = await withLinks();
      expect((await runExport(project, target)).code).toBe(0);
      const alias = '.claude/skills/alias';
      await rm(join(project, alias));
      await put(project, `${alias}/SKILL.md`, 'A SKILL OF ITS OWN');

      const { code, output } = await runExport(project, target);

      expect(code).toBe(0);
      expect(output).toContain(`  - ${alias} -> dev-review`);
      expect(await readFile(join(target, alias, 'SKILL.md'), 'utf-8')).toBe('A SKILL OF ITS OWN');
      const skill = '.claude/skills/dev-review/SKILL.md';
      expect(await readFile(join(target, skill), 'utf-8')).toBe(
        await readFile(join(project, skill), 'utf-8')
      );
    },
    SLOW_TEST_MS
  );
});

describe('links in the target', () => {
  const OTHER_AGENT = '.claude/agents/lang-golang-expert.md';

  it.each([
    ['.claude/agent-memory/notes.md', 'a place that the export leaves out'],
    ['CLAUDE.md', 'a file that the export does not write'],
  ])(
    'to %s, %s: the link gives way, and the file it leads to stays as it is',
    async (place) => {
      const { project, target } = await setUp();
      // The project has a file of that name too, which is not exported
      await put(project, place, 'NOT EXPORTED');
      await put(target, place, TEXT);
      await mkdir(join(target, '.claude/agents'), { recursive: true });
      await symlink(join(target, place), join(target, AGENT));

      const { code, output } = await runExport(project, target, '--force');

      expect(code).toBe(0);
      expect(await readFile(join(target, AGENT), 'utf-8')).toBe(
        await readFile(join(project, AGENT), 'utf-8')
      );
      expect((await lstat(join(target, AGENT))).isFile()).toBe(true);
      expect(output).toContain(`  - ${AGENT} -> ${join(target, place)}`);
      expect(await holding(target, TEXT)).toEqual([place]);
    },
    SLOW_TEST_MS
  );

  it(
    'to another exported file, or two to one file: each path gets its own content, and is named',
    async () => {
      const { project, target } = await setUp();
      await put(target, 'mine.md', TEXT);
      await put(target, OTHER_AGENT, 'old');
      await mkdir(join(target, 'guides/agent-eval'), { recursive: true });
      await symlink(join(target, OTHER_AGENT), join(target, AGENT));
      const skill = '.claude/skills/dev-review/SKILL.md';
      await mkdir(join(target, dirname(skill)), { recursive: true });
      for (const path of [GUIDE, skill]) await symlink(join(target, 'mine.md'), join(target, path));

      const { code, output } = await runExport(project, target, '--force');

      expect(code).toBe(0);
      for (const path of [AGENT, OTHER_AGENT, GUIDE, skill]) {
        expect([path, await readFile(join(target, path), 'utf-8')]).toEqual([
          path,
          await readFile(join(project, path), 'utf-8'),
        ]);
      }
      expect(output).toContain(`  - ${AGENT} -> ${join(target, OTHER_AGENT)}`);
      expect(await holding(target, TEXT)).toHaveLength(1);
    },
    SLOW_TEST_MS
  );

  it(
    'a linked folder where another exported folder is: gives way to a folder of its own',
    async () => {
      const { project, target } = await setUp();
      await mkdir(join(target, '.claude/skills/dev-review'), { recursive: true });
      await symlink('dev-review', join(target, '.claude/skills/dev-refactor'));

      const { code, output } = await runExport(project, target, '--force');

      expect(code).toBe(0);
      expect(output).toContain('  - .claude/skills/dev-refactor -> dev-review');
      for (const skill of ['dev-review', 'dev-refactor']) {
        const path = `.claude/skills/${skill}/SKILL.md`;
        expect(await readFile(join(target, path), 'utf-8')).toBe(
          await readFile(join(project, path), 'utf-8')
        );
      }
    },
    SLOW_TEST_MS
  );
});

describe('links that lead somewhere through other links', () => {
  it(
    'a link through a local folder is local, whatever that folder leads to',
    async () => {
      const { project, target } = await setUp();
      const agent = join(project, '.claude/agents/alias');
      await put(project, 'private/notes', 'LOCAL_ONLY');
      await symlink('../private', join(project, '.claude/agent-memory'));
      await symlink('../agent-memory/notes', agent);
      // Straight to the same place, and to a folder of local files inside an exported one
      await symlink('../../private', join(project, '.claude/skills/direct'));
      await put(project, '.claude/skills/dev-review/outputs/a.md', 'LOCAL_ONLY');
      await symlink('dev-review/outputs', join(project, '.claude/skills/reports'));
      // Only the way there is local: the end is a file of the project like any other
      await put(project, 'shared/plan.md', 'LOCAL_ONLY');
      await mkdir(join(project, '.claude/outputs'), { recursive: true });
      await symlink('../../shared/plan.md', join(project, '.claude/outputs/pointer'));
      await symlink('../outputs/pointer', join(project, '.claude/agents/plan.md'));

      const { code, output } = await runExport(project, target);

      expect(code).toBe(0);
      expect(await holding(target, 'LOCAL_ONLY')).toEqual([]);
      const reason = i18n.t('cli.sync.notExportedReason.local');
      for (const line of [
        `.claude/agents/alias -> ../agent-memory/notes (${reason})`,
        `.claude/agents/plan.md -> ../outputs/pointer (${reason})`,
        `.claude/skills/direct -> ../../private (${reason})`,
        `.claude/skills/reports -> dev-review/outputs (${reason})`,
      ]) {
        expect(output).toContain(`  - ${line}`);
      }
    },
    SLOW_TEST_MS
  );

  it(
    'exported content that a local link leads to is named, once per folder or file',
    async () => {
      const { project, target } = await setUp();
      await symlink('agents', join(project, '.claude/agent-memory'));
      await symlink('../guides/index.yaml', join(project, '.claude/outputs'));

      const { code, output } = await runExport(project, target);

      expect(code).toBe(0);
      expect(output).toContain(i18n.t('cli.sync.notExported', { count: '2' }));
      const reason = i18n.t('cli.sync.notExportedReason.claimed');
      for (const path of ['.claude/agents', 'guides/index.yaml']) {
        expect(output).toContain(`  - ${path} (${reason})`);
        await expect(lstat(join(target, path))).rejects.toThrow('ENOENT');
      }
    },
    SLOW_TEST_MS
  );

  it(
    'local files below a linked folder of the project are found as well, also in a circle',
    async () => {
      const { project, target } = await setUp();
      await rename(join(project, '.claude/skills'), join(project, 'real-skills'));
      await symlink('../real-skills', join(project, '.claude/skills'));
      await put(project, 'secret-mem/private.txt', 'LOCAL_ONLY');
      await symlink('../secret-mem', join(project, 'real-skills/agent-memory'));
      await symlink('../../secret-mem/private.txt', join(project, '.claude/agents/via-mem.md'));
      await symlink('..', join(project, 'real-skills/up'));

      const { output } = await runExport(project, target);

      expect(await holding(target, 'LOCAL_ONLY')).toEqual([]);
      const reason = i18n.t('cli.sync.notExportedReason.local');
      expect(output).toContain(
        `.claude/agents/via-mem.md -> ../../secret-mem/private.txt (${reason})`
      );
      // The folder is not one of the exported ones, so the link to it is not followed
      const notShared = i18n.t('cli.sync.notExportedReason.notShared');
      expect(output).toContain(`  - .claude/skills -> ../real-skills (${notShared})`);
      await expect(lstat(join(target, '.claude/skills'))).rejects.toThrow('ENOENT');
    },
    SLOW_TEST_MS
  );

  it(
    'a chain that leaves the project and comes back leads outside; a parent folder is a loop',
    async () => {
      const { project, target } = await setUp();
      await symlink(join(project, AGENT), join(dirname(project), 'detour'));
      await symlink('../../../detour', join(project, '.claude/agents/back.md'));
      await symlink('..', join(project, '.claude/agents/parent'));
      await symlink('.', join(project, '.claude/agents/self'));

      const { code, output } = await runExport(project, target);

      expect(code).toBe(0);
      for (const [name, to, reason] of [
        ['back.md', '../../../detour', 'outside'],
        ['parent', '..', 'loop'],
        ['self', '.', 'loop'],
      ]) {
        const why = i18n.t(`cli.sync.notExportedReason.${reason}`);
        expect(output).toContain(`  - .claude/agents/${name} -> ${to} (${why})`);
        await expect(lstat(join(target, '.claude/agents', name ?? ''))).rejects.toThrow('ENOENT');
      }
    },
    SLOW_TEST_MS
  );

  it.each([
    ['outside', '../shared-guides'],
    ['local', '.claude/outputs'],
  ])(
    'a top folder that is a link, %s: left out and named',
    async (reason, to) => {
      const { project, target } = await setUp();
      await rm(join(project, 'guides'), { recursive: true });
      await put(resolve(project, to), 'secret.md', 'NOT FOR OTHERS');
      await symlink(to, join(project, 'guides'));

      const { code, output } = await runExport(project, target);

      expect(code).toBe(0);
      const why = i18n.t(`cli.sync.notExportedReason.${reason}`);
      expect(output).toContain(`  - guides -> ${to} (${why})`);
      expect(await holding(target, 'NOT FOR OTHERS')).toEqual([]);
      await expect(lstat(join(target, 'guides'))).rejects.toThrow('ENOENT');
    },
    SLOW_TEST_MS
  );

  it(
    'names every link that is left out, without a limit',
    async () => {
      const { project, target } = await setUp();
      for (let i = 0; i < 12; i++) {
        await symlink(`/nowhere/${i}`, join(project, `.claude/agents/link-${i}`));
      }
      const { output } = await runExport(project, target);
      for (let i = 0; i < 12; i++) expect(output).toContain(`link-${i} -> /nowhere/${i}`);
    },
    SLOW_TEST_MS
  );

  it(
    'links of an earlier export that leave it: replaced where the export writes, else named',
    async () => {
      const { project, target } = await setUp();
      const outside = join(dirname(project), 'outside');
      expect((await runExport(project, target)).code).toBe(0);
      const text = await readFile(join(project, AGENT), 'utf-8');
      // Equal in content, so that only the link itself is wrong
      await put(outside, 'agent.md', text);
      await rm(join(target, AGENT));
      await symlink(join(outside, 'agent.md'), join(target, AGENT));
      await symlink(join(outside, 'agent.md'), join(target, '.claude/shortcut'));
      const before = await contentsBelow(outside);

      const first = await runExport(project, target);

      expect(first.code).toBe(1);
      expect((await lstat(join(target, AGENT))).isFile()).toBe(true);
      expect(await readFile(join(target, AGENT), 'utf-8')).toBe(text);
      expect(first.output).toContain(i18n.t('cli.sync.leavingLinks', { count: '1' }));
      expect(first.output).toContain(`  - .claude/shortcut -> ${join(outside, 'agent.md')}`);
      expect(first.output).toContain(i18n.t('cli.sync.notPortable', { path: target }));
      expect((await lstat(join(target, '.claude/shortcut'))).isSymbolicLink()).toBe(true);
      expect(await contentsBelow(outside)).toEqual(before);

      await rm(join(target, '.claude/shortcut'));
      expect((await runExport(project, target)).code).toBe(0);
    },
    SLOW_TEST_MS
  );
});
