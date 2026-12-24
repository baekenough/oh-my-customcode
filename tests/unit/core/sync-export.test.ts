/**
 * Where `omcustom sync --export` may write (#2131): a new or empty folder and an earlier export;
 * anything else only with --force, and the project's own source folders never. Runs the real
 * command.
 */

import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { appendFile, cp, lstat, mkdir, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { Command } from 'commander';
import { syncCommand } from '../../../src/cli/sync.js';
import { i18n } from '../../../src/i18n/index.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import {
  backupFolders,
  contentsBelow,
  createLossLab,
  LOCKFILE,
  type LossLab,
  put,
} from '../../helpers/loss-lab.js';

const AGENT = '.claude/agents/lang-python-expert.md';
const GUIDE = 'guides/agent-eval/README.md';
const SLOW_TEST_MS = 60_000;

let lab: LossLab;
beforeAll(async () => {
  lab = await createLossLab();
});
afterAll(() => lab.dispose());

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
      expect(await readdir(join(snapshot, folder))).toEqual(['claude']);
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
      const { chmod } = await import('node:fs/promises');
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
