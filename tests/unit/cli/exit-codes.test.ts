/**
 * The exit codes of `update`, `update --all`, `doctor`, `projects` and `list`: 1 when something failed, also when it is
 * only one part and the rest was done, else 0. Every row runs the real CLI entry in a project of
 * its own; `src/cli/index.ts` runs main() on import, so each run is a process.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import {
  appendFile,
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { INIT_MARKER, LOCK_FILE } from '../../../src/core/project-lock.js';
import { contentsBelow } from '../../helpers/loss-lab.js';
import { pidSpace } from '../../helpers/pid-space.js';

const CLI = resolve(import.meta.dir, '../../../src/cli/index.ts');
const AGENT = '.claude/agents/lang-python-expert.md';
const GUIDE = 'guides/agent-eval/README.md';
const CONFIG = '.omcustomrc.json';
const LOCKFILE = '.omcustom.lock.json';
const SETTINGS = '.claude/settings.local.json';
const SLOW_TEST_MS = 120_000;
const asRoot = process.getuid?.() === 0;

let root: string;
/** An up-to-date installation, copied for each test */
let installed: string;
let home: string;
let registry: string;
let count = 0;
const locked: string[] = [];

function cli(cwd: string, ...args: string[]): { exitCode: number; output: string } {
  const run = Bun.spawnSync([process.execPath, CLI, '--skip-version-check', ...args], {
    cwd,
    env: {
      ...process.env,
      PATH: `${join(root, 'bin')}:${process.env.PATH}`,
      HOME: home,
      LANG: 'en_US.UTF-8',
      CI: 'true',
      OMCUSTOM_REGISTRY_DIR: registry,
      // Each home would get a cache of its own
      BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(root, 'transpiled'),
      OMCUSTOM_SKIP_SELF_UPDATE: 'true',
    },
  });
  return { exitCode: run.exitCode, output: run.stdout.toString() + run.stderr.toString() };
}

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-exit-')));
  // `which codex` must find something, or init would install it
  await mkdir(join(root, 'bin'));
  await writeFile(join(root, 'bin/codex'), '#!/bin/sh\nexit 0\n');
  await chmod(join(root, 'bin/codex'), 0o755);
  home = root;
  registry = join(root, 'registry');
  installed = join(root, 'installed');
  await mkdir(installed);
  expect(cli(installed, 'init', '--yes', '--lang', 'en').exitCode).toBe(0);
  expect(cli(installed, 'update').exitCode).toBe(0);
}, SLOW_TEST_MS);
afterAll(() => rm(root, { recursive: true, force: true }));
afterEach(async () => {
  for (const path of locked.splice(0)) await chmod(path, 0o755).catch(() => undefined);
});

/** A home of its own with registered projects in it. */
async function projects(...names: string[]): Promise<string[]> {
  home = join(root, `home-${++count}`);
  registry = join(home, '.registry');
  const paths = names.map((name) => join(home, name));
  for (const path of paths) await cp(installed, path, { recursive: true });
  const { version } = JSON.parse(await readFile(join(installed, CONFIG), 'utf-8'));
  await register(paths, version);
  return paths;
}
async function register(paths: string[], version: string): Promise<void> {
  const now = new Date().toISOString();
  const entry = { version, installedAt: now, updatedAt: now };
  await mkdir(registry, { recursive: true });
  await writeFile(
    join(registry, 'projects.json'),
    JSON.stringify({ projects: Object.fromEntries(paths.map((path) => [path, entry])) })
  );
}
async function editJson(
  path: string,
  // biome-ignore lint/suspicious/noExplicitAny: a hand-edited JSON file
  change: (current: any) => void
): Promise<void> {
  const current = JSON.parse(await readFile(path, 'utf-8'));
  change(current);
  await writeFile(path, JSON.stringify(current, null, 2));
}
async function lock(path: string, mode: number): Promise<void> {
  locked.push(path);
  await chmod(path, mode);
}
const edit = (project: string, path: string): Promise<void> =>
  appendFile(join(project, path), '\nMY TEXT\n');

