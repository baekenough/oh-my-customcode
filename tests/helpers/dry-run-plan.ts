/**
 * States of an installed project, and the comparison of `omcustom update --dry-run` with the real run
 * on them, for the tests that both name the same. Shared by several files, which run in parallel.
 */

import { expect, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmod, link, lstat, mkdir, readdir, rm, symlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import * as backupSweep from '../../src/core/backup-sweep.js';
import { type UpdateOptions, type UpdateResult, update } from '../../src/core/updater.js';
import { envWithoutGit } from './git-env.js';
import { contentsBelow, LOCKFILE, lab, put } from './loss-lab.js';

export const AGENT = '.claude/agents/lang-python-expert.md';
export const RULE = '.claude/rules/MUST-safety.md';
export const INDEX = '.claude/rules/index.yaml';
export const CONFIG = '.omcustomrc.json';
export const LOCAL = '.claude/settings.local.json';
export const SHARED = '.claude/settings.json';
export const STATUSLINE = '.claude/statusline.sh';
export const DEPRECATED = '.claude/rules/SHOULD-agent-teams.md';
export const RTK = '.claude/skills/rtk-exec/SKILL.md';
export const SKILL = '.claude/skills/dev-review/SKILL.md';
export const TEST_MS = 120_000;
export const asRoot = process.getuid?.() === 0;

export const text = (project: string, path: string): Promise<string> =>
  Bun.file(join(project, path)).text();
export const edit = async (project: string, path: string): Promise<void> =>
  put(project, path, `${await text(project, path)}\n# MY TEXT\n`);
export const editJson = async (
  project: string,
  path: string,
  change: (data: Record<string, never>) => void
): Promise<void> => {
  const data = JSON.parse(await text(project, path));
  change(data);
  await put(project, path, JSON.stringify(data, null, 2));
};
export const lock = (project: string, path: string, mode = 0o444): Promise<void> =>
  chmod(join(project, path), mode);

/** Changes to an installed project. Those of modes come last: they stop later edits. */
export const CHANGES: Record<string, (project: string) => Promise<void>> = {
  'edited agent': (p) => edit(p, AGENT),
  'own skill': (p) => put(p, '.claude/skills/own/SKILL.md', 'MY TEXT'),
  'missing agent': (p) => rm(join(p, '.claude/agents/arch-documenter.md')),
  'edited rule': (p) => edit(p, RULE),
  'rule of unknown origin': async (p) => {
    await edit(p, '.claude/rules/MUST-permissions.md');
    await editJson(p, LOCKFILE, ({ files }) => {
      delete files['.claude/rules/MUST-permissions.md'];
    });
  },
  'edited rules index': (p) => edit(p, INDEX),
  'missing rules index': (p) => rm(join(p, INDEX)),
  'edited status line': (p) => edit(p, STATUSLINE),
  'edited CLAUDE.md block': async (p) =>
    put(p, 'CLAUDE.md', (await text(p, 'CLAUDE.md')).replace('\n## ', '\nMY TEXT\n\n## ')),
  'preserved guide': async (p) => {
    await edit(p, 'guides/agent-eval/README.md');
    await editJson(p, CONFIG, (config) => {
      Object.assign(config, { preserveFiles: ['guides/agent-eval/README.md', 'CLAUDE.md'] });
    });
  },
  'older version': (p) =>
    editJson(p, CONFIG, (config) => {
      Object.assign(config, { version: '2.0.40', componentVersions: {} });
    }),
  'no hooks registered': (p) =>
    editJson(p, LOCAL, (settings) => {
      delete settings.hooks;
    }),
  'status line without interval': (p) =>
    editJson(p, LOCAL, ({ statusLine }) => {
      delete (statusLine as Record<string, unknown>).refreshInterval;
    }),
  'broken settings': (p) => put(p, LOCAL, '{ not json'),
  'deprecated files': async (p) => {
    await put(p, DEPRECATED, 'MY TEXT');
    await put(p, '.claude/uninstall-hooks.sh', 'MY TEXT');
  },
  'RTK leftovers': async (p) => {
    await put(p, RTK, 'MY TEXT');
    const command = '.claude/hooks/scripts/rtk-intercept.sh';
    await put(p, command, '#!/bin/sh\n');
    const PreToolUse = [
      { matcher: 'Bash', hooks: [{ type: 'command', command: `bash ${command}` }] },
    ];
    await put(p, SHARED, JSON.stringify({ hooks: { PreToolUse } }));
  },
  'ontology server': (p) =>
    put(
      p,
      '.mcp.json',
      JSON.stringify({
        mcpServers: {
          'ontology-rag': {
            type: 'stdio',
            command: '.venv/bin/python',
            args: ['-m', 'ontology_rag.mcp_server'],
            env: { ONTOLOGY_DIR: '.claude/ontology' },
          },
        },
      })
    ),
  'no lockfile': (p) => rm(join(p, LOCKFILE), { force: true }),
  'stale lockfile': async (p) => {
    await put(p, LOCKFILE, '{"lockfileVersion": 1, "version": "2.1", "files": {}}');
  },
  'lockfile is a note': async (p) => {
    await put(p, 'notes.md', 'MY TEXT');
    await rm(join(p, LOCKFILE), { force: true });
    await symlink('notes.md', join(p, LOCKFILE));
  },
  'agent linked outside': async (p) => {
    await put(dirname(p), 'shared.md', '# shared\n');
    await rm(join(p, '.claude/agents/lang-golang-expert.md'));
    await symlink('../../../shared.md', join(p, '.claude/agents/lang-golang-expert.md'));
  },
  'guides linked outside': async (p) => {
    await put(dirname(p), 'shared-guides/mine.md', 'x');
    await rm(join(p, 'guides'), { recursive: true });
    await symlink('../shared-guides', join(p, 'guides'));
  },
  'hard link to a private script outside': async (p) => {
    await put(dirname(p), 'shared.sh', await text(p, STATUSLINE));
    await chmod(join(dirname(p), 'shared.sh'), 0o600);
    await rm(join(p, STATUSLINE));
    await link(join(dirname(p), 'shared.sh'), join(p, STATUSLINE));
  },
  'hard link to an edited skill outside': async (p) => {
    await put(dirname(p), 'shared-skill.md', 'MY TEXT');
    await rm(join(p, SKILL));
    await link(join(dirname(p), 'shared-skill.md'), join(p, SKILL));
  },
  'local settings linked inside': async (p) => {
    await put(p, 'conf/local.json', await text(p, LOCAL));
    await rm(join(p, LOCAL));
    await symlink('../conf/local.json', join(p, LOCAL));
  },
  'shared settings linked outside': async (p) => {
    const old = await text(p, SHARED).catch(() => '{"model": "MY TEXT"}');
    await put(dirname(p), 'shared.json', old);
    await rm(join(p, SHARED), { force: true });
    await symlink('../../shared.json', join(p, SHARED));
  },
  'git repository': async (p) => {
    execFileSync('git', ['init', '-q'], { cwd: p, env: envWithoutGit() });
  },
  'backups un-ignored in .gitignore': async (p) => {
    await CHANGES['git repository']?.(p);
    await put(p, '.gitignore', 'node_modules\n!.omcustom-backup-*/\n');
  },
  'backups un-ignored in info/exclude': async (p) => {
    await CHANGES['git repository']?.(p);
    await put(p, '.git/info/exclude', '!.omcustom-*\n');
  },
  'old backup folder': async (p) => {
    await mkdir(join(p, '.omcustom-backup-old'));
  },
  'unreadable deprecated file': async (p) => {
    await put(p, '.claude/install-hooks.sh', 'MY TEXT');
    await lock(p, '.claude/install-hooks.sh', 0o000);
  },
  'unreadable CLAUDE.md': (p) => lock(p, 'CLAUDE.md', 0o000),
  'read-only .mcp.json': async (p) => {
    if (await lstat(join(p, '.mcp.json')).catch(() => null)) await lock(p, '.mcp.json');
  },
  'read-only agent': (p) => lock(p, AGENT),
  'read-only rules index': async (p) => {
    if (await lstat(join(p, INDEX)).catch(() => null)) await lock(p, INDEX);
  },
  'read-only status line': (p) => lock(p, STATUSLINE),
  'read-only settings': (p) => lock(p, LOCAL),
  'read-only lockfile': async (p) => {
    if (await lstat(join(p, LOCKFILE)).catch(() => null)) await lock(p, LOCKFILE);
  },
  'read-only config': (p) => lock(p, CONFIG),
  'closed rules folder': (p) => lock(p, '.claude/rules', 0o555),
  'closed agents folder': (p) => lock(p, '.claude/agents', 0o555),
  'closed skills folder': (p) => lock(p, '.claude/skills', 0o555),
  'closed .claude': (p) => lock(p, '.claude', 0o555),
  'closed project': (p) => lock(p, '.', 0o555),
};
export type Change = string;
export const NAMES = Object.keys(CHANGES);
/** Changes that leave every component and the config as they are: only repairs are pending */
export const REPAIRS: Change[] = [
  'no hooks registered',
  'status line without interval',
  'broken settings',
  'deprecated files',
  'RTK leftovers',
  'ontology server',
  'local settings linked inside',
  'shared settings linked outside',
  'git repository',
  'backups un-ignored in .gitignore',
  'backups un-ignored in info/exclude',
  'old backup folder',
  'unreadable deprecated file',
  'read-only .mcp.json',
  'read-only settings',
  'closed .claude',
  'closed project',
];

export const OPTIONS: Partial<UpdateOptions>[] = [
  {},
  { force: true },
  { force: true, forceOverwriteAll: true },
  { hard: true },
  { components: ['agents'] },
  { components: ['rules', 'hooks'] },
  { backup: true },
];

/** What a failure is about: the component or the path in its first word, or the lock. */
export const subject = (failure: string): string =>
  failure.includes(' cannot be locked: ') ? 'lock' : (failure.split(': ')[0] ?? '');

/** Everything that a result says about paths, in words that do not depend on the kind of run. */
export function named(result: UpdateResult) {
  const { orphanRetirement, rtkRetirement, protectedFiles, replacedFiles } = result;
  const failed = [...(result.failedComponents ?? []), ...(result.wouldFailComponents ?? [])];
  const unique = (paths: readonly string[] = []): string[] => [...new Set(paths)].sort();
  return {
    updated: result.updatedComponents.filter((component) => !failed.includes(component)).sort(),
    failures: unique([
      ...[...(result.failedRepairs ?? []), ...(result.wouldFail ?? [])].map(subject),
      ...failed,
      ...(result.configError ? [CONFIG] : []),
      // Besides the config and the lock, only the copy that `--backup` asks for stops a run
      ...(result.error && !result.configError
        ? [subject(result.error) === 'lock' ? 'lock' : '--backup']
        : []),
    ]),
    rootFiles: unique(result.rewrittenRootFiles),
    removed: unique([
      ...result.removedDeprecatedFiles,
      ...(orphanRetirement?.wouldRemove ?? []),
      ...(rtkRetirement?.wouldRemove ?? []),
    ]),
    merged: unique(result.mergedFiles),
    rules: unique(protectedFiles?.backedUp),
    keptRules: unique(protectedFiles?.keptEdited),
    // Not the lockfile: a dry run cannot know the hashes of files that it does not write
    files: unique(
      replacedFiles?.files
        .filter(({ path }) => path !== LOCKFILE)
        .map(({ path, backup }) => `${path} -> ${backup}`)
    ),
    links: unique(replacedFiles?.links.map(({ path, target }) => `${path} -> ${target}`)),
    preserved: unique([...result.preservedFiles, ...(result.wouldPreserveFiles ?? [])]),
    unchanged: result.unchanged === true,
  };
}

export async function run(project: string, options: Partial<UpdateOptions>): Promise<UpdateResult> {
  let result: UpdateResult | undefined;
  await lab.run(project, async () => {
    result = await update({ targetDir: project, ...options });
  });
  if (!result) throw new Error('no result');
  return result;
}

/** Content and permission bits of everything, folders too, so that nothing goes unnoticed. */
export async function fingerprint(dir: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (path: string): Promise<void> => {
    const { mode, mtimeMs } = await lstat(join(dir, path));
    found.push(`${path} ${mode.toString(8)} ${mtimeMs}`);
    const names = await readdir(join(dir, path)).catch(() => []);
    for (const name of names) await walk(join(path, name));
  };
  await walk('.');
  return found.sort();
}

/**
 * Compare both runs on one project in the state that `changes` make. The real one keeps every copy, as
 * the dry run names them: what the sweep takes out at the end is tested in update-sweep.test.ts.
 */
export async function compare(changes: readonly Change[], options: Partial<UpdateOptions>) {
  const project = await lab.project('installed');
  for (const name of changes) await CHANGES[name]?.(project);
  const parent = dirname(project);
  const [before, prints] = [await contentsBelow(parent), await fingerprint(parent)];
  const outside = (all: string[]): string[] => all.filter((line) => /^(?!project[/ ])/.test(line));

  const preview = await run(project, { ...options, dryRun: true });

  expect(await contentsBelow(parent)).toEqual(before);
  expect(await fingerprint(parent)).toEqual(prints);
  // Not the list of what was shipped: with it, both runs tell the hooks of omcustom from others
  const spy = spyOn(backupSweep, 'sweepBackup').mockRejectedValue(new Error('no sweep'));
  const real = await run(project, options).finally(() => spy.mockRestore());
  // Nothing outside the project is touched: no text, no mode, no time
  expect(outside(await fingerprint(parent))).toEqual(outside(prints));
  // So that the lab can be deleted
  for (const path of ['.', '.claude', '.claude/rules', '.claude/agents', '.claude/skills']) {
    await chmod(join(project, path), 0o755);
  }
  return { project, before, preview, real, after: await contentsBelow(parent) };
}

const COMPONENT_FOLDERS = /^project\/(\.claude\/(rules|agents|skills|hooks|contexts)|guides)\//;

/** The paths outside of the components that changed, but that the preview did not name. */
export function unnamed({ before, after, preview }: Awaited<ReturnType<typeof compare>>): string[] {
  const plan = named(preview);
  const paths = new Set([
    ...plan.rootFiles,
    ...plan.removed,
    ...plan.merged,
    ...[...plan.files, ...plan.links].map((line) => line.split(' -> ')[0] ?? ''),
    // The records of the run
    CONFIG,
    LOCKFILE,
  ]);
  return (
    [...new Set([...before.keys(), ...after.keys()])]
      .filter((path) => before.get(path) !== after.get(path))
      .filter((path) => !COMPONENT_FOLDERS.test(path) && !path.includes('/.omcustom-backup-'))
      .filter((path) => !paths.has(path.replace(/^project\//, '')))
      // Where the links of the lockfile and of the settings lead
      .filter((path) => !(path === 'project/notes.md' && paths.has(LOCKFILE)))
      .filter((path) => !(path === 'project/conf/local.json' && paths.has(LOCAL)))
  );
}
