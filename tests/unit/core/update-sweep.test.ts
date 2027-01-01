/**
 * `update` and the backup folder of its run: after an update of a project that nobody edited there is
 * none, and every text of the user's keeps its copy. The parts are tested in backup-sweep.test.ts and
 * backup-proofs.test.ts.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as backupProofs from '../../../src/core/backup-proofs.js';
import { parseEntryDoc } from '../../../src/core/entry-merger.js';
import { managedEntryHash } from '../../../src/core/lockfile.js';
import * as retiredPaths from '../../../src/core/retired-template-paths.js';
import * as shippedContent from '../../../src/core/shipped-content.js';
import { type UpdateOptions, type UpdateResult, update } from '../../../src/core/updater.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import {
  backupFolders,
  contentsBelow,
  filesBelow,
  LOCKFILE,
  lab,
  put,
  sha256,
  useLossLab,
} from '../../helpers/loss-lab.js';
import { asRoot } from '../../helpers/replaced-files.js';

useLossLab();

const OLD = '# shipped by an older version\n';
const AGENT = '.claude/agents/arch-documenter.md';
const STATUS = '.claude/statusline.sh';
const INDEX = '.claude/rules/index.yaml';

const spies: { mockRestore(): void }[] = [];
beforeEach(async () => {
  // What the lab takes for an older version was shipped by a release here
  const list = await shippedContent.loadShippedContent();
  const withOld = Object.entries(list.files).map(([path, hashes]) => [
    path,
    [...hashes, sha256(OLD)],
  ]);
  spies.push(
    spyOn(shippedContent, 'loadShippedContent').mockResolvedValue({
      ...list,
      files: Object.fromEntries(withOld),
    })
  );
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

async function run(project: string, options: Partial<UpdateOptions> = {}): Promise<UpdateResult> {
  let result: UpdateResult | undefined;
  await lab.run(project, async () => {
    result = await update({ targetDir: project, ...options });
  });
  if (result === undefined) throw new Error('update did not end');
  return result;
}

const regionOf = (text: string): string => {
  const doc = parseEntryDoc(text);
  return doc.kind === 'region' ? doc.managed : '';
};

/** The files in the backup folders of `update`, without the name of the folder */
const kept = async (project: string): Promise<string[]> =>
  (await filesBelow(project))
    .filter((path) => path.startsWith('.omcustom-backup-'))
    .map((path) => path.split('/').slice(1).join('/'));

describe('a project that an older version installed', () => {
  it('has no backup folder after the update when nobody edited it', async () => {
    const project = await lab.project('older');
    const result = await run(project, { hard: true });
    expect(result).toMatchObject({ success: true });
    expect(result.sweepProblem).toBeUndefined();
    expect(await readFile(join(project, AGENT), 'utf-8')).not.toBe(OLD);
    expect(await kept(project)).toEqual([]);
    expect(await backupFolders(project)).toEqual([]);
    expect(result.retiredBackupDir).toBeUndefined();
    expect(result.replacedFiles?.files ?? []).toEqual([]);
  });

  it('keeps the one file that was edited, and names only that', async () => {
    const project = await lab.project('older');
    await writeFile(join(project, STATUS), `${OLD}echo mine\n`);
    const result = await run(project, { hard: true });
    expect(await kept(project)).toEqual(['retired/claude/statusline.sh']);
    const [folder = ''] = await backupFolders(project);
    const copy = join(project, folder, 'retired/claude/statusline.sh');
    expect(await readFile(copy, 'utf-8')).toBe(`${OLD}echo mine\n`);
    expect(result.replacedFiles?.files).toEqual([{ path: STATUS, backup: 'claude/statusline.sh' }]);
  });

  it('keeps an old version that the user put back, against a trusted lockfile', async () => {
    const project = await lab.project('installed');
    await writeFile(join(project, STATUS), OLD);
    await run(project, { hard: true });
    // The status line has no entry in a lockfile, so nobody can tell; an agent has one
    expect(await kept(project)).toEqual([]);

    await writeFile(join(project, AGENT), OLD);
    await run(project, { hard: true, forceOverwriteAll: true });
    expect(await kept(project)).toEqual(['retired/claude/agents/arch-documenter.md']);
  });
});