/** The lock of a process that lives on this machine */
const otherRun = (project: string): Promise<void> =>
  writeFile(
    join(project, LOCK_FILE),
    JSON.stringify({
      schemaVersion: 1,
      runId: '11111111-1111-4111-8111-111111111111',
      pid: 1,
      host: hostname(),
      space: pidSpace(),
      startedAt: '2026-01-02T03:04:05.678Z',
      command: 'sync --export',
    })
  );
const interruptedInit = (project: string): Promise<void> =>
  writeFile(join(project, INIT_MARKER), '{}');

interface Row {
  state: string;
  prepare: (project: string) => Promise<void>;
  /** Exit codes of `update`, `update --all`, `update --dry-run` and `update --all --dry-run` */
  update: number;
  all: number;
  dryRun: number;
  allDryRun: number;
  needsModes?: boolean;
}
const ROWS: Row[] = [
  { state: 'up to date', prepare: async () => {}, update: 0, all: 0, dryRun: 0, allDryRun: 0 },
  {
    state: 'an edited file, which is saved and replaced',
    prepare: (project) => edit(project, AGENT),
    update: 0,
    all: 0,
    dryRun: 0,
    allDryRun: 0,
  },
  {
    state: 'preserved files, an edited MUST rule and a warning about CLAUDE.md',
    prepare: async (project) => {
      await edit(project, AGENT);
      await edit(project, '.claude/rules/MUST-safety.md');
      await writeFile(join(project, 'CLAUDE.md'), '# Mine, without markers\n');
      await editJson(join(project, CONFIG), (config) => config.preserveFiles.push(AGENT));
    },
    update: 0,
    all: 0,
    dryRun: 0,
    allDryRun: 0,
  },
  {
    state: 'one component cannot be written',
    prepare: async (project) => {
      await edit(project, AGENT);
      await lock(join(project, AGENT), 0o444);
    },
    update: 1,
    all: 1,
    dryRun: 0,
    allDryRun: 0,
    needsModes: true,
  },
  {
    state: 'the lockfile cannot be written',
    prepare: async (project) => {
      await edit(project, GUIDE);
      await lock(join(project, LOCKFILE), 0o444);
    },
    update: 1,
    all: 1,
    dryRun: 0,
    allDryRun: 0,
    needsModes: true,
  },
  {
    state: 'settings that are not JSON, so no hook can be registered',
    prepare: (project) => writeFile(join(project, SETTINGS), '{ not json'),
    update: 1,
    all: 1,
    dryRun: 0,
    allDryRun: 0,
  },
  {
    state: 'a config that cannot be read',
    prepare: (project) => writeFile(join(project, CONFIG), '{ not json'),
    update: 1,
    all: 1,
    dryRun: 1,
    allDryRun: 1,
  },
  {
    state: 'a config whose version is not a version: update repairs it, --all does not',
    prepare: (project) =>
      editJson(join(project, CONFIG), (config) => {
        config.version = 'x';
      }),
    update: 0,
    all: 1,
    dryRun: 0,
    allDryRun: 1,
  },
  {
    state: 'a lockfile that cannot be read: update repairs it, --all does not',
    prepare: (project) => writeFile(join(project, LOCKFILE), '{ not json'),
    update: 0,
    all: 1,
    dryRun: 0,
    allDryRun: 1,
  },
  {
    state: 'a project newer than the CLI: refused alone, skipped by --all',
    prepare: (project) =>
      editJson(join(project, CONFIG), (config) => {
        config.version = '99.0.0';
      }),
    update: 1,
    all: 0,
    dryRun: 1,
    allDryRun: 0,
  },
  {
    state: 'another command that runs there; a preview only reads',
    prepare: otherRun,
    update: 1,
    all: 1,
    dryRun: 0,
    allDryRun: 0,
  },
  {
    state: 'an interrupted init',
    prepare: interruptedInit,
    update: 1,
    all: 1,
    dryRun: 1,
    allDryRun: 1,
  },
];

