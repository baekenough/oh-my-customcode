/**
 * Links in a project whose files are replaced (#2128): nothing is written through one that leads out.
 */

import { describe, expect, it } from 'bun:test';
import {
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
import { dirname, join } from 'node:path';
import { i18n } from '../../../src/i18n/index.js';
import {
  backupFolders,
  type Command,
  contentsBelow,
  LOCKFILE,
  lab,
  put,
  sha256,
  useLossLab,
} from '../../helpers/loss-lab.js';
import {
  AGENT,
  edit,
  GUIDE,
  holding,
  SLOW_TEST_MS,
  TESTS_CONFIG,
  template,
  text,
} from '../../helpers/replaced-files.js';

useLossLab();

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