describe('what the command says', () => {
  const RETIRED = '.claude/skills/rtk-exec';
  const say = async (project: string, options: Partial<UpdateOptions> = {}): Promise<string> => {
    const { failure, output } = await lab.update(options)(project);
    expect(failure).toBeNull();
    return output.join('\n');
  };

  it('a file without a copy is removed, one with a copy is moved, and each is named once', async () => {
    const project = await lab.project('installed');
    await put(project, `${RETIRED}/SKILL.md`, OLD);
    await put(project, `${RETIRED}/scripts/rtk-wrapper.cjs`, 'mine');
    const said = await say(project);
    const [folder = ''] = await backupFolders(project);
    expect(said).toContain('Removed 1 file(s) of the retired RTK feature');
    expect(said).toContain(
      `Moved 1 file(s) of the retired RTK feature to ${join(project, folder)}`
    );
    expect(said).toContain('Copies stay because they are not proven to be as shipped.');
    for (const path of ['SKILL.md', 'scripts/rtk-wrapper.cjs']) {
      expect(said.split(`- ${RETIRED}/${path}`)).toHaveLength(2);
    }
  });

  const LEFTOVER = 'guides/left/over.md';
  /** A project with an unchanged file that no release ships any more */
  async function withLeftover(): Promise<string> {
    const project = await lab.project('installed');
    await put(project, LEFTOVER, OLD);
    const lock = JSON.parse(await readFile(join(project, LOCKFILE), 'utf-8'));
    lock.files[LEFTOVER] = { templateHash: sha256(OLD), size: OLD.length, component: 'guides' };
    await writeFile(join(project, LOCKFILE), JSON.stringify(lock, null, 2));
    spies.push(
      spyOn(retiredPaths, 'loadRetiredTemplatePaths').mockResolvedValue([
        { path: LEFTOVER, sha256: [sha256(OLD)] },
      ])
    );
    const list = await shippedContent.loadShippedContent();
    list.files[LEFTOVER] = [sha256(OLD)];
    return project;
  }

  it.each([
    false,
    true,
  ])('the result points to a folder only for what is there (edit: %p)', async (isEdited) => {
    const project = await withLeftover();
    if (isEdited) await writeFile(join(project, STATUS), 'mine');
    const result = await run(project);
    const [folder] = await backupFolders(project);
    expect(folder === undefined).toBe(!isEdited);
    expect(result.orphanRetirement?.removed).toEqual([LEFTOVER]);
    expect(result.sweptFiles).toEqual([LEFTOVER]);
    expect(result.orphanRetirement?.backupDir).toBeUndefined();
    expect(result.retiredBackupDir).toBe(folder && join(project, folder, 'retired'));
  });

  it.each([
    true,
    false,
  ])('how to restore the rules index is said only while it is there (shipped: %p)', async (isShipped) => {
    const project = await lab.project('installed');
    const older = `${await readFile(join(project, INDEX), 'utf-8')}# older\n`;
    await writeFile(join(project, INDEX), older);
    await unlink(join(project, LOCKFILE));
    const list = await shippedContent.loadShippedContent();
    if (isShipped) list.files[INDEX] = [sha256(older)];
    const result = await run(project, { hard: true });
    expect(result.success).toBe(true);
    const copies = (await kept(project)).filter((path) => path.endsWith('index.yaml'));
    expect(copies).toHaveLength(isShipped ? 0 : 1);
    const said = result.warnings.filter((warning) => warning.includes('To restore it'));
    expect(said).toHaveLength(isShipped ? 0 : 1);
  });

  it('no folder is named when there is none', async () => {
    const project = await lab.project('older');
    await put(project, `${RETIRED}/SKILL.md`, OLD);
    await mkdir(join(project, RETIRED, 'empty'), { recursive: true });
    const said = await say(project, { hard: true });
    expect(await backupFolders(project)).toEqual([]);
    expect(said).toContain('Removed 1 file(s) of the retired RTK feature');
    expect(said).not.toMatch(/omcustom-backup|to a backup/);
  });

  it('an empty retired folder leaves nothing behind either', async () => {
    const project = await lab.project('installed');
    await mkdir(join(project, RETIRED), { recursive: true });
    const said = await say(project);
    expect(await backupFolders(project)).toEqual([]);
    expect(said).toContain('Removed 1 file(s) of the retired RTK feature');
  });

  it('a dry run says what becomes of the copies, once, and only when there are any', async () => {
    const line =
      'copies that hold only what oh-my-customcode shipped or generated are deleted again';
    const older = await say(await lab.project('older'), { hard: true, dryRun: true });
    expect(older.split(line)).toHaveLength(2);
    expect(await say(await lab.project('installed'), { dryRun: true })).not.toContain(line);
  });

  it('the real run names no copy that the dry run did not name', async () => {
    const project = await lab.project('older');
    await writeFile(join(project, STATUS), 'mine');
    const named = ({ replacedFiles, protectedFiles }: UpdateResult): string[] => [
      ...(replacedFiles?.files ?? []).map(({ path }) => path),
      ...(protectedFiles?.backedUp ?? []),
    ];
    const preview = named(await run(project, { hard: true, dryRun: true }));
    const real = named(await run(project, { hard: true }));
    expect(real).toEqual([STATUS]);
    expect(preview).toContain(STATUS);
    expect(preview.length).toBeGreaterThan(real.length);
  });

  it.skipIf(asRoot)('after a failure the copies are said to be unchecked', async () => {
    const project = await lab.project('older');
    await put(project, `${RETIRED}/SKILL.md`, OLD);
    await chmod(join(project, 'guides/agent-eval'), 0o555);
    const { failure, output } = await lab.update({ hard: true })(project);
    expect(failure).toContain('guides');
    const said = output.join('\n');
    expect(said).toContain('Moved 1 file(s) of the retired RTK feature');
    expect(said).toContain('not checked: a part of the run failed.');
  });

  it('with --backup no copy is said to go, and moved files stay because of it', async () => {
    const project = await lab.project('older');
    await put(project, `${RETIRED}/SKILL.md`, OLD);
    const preview = await say(project, { hard: true, dryRun: true, backup: true });
    expect(preview).toContain('Would move 1 file(s) of the retired RTK feature');
    expect(preview).not.toContain('are deleted again');

    const said = await say(project, { hard: true, backup: true });
    expect(said).toContain('Moved 1 file(s) of the retired RTK feature');
    expect(said).toContain('Copies stay because of --backup.');
    expect(said).not.toContain('Removed ');
  });

  it('copies that could not be checked are named with the reason', async () => {
    const project = await lab.project('older');
    await put(project, `${RETIRED}/SKILL.md`, OLD);
    spies.push(
      spyOn(shippedContent, 'loadShippedContent').mockRejectedValue(new Error('damaged list'))
    );
    const said = await say(project, { hard: true });
    expect(said).toContain('Moved 1 file(s) of the retired RTK feature');
    // No part of the run failed
    expect(said).not.toContain('Copies stay because');
    const [folder = ''] = await backupFolders(project);
    expect(said).toContain(`The copies in ${join(project, folder)}`);
    expect(said).toContain('all of them stay: damaged list');
  });
});

