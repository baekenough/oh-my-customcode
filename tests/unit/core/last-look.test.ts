/**
 * Before `update` moves a file or folder away, it looks at the disk once more: what calls it, and what
 * the preserve settings say. Also the messages about settings files that were not written.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import { chmod, lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { reportProjectUpdateResult } from '../../../src/cli/update.js';
import * as retiredLists from '../../../src/core/retired-template-paths.js';
import { type UpdateOptions, update } from '../../../src/core/updater.js';
import { i18n } from '../../../src/i18n/index.js';
import { lab, put, sha256, useLossLab } from '../../helpers/loss-lab.js';

useLossLab();

const SHARED = '.claude/settings.json';
const LOCAL = '.claude/settings.local.json';
const CONFIG = '.omcustomrc.json';
const LOCKFILE = '.omcustom.lock.json';
const MANIFEST = '.omcustom-customizations.json';
const RTK = '.claude/skills/rtk-exec';
const MAUVE = '.claude/skills/mauve';
const AGAIN = 'Run the command again';
const SHIPPED = 'echo shipped once\n';
const rtkHook = {
  hooks: {
    PreToolUse: [
      {
        matcher: 'Bash',
        hooks: [{ type: 'command', command: 'bash .claude/hooks/scripts/rtk-intercept.sh' }],
      },
    ],
  },
};
const statusLine = (command: string) => ({ statusLine: { type: 'command', command } });
const json = async (project: string, path: string) =>
  JSON.parse(await readFile(join(project, path), 'utf-8'));
const exists = (project: string, path: string): Promise<boolean> =>
  lstat(join(project, path)).then(
    () => true,
    () => false
  );

let spies: { mockRestore(): void }[] = [];
beforeEach(() => {
  const list = [{ path: `${MAUVE}/run.sh`, sha256: [sha256(SHIPPED)] }];
  spies = [spyOn(retiredLists, 'loadRetiredTemplatePaths').mockResolvedValue(list)];
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
});

/** An installed project with a skill that was shipped once */
async function withSkill(records: 'recorded' | 'no records' = 'recorded'): Promise<string> {
  const project = await lab.project('installed');
  await put(project, `${MAUVE}/run.sh`, SHIPPED);
  const lock = await json(project, LOCKFILE);
  const entry = { templateHash: sha256(SHIPPED), size: SHIPPED.length, component: 'skills' };
  const files = records === 'recorded' ? { ...lock.files, [`${MAUVE}/run.sh`]: entry } : {};
  await put(project, LOCKFILE, JSON.stringify({ ...lock, files }));
  return project;
}

const run = (project: string, options: Partial<UpdateOptions> = {}) =>
  update({ targetDir: project, ...options });

/** Do `edit` right before `path` gets its new content */
function beforeReplacing(project: string, path: string, edit: () => Promise<void>): () => boolean {
  const original = fsp.rename;
  let isDone = false;
  spies.push(
    spyOn(fsp, 'rename').mockImplementation((async (from: string, to: string) => {
      if (!isDone && to === join(project, path)) {
        isDone = true;
        await edit();
      }
      return original(from, to);
    }) as typeof fsp.rename)
  );
  return () => isDone;
}

