/**
 * Whether a called file of the project counts depends on whether the update will replace it (#2153). The
 * plan, the dry run and `doctor` have one answer to that, and the real run does what they say.
 */

import { beforeAll, describe, expect, it, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import {
  appendFile,
  chmod,
  cp,
  lstat,
  mkdir,
  readFile,
  rename,
  symlink,
  unlink,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { checkOrphans } from '../../../src/cli/doctor.js';
import { loadConfig, type OmccConfig, saveConfig } from '../../../src/core/config.js';
import { readLockfile } from '../../../src/core/lockfile.js';
import type { UpdateOptions, UpdateResult } from '../../../src/core/updater.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import {
  asRoot,
  editJson,
  fingerprint,
  INDEX,
  LOCAL,
  RULE,
  run,
  SKILL,
  STATUSLINE,
} from '../../helpers/dry-run-plan.js';
import { putLockfile } from '../../helpers/lockfile-file.js';
import { lab, put, sha256, useLossLab } from '../../helpers/loss-lab.js';

useLossLab();

const UNIT = '.claude/skills/kotlin-best-practices';
const FILE = `${UNIT}/SKILL.md`;
const SCRIPTS = '.claude/hooks/scripts';
const SCRIPT = `${SCRIPTS}/audit-log.sh`;
const OTHER = `${SCRIPTS}/stuck-detector.sh`;
const AGENT = '.claude/agents/be-django-expert.md';

/** An installation that still has one unchanged, recorded skill of v2.0.51 */
let base: string;

beforeAll(async () => {
  const shipped = join(import.meta.dir, '../../fixtures/retired/skills-v2.0.51.json.gz');
  const content = JSON.parse(gunzipSync(await readFile(shipped)).toString())[FILE] as string;
  base = join(lab.root, 'with-retired');
  await cp(lab.installed, base, { recursive: true });
  await put(base, FILE, content);
  const lock = await readLockfile(base);
  if (lock === null) throw new Error('no lockfile');
  lock.files[FILE] = {
    component: 'skills',
    templateHash: sha256(content),
    size: Buffer.byteLength(content),
  };
  await putLockfile(base, lock);
}, 60_000);

/** A project with a hook of the user's that reads `path`, which names the retired skill. */
async function calling(path: string): Promise<string> {
  const project = await lab.copyOf(base);
  await mkdir(dirname(join(project, path)), { recursive: true });
  await appendFile(join(project, path), `\n# ${UNIT}\n`);
  await callIn(project, path);
  return project;
}

/** Put a hook of the user's into the settings that reads `path`. */
const callIn = (project: string, path: string): Promise<void> =>
  editJson(project, LOCAL, (settings) => {
    const { hooks } = settings as unknown as { hooks: Record<string, unknown[]> };
    hooks.MyEvent = [{ hooks: [{ type: 'command', command: `cat ${path}` }] }];
  });

async function configure(project: string, change: (config: OmccConfig) => void): Promise<void> {
  const config = await loadConfig(project);
  change(config);
  await saveConfig(project, config);
}

const isOld = (config: OmccConfig): void => {
  config.version = '2.0.51';
  config.componentVersions = Object.fromEntries(
    config.installedComponents.map((name) => [name, '2.0.51'])
  );
};

const verdictOf = ({ orphanRetirement: orphans, failedRepairs }: UpdateResult): string => {
  const failure = failedRepairs?.find((line) => line.startsWith(UNIT));
  if (failure !== undefined) return `failed: ${failure}`;
  const gone = [...(orphans?.removed ?? []), ...(orphans?.wouldRemove ?? [])];
  return gone.includes(FILE) ? 'goes' : 'stays';
};

async function doctorSays(project: string): Promise<string> {
  const lines = (await checkOrphans(project))?.details ?? [];
  const line = lines.find((text) => text.includes(UNIT)) ?? 'nothing';
  return line.includes('removes it') ? 'goes' : line.startsWith('Kept') ? 'stays' : line;
}

const preserve = (entry: string) => (project: string) =>
  configure(project, (config) => {
    config.preserveFiles = [entry];
  });
const nothing = async (): Promise<void> => undefined;

type Case = [name: string, path: string, change: (project: string) => Promise<void>, says: string];

const CASES: Case[] = [
  ['an edited rule that the update keeps, up to date', RULE, nothing, 'stays'],
  ['the same in an upgrade', RULE, (project) => configure(project, isOld), 'stays'],
  ['an edited script', SCRIPT, nothing, 'goes'],
  ['an edited script in an upgrade', SCRIPT, (project) => configure(project, isOld), 'goes'],
  ['one that is preserved by its path', SCRIPT, preserve(SCRIPT), 'stays'],
  ['one that a pattern names', SCRIPT, preserve('.claude/hooks/scripts/*.sh'), 'stays'],
  ['one in other letters', SCRIPT, preserve('.claude/Hooks/scripts/audit-log.sh'), 'stays'],
  [
    'an edited agent outside of the domain, which is there and so is updated',
    AGENT,
    (project) =>
      configure(project, (config) => {
        config.domain = 'frontend';
      }),
    'goes',
  ],
  ['the rules index, which is merged', INDEX, nothing, 'stays'],
  ['the edited status line', STATUSLINE, nothing, 'goes'],
  [
    'a link to a file of the user',
    SCRIPT,
    async (project) => {
      await cp(join(project, SCRIPT), join(project, 'mine.sh'));
      await unlink(join(project, SCRIPT));
      await symlink('../../../mine.sh', join(project, SCRIPT));
    },
    'stays',
  ],
  [
    'a link that leads out of the project, which gives way',
    SCRIPT,
    async (project) => {
      const outside = join(dirname(project), 'outside.sh');
      await cp(join(project, SCRIPT), outside);
      await unlink(join(project, SCRIPT));
      await symlink(outside, join(project, SCRIPT));
    },
    'goes',
  ],
  ['a file with the name of a packaged one that is never copied', 'index.yaml', nothing, 'stays'],
  ...[
    'README.md',
    'CLAUDE.md.en',
    'CLAUDE.md.ko',
    'manifest.json',
    'deprecated-files.json',
    'retired-hooks.json',
    'retired-template-paths.json',
    'shipped-content.json',
    'tests/tsconfig.json',
    '.claude/profiles/minimal.json',
    '.claude/config/required-plugins.json',
    '.claude/output-styles/korean-engineer.md',
  ].map((path): Case => [`${path}, which the package has for itself`, path, nothing, 'stays']),
  ['the edited schemas', '.claude/schemas/tool-inputs.json', nothing, 'goes'],
  [
    'a link to another file of omcustom, which is not written through',
    SCRIPT,
    async (project) => {
      await cp(join(project, SCRIPT), join(project, OTHER));
      await unlink(join(project, SCRIPT));
      await symlink('stuck-detector.sh', join(project, SCRIPT));
    },
    'stays',
  ],
  [
    'a folder that is a link out of the project',
    SCRIPT,
    async (project) => {
      const outside = join(dirname(project), 'scripts');
      await rename(join(project, SCRIPTS), outside);
      await symlink(outside, join(project, SCRIPTS));
    },
    'stays',
  ],
];

/** The three answers on one project, and whether the skill is there afterwards. */
async function expectAll(project: string, says: string): Promise<void> {
  const before = [
    await doctorSays(project),
    verdictOf(await run(project, { dryRun: true })),
    verdictOf(await run(project, {})),
  ];
  expect(before).toEqual([says, says, says]);
  const isThere = await lstat(join(project, FILE)).then(
    () => true,
    () => false
  );
  expect(isThere).toBe(says === 'stays');
}

it.each(CASES)('%s: doctor, the dry run and the run agree', async (_name, path, change, says) => {
  const project = await calling(path);
  await change(project);
  await expectAll(project, says);
});

describe.skipIf(asRoot)('what the update cannot replace counts', () => {
  it.each([
    ['a read-only script', SCRIPT, SCRIPT, 0o444],
    ['a script in a read-only folder', SCRIPT, SCRIPTS, 0o555],
    ['a read-only status line', STATUSLINE, STATUSLINE, 0o444],
  ])('%s', async (_name, path, locked, mode) => {
    const project = await calling(path);
    await chmod(join(project, locked), mode);
    try {
      await expectAll(project, 'stays');
    } finally {
      await chmod(join(project, locked), 0o755);
    }
  });
});

/** Give a file another name, by way of a third one: some file systems take both for the same. */
async function renameTo(project: string, path: string, name: string): Promise<void> {
  await rename(join(project, path), join(project, `${path}.aside`));
  await rename(join(project, `${path}.aside`), join(project, name));
}

// Where case is ignored, the copy finds the file under the packaged name; elsewhere it is the user's
it.each([
  ['an edited rule', RULE, RULE.replace('MUST', 'must')],
  ['an edited script', SCRIPT, SCRIPT.replace('audit', 'Audit')],
])('%s in other letters counts', async (_name, path, other) => {
  const project = await calling(path);
  await renameTo(project, path, other);
  await callIn(project, other);
  await expectAll(project, 'stays');
});

it('nothing of this is written by asking', async () => {
  const project = await calling(SCRIPT);
  const before = await fingerprint(project);
  expect(await doctorSays(project)).toBe('goes');
  expect(await fingerprint(project)).toEqual(before);
});

it('the package is asked once for a name, not again before each move', async () => {
  const agents = dirname(resolveTemplatePath(AGENT));
  const listings = async (project: string): Promise<number> => {
    const spy = spyOn(fsp, 'readdir');
    try {
      expect(verdictOf(await run(project, { dryRun: true }))).toBe('goes');
      return spy.mock.calls.filter(([folder]) => folder === agents).length;
    } finally {
      spy.mockRestore();
    }
  };
  // Other steps list this folder of the package, too: the same edited agent, but no hook reads it
  const notCalled = await calling(AGENT);
  await callIn(notCalled, 'nothing.sh');
  const others = await listings(notCalled);
  expect(await listings(await calling(AGENT))).toBe(others + 1);
});

it('a package folder that cannot be looked up: the script counts as not replaced', async () => {
  const project = await calling(SCRIPT);
  const folder = dirname(resolveTemplatePath(SCRIPT));
  const original = fsp.realpath;
  const spy = spyOn(fsp, 'realpath').mockImplementation((async (path: string) => {
    if (path === folder) throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
    return original(path);
  }) as typeof fsp.realpath);
  try {
    // The notice is about the way, not about a file of the user
    const line = (await checkOrphans(project))?.details?.find((text) => text.includes(UNIT));
    expect(line).toContain(`still named in ${SCRIPT}`);
    expect(line).not.toContain('cannot be read');
    await expectAll(project, 'stays');
  } finally {
    spy.mockRestore();
  }
});

it.each<[string, string, Partial<UpdateOptions>, string]>([
  ['only the skills', SCRIPT, { components: ['skills'] }, 'stays'],
  ['--force-overwrite-all', RULE, { forceOverwriteAll: true }, 'goes'],
])('%s: the dry run and the run agree', async (_name, path, options, says) => {
  const project = await calling(path);
  const dry = verdictOf(await run(project, { ...options, dryRun: true }));
  expect([dry, verdictOf(await run(project, options))]).toEqual([says, says]);
});

it('--force-overwrite-all does not replace what a custom component covers', async () => {
  const project = await calling(SCRIPT);
  await configure(project, (config) => {
    config.customComponents = [{ type: 'hook', name: 'mine', path: SCRIPT, managed: false }];
  });
  const options = { forceOverwriteAll: true };
  const dry = verdictOf(await run(project, { ...options, dryRun: true }));
  expect([dry, verdictOf(await run(project, options))]).toEqual(['stays', 'stays']);
});

it('--force-overwrite-all: nor when its folder has other letters on disk', async () => {
  const project = await calling(SKILL);
  await configure(project, (config) => {
    config.customComponents = [{ type: 'skill', name: 'mine', path: SKILL, managed: false }];
  });
  await renameTo(project, dirname(SKILL), dirname(SKILL).replace('dev', 'Dev'));
  await callIn(project, SKILL.replace('dev', 'Dev'));
  const options = { forceOverwriteAll: true };
  const dry = verdictOf(await run(project, { ...options, dryRun: true }));
  expect([dry, verdictOf(await run(project, options))]).toEqual(['stays', 'stays']);
});

it('a script that a pattern names keeps the skill for one run: the update replaces it all the same', async () => {
  const project = await calling(SCRIPT);
  await preserve('.claude/hooks/scripts/*.sh')(project);
  expect(verdictOf(await run(project, {}))).toBe('stays');
  expect(await doctorSays(project)).toBe('goes');
  expect(verdictOf(await run(project, {}))).toBe('goes');
});