describe('exit codes', () => {
  for (const row of ROWS) {
    it.skipIf(row.needsModes === true && asRoot)(
      `update, ${row.state}: ${row.update}, with --all ${row.all}, previews ${row.dryRun} and ${row.allDryRun}`,
      async () => {
        const [alone = '', batch = ''] = await projects('alone', 'batch');
        await register([batch], '1.0.0');
        for (const project of [alone, batch]) await row.prepare(project);
        const files = () => Promise.all([alone, batch, registry].map(contentsBelow));
        const before = await files();

        const previews = [
          cli(alone, 'update', '--dry-run'),
          cli(home, 'update', '--all', '--dry-run'),
        ];

        expect(previews.map(({ exitCode }) => exitCode)).toEqual([row.dryRun, row.allDryRun]);
        expect(await files()).toEqual(before);
        const all = cli(home, 'update', '--all');
        expect([all.exitCode, all.output]).toEqual([row.all, all.output]);
        // The report is complete
        expect(all.output).toContain('Batch update complete:');
        const single = cli(alone, 'update');
        expect([single.exitCode, single.output]).toEqual([row.update, single.output]);
        expect(single.output).toMatch(/Update (complete|finished with errors|failed):/);
      },
      SLOW_TEST_MS
    );
  }

  it.skipIf(asRoot)(
    'one failed component or project does not stop the others',
    async () => {
      const [a = '', b = ''] = await projects('a', 'b');
      for (const project of [a, b]) {
        for (const path of [AGENT, GUIDE]) await edit(project, path);
      }
      await lock(join(a, AGENT), 0o444);

      const { exitCode, output } = cli(home, 'update', '--all');

      expect(exitCode).toBe(1);
      expect(output).toContain('1 updated, 0 up to date, 1 failed.');
      for (const path of [join(a, GUIDE), join(b, AGENT), join(b, GUIDE)]) {
        expect(await readFile(path, 'utf-8')).not.toContain('MY TEXT');
      }
      expect(await readFile(join(a, AGENT), 'utf-8')).toContain('MY TEXT');
    },
    SLOW_TEST_MS
  );

  it(
    'a locked project and an interrupted init do not stop the other projects',
    async () => {
      const [a = '', b = '', c = ''] = await projects('a', 'b', 'c');
      for (const project of [a, b, c]) await edit(project, GUIDE);
      await otherRun(a);
      await interruptedInit(b);

      const { exitCode, output } = cli(home, 'update', '--all');

      expect(exitCode).toBe(1);
      expect(output).toContain('1 updated, 0 up to date, 2 failed.');
      expect(output).toContain(`'sync --export' is running in ${a} (process 1, since `);
      expect(output).toContain(`'cd ${b} && omcustom init --rollback'`);
      for (const project of [a, b]) {
        expect(await readFile(join(project, GUIDE), 'utf-8')).toContain('MY TEXT');
      }
      expect(await readFile(join(c, GUIDE), 'utf-8')).not.toContain('MY TEXT');
    },
    SLOW_TEST_MS
  );

  it(
    'init, sync and doctor in a locked project, and after an interrupted init',
    async () => {
      const [busy = '', marked = ''] = await projects('busy', 'marked');
      await otherRun(busy);
      await interruptedInit(marked);
      const exits = (project: string): Record<string, number> =>
        Object.fromEntries(
          [['doctor'], ['doctor', '--fix'], ['sync'], ['sync', '--export', join(home, 'snap')]].map(
            (args) => [args[1] ?? args[0], cli(project, ...args).exitCode]
          )
        );
      const before = [await contentsBelow(busy), await contentsBelow(marked)];

      expect(exits(busy)).toEqual({ doctor: 0, '--fix': 1, sync: 0, '--export': 1 });
      expect(exits(marked)).toEqual({ doctor: 1, '--fix': 1, sync: 1, '--export': 1 });
      const init = cli(busy, 'init', '--yes');
      expect([init.exitCode, init.output]).toEqual([1, init.output]);
      expect(init.output).toContain('Nothing was written');
      expect([await contentsBelow(busy), await contentsBelow(marked)]).toEqual(before);
    },
    SLOW_TEST_MS
  );

  it(
    'update --all: nothing registered, or nothing installed there, is no failure',
    async () => {
      const [gone = ''] = await projects('gone');
      for (const name of await readdir(gone)) await rm(join(gone, name), { recursive: true });
      const none = cli(home, 'update', '--all');
      expect(none.output).toContain('no installation found here');
      expect(none.exitCode).toBe(0);
      await register([], '1.0.0');
      expect(cli(home, 'update', '--all').exitCode).toBe(0);
    },
    SLOW_TEST_MS
  );

  it.skipIf(asRoot)(
    'init, with and without a snapshot: 1 when the lockfile cannot be written, 0 when it can',
    async () => {
      const [plain = '', snapshot = '', source = ''] = await projects(
        'plain',
        'snapshot',
        'source'
      );
      const snap = join(home, 'snap');
      expect(cli(source, 'sync', '--export', snap).exitCode).toBe(0);
      const runs = [
        () => cli(plain, 'init', '--yes'),
        () => cli(snapshot, 'init', '--yes', '--from-snapshot', snap),
      ];
      // init moves the file of a project away, but it writes through a link
      await rename(join(plain, LOCKFILE), join(plain, 'real.json'));
      await symlink('real.json', join(plain, LOCKFILE));
      await lock(join(plain, 'real.json'), 0o444);
      await lock(join(snapshot, LOCKFILE), 0o444);
      for (const run of runs) {
        const { exitCode, output } = run();
        expect([exitCode, output]).toEqual([1, output]);
        expect(output).toMatch(/lock.*(EACCES|EPERM)/i);
        expect(output).toContain('Initialization finished with errors');
        expect(output).not.toContain('Successfully initialized');
      }
      for (const project of [plain, snapshot]) await chmod(join(project, LOCKFILE), 0o644);
      for (const run of runs) {
        const { exitCode, output } = run();
        expect([exitCode, output]).toEqual([0, output]);
        expect(output).toContain('Successfully initialized');
      }
    },
    SLOW_TEST_MS
  );

  it(
    'doctor, a clone of the source repository without the untracked contexts: a warning with advice',
    async () => {
      const [clone = '', project = ''] = await projects('clone', 'project');
      for (const folder of [clone, project]) {
        await rm(join(folder, '.claude/contexts'), { recursive: true });
      }
      await writeFile(join(clone, 'package.json'), '{"name": "oh-my-customcode"}');

      const inClone = cli(clone, 'doctor');
      expect([inClone.exitCode, inClone.output]).toEqual([0, inClone.output]);
      expect(inClone.output).toContain('[WARN] Contexts');
      expect(inClone.output).toContain('cp -R templates/.claude/contexts .claude/contexts');
      // Any other project fails as before
      const elsewhere = cli(project, 'doctor');
      expect(elsewhere.exitCode).toBe(1);
      expect(elsewhere.output).toContain('[FAIL] Contexts');
    },
    SLOW_TEST_MS
  );

  const dropHooks = (project: string): Promise<void> =>
    editJson(join(project, SETTINGS), (settings) => {
      delete settings.hooks;
    });
  const brokenLink = async (project: string, skill: string): Promise<string> => {
    const refs = join(project, '.claude/skills', skill, 'refs');
    await mkdir(refs, { recursive: true });
    await symlink('nowhere', join(refs, 'gone'));
    return refs;
  };
  const checks: [string, (project: string) => Promise<unknown>, number, number][] = [
    ['every check passes', async () => {}, 0, 0],
    ['a warning only', (project) => edit(project, AGENT), 0, 0],
    ['a failure that --fix repairs', dropHooks, 1, 0],
    ['a failure that --fix cannot repair', (project) => rm(join(project, 'CLAUDE.md')), 1, 1],
    [
      'one failure repaired, one not',
      async (project) => {
        await dropHooks(project);
        await rm(join(project, 'CLAUDE.md'));
      },
      1,
      1,
    ],
    ['a config that cannot be read', (project) => writeFile(join(project, CONFIG), '{'), 1, 1],
  ];
  it.each(checks)(
    'doctor, %s',
    async (_state, prepare, plain, fix) => {
      const [project = ''] = await projects('project');
      await prepare(project);
      const found = cli(project, 'doctor');
      expect([found.exitCode, found.output]).toEqual([plain, found.output]);
      expect(found.output).toContain('Summary:');
      const fixed = cli(project, 'doctor', '--fix');
      expect([fixed.exitCode, fixed.output]).toEqual([fix, fixed.output]);
      expect(fixed.output.includes('[FAIL]')).toBe(fix === 1);
    },
    SLOW_TEST_MS
  );

  it(
    'doctor --fix removes no broken link and names every one, which is no failure',
    async () => {
      const [project = ''] = await projects('project');
      for (const skill of ['dev-review', 'dev-refactor']) await brokenLink(project, skill);

      const { exitCode, output } = cli(project, 'doctor', '--fix');

      expect(exitCode).toBe(0);
      expect(output).toContain('[WARN] Symlinks');
      for (const skill of ['dev-review', 'dev-refactor']) {
        expect(output).toContain(`${skill}/refs/gone: the target is missing`);
        expect(await readdir(join(project, '.claude/skills', skill, 'refs'))).toContain('gone');
      }
    },
    SLOW_TEST_MS
  );
});