describe('a unit stays when the disk says something else than the plan', () => {
  it('settings.json calls it since it was written', async () => {
    const project = await lab.project('installed');
    await put(project, `${RTK}/run.sh`, 'echo rtk\n');
    await put(project, SHARED, JSON.stringify(rtkHook));
    await put(project, LOCAL, JSON.stringify({ ...(await json(project, LOCAL)), ...rtkHook }));
    const isDone = beforeReplacing(project, LOCAL, async () => {
      const now = await json(project, SHARED);
      await put(project, SHARED, JSON.stringify({ ...now, ...statusLine(`bash ${RTK}/run.sh`) }));
    });

    const result = await run(project);

    expect(isDone()).toBe(true);
    expect(await exists(project, `${RTK}/run.sh`)).toBe(true);
    expect(result.failedRepairs?.join('\n')).toContain(AGAIN);
    expect(result.failedRepairs?.join('\n')).toContain(RTK);
    // The next run has nothing against it, and says why it stays
    const next = await run(project);
    expect(next.failedRepairs).toBeUndefined();
    expect(await exists(project, `${RTK}/run.sh`)).toBe(true);
  });

  it('a shipped hook of an older version is there again: its script stays, and README.md keeps nothing', async () => {
    const project = await withSkill();
    const fixtures = join(import.meta.dir, '../../fixtures/retired');
    const script = '.claude/hooks/scripts/cost-cap-advisor.sh';
    const content = await readFile(join(fixtures, 'cost-cap-advisor-v2.0.50.sh'), 'utf-8');
    const rows = JSON.parse(await readFile(join(fixtures, 'retired-script-hooks.json'), 'utf-8'));
    const row = rows.find(
      (one: { tag: string; script: string }) => one.tag === 'v2.0.50' && one.script === script
    );
    await put(project, script, content);
    const lock = await json(project, LOCKFILE);
    const entry = { templateHash: sha256(content), size: content.length, component: 'hooks' };
    await put(
      project,
      LOCKFILE,
      JSON.stringify({ ...lock, files: { ...lock.files, [script]: entry } })
    );
    spies.push(
      spyOn(retiredLists, 'loadRetiredTemplatePaths').mockResolvedValue([
        { path: script, sha256: [sha256(content)] },
        { path: `${MAUVE}/run.sh`, sha256: [sha256(SHIPPED)] },
      ])
    );
    await put(project, 'README.md', '- .claude/*\n');
    // So that the local settings are written, and the other ones can change after that
    const local = await json(project, LOCAL);
    local.hooks.PreToolUse.push(...rtkHook.hooks.PreToolUse);
    await put(project, LOCAL, JSON.stringify(local));
    const isDone = beforeReplacing(project, LOCAL, () =>
      put(project, SHARED, JSON.stringify({ hooks: { [row.event]: [row.group] } }))
    );

    const result = await run(project);

    expect(isDone()).toBe(true);
    expect(await exists(project, script)).toBe(true);
    expect(result.failedRepairs).toEqual([
      expect.stringContaining(`${script}: still named in ${SHARED}`),
    ]);
    expect(await exists(project, MAUVE)).toBe(false);
  });

  type Change = (project: string) => Promise<void>;
  const preserve = async (project: string, path: string, content: object): Promise<void> =>
    writeFile(join(project, path), JSON.stringify(content));
  it.each<[string, Change]>([
    [
      'the config preserves it since the question',
      async (project) =>
        preserve(project, CONFIG, { ...(await json(project, CONFIG)), preserveFiles: [MAUVE] }),
    ],
    [
      'the list of the customizations names it since the question',
      (project) =>
        preserve(project, MANIFEST, { modifiedFiles: [], preserveFiles: [`${MAUVE}/run.sh`] }),
    ],
    ['the config cannot be read any more', (project) => put(project, CONFIG, '{ broken')],
    [
      'a script that settings.json calls names it since the question',
      (project) => put(project, 'tools/desk.sh', `bash ${MAUVE}/run.sh\n`),
    ],
  ])('%s', async (_name, change) => {
    const project = await withSkill();
    await put(project, 'tools/desk.sh', 'echo\n');
    await put(project, SHARED, JSON.stringify(statusLine('bash tools/desk.sh')));
    let asked = 0;
    const result = await run(project, {
      confirmOrphanRemoval: async () => {
        asked++;
        await change(project);
        return true;
      },
    });
    expect(asked).toBe(1);
    expect(await exists(project, `${MAUVE}/run.sh`)).toBe(true);
    const unit = result.failedRepairs?.filter((line) => line.startsWith(MAUVE));
    expect(unit).toEqual([expect.stringContaining(AGAIN)]);
  });

  it('every unit is looked at for itself', async () => {
    const project = await withSkill();
    await put(project, `${RTK}/run.sh`, 'echo rtk\n');
    const original = fsp.rename;
    let isDone = false;
    // The first one that moves
    spies.push(
      spyOn(fsp, 'rename').mockImplementation((async (from: string, to: string) => {
        await original(from, to);
        if (isDone || from !== join(project, MAUVE)) return;
        isDone = true;
        await put(project, SHARED, JSON.stringify(statusLine(`bash ${RTK}/run.sh`)));
      }) as typeof fsp.rename)
    );
    const result = await run(project);
    expect(isDone).toBe(true);
    expect(await exists(project, MAUVE)).toBe(false);
    expect(await exists(project, RTK)).toBe(true);
    expect(result.failedRepairs?.join('\n')).toContain(AGAIN);
  });
});

