/**
 * `init` over an existing installation: what comes back, what stops it before the first change, how it
 * is undone, and what it says when a file outside of the moved folders cannot be written.
 */

import { describe, expect, it, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import {
  chmod,
  cp,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { initCommand } from '../../../src/cli/init.js';
import { findRoots, InitTransaction, rollbackInit } from '../../../src/core/init-rollback.js';
import { install } from '../../../src/core/installer.js';
import { planReinstall } from '../../../src/core/reinstall.js';
import * as retiredHooks from '../../../src/core/retired-hooks.js';
import { SettingsSession } from '../../../src/core/settings-file.js';
import { i18n } from '../../../src/i18n/index.js';
import * as fsUtils from '../../../src/utils/fs.js';
import { afterPlacing } from '../../helpers/before-placing.js';
import {
  backupFolders,
  contentsBelow,
  filesBelow,
  lab,
  put,
  useLossLab,
} from '../../helpers/loss-lab.js';
import {
  AGORA,
  addOwnFiles,
  hook,
  LOCAL,
  linkFolders,
  MARKER,
  SHARED,
  stateOf,
  withoutTimes,
} from '../../helpers/reinstall-lab.js';

useLossLab();

const isRoot = process.getuid?.() === 0;
const CONFIG = '.omcustomrc.json';
const text = (project: string, path: string): Promise<string> =>
  readFile(join(project, path), 'utf-8');
const exists = (project: string, path: string): Promise<boolean> =>
  lstat(join(project, path)).then(
    () => true,
    () => false
  );
const init = async (project: string): Promise<string> => {
  const { failure, output } = await lab.init(project);
  expect(failure).toBeNull();
  return output.join('\n');
};
const rollback = (project: string) =>
  lab.run(project, async () => {
    const result = await initCommand({ rollback: true });
    if (result.failed) throw new Error(result.errors?.join('\n'));
  });
const failureOf = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => '',
    (err: Error) => err.message
  );

describe('what comes back', () => {
  it('own files that a hook calls, agent memory and links, with their modes', async () => {
    const project = await lab.project('installed');
    await addOwnFiles(project);
    const output = await init(project);

    expect(await text(project, `${AGORA}/lib/more.sh`)).toBe('echo MORE\n');
    expect(await text(project, `${AGORA}/CLAUDE.md`)).toBe('MY NESTED NOTES\n');
    expect(await readlink(join(project, AGORA, 'alias.sh'))).toBe('lib/more.sh');
    expect((await stat(join(project, AGORA, 'run.sh'))).mode & 0o777).toBe(0o755);
    expect((await stat(join(project, '.claude/agent-memory/x/MEMORY.md'))).mode & 0o777).toBe(
      0o600
    );
    expect(await exists(project, 'guides/mine')).toBe(false);
    expect(output).toContain(
      `Put back from the backup what this version does not ship of ${AGORA}.`
    );

    // The settings: one in its place, one through its link
    expect(JSON.parse(await text(project, LOCAL)).mine).toBe(12);
    expect(await text(project, LOCAL)).toContain(`bash ${AGORA}/run.sh`);
    expect(await readlink(join(project, SHARED))).toBe('../config/s.json');
    expect(JSON.parse(await text(project, 'config/s.json')).env.MINE).toBe('1');
    expect((await stat(join(project, CONFIG))).mode & 0o777).toBe(0o600);

    const [folder = ''] = await backupFolders(project);
    const kept = (await readdir(join(project, folder))).sort();
    expect(kept).toEqual([
      'CLAUDE.md.backup',
      'changed',
      'claude',
      'guides',
      'omcustom.lock.json',
      'omcustomrc.json',
      'run.json',
      'tests',
    ]);
    expect(await text(project, `${folder}/changed/claude/settings.json`)).toBe(
      '{"env":{"MINE":"1"}}'
    );
    expect(await text(project, `${folder}/claude/skills/agora/CLAUDE.md.backup`)).toBe(
      'MY NESTED NOTES\n'
    );
    expect(await exists(project, MARKER)).toBe(false);
  });

  it('a second init changes nothing but the times', async () => {
    const project = await lab.project('installed');
    await addOwnFiles(project);
    await init(project);
    const after = await stateOf(project);
    await init(project);
    expect(await stateOf(project)).toEqual(after);
  });

  it('files behind a linked .claude and linked guides, which stay untouched', async () => {
    const project = await lab.project('installed');
    await addOwnFiles(project);
    await linkFolders(project);
    const behind = await contentsBelow(join(project, 'real/claude'));
    const outside = await contentsBelow(join(dirname(project), 'guides-outside'));

    await init(project);

    expect((await lstat(join(project, '.claude'))).isDirectory()).toBe(true);
    expect((await lstat(join(project, 'guides'))).isDirectory()).toBe(true);
    expect(await text(project, `${AGORA}/lib/more.sh`)).toBe('echo MORE\n');
    expect(await text(project, '.claude/agent-memory/x/MEMORY.md')).toBe('MY MEMORY\n');
    expect(await contentsBelow(join(project, 'real/claude'))).toEqual(behind);
    expect(await contentsBelow(join(dirname(project), 'guides-outside'))).toEqual(outside);
    // CLAUDE.md is a link: the file behind it is written, and saved first
    expect(await readlink(join(project, 'CLAUDE.md'))).toBe('real/doc.md');
    const [folder = ''] = await backupFolders(project);
    expect(await readlink(join(project, folder, 'claude'))).toBe('real/claude');
    expect(await text(project, `${folder}/changed/CLAUDE.md.backup`)).toContain('# MINE');
    expect(JSON.parse(await text(project, SHARED)).env.MINE).toBe('1');
  });

  it('a link of the agent memory: outside of .claude the link, inside what it leads to', async () => {
    const project = await lab.project('installed');
    await put(project, 'shared/MEMORY.md', 'SHARED\n');
    await symlink('../shared', join(project, '.claude/agent-memory'));
    await put(project, '.claude/notes/MEMORY.md', 'NOTES\n');
    await symlink('notes', join(project, '.claude/agent-memory-local'));
    await init(project);
    expect(await readlink(join(project, '.claude/agent-memory'))).toBe('../shared');
    expect(await text(project, '.claude/agent-memory/MEMORY.md')).toBe('SHARED\n');
    expect(await text(project, '.claude/agent-memory-local/MEMORY.md')).toBe('NOTES\n');
  });

  it('settings.local.json that leads into a retired skill: the folder and the link', async () => {
    const project = await lab.project('installed');
    const real = '.claude/skills/rtk-exec/local.json';
    await put(project, real, JSON.stringify({ mine: 1 }));
    await put(project, '.claude/skills/rtk-exec/SKILL.md', 'MY RTK\n');
    await rm(join(project, LOCAL));
    await symlink('skills/rtk-exec/local.json', join(project, LOCAL));
    await init(project);
    expect(await readlink(join(project, LOCAL))).toBe('skills/rtk-exec/local.json');
    expect(JSON.parse(await text(project, real)).mine).toBe(1);
    expect(await text(project, '.claude/skills/rtk-exec/SKILL.md')).toBe('MY RTK\n');
  });

  describe('files that the preserve settings name', () => {
    const RULE = '.claude/rules/MUST-safety.md';
    const SKILL = '.claude/skills/own-notes';

    async function preserve(project: string, ...entries: string[]): Promise<void> {
      const config = JSON.parse(await text(project, CONFIG));
      await put(project, CONFIG, JSON.stringify({ ...config, preserveFiles: entries }));
    }

    it('are named with their place in the backup when they are not as they were', async () => {
      const project = await lab.project('installed');
      await put(project, RULE, 'MY RULE\n');
      await put(project, `${SKILL}/SKILL.md`, 'MY SKILL\n');
      await put(project, `${SKILL}/CLAUDE.md`, 'MY NOTES\n');
      await put(project, `${SKILL}/CLAUDE.md.backup`, 'AN OLDER ONE\n');
      await put(project, '.claude/agent-memory/x/MEMORY.md', 'MEMORY\n');
      const same = '.claude/rules/MUST-permissions.md';
      await preserve(project, RULE, `${SKILL}/`, same, 'CLAUDE.md', LOCAL, '.claude/agent-memory/');
      await put(project, 'CLAUDE.md', 'MY DOCUMENT\n');

      const output = await init(project);

      const [folder = ''] = await backupFolders(project);
      const lines = [
        `CLAUDE.md -> CLAUDE.md.backup`,
        `${RULE} -> claude/rules/MUST-safety.md`,
        `${SKILL}/CLAUDE.md -> claude/skills/own-notes/CLAUDE.md.backup-1`,
        `${SKILL}/CLAUDE.md.backup -> claude/skills/own-notes/CLAUDE.md.backup`,
        `${SKILL}/SKILL.md -> claude/skills/own-notes/SKILL.md`,
      ];
      const header = i18n.t('init.preservedReplaced', {
        count: String(lines.length),
        path: join(project, folder),
      });
      const [, list = ''] = output.split(`${header}\n`);
      expect(list.split('\n').slice(0, lines.length)).toEqual(lines.map((line) => `  - ${line}`));
      // Each one really is there
      const contents = await Promise.all(
        lines.map((line) => text(project, `${folder}/${line.split(' -> ')[1]}`))
      );
      expect(contents).toEqual([
        'MY DOCUMENT\n',
        'MY RULE\n',
        'MY NOTES\n',
        'AN OLDER ONE\n',
        'MY SKILL\n',
      ]);
    });

    it('at most ten are named, then a count; none without such a setting', async () => {
      const project = await lab.project('installed');
      const header = i18n.t('init.preservedReplaced', { count: '12', path: '' }).split('12')[0];
      expect(await init(project)).not.toContain(header);

      for (let n = 0; n < 12; n++) await put(project, `${SKILL}/${n}.md`, `NOTE ${n}\n`);
      await preserve(project, SKILL);
      const output = await init(project);
      expect(output).toContain('12 file(s) they name were replaced or moved');
      expect(output.match(/ {2}- \.claude\/skills\/own-notes\//g)).toHaveLength(10);
      expect(output).toContain('... and 2 more');
    });

    it('behind a linked .claude the place where they still are', async () => {
      const project = await lab.project('installed');
      await put(project, RULE, 'MY RULE\n');
      await mkdir(join(project, 'real'));
      await rename(join(project, '.claude'), join(project, 'real/claude'));
      await symlink('real/claude', join(project, '.claude'));
      await preserve(project, RULE);

      const output = await init(project);

      expect(output).toContain(`  - ${RULE} -> `);
      expect(output).toContain('real/claude/rules/MUST-safety.md');
      expect(await text(project, 'real/claude/rules/MUST-safety.md')).toBe('MY RULE\n');
    });
  });

  it('a broken linked .claude gives way to a folder', async () => {
    const project = await lab.project('installed');
    await rm(join(project, '.claude'), { recursive: true });
    await symlink('nowhere', join(project, '.claude'));
    await init(project);
    expect((await lstat(join(project, '.claude'))).isDirectory()).toBe(true);
    const [folder = ''] = await backupFolders(project);
    expect(await readlink(join(project, folder, 'claude'))).toBe('nowhere');
  });
});

it.each([
  ['a pattern', '- .claude/*\n'],
  ['the folder of the skills', 'see [skills](.claude/skills/)\n'],
])('README.md with %s: only a hook of the user makes it count', async (_name, readme) => {
  const project = await lab.project('installed');
  await put(project, `${AGORA}/SKILL.md`, 'MINE\n');
  await put(project, 'README.md', readme);
  const own = await lab.copyOf(project);
  expect(await init(project)).not.toContain('Put back from the backup');
  expect(await exists(project, AGORA)).toBe(false);

  const settings = JSON.parse(await text(own, LOCAL));
  settings.hooks.Stop.push(...hook('cat README.md').hooks.Stop);
  await put(own, LOCAL, JSON.stringify(settings));
  const lines = (await init(own)).split('\n');
  const note = lines.find((line) => line.includes('Put back from the backup'));
  expect(note).toContain('README.md');
  expect(note).toContain(`reached from ${LOCAL}`);
  expect(await text(own, `${AGORA}/SKILL.md`)).toBe('MINE\n');
});

it.skipIf(isRoot)(
  'a README.md that cannot be read does not stop init for a shipped hook',
  async () => {
    const project = await lab.project('installed');
    await put(project, 'README.md', 'x\n');
    await chmod(join(project, 'README.md'), 0o000);
    await init(project);
  }
);

it('a skill that comes back is named with the nearest reason', async () => {
  const project = await lab.project('installed');
  await put(project, `${AGORA}/a.sh`, 'echo\n');
  await put(project, `${AGORA}/z.sh`, 'echo\n');
  await put(project, 'README.md', `${AGORA}/z.sh\n`);
  await put(project, LOCAL, JSON.stringify(hook(`cat README.md ${AGORA}/a.sh`)));
  const { output } = await lab.init(project);
  const note = output.find((line) => line.includes(`does not ship of ${AGORA}.`));
  expect(note).toContain(`still named in ${LOCAL}`);
  expect(note).not.toContain('README.md');
});

describe('what stops it before the first change', () => {
  const stops = async (project: string, reason: string | RegExp): Promise<void> => {
    const before = await stateOf(project);
    const { failure, output } = await lab.init(project);
    expect(failure).toMatch(reason);
    expect(output.join('\n')).toContain('init stopped. Nothing was changed.');
    expect(await stateOf(project)).toEqual(before);
    expect(await backupFolders(project)).toEqual([]);
  };

  it.each([
    ['no JSON', '{ broken'],
    ['a list', '[]'],
    ['hooks of a wrong type', '{"hooks": []}'],
    ['an event of a wrong type', '{"hooks": {"Stop": {}}}'],
  ])('a settings file with %s', async (_name, content) => {
    for (const path of [SHARED, LOCAL]) {
      const project = await lab.project('installed');
      await put(project, path, content);
      await stops(project, path);
    }
  });

  it('settings.local.json that leads to the config', async () => {
    const project = await lab.project('installed');
    await rm(join(project, LOCAL));
    await symlink('../.omcustomrc.json', join(project, LOCAL));
    await stops(project, '.omcustomrc.json');
  });

  it.skipIf(isRoot)('a file that both settings files lead to is named with both ways', async () => {
    const project = await lab.project('installed');
    await put(project, 'README.md', 'x\n');
    for (const path of [SHARED, LOCAL]) {
      await put(project, path, JSON.stringify(hook('cat README.md')));
    }
    await chmod(join(project, 'README.md'), 0o000);
    const { failure } = await lab.init(project);
    expect(failure).toContain(`lead to it: ${SHARED} → README.md; ${LOCAL} → README.md. Allow`);
  });

  it.skipIf(isRoot)('settings that nothing is known of are named when no way is', async () => {
    const project = await lab.project('installed');
    const closed = '.claude/skills/closed';
    await put(project, `${closed}/SKILL.md`, 'x\n');
    await chmod(join(project, closed), 0o000);
    try {
      const session = await SettingsSession.of(project, {});
      // init itself stops before this: it reads only settings that it knows
      const sources = [
        { content: { path: SHARED, settings: hook('ls .claude/skills/clos*') }, places: [SHARED] },
        { content: { path: LOCAL, text: null }, places: [LOCAL] },
      ];
      Object.defineProperty(session, 'plannedSources', { value: sources });
      expect(await failureOf(planReinstall(project, session, null))).toContain(
        `${closed} cannot be read or listed, and your settings lead to it: ${LOCAL}. Allow`
      );
    } finally {
      await chmod(join(project, closed), 0o755);
    }
  });

  it.skipIf(isRoot)('a called file or folder that cannot be read', async () => {
    for (const [path, mode] of [
      [`${AGORA}/run.sh`, 0o000],
      [AGORA, 0o111],
    ] as const) {
      const project = await lab.project('installed');
      await put(project, `${AGORA}/run.sh`, 'echo\n');
      await put(project, LOCAL, JSON.stringify(hook(`bash ${AGORA}/run.sh`)));
      await chmod(join(project, path), mode);
      const { failure } = await lab.init(project);
      expect(failure).toContain(
        `${path} cannot be read or listed, and your settings lead to it: ${LOCAL} → ${path}. Allow access`
      );
      expect(await backupFolders(project)).toEqual([]);
      await chmod(join(project, path), 0o755);
    }
  });

  it('a damaged package', async () => {
    const project = await lab.project('installed');
    const templates = join(lab.root, 'damaged');
    await cp(fsUtils.resolveTemplatePath(''), templates, { recursive: true });
    const original = fsUtils.resolveTemplatePath;
    for (const missing of [
      '.claude/hooks/hooks.json',
      '.claude/rules',
      'retired-hooks.json',
      'retired-template-paths.json',
      'deprecated-files.json',
    ]) {
      const away = join(lab.root, 'away');
      await rename(join(templates, missing), away);
      const spy = spyOn(fsUtils, 'resolveTemplatePath').mockImplementation((path) =>
        original(path).replace(original(''), `${templates}/`)
      );
      try {
        await stops(project, /package is damaged/);
      } finally {
        spy.mockRestore();
        await rename(away, join(templates, missing));
      }
    }
  });

  it('a list of retired hooks that cannot be used', async () => {
    const project = await lab.project('installed');
    const spy = spyOn(retiredHooks, 'loadRetiredHooks').mockRejectedValue(new Error('x'));
    await stops(project, /package is damaged .*retired-hooks\.json/).finally(() =>
      spy.mockRestore()
    );
  });
});

/** The project as a kill leaves it: some roots moved, and new files in their places */
async function interrupted(project: string, count = 3): Promise<string> {
  const roots = await findRoots(project);
  const original = fsp.rename;
  let moved = 0;
  const transaction = await InitTransaction.begin(project, '.claude-backup-', roots);
  const spy = spyOn(fsp, 'rename').mockImplementation((async (from: string, to: string) => {
    if (moved++ >= count) throw new Error('stopped');
    return original(from, to);
  }) as typeof fsp.rename);
  await transaction.moveAway().catch(() => undefined);
  spy.mockRestore();
  return transaction.folder;
}

describe('the way back', () => {
  it('init --rollback restores the project, and what came after is set aside', async () => {
    const project = await lab.project('installed');
    await addOwnFiles(project);
    const before = await stateOf(project);
    const folder = await interrupted(project);
    await put(project, 'CLAUDE.md', 'NEW DOC\n');
    await put(project, '.claude/skills/new/CLAUDE.md', 'NEW NOTES\n');

    const { failure, output } = await rollback(project);

    expect(failure).toBeNull();
    expect(await stateOf(project)).toEqual(before);
    const aside = join(folder, 'set-aside-1');
    expect(output).toEqual([
      i18n.t('init.rolledBackEarlier'),
      i18n.t('init.setAside'),
      `  - ${aside}`,
    ]);
    // Nothing in there is loaded as an instruction
    expect(await contentsBelow(aside)).toEqual(
      new Map([
        ['CLAUDE.md.backup', 'NEW DOC\n'],
        ['claude/skills/new/CLAUDE.md.backup', 'NEW NOTES\n'],
      ])
    );
  });

  it('without anything new only the record stays, and a second one has nothing to do', async () => {
    const project = await lab.project('installed');
    const before = await stateOf(project);
    // As an attempt leaves it that was stopped right after it made its folder
    await mkdir(join(await interrupted(project), 'set-aside-1'));
    expect((await rollback(project)).output).toEqual([i18n.t('init.rolledBackEarlier')]);
    expect(await stateOf(project)).toEqual(before);
    const [folder = '', ...others] = await backupFolders(project);
    expect(others).toEqual([]);
    expect(await filesBelow(join(project, folder))).toEqual(['run.json']);
    expect((await rollback(project)).output).toEqual([i18n.t('init.nothingToRollBack')]);
  });

  it('init undoes an interrupted one first, then installs', async () => {
    const project = await lab.project('installed');
    await addOwnFiles(project);
    const other = join(dirname(project), 'other');
    await cp(project, other, { recursive: true, verbatimSymlinks: true });
    await init(other);
    await interrupted(project);
    expect(await init(project)).toContain(i18n.t('init.rolledBackEarlier'));
    expect(await stateOf(project)).toEqual(await stateOf(other));
  });

  it('a library call does the same and says so', async () => {
    const project = await lab.project('installed');
    await interrupted(project);
    const result = await install({ targetDir: project, backup: true });
    expect(result.success).toBe(true);
    expect(result.warnings.join('\n')).toContain(i18n.t('init.rolledBackEarlier'));
  });

  it('a snapshot is installed after it as well', async () => {
    const project = await lab.project('installed');
    await addOwnFiles(project);
    await interrupted(project);
    const { failure, output } = await lab.snapshot(project);
    expect(failure).toBeNull();
    expect(output).toContain(i18n.t('init.rolledBackEarlier'));
    expect(await text(project, `${AGORA}/run.sh`)).toContain('more.sh');
    expect(await exists(project, MARKER)).toBe(false);
  });

  it('a project copied with its backup is rolled back within itself, a marker alone is not', async () => {
    const project = await lab.project('installed');
    const before = await stateOf(project);
    // Every root that was there has moved: the inodes of a copy are others
    await interrupted(project, 99);
    const copy = join(dirname(project), 'copy');
    await cp(project, copy, { recursive: true, verbatimSymlinks: true });
    expect((await rollback(copy)).failure).toBeNull();
    expect(await stateOf(copy)).toEqual(before);
    expect(await exists(project, MARKER)).toBe(true);

    const [other, marker] = [await lab.project('installed'), await text(project, MARKER)];
    await put(other, MARKER, marker);
    const state = await contentsBelow(other);
    expect(await failureOf(rollbackInit(other))).toContain('cannot be undone automatically');
    expect(await contentsBelow(other)).toEqual(state);
  });

  type Damage = (project: string, folder: string) => Promise<unknown>;
  const edit =
    (change: (marker: Record<string, unknown>) => void): Damage =>
    async (project) => {
      const marker = JSON.parse(await text(project, MARKER));
      change(marker);
      await put(project, MARKER, JSON.stringify(marker));
    };
  const roots = (marker: Record<string, unknown>) => marker.roots as Record<string, unknown>[];
  it.each<[string, Damage, string]>([
    ['is no JSON', (project) => put(project, MARKER, '{'), 'markerUnreadable'],
    ['is empty', (project) => put(project, MARKER, ''), 'markerUnreadable'],
    [
      'is of another version',
      edit((marker) => Object.assign(marker, { schemaVersion: 2 })),
      'markerUnreadable',
    ],
    [
      'names a place outside',
      edit((marker) => Object.assign(marker, { backup: '../x' })),
      'markerUnreadable',
    ],
    [
      'names another root',
      edit((m) => Object.assign(roots(m)[0] ?? {}, { path: 'src' })),
      'markerUnreadable',
    ],
    [
      'names another stored name',
      edit((m) => Object.assign(roots(m)[1] ?? {}, { stored: 'x' })),
      'markerUnreadable',
    ],
    [
      'is a folder',
      async (project) => {
        await rm(join(project, MARKER));
        await mkdir(join(project, MARKER));
      },
      'markerUnreadable',
    ],
    [
      'has no backup folder',
      (_project, folder) => rename(folder, `${folder}-gone`),
      'cannotRollBack',
    ],
    [
      'belongs to another run',
      edit((marker) => Object.assign(marker, { runId: 'other' })),
      'cannotRollBack',
    ],
    [
      'has lost a root',
      (_project, folder) => rm(join(folder, 'claude'), { recursive: true }),
      'cannotRollBack',
    ],
    [
      'names a file that was replaced',
      async (project) => {
        await rename(join(project, CONFIG), join(project, 'old'));
        await put(project, CONFIG, '{}');
      },
      'cannotRollBack',
    ],
  ])('a marker that %s: nothing changes, and the steps by hand are named', async (_name, damage, key) => {
    const project = await lab.project('installed');
    const folder = await interrupted(project);
    await damage(project, folder);
    const before = await contentsBelow(project);

    for (const _run of [1, 2]) {
      const said = await failureOf(rollbackInit(project));
      const [start = ''] = i18n.t(`init.${key}`, { path: join(project, MARKER) }).split(' (');
      if (key === 'markerUnreadable') expect(said).toStartWith(start);
      else expect(said).toStartWith('The interrupted init cannot be undone automatically');
      expect(said).not.toContain('{{');
      expect(said.split('\n').at(-1)).toContain(join(project, MARKER));
      const moved = await lstat(join(folder, 'guides')).catch(() => null);
      if (moved)
        expect(said).toContain(`  - ${join(folder, 'guides')} -> ${join(project, 'guides')}`);
    }
    expect(await contentsBelow(project)).toEqual(before);
    const { failure } = await lab.init(project);
    expect(failure).toContain('by hand:');
    expect(await contentsBelow(project)).toEqual(before);
  });

  it('a failing step in the middle: the project is as before, with exit code 1', async () => {
    const project = await lab.project('installed');
    await addOwnFiles(project);
    const before = await stateOf(project);
    const original = fsp.writeFile;
    const spy = spyOn(fsp, 'writeFile').mockImplementation((async (
      path: string,
      ...rest: never[]
    ) => {
      if (String(path).includes('.claude/contexts/')) throw new Error('ENOSPC: planned');
      return (original as (...args: unknown[]) => Promise<void>)(path, ...rest);
    }) as typeof fsp.writeFile);
    const { failure, output } = await lab.init(project).finally(() => spy.mockRestore());
    expect(failure).toContain('init failed: ');
    expect(failure).toContain('ENOSPC: planned');
    expect(failure).toContain('The project is as it was before.');
    expect(output.join('\n')).not.toContain('Installed paths');
    expect(await stateOf(project)).toEqual(before);
  });

  it.each([
    [
      'settings that are not as they were written',
      (project: string) => put(project, LOCAL, '{}'),
      `${LOCAL} is not as it was written`,
    ],
    [
      'a called file that is not there',
      (project: string) => rm(join(project, AGORA, 'run.sh')),
      `${AGORA}/run.sh, which your settings call, is missing after the installation`,
    ],
  ])('%s at the end: the project is as before', async (_name, damage, reason) => {
    const project = await lab.project('installed');
    await addOwnFiles(project);
    const before = await stateOf(project);
    let isDone = false;
    // The lockfile is the last one that gets its place
    const spy = afterPlacing(async (to) => {
      if (to !== join(project, '.omcustom.lock.json') || isDone) return;
      isDone = true;
      await damage(project);
    });
    const { failure } = await lab.init(project).finally(() => spy.mockRestore());
    expect(isDone).toBe(true);
    expect(failure).toContain(`init failed: ${reason}. The project is as it was before.`);
    expect(await stateOf(project)).toEqual(before);
  });
});

describe('files outside of what moves', () => {
  const REAL = 'real/file';
  /** The project with `path` as a link to {@link REAL} */
  async function linked(path: string, content: string | null): Promise<string> {
    const project = await lab.project('older');
    await put(project, REAL, content ?? (await text(project, path)));
    await rm(join(project, path), { force: true });
    await symlink(path.includes('/') ? `../${REAL}` : REAL, join(project, path));
    return project;
  }
  /** What a complete init makes of the same project */
  async function complete(path: string, content: string | null): Promise<string> {
    const project = await linked(path, content);
    await init(project);
    return withoutTimes(path, await text(project, REAL));
  }
  /** Do what the message leaves to the user */
  async function byHand(project: string, path: string, output: string[]): Promise<void> {
    const at = output.indexOf(i18n.t('init.finishByHand'));
    const what = output[at + 1]?.slice(`  - ${path}: `.length) ?? '';
    if (at === -1) return;
    if (what.startsWith('{')) {
      const content = { ...JSON.parse(await text(project, REAL)), ...JSON.parse(what) };
      await put(project, REAL, `${JSON.stringify(content, null, 2)}`);
    } else await put(project, REAL, await readFile(what, 'utf-8'));
  }

  it.skipIf(isRoot).each([
    ['CLAUDE.md', '<!-- omcustom:start -->\nold\n<!-- omcustom:end -->', false],
    ['.omcustom.lock.json', null, false],
    [SHARED, '{"mine":1}', true],
    [LOCAL, '{"mine":1}', true],
    ['tests/tsconfig.json', '{"mine":1}', true],
  ])(
    '%s behind a link to a read-only file: the rest is installed, and what is named completes it',
    async (path, content, isByHand) => {
      const wanted = await complete(path, content);
      const project = await linked(path, content);
      await chmod(join(project, REAL), 0o444);

      const { failure, output } = await lab.init(project);

      expect(failure).toContain(i18n.t('cli.init.finishedWithErrors'));
      expect(output).toContain(i18n.t('init.finishIncomplete'));
      expect(output.join('\n')).toContain(`  - ${path}: `);
      expect(output.includes(i18n.t('init.finishByHand'))).toBe(isByHand);
      if (content !== null) expect(await text(project, REAL)).toBe(content);
      expect(await exists(project, MARKER)).toBe(false);

      await chmod(join(project, REAL), 0o644);
      expect((await lab.update()(project)).failure).toBeNull();
      await byHand(project, path, output);
      const now = withoutTimes(path, await text(project, REAL));
      if (path.endsWith('.json')) expect(JSON.parse(now)).toEqual(JSON.parse(wanted));
      else expect(now).toBe(wanted);
    }
  );

  it.skipIf(isRoot)(
    'a config behind a link: read-only stops init, a later failure names the choice',
    async () => {
      const project = await linked(CONFIG, '{"version":"1.0.0","mine":1}');
      await chmod(join(project, REAL), 0o444);
      const before = await stateOf(project);
      expect((await lab.init(project)).failure).toContain('Nothing was changed');
      expect(await stateOf(project)).toEqual(before);
      await chmod(join(project, REAL), 0o644);

      const original = fsp.rename;
      const spy = spyOn(fsp, 'rename').mockImplementation((async (from: string, to: string) => {
        if (to.endsWith(REAL)) throw new Error('ENOSPC: planned');
        return original(from, to);
      }) as typeof fsp.rename);
      const { output } = await lab
        .run(project, async () => {
          await initCommand({ yes: true, lang: 'ko', domain: 'backend' });
        })
        .finally(() => spy.mockRestore());
      expect(output).toContain(`  - ${CONFIG}: {"language":"ko","domain":"backend"}`);
    }
  );
});
