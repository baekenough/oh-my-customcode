/**
 * Every command, on a disk where macOS deletes a `._X` together with `X`: whatever name it makes,
 * replaces, moves or removes, a text of the user beside it is still there afterwards.
 */

import { describe, expect, it, onTestFinished, spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { initCommand } from '../../../src/cli/init.js';
import { updateCommand } from '../../../src/cli/update.js';
import { findRoots, InitTransaction } from '../../../src/core/init-rollback.js';
import { install } from '../../../src/core/installer.js';
import { registerProject } from '../../../src/core/registry.js';
import * as retiredPaths from '../../../src/core/retired-template-paths.js';
import { leaveNote } from '../../../src/core/run-backup.js';
import * as shippedContent from '../../../src/core/shipped-content.js';
import { exportSnapshot } from '../../../src/core/sync.js';
import {
  KNOWN_ID,
  KNOWN_PART,
  type Scenario,
  textBesideEveryName,
  type World,
} from '../../helpers/beside-every-name.js';
import { LOCKFILE, lab, put, sha256, useLossLab } from '../../helpers/loss-lab.js';
import { pidSpace } from '../../helpers/pid-space.js';

useLossLab();
const SLOW_TEST_MS = 120_000;

const RETIRED = '.claude/skills/no-longer-there/SKILL.md';
/** A skill that an older version installed, and this one does not */
async function withRetired({ project }: World): Promise<void> {
  const text = 'shipped once';
  await put(project, RETIRED, text);
  const list = await shippedContent.loadShippedContent();
  const files = { ...list.files, [RETIRED]: [sha256(text)] };
  const spies = [
    spyOn(shippedContent, 'loadShippedContent').mockResolvedValue({ ...list, files }),
    spyOn(retiredPaths, 'loadRetiredTemplatePaths').mockResolvedValue([
      { path: RETIRED, sha256: [sha256(text)] },
    ]),
  ];
  onTestFinished(() => {
    for (const spy of spies) spy.mockRestore();
  });
  const lockfile = JSON.parse(await readFile(join(project, LOCKFILE), 'utf-8'));
  const entry = { templateHash: sha256(text), size: text.length, component: 'skills' };
  lockfile.files[RETIRED] = entry;
  await writeFile(join(project, LOCKFILE), JSON.stringify(lockfile));
}

/** What a run left of its lock that ended long ago */
function lockOfDeadRun(): string {
  const { pid } = spawnSync('true');
  const times = { processStart: '', startedAt: '2026-01-01T00:00:00.000Z' };
  const run = { schemaVersion: 1, runId: KNOWN_ID, pid, host: hostname(), space: pidSpace() };
  return JSON.stringify({ ...run, ...times, command: 'update' });
}

const left = (name: string, end: string): string => `${name}.omcustom-99999-${KNOWN_PART}.${end}`;

/** A project where `update` was killed while `CLAUDE.md` had no name */
async function killedUpdate({ project }: World): Promise<void> {
  await rename(join(project, 'CLAUDE.md'), join(project, left('CLAUDE.md', 'aside')));
  const backup = join(project, '.omcustom-backup-earlier');
  await mkdir(backup);
  const places: [string, string] = [left('CLAUDE.md', 'aside'), left('CLAUDE.md', 'original')];
  await leaveNote(backup, { kind: 'moved', file: 'CLAUDE.md', places });
  await put(project, left('.claude/agents/arch-documenter.md', 'tmp'), 'half');
  await put(project, left(LOCKFILE, 'tmp'), 'half');
  for (const name of ['.omcustom-lock', `.omcustom-lock.${KNOWN_ID}.tmp`]) {
    await put(project, name, lockOfDeadRun());
  }
}

/** A project where `init` was killed after it had moved the old one away, and had begun the new one */
async function killedInit({ project }: World): Promise<void> {
  const roots = await findRoots(project);
  const transaction = await InitTransaction.begin(project, '.claude-backup-', roots);
  await transaction.moveAway();
  await put(project, 'guides/new/README.md', 'new');
  await put(project, 'CLAUDE.md', 'new');
}

/** The same, when a rollback had put everything back, and only the marker was there */
async function killedRollback({ project }: World): Promise<void> {
  await InitTransaction.begin(project, '.claude-backup-', await findRoots(project));
  const marker = join(project, '.omcustom-init-unfinished.json');
  const old = JSON.parse(await readFile(marker, 'utf-8'));
  for (const root of old.roots) root.back = true;
  await writeFile(marker, JSON.stringify(old));
}

const broken = async ({ project }: World): Promise<void> => {
  for (const folder of ['contexts', 'hooks']) {
    await rm(join(project, '.claude', folder), { recursive: true });
  }
  await symlink('nowhere', join(project, '.claude/agents/gone.md'));
};
/** Instruction files below the folders, one of them a link: in a backup they get other names */
const nested = async ({ project }: World): Promise<void> => {
  await put(project, 'guides/custom/AGENTS.md', 'mine');
  await symlink('AGENTS.md', join(project, 'guides/custom/CLAUDE.md'));
};
const init =
  (options: Parameters<typeof initCommand>[0] = {}) =>
  ({ project }: World) =>
    lab.run(project, async () => void (await initCommand({ yes: true, lang: 'en', ...options })));
const exportTo =
  (force: boolean) =>
  ({ root, project }: World) =>
    lab.run(project, async () => {
      await exportSnapshot(project, join(root, 'export/snapshot'), { force });
    });
const earlierExport = async (world: World): Promise<void> => {
  await exportTo(false)(world);
  const snapshot = join(world.root, 'export/snapshot');
  await put(snapshot, '.claude/rules/MUST-safety.md', 'other');
  await put(snapshot, `.omcustom-lock.${KNOWN_ID}.tmp`, lockOfDeadRun());
  await put(snapshot, '.omcustom-lock', lockOfDeadRun());
};

const SCENARIOS: Record<string, Scenario> = {
  'update --hard': {
    state: 'older',
    prepare: withRetired,
    run: ({ project }) => lab.update({ hard: true })(project),
  },
  'update --hard, over the same version': {
    run: ({ project }) => lab.update({ hard: true })(project),
  },
  'update --backup': {
    state: 'older',
    prepare: nested,
    run: ({ project }) => lab.update({ backup: true })(project),
  },
  'update --all': {
    state: 'older',
    prepare: async ({ project }) => void (await registerProject(project, '0.0.1')),
    run: ({ project }) =>
      lab.run(project, () => updateCommand({ all: true, hard: true, skipSelf: true })),
  },
  'update after a kill': {
    state: 'older',
    prepare: killedUpdate,
    run: ({ project }) => lab.update()(project),
  },
  'init in an empty folder': { state: 'empty', run: init() },
  'an installation into a folder that is not there': {
    state: 'empty',
    run: ({ root, project }) =>
      lab.run(project, async () => {
        await install({ targetDir: join(root, 'new/project') });
      }),
  },
  'init --force over an installation': { prepare: nested, run: init({ force: true }) },
  'init after a kill': { prepare: killedInit, run: init() },
  'init --rollback': { prepare: killedInit, run: init({ rollback: true }) },
  'init --rollback, when only the marker is left': {
    prepare: killedRollback,
    run: init({ rollback: true }),
  },
  'init --from-snapshot': { state: 'empty', run: ({ project }) => lab.snapshot(project) },
  'init --from-snapshot over an installation': { run: ({ project }) => lab.snapshot(project) },
  'sync --export': { run: exportTo(false) },
  'sync --export --force over an earlier one': { prepare: earlierExport, run: exportTo(true) },
  'doctor --fix': { prepare: broken, run: ({ project }) => lab.doctorFix(project) },
};

/** Some of the names, so that nobody can take a loop for a proof that came to nothing */
const NAMES: Record<string, string[]> = {
  'update --hard': [
    'project/.claude/skills/no-longer-there',
    'project/.claude/agents/arch-documenter.md',
    'project/.omcustom.lock.json',
    'registry',
  ],
  'update --backup': ['project/guides/custom/AGENTS.md', 'project/guides/custom/CLAUDE.md.backup'],
  'update after a kill': [
    'project/CLAUDE.md',
    `project/${left('.claude/agents/arch-documenter.md', 'tmp')}`,
    `project/.omcustom-lock.after-${KNOWN_ID}`,
  ],
  'an installation into a folder that is not there': ['new'],
  'init --force over an installation': ['project/guides/custom/CLAUDE.md.backup', 'project/guides'],
  'init after a kill': ['project/.omcustom-init-unfinished.json', 'project/CLAUDE.md'],
  'init --rollback': ['project/guides', 'project/.claude', 'project/.omcustomrc.json'],
  'sync --export': ['export'],
  'sync --export --force over an earlier one': [
    `export/snapshot/.omcustom-lock.${KNOWN_ID}.tmp`,
    'export/snapshot/.claude/rules/MUST-safety.md',
  ],
  'doctor --fix': ['project/.claude/contexts', 'project/.claude/hooks'],
};

describe('a text beside each name that a command changes is still there', () => {
  it.each(Object.entries(SCENARIOS))(
    '%s',
    async (name, scenario) => {
      const { lost, tried } = await textBesideEveryName(scenario);
      expect(lost).toEqual([]);
      expect(tried).toEqual(expect.arrayContaining(NAMES[name] ?? ['project/.omcustom-lock']));
    },
    SLOW_TEST_MS
  );
});