describe('a called script that cannot be read may call everything', () => {
  const SCRIPT = 'tools/desk.sh';
  const reason = expect.stringContaining(`${SCRIPT} cannot be read or listed`);

  it.skipIf(process.getuid?.() === 0).each(['from the start', 'since the question'])(
    '%s',
    async (when) => {
      const project = await withSkill();
      await put(project, SCRIPT, `bash ${MAUVE}/run.sh\n`);
      const close = () => chmod(join(project, SCRIPT), 0o000);
      if (when === 'from the start') await close();
      // Until the question, it calls something else
      else await put(project, SCRIPT, 'echo\n');
      await put(project, SHARED, JSON.stringify(statusLine(`bash ${SCRIPT}`)));
      const result = await run(project, {
        confirmOrphanRemoval: async () => {
          await close();
          return true;
        },
      });
      expect(await exists(project, `${MAUVE}/run.sh`)).toBe(true);
      expect(result.orphanRetirement?.preserved).toEqual([
        expect.objectContaining({ path: MAUVE, keptBy: 'called', reason }),
      ]);
    }
  );
});

describe('preserveFiles with other upper and lower case letters', () => {
  it.each([
    '.claude/skills/Mauve',
    '.claude/skills/mauve/RUN.sh',
    '.Claude/Skills/MAUVE/*',
  ])('%s keeps the skill', async (entry) => {
    const project = await withSkill();
    const config = await json(project, CONFIG);
    await put(project, CONFIG, JSON.stringify({ ...config, preserveFiles: [entry] }));
    const result = await run(project);
    expect(await exists(project, `${MAUVE}/run.sh`)).toBe(true);
    expect(result.orphanRetirement?.preserved).toEqual([
      expect.objectContaining({ path: MAUVE, keptBy: 'preserve-settings' }),
    ]);
  });

  it('another name keeps nothing', async () => {
    const project = await withSkill();
    const config = await json(project, CONFIG);
    const preserveFiles = ['.claude/skills/mauve-2', '.claude/skills/mau'];
    await put(project, CONFIG, JSON.stringify({ ...config, preserveFiles }));
    await run(project);
    expect(await exists(project, MAUVE)).toBe(false);
  });
});

describe('a file of the user with the name of a retired one in other letters', () => {
  // Where the file system ignores case, it is found under the retired name
  it.each(['Mauve/run.sh', 'mauve/RUN.sh'])('%s stays', async (name) => {
    const project = await lab.project('installed');
    if (name.startsWith('mauve')) {
      // The package still ships the folder: then each file is judged on its own
      spies.push(
        spyOn(retiredLists, 'templatePathExists').mockImplementation(async (path) => path === MAUVE)
      );
    }
    await put(project, LOCKFILE, JSON.stringify({ ...(await json(project, LOCKFILE)), files: {} }));
    await put(project, `.claude/skills/${name}`, SHIPPED);
    await run(project);
    const [folder = '', file = ''] = name.split('/');
    expect(await readdir(join(project, '.claude/skills'))).toContain(folder);
    expect(await readdir(join(project, '.claude/skills', folder))).toEqual([file]);
  });
});

describe('a called file of the user, whatever its name is', () => {
  it.each(['desk.sh', 'desk.txt', 'go.md', 'desk'])('tools/%s', async (name) => {
    const project = await withSkill();
    await put(project, `tools/${name}`, `bash ${MAUVE}/run.sh\n`);
    await put(project, SHARED, JSON.stringify(statusLine(`bash tools/${name}`)));
    const result = await run(project);
    expect(await exists(project, `${MAUVE}/run.sh`)).toBe(true);
    expect(result.orphanRetirement?.preserved).toEqual([
      expect.objectContaining({ path: MAUVE, keptBy: 'called' }),
    ]);
  });
});

