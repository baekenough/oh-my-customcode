/**
 * A file that the tool merges, or keeps for itself, is a link (#2128).
 */

import { describe, expect, it } from 'bun:test';
import { execFileSync } from 'node:child_process';
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { printReplacedFiles } from '../../../src/cli/replaced-files.js';
import { type InstallOptions, install } from '../../../src/core/installer.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import {
  type Command,
  contentsBelow,
  LOCKFILE,
  lab,
  put,
  useLossLab,
} from '../../helpers/loss-lab.js';
import { AGENT, asRoot, edit, SLOW_TEST_MS, text } from '../../helpers/replaced-files.js';

useLossLab();

describe('a file that the tool merges is a link', () => {
  const CONFIG = '.omcustomrc.json';
  const LOCAL = '.claude/settings.local.json';
  const SHARED_SETTINGS = '.claude/settings.json';
  const named = (path: string): string => `Replaced the link ${path} `;

  type Name = 'init' | 'snapshot' | 'update' | 'update --force' | 'install' | 'agent teams';
  const installWith =
    (options: Partial<InstallOptions>): Command =>
    (project) =>
      lab.run(project, async () => {
        const { success, replacedFiles } = await install({ targetDir: project, ...options });
        expect(success).toBe(true);
        printReplacedFiles(replacedFiles);
      });
  const commandOf = (name: Name): Command =>
    ({
      init: lab.init,
      snapshot: lab.snapshot,
      update: lab.update(),
      'update --force': lab.update({ force: true }),
      install: installWith({ force: true }),
      'agent teams': installWith({ agentTeams: true }),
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
    if (path === CONFIG) {
      const config = JSON.parse(await text(project, path));
      await put(project, path, JSON.stringify({ ...config, version: '2.0.40' }));
    }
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
      const isNamed = (line: string): boolean => line.includes(`  - ${path} -> ${target}`);
      expect(output.filter(isNamed)).toEqual([expect.stringContaining(target)]);
      expect((await lab.update()(project)).output.filter(isNamed)).toEqual([]);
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
      const project = await projectFor(CONFIG);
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
