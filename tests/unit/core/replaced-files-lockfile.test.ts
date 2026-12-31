/**
 * What the lockfile proves about a replaced file, and what it records (#2128).
 */

import { describe, expect, it, spyOn } from 'bun:test';
import * as fsPromises from 'node:fs/promises';
import { readFile, rm } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { resolveTemplatePath } from '../../../src/utils/fs.js';
import {
  backupFolders,
  type Command,
  contentsBelow,
  filesBelow,
  LOCKFILE,
  type LossLab,
  lab,
  put,
  sha256,
  useLossLab,
} from '../../helpers/loss-lab.js';
import {
  AGENT,
  edit,
  editLock,
  GUIDE,
  holding,
  SLOW_TEST_MS,
  template,
  text,
} from '../../helpers/replaced-files.js';

useLossLab();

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
    'an unedited file is replaced without a backup or a word about it; the old lockfile is kept',
    async () => {
      const project = await lab.project('installed');
      await recorded(project);

      const { failure, output } = await lab.update()(project);

      expect(failure).toBeNull();
      expect(await text(project, AGENT)).toBe(await template(AGENT));
      const [folder = '', ...others] = await backupFolders(project);
      expect(others).toEqual([]);
      expect(await filesBelow(join(project, folder))).toEqual(['retired/omcustom.lock.json']);
      expect(output.join('\n')).not.toContain(AGENT);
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