describe('a lockfile of ours without records', () => {
  it('a skill that stayed after a "no" moves after the next "yes"', async () => {
    const project = await withSkill('no records');
    await run(project, { force: true, confirmOrphanRemoval: async () => false });
    expect(await exists(project, MAUVE)).toBe(true);
    expect((await json(project, LOCKFILE)).files[`${MAUVE}/run.sh`]).toBeDefined();
    const result = await run(project, { confirmOrphanRemoval: async () => true });
    expect(result.orphanRetirement?.preserved).toEqual([]);
    expect(await exists(project, MAUVE)).toBe(false);
  });
});

describe('what is said', () => {
  const count = (output: readonly string[], part: string): number =>
    output.join('\n').split(part).length - 1;

  it('a settings file that cannot be used: init names it once', async () => {
    const project = await lab.project('installed');
    await put(project, SHARED, '{ broken');
    const { failure, output } = await lab.init(project);
    expect(failure).toContain(SHARED);
    expect(count(output, `${SHARED}: `)).toBe(1);
    expect(count(output, 'init stopped')).toBe(1);
  });

  it('another failure of init is named once', async () => {
    const project = await lab.project('installed');
    await rm(join(project, 'guides'), { recursive: true });
    const original = fsp.mkdir;
    spies.push(
      spyOn(fsp, 'mkdir').mockImplementation((async (path: string, ...rest: never[]) => {
        if (String(path).endsWith('/guides')) throw new Error('ENOSPC: planned');
        return original(path, ...rest);
      }) as typeof fsp.mkdir)
    );
    const { failure, output } = await lab.init(project);
    expect(failure).not.toBeNull();
    expect(count(output, 'ENOSPC: planned')).toBe(1);
  });

  it.each(['update', 'update --all'])('%s names it once, with what to do', async (command) => {
    const project = await lab.project('installed');
    await put(project, SHARED, '{ broken');
    let output: string[] = [];
    if (command === 'update') ({ output } = await lab.update()(project));
    else {
      ({ output } = await lab.run(project, async () => {
        const result = await update({ targetDir: project, batch: true });
        reportProjectUpdateResult({ name: 'one', version: null, path: project }, result, '1.0.0');
      }));
    }
    expect(count(output, `${SHARED} is not valid JSON`)).toBe(1);
    expect(output.join('\n')).toMatch(/Fix the file|Repair the file/);
  });

  it('RTK files that move are not called identical to a shipped version', async () => {
    const project = await lab.project('installed');
    await put(project, `${RTK}/run.sh`, 'echo MINE\n');
    const { output } = await lab.update()(project);
    expect(await exists(project, RTK)).toBe(false);
    const lines = output.filter((line) => line.includes('RTK') && line.includes('-backup-'));
    expect(lines).toHaveLength(1);
    expect(lines.join('\n')).not.toContain('identical');
  });

  it('init: one settings file behind a link fails, and the other one is named too', async () => {
    const project = await lab.project('installed');
    await mkdir(join(project, 'cfg'));
    for (const [path, name] of [
      [SHARED, 'shared'],
      [LOCAL, 'local'],
    ] as const) {
      await put(project, `cfg/${name}`, '{"mine": 1}');
      await rm(join(project, path), { force: true });
      await symlink(`../cfg/${name}`, join(project, path));
    }
    const original = fsp.rename;
    spies.push(
      spyOn(fsp, 'rename').mockImplementation((async (from: string, to: string) => {
        if (to === join(project, 'cfg/shared')) throw new Error('ENOSPC: planned');
        return original(from, to);
      }) as typeof fsp.rename)
    );
    const { failure, output } = await lab.init(project);
    expect(failure).toContain(i18n.t('cli.init.finishedWithErrors'));
    const all = output.join('\n');
    expect(all).toContain(`  - ${SHARED}: `);
    expect(all).toContain(`  - ${LOCAL}: `);
    // Each one with the keys that an update does not add
    const [, byHand = ''] = all.split(i18n.t('init.finishByHand'));
    expect(byHand).toContain(`  - ${SHARED}: {`);
    expect(byHand).toContain(`  - ${LOCAL}: {"statusLine"`);
    expect(await readFile(join(project, 'cfg/local'), 'utf-8')).toBe('{"mine": 1}');
  });
});