describe('the region of CLAUDE.md', () => {
  const git = (project: string, ...args: string[]): void => {
    execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], {
      cwd: project,
      env: {
        ...envWithoutGit({ pinConfig: true }),
        GIT_AUTHOR_NAME: 'Lab',
        GIT_AUTHOR_EMAIL: 'lab@example.invalid',
        GIT_COMMITTER_NAME: 'Lab',
        GIT_COMMITTER_EMAIL: 'lab@example.invalid',
      },
      stdio: 'pipe',
    });
  };
  const doc = (project: string): Promise<string> => readFile(join(project, 'CLAUDE.md'), 'utf-8');
  const recorded = async (project: string): Promise<unknown> =>
    JSON.parse(await readFile(join(project, LOCKFILE), 'utf-8')).managedEntryHash;
  const repository = async (): Promise<string> => {
    const project = await lab.project('installed');
    git(project, 'init', '-q', '-b', 'main');
    git(project, 'commit', '-q', '--allow-empty', '-m', 'first');
    return project;
  };

  it('init records it, and each change of the branches leaves no folder', async () => {
    const project = await repository();
    expect(await recorded(project)).toMatch(/^[a-f0-9]{64}$/);
    const seen = new Set([await recorded(project)]);
    const steps = [
      () => undefined,
      () => git(project, 'branch', 'feature/x'),
      () => git(project, 'branch', '-D', 'feature/x'),
      () => git(project, 'branch', 'develop'),
      () => git(project, 'branch', 'release/1'),
      () => git(project, 'branch', '-D', 'release/1'),
    ];
    for (const step of steps) {
      step();
      const before = await doc(project);
      await run(project, { hard: true });
      expect(await doc(project)).not.toBe(before);
      expect(await recorded(project)).toBe(managedEntryHash(regionOf(await doc(project))));
      seen.add(await recorded(project));
      expect(await backupFolders(project)).toEqual([]);
      const files = await contentsBelow(project);
      expect((await run(project, { hard: true })).unchanged).toBe(true);
      expect(await contentsBelow(project)).toEqual(files);
    }
    // Some steps lead back to what was there before
    expect(seen.size).toBe(4);
  });

  it.each<[string, (project: string) => Promise<void>]>([
    [
      'the record is of an earlier region, as after a kill',
      async (project) => {
        const at = join(project, LOCKFILE);
        const lock = JSON.parse(await readFile(at, 'utf-8'));
        await writeFile(
          at,
          JSON.stringify({ ...lock, managedEntryHash: sha256('older') }, null, 2)
        );
      },
    ],
    [
      'the counts change in a run that copies nothing',
      (project) => put(project, '.claude/skills/rtk-exec/SKILL.md', OLD),
    ],
  ])('is recorded again when %s', async (_name, prepare) => {
    const project = await repository();
    await run(project, { hard: true });
    await prepare(project);

    const preview = await contentsBelow(project);
    await run(project, { hard: true, dryRun: true });
    expect(await contentsBelow(project)).toEqual(preview);
    const result = await run(project, { hard: true });

    expect(result.updatedComponents).toEqual([]);
    expect(result.unchanged).not.toBe(true);
    expect(await recorded(project)).toBe(managedEntryHash(regionOf(await doc(project))));
    expect(await backupFolders(project)).toEqual([]);
    const files = await contentsBelow(project);
    expect((await run(project, { hard: true })).unchanged).toBe(true);
    expect(await contentsBelow(project)).toEqual(files);
  });

  it('an edit in it stays as a copy, also when a run was between', async () => {
    const project = await repository();
    await run(project, { hard: true });
    const record = await recorded(project);
    const edited = (await doc(project)).replace(
      '<!-- omcustom:end -->',
      'my words\n<!-- omcustom:end -->'
    );
    await writeFile(join(project, 'CLAUDE.md'), edited);
    // A run of a component does not touch the document: the record must not follow the edit
    await writeFile(join(project, AGENT), 'mine');
    await run(project, { components: ['agents'], force: true });
    expect(await recorded(project)).toBe(record);
    await run(project, { hard: true });
    expect(await doc(project)).not.toContain('my words');
    const texts = [...(await contentsBelow(project)).entries()];
    expect(texts.filter(([, text]) => text.includes('my words')).map(([path]) => path)).toEqual([
      expect.stringMatching(/^\.omcustom-backup-.*CLAUDE\.md\.backup$/),
    ]);
  });
});

