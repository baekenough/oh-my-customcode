/**
 * What happens around a replaced file (#2128): a backup that cannot be made, links that lead out of
 * the project, what the lockfile proves, and runs that have nothing to save.
 */

import { afterAll, beforeAll, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import * as fsPromises from 'node:fs/promises';
import {
  chmod,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { updateCommand } from '../../../src/cli/update.js';
import { ensureAgentTeamsEnv } from '../../../src/core/agent-teams-env.js';
import { install } from '../../../src/core/installer.js';
import { registerProject } from '../../../src/core/registry.js';
import { i18n } from '../../../src/i18n/index.js';
import * as fsUtils from '../../../src/utils/fs.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import {
  backupFolders,
  type Command,
  contentsBelow,
  createLossLab,
  LOCKFILE,
  type LossLab,
  put,
  sha256,
} from '../../helpers/loss-lab.js';

const AGENT = '.claude/agents/lang-python-expert.md';
const GUIDE = 'guides/agent-eval/README.md';
const TESTS_CONFIG = 'tests/tsconfig.json';
const SLOW_TEST_MS = 120_000;
const asRoot = process.getuid?.() === 0;

let lab: LossLab;
beforeAll(async () => {
  lab = await createLossLab();
});
afterAll(() => lab.dispose());

const text = (project: string, path: string): Promise<string> =>
  readFile(join(project, path), 'utf-8');
const template = (path: string): Promise<string> => readFile(resolveTemplatePath(path), 'utf-8');
const edit = async (project: string, path: string, line: string): Promise<void> =>
  put(project, path, `${await text(project, path).catch(() => '')}\n# ${line}\n`);
const holding = async (project: string, line: string): Promise<string[]> =>
  [...(await contentsBelow(project))].filter(([, c]) => c.includes(line)).map(([path]) => path);

async function editLock(
  project: string,
  // biome-ignore lint/suspicious/noExplicitAny: a hand-edited JSON file
  change: (lock: any) => void
): Promise<void> {
  const lock = JSON.parse(await text(project, LOCKFILE));
  change(lock);
  await put(project, LOCKFILE, JSON.stringify(lock, null, 2));
}

/** Run with the clock stopped, so that every backup folder of the run asks for the same name. */
async function withStoppedClock<T>(run: (stamp: string) => Promise<T>): Promise<T> {
  const now = '2026-01-02T03:04:05.678Z';
  const clock = spyOn(Date.prototype, 'toISOString').mockReturnValue(now);
  try {
    return await run(now.replace(/[:.]/g, '-'));
  } finally {
    clock.mockRestore();
  }
}

describe('a backup that fails', () => {
  it.skipIf(asRoot).each(['guides', '.claude'])(
    'init saves file by file when %s/ cannot be moved',
    async (folder) => {
      const project = await lab.project('installed');
      const path = folder === 'guides' ? GUIDE : AGENT;
      await edit(project, path, 'MY TEXT');
      await chmod(join(project, folder), 0o555);

      const { failure } = await lab.init(project);
      await chmod(join(project, folder), 0o755);

      expect(failure).toBeNull();
      expect(await text(project, path)).toBe(await template(path));
      const [saved, ...others] = await holding(project, 'MY TEXT');
      expect(others).toEqual([]);
      expect(saved).toMatch(/^\.claude-backup-[^/]+\/(claude|guides)\//);
    },
    SLOW_TEST_MS
  );

  it.skipIf(asRoot)(
    'init with a file it cannot write leaves a complete project and fails',
    async () => {
      const project = await lab.project('installed');
      await put(project, '.claude/settings.json', '{"env":{"MINE":"1"}}');
      await put(project, '.claude/agent-memory/me.md', 'MY MEMORY');
      await edit(project, TESTS_CONFIG, 'MY TEST SETUP');
      await chmod(join(project, TESTS_CONFIG), 0o444);
      await edit(project, AGENT, 'MY TEXT');

      const { failure } = await lab.init(project);

      expect(failure).toContain(TESTS_CONFIG);
      expect(JSON.parse(await text(project, '.claude/settings.json')).env.MINE).toBe('1');
      expect(await text(project, '.claude/agent-memory/me.md')).toBe('MY MEMORY');
      expect(await text(project, 'CLAUDE.md')).toContain('omcustom:start');
      expect(JSON.parse(await text(project, LOCKFILE)).files[AGENT]).toBeDefined();
      expect(await holding(project, 'MY TEXT')).toHaveLength(1);
      // Not replaced, so there is no copy that says otherwise
      expect(await holding(project, 'MY TEST SETUP')).toEqual([TESTS_CONFIG]);
    },
    SLOW_TEST_MS
  );

  it(
    'init that stops halfway still gives settings and memory back',
    async () => {
      const project = await lab.project('installed');
      await put(project, '.claude/settings.json', '{"env":{"MINE":"1"}}');
      await put(project, '.claude/agent-memory/me.md', 'MY MEMORY');
      // After the backup moved .claude/ away: the package has no templates
      const spy = spyOn(fsUtils, 'getPackageRoot').mockReturnValue(join(lab.root, 'nowhere'));

      const { failure } = await lab.init(project).finally(() => spy.mockRestore());

      expect(failure).toContain('Template directory not found');
      expect(JSON.parse(await text(project, '.claude/settings.json')).env.MINE).toBe('1');
      expect(await text(project, '.claude/agent-memory/me.md')).toBe('MY MEMORY');
    },
    SLOW_TEST_MS
  );

  it.skipIf(asRoot)(
    'git ignores the folder of an init that could move nothing',
    async () => {
      const project = await lab.project('installed');
      execFileSync('git', ['init', '-q'], { cwd: project, env: envWithoutGit() });
      for (const path of ['guides', 'CLAUDE.md']) {
        await rm(join(project, path), { recursive: true });
      }
      await edit(project, AGENT, 'MY TEXT');
      await chmod(join(project, '.claude'), 0o555);

      const { failure } = await lab.init(project);
      await chmod(join(project, '.claude'), 0o755);

      expect(failure).toBeNull();
      expect(await backupFolders(project)).toHaveLength(1);
      expect(await text(project, '.gitignore')).toContain('.claude-backup-*/');
    },
    SLOW_TEST_MS
  );

  const commands: [string, (l: LossLab) => Command, string][] = [
    ['init', (l) => l.init, '.claude-backup-'],
    ['init --from-snapshot', (l) => l.snapshot, '.claude-backup-'],
    ['update', (l) => l.update(), '.omcustom-backup-'],
  ];
  it.each(commands)(
    '%s does not write a file it could not save, and says so',
    async (_name, command, prefix) => {
      const project = await lab.project('installed');
      const edited = [AGENT, GUIDE];
      for (const path of edited) await edit(project, path, 'MY TEXT');
      const before = await Promise.all(edited.map((path) => text(project, path)));

      const { failure } = await withStoppedClock(async (stamp) => {
        await put(project, `${prefix}${stamp}`, 'a file where the folder has to go');
        return command(lab)(project);
      });

      expect(await Promise.all(edited.map((path) => text(project, path)))).toEqual(before);
      for (const path of edited) expect(failure).toContain(path);
      expect(failure).toContain('not a directory');
    },
    SLOW_TEST_MS
  );
});

describe('links', () => {
  /** Replace `path` by a link to a copy of it outside the project, with an edit in it. */
  async function linkOutside(project: string, path: string, edited = 'SHARED TEXT') {
    const outside = join(dirname(project), 'outside');
    const target = join(outside, 'shared');
    await mkdir(outside, { recursive: true });
    await cp(join(project, path), target, { recursive: true });
    await rm(join(project, path), { recursive: true });
    await symlink(target, join(project, path));
    if ((await lstat(target)).isFile()) await put(outside, 'shared', `${edited}\n`);
    else {
      const [first = ''] = [...(await contentsBelow(target)).keys()].filter((p) =>
        /python-expert\.md$|agent-eval\/README\.md$|^README\.md$|tsconfig/.test(p)
      );
      await put(target, first, `${edited}\n`);
      // And something missing, so that a write would create a file
      for (const extra of [
        'agents/arch-documenter.md',
        'arch-documenter.md',
        'agent-eval/index.yaml',
      ])
        await rm(join(target, extra), { force: true });
    }
    return outside;
  }

  type Row = [string, 'init' | 'snapshot' | 'update', 'moved' | 'not written' | 'not touched'];
  const folders: Row[] = [
    // init moves the link itself into the backup and makes a real folder
    ['.claude', 'init', 'moved'],
    ['.claude/agents', 'init', 'moved'],
    ['guides', 'init', 'moved'],
    ['guides/agent-eval', 'init', 'moved'],
    ['tests', 'init', 'not written'],
    ['.claude', 'snapshot', 'not written'],
    ['.claude/agents', 'snapshot', 'not written'],
    ['guides', 'snapshot', 'not written'],
    ['guides/agent-eval', 'snapshot', 'not written'],
    ['tests', 'snapshot', 'not touched'],
    ['.claude', 'update', 'not written'],
    ['.claude/agents', 'update', 'not written'],
    ['guides', 'update', 'not written'],
    ['guides/agent-eval', 'update', 'not written'],
    ['tests', 'update', 'not touched'],
  ];
  it.each(folders)(
    'folder %s leads outside: %s never writes there (%s)',
    async (path, name, expected) => {
      const project = await lab.project('installed');
      const outside = await linkOutside(project, path);
      const before = await contentsBelow(outside);
      // The rest of the project still gets its files
      const elsewhere = path.startsWith('guides') ? AGENT : GUIDE;
      await edit(project, elsewhere, 'MY TEXT');

      const command = { init: lab.init, snapshot: lab.snapshot, update: lab.update() }[name];
      const { failure } = await command(project);

      expect(await contentsBelow(outside)).toEqual(before);
      expect((await lstat(join(project, path))).isSymbolicLink()).toBe(expected !== 'moved');
      if (expected === 'not written') {
        expect(failure).toContain(path);
        expect(failure).toContain('outside the project, and nothing is written there');
      } else {
        expect(failure).toBeNull();
      }
      expect(await text(project, elsewhere)).toBe(await template(elsewhere));
      expect(await holding(project, 'MY TEXT')).toHaveLength(1);
    },
    SLOW_TEST_MS
  );

  it(
    'update repairs nothing through a linked .claude/, also when only settings need it',
    async () => {
      const project = await lab.project('installed');
      const settings = '.claude/settings.local.json';
      const data = JSON.parse(await text(project, settings));
      delete data.statusLine.refreshInterval;
      data.hooks = {};
      await put(project, settings, JSON.stringify(data));
      const target = join(dirname(project), 'shared-claude');
      await cp(join(project, '.claude'), target, { recursive: true });
      await rm(join(project, '.claude'), { recursive: true });
      await symlink(target, join(project, '.claude'));
      const before = await contentsBelow(target);

      const { failure } = await lab.update()(project);

      expect(await contentsBelow(target)).toEqual(before);
      expect(failure).toContain('outside the project, and nothing is written there');
    },
    SLOW_TEST_MS
  );

  it('doctor --fix makes no folder through a link that leads outside', async () => {
    const project = await lab.project('installed');
    const outside = join(dirname(project), 'outside');
    await mkdir(outside);
    await rm(join(project, '.claude'), { recursive: true });
    await symlink(outside, join(project, '.claude'));

    await lab.doctorFix(project);

    expect(await readdir(outside)).toEqual([]);
  });

  const files: [string, 'init' | 'snapshot' | 'update'][] = [
    [AGENT, 'update'],
    [AGENT, 'snapshot'],
    [TESTS_CONFIG, 'init'],
    ['CLAUDE.md', 'init'],
    ['CLAUDE.md', 'snapshot'],
    ['CLAUDE.md', 'update'],
    ['.claude/statusline.sh', 'update'],
  ];
  it.each(files)(
    'file %s is a link: %s replaces the link, keeps the shared file and names it',
    async (path, name) => {
      const project = await lab.project('installed');
      const outside = await linkOutside(project, path);
      const command = { init: lab.init, snapshot: lab.snapshot, update: lab.update() }[name];

      const { failure, output } = await command(project);

      expect(failure).toBeNull();
      expect(await text(outside, 'shared')).toBe('SHARED TEXT\n');
      expect((await lstat(join(project, path))).isFile()).toBe(true);
      const start = output.indexOf(i18n.t('cli.replacedFiles.links', { count: '1' }));
      expect(output[start + 1]).toBe(`  - ${path} -> ${join(outside, 'shared')}`);
    },
    SLOW_TEST_MS
  );

  it(
    'update --force and a broken link: CLAUDE.md gets a place of its own too',
    async () => {
      const project = await lab.project('installed');
      const outside = await linkOutside(project, 'CLAUDE.md');
      expect((await lab.update({ force: true })(project)).failure).toBeNull();
      expect(await text(outside, 'shared')).toBe('SHARED TEXT\n');
      expect((await lstat(join(project, 'CLAUDE.md'))).isFile()).toBe(true);

      const missing = join(outside, 'missing.md');
      await unlink(join(project, 'CLAUDE.md'));
      await symlink(missing, join(project, 'CLAUDE.md'));
      expect((await lab.update()(project)).failure).toBeNull();
      expect(await lstat(missing).catch(() => null)).toBeNull();
      expect(await text(project, 'CLAUDE.md')).toContain('omcustom:start');
    },
    SLOW_TEST_MS
  );

  it.each([
    [AGENT, 'update'],
    [TESTS_CONFIG, 'init'],
  ] as [string, 'init' | 'update'][])(
    'file %s is a broken link: %s creates nothing at its target',
    async (path, name) => {
      const project = await lab.project('installed');
      const missing = join(dirname(project), 'missing.md');
      await unlink(join(project, path));
      await symlink(missing, join(project, path));

      const { failure } = await (name === 'init' ? lab.init : lab.update())(project);

      expect(failure).toBeNull();
      expect(await lstat(missing).catch(() => null)).toBeNull();
      expect(await text(project, path)).toBe(await template(path));
    },
    SLOW_TEST_MS
  );

  it(
    'a link whose target already has the shipped content stays',
    async () => {
      const project = await lab.project('installed');
      const outside = await linkOutside(project, AGENT);
      await put(outside, 'shared', await template(AGENT));
      await edit(project, '.claude/agents/arch-documenter.md', 'MY TEXT');

      expect((await lab.update()(project)).failure).toBeNull();

      expect(await readlink(join(project, AGENT))).toBe(join(outside, 'shared'));
    },
    SLOW_TEST_MS
  );

  it(
    'the other components go on, and a preserveFiles entry ends the failure',
    async () => {
      const project = await lab.project('installed');
      const outside = await linkOutside(project, '.claude/agents');
      await edit(project, GUIDE, 'MY TEXT');

      const { failure } = await lab.update()(project);
      expect(failure).toContain(`.claude/agents is a link to ${join(outside, 'shared')}, outside`);
      expect(failure).toContain('Replace the link with a folder, or add it to preserveFiles');
      expect(await text(project, GUIDE)).toBe(await template(GUIDE));

      const config = JSON.parse(await text(project, '.omcustomrc.json'));
      const before = await contentsBelow(outside);
      await put(
        project,
        '.omcustomrc.json',
        JSON.stringify({ ...config, preserveFiles: ['.claude/agents'] })
      );
      expect((await lab.update()(project)).failure).toBeNull();
      expect((await lab.update({ force: true })(project)).failure).toBeNull();
      expect(await contentsBelow(outside)).toEqual(before);
    },
    SLOW_TEST_MS
  );

  describe('a file linked to another file of the project', () => {
    type Name = 'init' | 'snapshot' | 'update' | 'update --force';
    const commandOf = (name: Name): Command =>
      ({
        init: lab.init,
        snapshot: lab.snapshot,
        update: lab.update(),
        'update --force': lab.update({ force: true }),
      })[name];
    const rows: [string, string, Name][] = [
      // The package has a README.md of its own, which it does not install
      ['CLAUDE.md', 'README.md', 'update --force'],
      ['CLAUDE.md', 'AGENTS.md', 'init'],
      ['CLAUDE.md', 'AGENTS.md', 'snapshot'],
      ['CLAUDE.md', 'AGENTS.md', 'update'],
      ['CLAUDE.md', 'AGENTS.md', 'update --force'],
      [TESTS_CONFIG, 'config/tests.json', 'init'],
      [AGENT, 'team/python.md', 'snapshot'],
      [AGENT, 'team/python.md', 'update'],
      [AGENT, 'team/python.md', 'update --force'],
      ['.claude/statusline.sh', 'bin/statusline.sh', 'update'],
    ];
    const linkTo = async (project: string, path: string, target: string): Promise<void> => {
      await rm(join(project, path), { force: true });
      await symlink(join(project, target), join(project, path));
    };

    it.each(rows)(
      '%s -> %s: %s keeps the link, and saves and replaces the real file once',
      async (path, target, name) => {
        const project = await lab.project('installed');
        await edit(project, path, 'MY TEXT');
        await put(project, target, await text(project, path));
        await linkTo(project, path, target);

        const { failure, output } = await commandOf(name)(project);

        expect(failure).toBeNull();
        expect(await readlink(join(project, path))).toBe(join(project, target));
        expect((await lstat(join(project, target))).isFile()).toBe(true);
        expect(output.join('\n')).not.toContain(i18n.t('cli.replacedFiles.links', { count: '1' }));
        const places = await holding(project, 'MY TEXT');
        if (path === 'CLAUDE.md' && name === 'update') {
          expect(places).toEqual([target]);
        } else {
          expect(places).toHaveLength(1);
          expect(places[0]).toMatch(/^\.(claude|omcustom)-backup-/);
        }
        const before = await contentsBelow(project);
        expect((await lab.update()(project)).failure).toBeNull();
        if (name.startsWith('update')) expect(await contentsBelow(project)).toEqual(before);
      },
      SLOW_TEST_MS
    );

    it.each(rows)(
      '%s -> %s is broken: %s keeps the link and makes the file',
      async (path, target, name) => {
        const project = await lab.project('installed');
        await linkTo(project, path, target);

        expect((await commandOf(name)(project)).failure).toBeNull();

        expect(await readlink(join(project, path))).toBe(join(project, target));
        expect((await text(project, target)).length).toBeGreaterThan(0);
        // init moves folders, and the snapshot replaces CLAUDE.md
        if (name.startsWith('update')) expect(await backupFolders(project)).toEqual([]);
      },
      SLOW_TEST_MS
    );

    it.each(['init', 'snapshot', 'update', 'update --force'] as Name[])(
      'a chain of links, %s: every link stays, the last file is replaced; one that ends outside is replaced',
      async (name) => {
        const project = await lab.project('installed');
        await edit(project, 'CLAUDE.md', 'MY TEXT');
        await put(project, 'docs/main.md', await text(project, 'CLAUDE.md'));
        await linkTo(project, 'docs/middle.md', 'docs/main.md');
        await linkTo(project, 'CLAUDE.md', 'docs/middle.md');
        expect((await commandOf(name)(project)).failure).toBeNull();
        for (const path of ['CLAUDE.md', 'docs/middle.md']) {
          expect((await lstat(join(project, path))).isSymbolicLink()).toBe(true);
        }
        expect((await lstat(join(project, 'docs/main.md'))).isFile()).toBe(true);
        expect(await holding(project, 'MY TEXT')).toHaveLength(1);

        const outside = join(dirname(project), 'outside.md');
        await put(dirname(project), 'outside.md', 'SHARED TEXT');
        await unlink(join(project, 'docs/middle.md'));
        await symlink(outside, join(project, 'docs/middle.md'));
        expect((await commandOf(name)(project)).failure).toBeNull();
        expect((await lstat(join(project, 'CLAUDE.md'))).isFile()).toBe(true);
        expect(await readlink(join(project, 'docs/middle.md'))).toBe(outside);
        expect(await readFile(outside, 'utf-8')).toBe('SHARED TEXT');
      },
      SLOW_TEST_MS
    );

    it.each([
      ['.claude/agents/arch-documenter.md', AGENT],
      ['.claude/agents/sys-naggy.md', AGENT],
      ['.claude/agents/arch-documenter.md', '.claude/skills/dev-review/SKILL.md'],
      ['guides/index.yaml', GUIDE],
      ['.claude/skills/adversarial-review', '.claude/skills/dev-review'],
      ['.claude/skills/wiki', '.claude/skills/dev-review'],
    ])(
      '%s -> %s, which is shipped too: the real file gets its own content, and stays quiet',
      async (path, target) => {
        const real = target.includes('.') && /\.\w+$/.test(target) ? target : `${target}/SKILL.md`;
        const project = await lab.project('installed');
        await edit(project, real, 'MY TEXT');
        await rm(join(project, path), { recursive: true });
        await symlink(join(project, target), join(project, path));

        for (const command of [lab.update(), lab.update({ force: true })]) {
          expect((await command(project)).failure).toBeNull();
          expect(await text(project, real)).toBe(await template(real));
          expect((await lstat(join(project, path))).isSymbolicLink()).toBe(true);
          expect(await holding(project, 'MY TEXT')).toHaveLength(1);
        }
        const before = await contentsBelow(project);
        expect((await lab.update()(project)).failure).toBeNull();
        expect(await contentsBelow(project)).toEqual(before);
      },
      SLOW_TEST_MS
    );

    it.each(['init', 'update', 'update --force', 'snapshot'] as Name[])(
      'an agent linked to CLAUDE.md, %s: CLAUDE.md never gets the text of the agent',
      async (name) => {
        const project = await lab.project('installed');
        const agent = '.claude/agents/arch-documenter.md';
        await linkTo(project, agent, 'CLAUDE.md');
        expect((await commandOf(name)(project)).failure).toBeNull();
        expect(await text(project, 'CLAUDE.md')).not.toContain('name: arch-documenter');
      },
      SLOW_TEST_MS
    );

    it(
      'AGENTS.md -> CLAUDE.md stays, and an edited MUST rule behind a link is kept',
      async () => {
        for (const name of ['init', 'update', 'update --force', 'snapshot'] as Name[]) {
          const project = await lab.project('installed');
          await symlink('CLAUDE.md', join(project, 'AGENTS.md'));
          expect((await commandOf(name)(project)).failure).toBeNull();
          expect(await readlink(join(project, 'AGENTS.md'))).toBe('CLAUDE.md');
          expect(await text(project, 'AGENTS.md')).toBe(await text(project, 'CLAUDE.md'));
        }
        const project = await lab.project('installed');
        const rule = '.claude/rules/MUST-safety.md';
        await put(project, 'team/safety.md', `${await text(project, rule)}MY RULE`);
        await linkTo(project, rule, 'team/safety.md');
        expect((await lab.update()(project)).failure).toBeNull();
        expect((await lab.update({ force: true })(project)).failure).toBeNull();
        expect(await holding(project, 'MY RULE')).toEqual(['team/safety.md']);
      },
      SLOW_TEST_MS
    );

    it(
      'links that lead to each other are refused and stay',
      async () => {
        const project = await lab.project('installed');
        await symlink(join(project, AGENT), join(project, 'x.md'));
        await linkTo(project, AGENT, 'x.md');
        const { failure } = await lab.update()(project);
        expect(failure).toContain(`${AGENT}: it is a link that leads back to itself`);
        expect((await lstat(join(project, AGENT))).isSymbolicLink()).toBe(true);
      },
      SLOW_TEST_MS
    );
  });

  describe('a folder linked to another place in the project', () => {
    const layouts = [
      ['.claude/skills', 'tools/skills'],
      ['.claude/rules', 'config/rules'],
      ['.claude/agents', 'team/agents'],
      ['guides', 'docs/guides'],
      ['guides/agent-eval', 'docs/agent-eval'],
    ] as const;
    /** Move `path` to `place` and leave a relative link. */
    async function moveAndLink(project: string, path: string, place: string): Promise<void> {
      await mkdir(dirname(join(project, place)), { recursive: true });
      await cp(join(project, path), join(project, place), { recursive: true });
      await rm(join(project, path), { recursive: true });
      const up = path
        .split('/')
        .slice(1)
        .map(() => '..');
      await symlink([...up, place].join('/'), join(project, path));
    }
    const fileOf: Record<string, string> = {
      '.claude/skills': '.claude/skills/dev-review/SKILL.md',
      '.claude/rules': '.claude/rules/SHOULD-ecomode.md',
      '.claude/agents': AGENT,
      guides: GUIDE,
      'guides/agent-eval': GUIDE,
    };

    it.each(layouts)(
      'update writes %s in %s, saves by the logical path, and is quiet afterwards',
      async (path, place) => {
        const project = await lab.project('installed');
        await moveAndLink(project, path, place);
        const file = fileOf[path] ?? '';
        await edit(project, file, 'MY TEXT');

        expect((await lab.update()(project)).failure).toBeNull();

        expect((await lstat(join(project, path))).isSymbolicLink()).toBe(true);
        expect(await text(project, file)).toBe(await template(file));
        expect(await text(project, file.replace(path, place))).toBe(await template(file));
        const [saved, ...more] = await holding(project, 'MY TEXT');
        expect(more).toEqual([]);
        expect(saved).toEndWith(`/retired/${file.replace(/^\./, '')}`);
        // Recorded like any other file, so an unedited one is known as such
        expect(JSON.parse(await text(project, LOCKFILE)).files[file].templateHash).toBe(
          sha256(await template(file))
        );
        const before = await contentsBelow(project);
        expect((await lab.update()(project)).failure).toBeNull();
        expect(await contentsBelow(project)).toEqual(before);
      },
      SLOW_TEST_MS
    );

    it(
      'an edited MUST rule there is still kept, and a snapshot is installed through the link',
      async () => {
        const project = await lab.project('installed');
        await moveAndLink(project, '.claude/rules', 'config/rules');
        await edit(project, '.claude/rules/MUST-safety.md', 'MY RULE');
        await edit(project, GUIDE, 'MY TEXT');
        expect((await lab.update()(project)).failure).toBeNull();
        expect(await text(project, 'config/rules/MUST-safety.md')).toContain('MY RULE');

        expect((await lab.snapshot(project)).failure).toBeNull();
        expect(await text(project, 'config/rules/MUST-safety.md')).not.toContain('MY RULE');
        expect(await holding(project, 'MY RULE')).toHaveLength(1);
      },
      SLOW_TEST_MS
    );

    it(
      'tests/ may be a link inside the project for init',
      async () => {
        const project = await lab.project('installed');
        await moveAndLink(project, 'tests', 'src/tests');
        await edit(project, TESTS_CONFIG, 'MY TEXT');
        expect((await lab.init(project)).failure).toBeNull();
        expect(await text(project, 'src/tests/tsconfig.json')).toBe(await template(TESTS_CONFIG));
        expect(await holding(project, 'MY TEXT')).toHaveLength(1);
      },
      SLOW_TEST_MS
    );

    it(
      'a link back to a folder above does not trap the lockfile walk',
      async () => {
        const project = await lab.project('installed');
        await symlink('..', join(project, '.claude/skills/up'));
        await edit(project, AGENT, 'MY TEXT');
        expect((await lab.update()(project)).failure).toBeNull();
        const files = Object.keys(JSON.parse(await text(project, LOCKFILE)).files);
        expect(files).toContain(AGENT);
        expect(files.filter((path) => path.includes('/up/'))).toEqual([]);
      },
      SLOW_TEST_MS
    );
  });
});

describe('what the lockfile proves', () => {
  const OLD = '# shipped by an older version\n';
  /** An unedited file of an older version, recorded by a lockfile of this one. */
  async function recorded(project: string, path = AGENT): Promise<void> {
    await put(project, path, OLD);
    await editLock(project, (lock) => {
      lock.files[path] = { ...lock.files[path], templateHash: sha256(OLD), size: OLD.length };
    });
  }

  it(
    'an unedited file is replaced without a backup, a folder or a word about it',
    async () => {
      const project = await lab.project('installed');
      await recorded(project);

      const { failure, output } = await lab.update()(project);

      expect(failure).toBeNull();
      expect(await text(project, AGENT)).toBe(await template(AGENT));
      expect(await backupFolders(project)).toEqual([]);
      expect(output.join('\n')).not.toContain('previous versions');
    },
    SLOW_TEST_MS
  );

  // biome-ignore lint/suspicious/noExplicitAny: a hand-edited JSON file
  const doubts: [string, (lock: any) => void][] = [
    ['no entry', (lock) => delete lock.files[AGENT]],
    ['a lockfile of an older version', (lock) => delete lock.recordsShipped],
    ['a statement that is not true', (lock) => Object.assign(lock, { recordsShipped: 'true' })],
    ['another lockfile format', (lock) => Object.assign(lock, { lockfileVersion: 99 })],
    [
      'another hash algorithm',
      (lock) =>
        Object.assign(lock.files[AGENT], { templateHash: 'd41d8cd98f00b204e9800998ecf8427e' }),
    ],
    [
      'a hash in upper case',
      (lock) => Object.assign(lock.files[AGENT], { templateHash: sha256(OLD).toUpperCase() }),
    ],
    ['another size', (lock) => Object.assign(lock.files[AGENT], { size: 1 })],
    [
      'a path in another case',
      (lock) => {
        lock.files[AGENT.toUpperCase()] = lock.files[AGENT];
        delete lock.files[AGENT];
      },
    ],
  ];
  it.each(doubts)(
    'proves nothing: %s',
    async (_name, spoil) => {
      const project = await lab.project('installed');
      await recorded(project);
      await editLock(project, spoil);

      expect((await lab.update()(project)).failure).toBeNull();

      expect(await text(project, AGENT)).toBe(await template(AGENT));
      expect(await holding(project, OLD)).toEqual([
        expect.stringContaining('/retired/claude/agents/lang-python-expert.md'),
      ]);
    },
    SLOW_TEST_MS
  );

  it(
    'proves nothing when it cannot be read',
    async () => {
      const project = await lab.project('installed');
      await put(project, AGENT, OLD);
      await put(project, LOCKFILE, '{ not json');

      expect((await lab.update()(project)).failure).toBeNull();

      expect(await holding(project, OLD)).toHaveLength(1);
    },
    SLOW_TEST_MS
  );

  it(
    'an edited file is never recorded as shipped by an update that did not write it',
    async () => {
      const project = await lab.project('installed');
      await edit(project, GUIDE, 'MY TEXT');
      await edit(project, AGENT, 'MY AGENT');

      expect((await lab.update({ components: ['agents'] })(project)).failure).toBeNull();
      expect(JSON.parse(await text(project, LOCKFILE)).files[GUIDE].templateHash).toBe(
        sha256(await template(GUIDE))
      );
      expect((await lab.update()(project)).failure).toBeNull();

      expect(await holding(project, 'MY TEXT')).toHaveLength(1);
      expect(await holding(project, 'MY AGENT')).toHaveLength(1);
    },
    SLOW_TEST_MS
  );

  it(
    'nor by an init that left it in place',
    async () => {
      const project = await lab.project('empty');
      await put(project, GUIDE, 'MY TEXT\n');

      expect((await lab.init(project)).failure).toBeNull();
      expect(await text(project, GUIDE)).toBe('MY TEXT\n');
      expect((await lab.update({ force: true })(project)).failure).toBeNull();

      expect(await holding(project, 'MY TEXT')).toHaveLength(1);
    },
    SLOW_TEST_MS
  );

  it(
    'nor when a lockfile of an older version already says so',
    async () => {
      const project = await lab.project('installed');
      await edit(project, GUIDE, 'MY TEXT');
      const edited = await text(project, GUIDE);
      await editLock(project, (lock) => {
        delete lock.recordsShipped;
        lock.files[GUIDE] = {
          ...lock.files[GUIDE],
          templateHash: sha256(edited),
          size: edited.length,
        };
      });
      await edit(project, AGENT, 'MY AGENT');

      expect((await lab.update({ components: ['agents'] })(project)).failure).toBeNull();
      expect((await lab.update()(project)).failure).toBeNull();

      expect(await holding(project, 'MY TEXT')).toHaveLength(1);
    },
    SLOW_TEST_MS
  );

  /** What a lockfile of an older version says about an edited file it did not write. */
  async function misrecorded(project: string, path: string): Promise<void> {
    await edit(project, path, 'MY TEXT');
    const content = await readFile(join(project, path));
    await editLock(project, (lock) => {
      delete lock.recordsShipped;
      lock.files[path] = {
        ...lock.files[path],
        templateHash: sha256(content),
        size: content.length,
      };
    });
  }
  // One file per component: without work the update would not write the lockfile
  const partial = {
    agents: AGENT,
    rules: '.claude/rules/SHOULD-ecomode.md',
    skills: '.claude/skills/dev-review/SKILL.md',
    hooks: '.claude/hooks/hooks.json',
    contexts: '.claude/contexts/dev.md',
  } as const;
  it.each(Object.keys(partial) as (keyof typeof partial)[])(
    'the wrong hash of an older lockfile does not survive update --%s',
    async (component) => {
      const project = await lab.project('installed');
      await misrecorded(project, GUIDE);
      await rm(join(project, partial[component]));

      expect((await lab.update({ components: [component] })(project)).failure).toBeNull();
      expect(JSON.parse(await text(project, LOCKFILE)).recordsShipped).toBe(true);
      expect((await lab.update({ components: ['guides'] })(project)).failure).toBeNull();

      expect(await text(project, GUIDE)).toBe(await template(GUIDE));
      expect(await holding(project, 'MY TEXT')).toHaveLength(1);
    },
    SLOW_TEST_MS
  );

  it(
    'nor an update that keeps the file because of preserveFiles',
    async () => {
      const project = await lab.project('installed');
      await misrecorded(project, GUIDE);
      const setPreserved = async (preserveFiles: string[]): Promise<void> => {
        const config = JSON.parse(await text(project, '.omcustomrc.json'));
        await put(project, '.omcustomrc.json', JSON.stringify({ ...config, preserveFiles }));
      };

      await setPreserved([GUIDE]);
      expect((await lab.update({ force: true })(project)).failure).toBeNull();
      expect(await holding(project, 'MY TEXT')).toEqual([GUIDE]);
      await setPreserved([]);
      expect((await lab.update({ force: true })(project)).failure).toBeNull();

      expect(await text(project, GUIDE)).toBe(await template(GUIDE));
      expect(await holding(project, 'MY TEXT')).toHaveLength(1);
    },
    SLOW_TEST_MS
  );

  it(
    'nor an init that leaves guides/ in place',
    async () => {
      const project = await lab.project('installed');
      await misrecorded(project, GUIDE);
      await rm(join(project, '.claude'), { recursive: true });

      expect((await lab.init(project)).failure).toBeNull();
      expect(await holding(project, 'MY TEXT')).toEqual([GUIDE]);
      expect((await lab.update({ force: true })(project)).failure).toBeNull();

      expect(await holding(project, 'MY TEXT')).toHaveLength(1);
    },
    SLOW_TEST_MS
  );

  describe('the rules index, which update merges', () => {
    const INDEX = '.claude/rules/index.yaml';
    const second: [string, (l: LossLab) => Command][] = [
      ['update --rules', (l) => l.update({ components: ['rules'] })],
      ['update --force', (l) => l.update({ force: true })],
      ['update --force-overwrite-all', (l) => l.update({ forceOverwriteAll: true })],
    ];
    it.each(second)(
      'an edit stays unproven through update --agents, so %s saves it',
      async (_name, command) => {
        const project = await lab.project('installed');
        await edit(project, INDEX, 'MY COMMENT');
        // Without work the update would not write the lockfile
        await rm(join(project, AGENT));

        expect((await lab.update({ components: ['agents'] })(project)).failure).toBeNull();
        expect((await command(lab)(project)).failure).toBeNull();

        expect(await text(project, INDEX)).toBe(await template(INDEX));
        expect(await holding(project, 'MY COMMENT')).toHaveLength(1);
      },
      SLOW_TEST_MS
    );

    it(
      'a merged index is proven by the run that merged it, and only then',
      async () => {
        const project = await lab.project('installed');
        await put(project, '.claude/rules/MY-rule.md', '# My rule\n');
        const entry = '  - id: R900\n    name: my-rule\n    path: ./MY-rule.md\n';
        await put(project, INDEX, `${await text(project, INDEX)}\n${entry}`);
        expect((await lab.update()(project)).failure).toBeNull();
        expect(await text(project, INDEX)).toContain('R900');
        const lock = JSON.parse(await text(project, LOCKFILE));
        expect(lock.files[INDEX].templateHash).toBe(sha256(await text(project, INDEX)));

        // Quiet from now on
        const before = await contentsBelow(project);
        expect((await lab.update()(project)).failure).toBeNull();
        expect(await contentsBelow(project)).toEqual(before);
      },
      SLOW_TEST_MS
    );
  });

  it(
    'a run without copies keeps the statement of the lockfile, and adds none',
    async () => {
      for (const statement of [true, undefined]) {
        const project = await lab.project('installed');
        // The first update still adds the files that init does not install
        expect((await lab.update()(project)).failure).toBeNull();
        await editLock(project, (lock) => {
          lock.recordsShipped = statement;
          // An entry that such a run drops, so that it writes the lockfile
          lock.files['guides/java21/index.yaml'] = {
            templateHash: 'a'.repeat(64),
            size: 1,
            component: 'guides',
          };
        });

        expect((await lab.update()(project)).failure).toBeNull();

        const lock = JSON.parse(await text(project, LOCKFILE));
        expect(lock.files['guides/java21/index.yaml']).toBeUndefined();
        expect(lock.recordsShipped).toBe(statement);
      }
    },
    SLOW_TEST_MS
  );
});

describe('CLAUDE.md', () => {
  it(
    'text between the markers is saved when the folder has no records',
    async () => {
      const project = await lab.project('installed');
      const doc = await text(project, 'CLAUDE.md');
      await put(project, 'CLAUDE.md', doc.replace('\n', '\nMY TEXT\n'));
      await rm(join(project, LOCKFILE));
      await rm(join(project, '.omcustomrc.json'));

      expect((await lab.update()(project)).failure).toBeNull();

      expect(await holding(project, 'MY TEXT')).toEqual([
        expect.stringContaining('/retired/CLAUDE.md.backup'),
      ]);
    },
    SLOW_TEST_MS
  );
});

describe('the backup folder', () => {
  it(
    'no edits: update makes no folder and prints nothing new, twice',
    async () => {
      const project = await lab.project('installed');
      // The first update still adds the files that init does not install
      expect((await lab.update()(project)).failure).toBeNull();
      expect(await backupFolders(project)).toEqual([]);
      for (let run = 0; run < 2; run++) {
        const before = await contentsBelow(project);
        const { failure, output } = await lab.update()(project);
        expect(failure).toBeNull();
        expect(await contentsBelow(project)).toEqual(before);
        expect(output.join('\n')).not.toContain('previous versions');
      }
    },
    SLOW_TEST_MS
  );

  it.each([
    ['init', (l: LossLab) => l.init],
    ['init --from-snapshot', (l: LossLab) => l.snapshot],
    ['update', (l: LossLab) => l.update()],
  ] as [string, (l: LossLab) => Command][])(
    'nothing to save in an empty folder: %s makes none',
    async (_name, command) => {
      const project = await lab.project('empty');
      const { failure, output } = await command(lab)(project);
      expect(failure).toBeNull();
      expect(await backupFolders(project)).toEqual([]);
      expect(output.join('\n')).not.toContain('previous versions');
    },
    SLOW_TEST_MS
  );

  it.each([
    ['init', (l: LossLab) => l.init],
    ['init --from-snapshot', (l: LossLab) => l.snapshot],
    ['update', (l: LossLab) => l.update()],
    ['update --backup', (l: LossLab) => l.update({ backup: true })],
  ] as [string, (l: LossLab) => Command][])(
    'two runs at the same time stamp do not share one: %s',
    async (_name, command) => {
      const project = await lab.project('installed');
      await withStoppedClock(async () => {
        for (const line of ['FIRST TEXT', 'SECOND TEXT']) {
          await edit(project, AGENT, line);
          expect((await command(lab)(project)).failure).toBeNull();
        }
      });

      const folders = await backupFolders(project);
      expect(folders).toHaveLength(2);
      const holders = await Promise.all(
        ['FIRST TEXT', 'SECOND TEXT'].map(async (line) =>
          (await holding(project, line)).map((path) => path.split('/')[0])
        )
      );
      expect(new Set(holders[0]).size).toBe(1);
      expect(new Set(holders[1]).size).toBe(1);
      expect(holders[0]?.[0]).not.toBe(holders[1]?.[0]);
    },
    SLOW_TEST_MS
  );

  it.each([
    ['update', (l: LossLab) => l.update(), '.omcustom-backup-*/'],
    ['init --from-snapshot', (l: LossLab) => l.snapshot, '.claude-backup-*/'],
    ['init', (l: LossLab) => l.init, '.claude-backup-*/'],
  ] as [string, (l: LossLab) => Command, string][])(
    'is ignored by git after %s',
    async (_name, command, pattern) => {
      const project = await lab.project('empty');
      execFileSync('git', ['init', '-q'], { cwd: project, env: envWithoutGit() });
      await put(project, GUIDE, 'MY TEXT\n');
      // init only replaces something when there is a .claude/
      await put(project, AGENT, 'MY TEXT\n');

      expect((await command(lab)(project)).failure).toBeNull();

      const [folder = ''] = await backupFolders(project);
      expect(await text(project, '.gitignore')).toContain(pattern);
      execFileSync('git', ['check-ignore', '-q', folder], { cwd: project, env: envWithoutGit() });
    },
    SLOW_TEST_MS
  );

  it(
    'names at most ten replaced files, and where they are',
    async () => {
      const project = await lab.project('installed');
      const agents = (await readdir(join(project, '.claude/agents')))
        .filter((name) => name.endsWith('.md'))
        .slice(0, 12);
      for (const name of agents) await edit(project, `.claude/agents/${name}`, 'MY TEXT');

      const { output } = await lab.update()(project);

      const [folder = ''] = await backupFolders(project);
      const start = output.findIndex((line) => line.includes('previous versions'));
      expect(output[start]).toContain('12');
      expect(output[start]).toContain(join(folder, 'retired'));
      expect(output.slice(start + 1, start + 11).every((l) => l.includes('.claude/agents/'))).toBe(
        true
      );
      expect(output[start + 11]).toContain(i18n.t('cli.update.andMore', { count: '2' }));
    },
    SLOW_TEST_MS
  );

  it(
    'update --all names them for each project',
    async () => {
      const project = await lab.project('installed');
      await edit(project, AGENT, 'MY TEXT');
      await registerProject(project, '2.0.0');
      const home = process.env.HOME;
      process.env.HOME = lab.root;
      const { output } = await lab.run(project, async () => {
        await updateCommand({ all: true, skipSelf: true }, () => ({
          checked: false,
          currentVersion: '0.0.0',
          latestVersion: null,
          updateAvailable: false,
          usedCache: false,
        }));
      });
      process.env.HOME = home;

      const [folder = ''] = await backupFolders(project);
      expect(output).toContain(
        i18n.t('cli.replacedFiles.saved', { count: '1', path: join(project, folder, 'retired') })
      );
      expect(output).toContain(`  - ${AGENT} -> claude/agents/lang-python-expert.md`);
    },
    SLOW_TEST_MS
  );

  const failing: [string, (l: LossLab) => Command][] = [
    ['init', (l) => l.init],
    ['init --from-snapshot', (l) => l.snapshot],
    ['update', (l) => l.update()],
  ];
  it.skipIf(asRoot).each(failing)(
    'is named by a run that fails as well: %s',
    async (name, command) => {
      const project = await lab.project('installed');
      const first = name === 'init' ? TESTS_CONFIG : AGENT;
      await edit(project, first, 'MY TEXT');
      // A file that cannot be replaced, in a folder that init does not move away
      const blocked = name === 'init' ? 'guides' : GUIDE;
      if (name === 'init') {
        await edit(project, GUIDE, 'MY GUIDE');
        await chmod(join(project, 'guides/agent-eval'), 0o555);
        await chmod(join(project, 'guides'), 0o555);
      } else {
        await edit(project, GUIDE, 'MY GUIDE');
        await chmod(join(project, GUIDE), 0o444);
      }

      const { failure, output } = await command(lab)(project);
      for (const path of ['guides', 'guides/agent-eval']) await chmod(join(project, path), 0o755);

      expect(failure).toContain(blocked);
      expect(await holding(project, 'MY GUIDE')).toEqual([GUIDE]);
      expect(output.some((line) => line.startsWith(`  - ${first} -> `))).toBe(true);
    },
    SLOW_TEST_MS
  );

  it(
    'holds both a CLAUDE.md and a CLAUDE.md.backup of one folder',
    async () => {
      const project = await lab.project('empty');
      const snapshot = join(lab.root, 'snapshot');
      const names = ['CLAUDE.md', 'CLAUDE.md.backup'].map((name) => `guides/agent-eval/${name}`);
      try {
        for (const path of names) {
          await put(snapshot, path, 'theirs\n');
          await put(project, path, `mine: ${path}\n`);
        }
        expect((await lab.snapshot(project)).failure).toBeNull();
        for (const path of names) {
          expect(await holding(project, `mine: ${path}\n`)).toHaveLength(1);
          expect(await text(project, path)).toBe('theirs\n');
        }
      } finally {
        for (const path of names) await rm(join(snapshot, path), { force: true });
      }
    },
    SLOW_TEST_MS
  );
});

describe('a file that the tool merges is a link', () => {
  const CONFIG = '.omcustomrc.json';
  const LOCAL = '.claude/settings.local.json';
  const SHARED_SETTINGS = '.claude/settings.json';
  const named = (path: string): string => `Replaced the link ${path} `;

  type Name = 'init' | 'snapshot' | 'update' | 'update --force' | 'install' | 'agent teams';
  const commandOf = (name: Name): Command =>
    ({
      init: lab.init,
      snapshot: lab.snapshot,
      update: lab.update(),
      'update --force': lab.update({ force: true }),
      install: (project: string) =>
        lab.run(project, async () => {
          expect((await install({ targetDir: project, force: true })).success).toBe(true);
        }),
      'agent teams': (project: string) =>
        lab.run(project, async () => {
          const { status } = await ensureAgentTeamsEnv(join(project, SHARED_SETTINGS));
          expect(status).toBe('merged');
        }),
    })[name];
  const rows: [string, Name][] = [
    [LOCKFILE, 'init'],
    [LOCKFILE, 'snapshot'],
    [LOCKFILE, 'update'],
    [LOCKFILE, 'update --force'],
    [CONFIG, 'init'],
    [CONFIG, 'snapshot'],
    [CONFIG, 'update'],
    [CONFIG, 'update --force'],
    [LOCAL, 'install'],
    [LOCAL, 'update'],
    [SHARED_SETTINGS, 'agent teams'],
    ['.gitignore', 'update'],
    ['.gitignore', 'init'],
  ];

  /** A project in which every command above has something to write to `path`. */
  async function projectFor(path: string): Promise<string> {
    const project = await lab.project('older');
    if (path === '.gitignore') {
      execFileSync('git', ['init', '-q'], { cwd: project, env: envWithoutGit() });
      await put(project, path, 'node_modules\n');
    }
    if (path === SHARED_SETTINGS) await put(project, path, '{"model": "MINE"}\n');
    if (path === LOCAL) {
      const settings = JSON.parse(await text(project, path));
      delete settings.statusLine.refreshInterval;
      await put(project, path, JSON.stringify({ ...settings, model: 'MINE' }));
    }
    return project;
  }
  const moveTo = async (project: string, path: string, target: string): Promise<string> => {
    const content = await text(project, path);
    await mkdir(dirname(target), { recursive: true });
    await put(dirname(target), basename(target), content);
    await unlink(join(project, path));
    await symlink(target, join(project, path));
    return content;
  };

  it.each(rows)(
    '%s leads outside: %s replaces the link, names it, and leaves the outside file alone',
    async (path, name) => {
      const project = await projectFor(path);
      const target = join(dirname(project), 'outside', 'shared');
      const before = await moveTo(project, path, target);

      const { failure, output } = await commandOf(name)(project);

      expect(failure).toBeNull();
      expect(await readFile(target, 'utf-8')).toBe(before);
      expect(await readdir(dirname(target))).toEqual(['shared']);
      expect((await lstat(join(project, path))).isFile()).toBe(true);
      expect(await text(project, path)).not.toBe(before);
      if (path === LOCAL || path === SHARED_SETTINGS) {
        expect(await text(project, path)).toContain('MINE');
      }
      expect(output.filter((line) => line.includes(named(path)))).toEqual([
        expect.stringContaining(target),
      ]);
      expect((await lab.update()(project)).output.join('\n')).not.toContain(named(path));
    },
    SLOW_TEST_MS
  );

  it.each(rows)(
    '%s leads to a file of the project: %s keeps the link and writes the file',
    async (path, name) => {
      const project = await projectFor(path);
      const target = join(project, 'conf', 'mine');
      const before = await moveTo(project, path, target);

      const { failure, output } = await commandOf(name)(project);

      expect(failure).toBeNull();
      expect(await readlink(join(project, path))).toBe(target);
      expect((await lstat(target)).isFile()).toBe(true);
      expect(await readFile(target, 'utf-8')).not.toBe(before);
      expect(output.join('\n')).not.toContain(named(path));
    },
    SLOW_TEST_MS
  );

  it(
    'a broken link and a chain: only a place inside the project is written',
    async () => {
      const project = await lab.project('older');
      const missing = join(dirname(project), 'missing.json');
      await unlink(join(project, LOCKFILE));
      await symlink(missing, join(project, LOCKFILE));
      expect((await lab.update()(project)).failure).toBeNull();
      expect(await lstat(missing).catch(() => null)).toBeNull();
      expect((await lstat(join(project, LOCKFILE))).isFile()).toBe(true);

      await unlink(join(project, LOCKFILE));
      await symlink('new/lock.json', join(project, LOCKFILE));
      expect((await lab.update({ force: true })(project)).failure).toBeNull();
      expect(await readlink(join(project, LOCKFILE))).toBe('new/lock.json');
      expect(await text(project, 'new/lock.json')).toContain('recordsShipped');

      const outside = join(dirname(project), 'shared.json');
      await moveTo(project, 'new/lock.json', outside);
      const before = await readFile(outside, 'utf-8');
      await edit(project, AGENT, 'MY TEXT');
      expect((await lab.update({ force: true })(project)).failure).toBeNull();
      expect(await readFile(outside, 'utf-8')).toBe(before);
      expect(await readlink(join(project, 'new/lock.json'))).toBe(outside);
      expect((await lstat(join(project, LOCKFILE))).isFile()).toBe(true);
    },
    SLOW_TEST_MS
  );

  it.skipIf(asRoot)(
    'an outside config that is read-only, or private, does not stop the run or become readable',
    async () => {
      const project = await lab.project('older');
      const target = join(dirname(project), 'outside.json');
      const before = await moveTo(project, CONFIG, target);
      await chmod(target, 0o400);
      expect((await lab.update()(project)).failure).toBeNull();
      expect(await readFile(target, 'utf-8')).toBe(before);
      expect((await lstat(join(project, CONFIG))).mode & 0o777).toBe(0o600);
    },
    SLOW_TEST_MS
  );

  it(
    'init moves .claude away: linked settings and agent memory outside are read, never written',
    async () => {
      const project = await projectFor(LOCAL);
      const outside = join(dirname(project), 'outside');
      await moveTo(project, LOCAL, join(outside, 'settings.json'));
      await put(outside, 'memory/notes.md', 'MY NOTES\n');
      const before = await contentsBelow(outside);
      await rm(join(project, '.claude/agent-memory'), { recursive: true, force: true });
      await symlink(join(outside, 'memory'), join(project, '.claude/agent-memory'));

      expect((await lab.init(project)).failure).toBeNull();

      expect(await contentsBelow(outside)).toEqual(before);
      expect(await text(project, LOCAL)).toContain('MINE');
      expect(await text(project, '.claude/agent-memory/notes.md')).toBe('MY NOTES\n');
    },
    SLOW_TEST_MS
  );
});

describe('the lockfile records what was written, not what is on disk afterwards', () => {
  const INDEX = '.claude/rules/index.yaml';
  const SCRIPT = '.claude/hooks/scripts/stuck-detector.sh';

  /** Run `command`, and edit each file right after it was put in place. */
  async function editedMeanwhile(
    project: string,
    paths: readonly string[],
    command: Command
  ): Promise<void> {
    const original = fsPromises.rename;
    const edited = new Set<string>();
    const spy = spyOn(fsPromises, 'rename').mockImplementation(async (from, to) => {
      await original(from, to);
      const path = relative(project, String(to));
      if (paths.includes(path) && !edited.has(path)) {
        edited.add(path);
        await edit(project, path, 'MY TEXT');
      }
    });
    try {
      expect((await command(project)).failure).toBeNull();
    } finally {
      spy.mockRestore();
    }
    expect([...edited].sort()).toEqual([...paths].sort());
  }

  it.each([
    ['update --rules', { components: ['rules' as const] }],
    ['update', {}],
    ['update --force', { force: true }],
  ])(
    '%s: an edit made between the write and the lockfile is not lost by the next one',
    async (_name, options) => {
      const project = await lab.project('older');
      await put(project, INDEX, '# an older index\nrules: []\n');
      const paths = 'components' in options ? [INDEX] : [INDEX, AGENT, SCRIPT, GUIDE];

      await editedMeanwhile(project, paths, lab.update(options));

      const { files } = JSON.parse(await text(project, LOCKFILE));
      for (const path of paths) {
        expect(files[path]?.templateHash).not.toBe(sha256(await text(project, path)));
      }
      for (let run = 0; run < 2; run++) {
        expect((await lab.update({ ...options, force: true })(project)).failure).toBeNull();
        expect((await lab.update(options)(project)).failure).toBeNull();
        expect(await holding(project, 'MY TEXT')).toHaveLength(paths.length);
      }
    },
    SLOW_TEST_MS
  );

  it(
    'every entry after init and update is the hash of a template or of the written index',
    async () => {
      const project = await lab.project('older');
      for (const path of [AGENT, SCRIPT, GUIDE]) await edit(project, path, 'MY TEXT');
      for (const command of [lab.update(), lab.init, lab.update({ force: true })]) {
        expect((await command(project)).failure).toBeNull();
        const { files } = JSON.parse(await text(project, LOCKFILE));
        for (const [path, entry] of Object.entries<{ templateHash: string; size: number }>(files)) {
          const shipped = await readFile(resolveTemplatePath(path));
          expect([path, entry.templateHash, entry.size]).toEqual([
            path,
            sha256(shipped),
            shipped.length,
          ]);
        }
      }
    },
    SLOW_TEST_MS
  );
});