describe('a command that says it failed ends with 1', () => {
  const withRegistry = async (place: string, run: () => Promise<void>): Promise<void> => {
    const usual = registry;
    registry = place;
    try {
      await run();
    } finally {
      registry = usual;
    }
  };

  it(
    'projects --migrate, when the registry cannot be written',
    async () => {
      const place = join(root, 'registry-is-a-file');
      await writeFile(place, 'mine');
      await withRegistry(place, async () => {
        const { exitCode, output } = cli(installed, 'projects', '--migrate', '--path', installed);
        expect(output).toContain('마이그레이션 실패:');
        expect(exitCode).toBe(1);
      });
      const fresh = join(root, 'registry-fresh');
      await withRegistry(fresh, async () => {
        expect(cli(installed, 'projects', '--migrate', '--path', installed).exitCode).toBe(0);
      });
    },
    SLOW_TEST_MS
  );

  it.skipIf(asRoot)(
    'projects --clean, with the reason and no stack trace',
    async () => {
      const place = join(root, 'registry-closed');
      await mkdir(place);
      const gone = { [join(root, 'gone')]: { version: '1', installedAt: 'x', updatedAt: 'x' } };
      const content = JSON.stringify({ version: 1, projects: gone });
      await writeFile(join(place, 'projects.json'), content);
      locked.push(place);
      await chmod(place, 0o500);
      await withRegistry(place, async () => {
        const { exitCode, output } = cli(installed, 'projects', '--clean');
        expect(output).toContain('정리 실패:');
        expect(output).not.toMatch(/unexpected error|\n\s+at /);
        expect(exitCode).toBe(1);
        await chmod(place, 0o700);
        expect(cli(installed, 'projects', '--clean').exitCode).toBe(0);
      });
    },
    SLOW_TEST_MS
  );

  it(
    'list, with a type that there is not',
    () => {
      expect(cli(installed, 'list', 'nonsense').exitCode).toBe(1);
      expect(cli(installed, 'list', 'agents').exitCode).toBe(0);
    },
    SLOW_TEST_MS
  );
});