describe('a run that copies nothing', () => {
  it('sweeps too, and knows the lockfile from before the run', async () => {
    const project = await lab.project('installed');
    const before = JSON.parse(await readFile(join(project, LOCKFILE), 'utf-8'));
    const script = '.claude/skills/rtk-exec/scripts/rtk-wrapper.cjs';
    await put(project, script, 'mine');
    await put(project, '.claude/skills/rtk-exec/SKILL.md', OLD);
    // An entry that this very run takes out of the lockfile
    before.files[script] = { templateHash: sha256('x'), size: 1, component: 'skills' };
    await writeFile(join(project, LOCKFILE), JSON.stringify(before, null, 2));
    const seen: unknown[] = [];
    const { provesOurs } = backupProofs;
    spies.push(
      spyOn(backupProofs, 'provesOurs').mockImplementation((path, bytes, context) => {
        seen.push(context.before);
        return provesOurs(path, bytes, context);
      })
    );

    const result = await run(project);

    expect(result.updatedComponents).toEqual([]);
    expect(seen.length).toBeGreaterThanOrEqual(3);
    for (const lockfile of seen) expect(lockfile).toEqual(before);
    expect(before.recordsShipped).toBe(true);
    const after = JSON.parse(await readFile(join(project, LOCKFILE), 'utf-8'));
    expect(Object.keys(after.files)).not.toContain(script);
    expect(after.managedEntryHash).toBe(before.managedEntryHash);
    expect(after.managedEntryHash).toMatch(/^[a-f0-9]{64}$/);
    // The edited script stays; the shipped file and the old lockfile are gone
    expect(await kept(project)).toEqual(['retired/claude/skills/rtk-exec/scripts/rtk-wrapper.cjs']);
  });
});

describe('the sweep does not start', () => {
  const edit = async (): Promise<string> => lab.project('older');

  it('on a dry run: the project is as it was', async () => {
    const project = await edit();
    const before = await contentsBelow(project);
    const result = await run(project, { hard: true, dryRun: true });
    expect(result.sweepProblem).toBeUndefined();
    expect(await contentsBelow(project)).toEqual(before);
  });

  it.skipIf(asRoot)('after a failure, whatever part failed', async () => {
    const project = await edit();
    await chmod(join(project, 'guides/agent-eval'), 0o555);
    const result = await run(project, { hard: true });
    expect(result.failedComponents).toEqual(['guides']);
    expect(await kept(project)).toContain('retired/claude/statusline.sh');
  });

  it('when the user asks for a backup', async () => {
    const project = await edit();
    await run(project, { hard: true, backup: true });
    expect((await backupFolders(project)).length).toBeGreaterThan(0);
    expect(await kept(project)).toContain(`retired/${LOCKFILE.slice(1)}`);
  });

  it('when the list is damaged: everything stays, and the update is no failure', async () => {
    const project = await edit();
    spies.push(
      spyOn(shippedContent, 'loadShippedContent').mockRejectedValue(new Error('damaged list'))
    );
    const result = await run(project, { hard: true });
    expect(result).toMatchObject({ success: true, sweepProblem: 'damaged list' });
    expect(result.failedRepairs).toBeUndefined();
    expect(await kept(project)).toContain(`retired/${LOCKFILE.slice(1)}`);
    expect(result.replacedFiles?.files.length).toBe((await kept(project)).length);
  });
});
