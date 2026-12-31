/**
 * serve: what the author of a new agent, skill or guide gets when something is missing or has
 * changed: no Claude CLI, no folder, another project, a full disk (#2148).
 */
import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import * as files from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { withProjectLock } from '../../../src/core/project-lock.js';
import { lockErrorText } from '../../../src/core/project-lock-message.js';
import { initI18n } from '../../../src/i18n/index.js';

const LOCK = '.omcustom-lock';
const MARKER = '.omcustom-init-unfinished.json';

/** As the lock records it on Linux; other systems have none. */
const pidSpace = (): string => {
  try {
    return readlinkSync('/proc/self/ns/pid');
  } catch {
    return '';
  }
};

/** Lets a write fail with `error`, but not the one of the project lock. */
function failingWrite(error: Error, before: () => void = () => undefined) {
  const { writeFile } = files;
  return spyOn(files, 'writeFile').mockImplementation(async (...args) => {
    if (String(args[0]).includes(LOCK)) return writeFile(...args);
    before();
    throw error;
  });
}

const ROUTES = join(import.meta.dir, '../../../packages/serve/src/routes');

const KINDS = [
  { route: 'agents', dir: '.claude/agents', file: 'new-one.md', field: 'content' },
  { route: 'skills', dir: '.claude/skills', file: 'new-one/SKILL.md', field: 'content' },
  { route: 'guides', dir: 'guides', file: 'new-one/README.md', field: 'body' },
];
const TEXT = '---\nname: new-one\ndescription: x\nmodel: opus\ntools: []\n---\n\nText\n';

let base: string;
let root: string;
let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = { PATH: process.env.PATH, OMCUSTOM_PROJECT_ROOT: process.env.OMCUSTOM_PROJECT_ROOT };
  base = mkdtempSync(join(tmpdir(), 'create-failures-'));
  root = join(base, 'project');
  mkdirSync(root);
  process.env.OMCUSTOM_PROJECT_ROOT = root;

  // No Claude CLI for any test here: a step that wrongly gets that far must not start the real one.
  const which = Bun.which('which');
  if (!which) throw new Error('this test needs `which`');
  const bin = join(base, 'bin');
  mkdirSync(bin);
  symlinkSync(which, join(bin, 'which'));
  process.env.PATH = bin;
});

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(base, { recursive: true, force: true });
});

const put = (path: string, text: string): void => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
};

for (const { route, dir, file, field } of KINDS) {
  const url = new URL(`http://localhost/${route}/create`);
  const page = () => import(join(ROUTES, route, 'create/+page.server.ts'));

  const load = async () => (await page()).load({ url });

  /** Runs a step of the page. A refusal comes back, a redirect or an error is thrown. */
  async function act(step: 'analyze' | 'save', fields: Record<string, string>) {
    const body = new FormData();
    for (const [name, value] of Object.entries(fields)) body.set(name, value);
    const request = new Request(url.href, { method: 'POST', body });
    return (await page()).actions[step]({ request, url });
  }

  const form = { name: 'new-one', [field]: TEXT, outside: '', root: '' };
  const save = (fields: Record<string, string> = {}) => act('save', { ...form, root, ...fields });

  describe(`${route}: a new definition`, () => {
    it('can be written and saved without the Claude CLI', async () => {
      expect((await load()).claudeAvailable).toBe(false);
      const draft = await act('analyze', { input: 'Review Kubernetes deployments' });
      expect(draft).toMatchObject({ success: true, mode: 'keyword' });
      expect(draft.name).toMatch(/k8s|kubernetes/);

      // The draft must pass the checks of the save step as it is.
      const text = draft.raw ?? draft.body;
      await expect(save({ name: draft.name, [field]: text })).rejects.toMatchObject({
        status: 303,
        location: `/${route}/${draft.name}`,
      });
      const place = join(root, dir, file.replace('new-one', draft.name));
      expect(readFileSync(place, 'utf8').trim()).toBe(text.trim());
    });

    it('is asked for what is missing', async () => {
      const answers = [
        await act('analyze', { input: ' ' }),
        await save({ name: ' ' }),
        await save({ [field]: ' \n' }),
      ];
      expect(answers.map(({ status }) => status)).toEqual([400, 400, 400]);
      expect(answers.map(({ data }) => data.error)).toEqual([
        'Input is required',
        expect.stringContaining('name is required'),
        expect.stringContaining('content is required'),
      ]);
      expect(readdirSync(root)).toEqual([]);
    });

    it('is refused when the folder of the server has gone', async () => {
      renameSync(root, join(base, 'moved'));
      const error = `The folder of the project does not exist: ${root}`;
      await expect(load()).rejects.toMatchObject({ status: 404, body: { message: error } });
      for (const answer of [await act('analyze', { input: 'Go' }), await save()]) {
        expect(answer).toMatchObject({ status: 404, data: { error } });
      }
      expect(existsSync(root)).toBe(false);
    });

    it('is refused when the server was started anew for another project', async () => {
      const second = join(base, 'second');
      mkdirSync(second);
      process.env.OMCUSTOM_PROJECT_ROOT = second;
      const { status, data } = await save({ root });
      expect(status).toBe(409);
      expect(data.error).toContain(`opened for ${root},`);
      expect(data.error).toContain(`selects ${second}.`);
      expect((await save({ root: '' })).data.error).toContain('opened for no project,');
      expect([readdirSync(root), readdirSync(second)]).toEqual([[], []]);
    });

    it('can be tried again after the disk was full, and the reason is not lost', async () => {
      const full = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      const write = failingWrite(full);
      try {
        await expect(save()).rejects.toBe(full);
      } finally {
        write.mockRestore();
      }
      expect(readdirSync(join(root, dir))).toEqual([]);
      await expect(save()).rejects.toMatchObject({ status: 303 });
      expect(readFileSync(join(root, dir, file), 'utf8')).toBe(TEXT);
    });

    describe('says what holds the project, and writes nothing', () => {
      const refused = async (): Promise<string> => {
        const before = readdirSync(root);
        const { status, data } = await save();
        expect(status).toBe(409);
        expect(readdirSync(root)).toEqual(before);
        return data.error;
      };

      it('a command that runs: try again later', async () => {
        const error = await withProjectLock(root, 'update', refused);
        const place = realpathSync(root);
        expect(error).toStartWith(
          `'update' is running in ${place} (process ${process.pid}, since `
        );
        expect(error).toEndWith('). Nothing was written. Try again when it has ended.');
        expect(error).not.toMatch(/init|rollback|delete/);

        await expect(save()).rejects.toMatchObject({ status: 303 });
        expect(readdirSync(root)).toEqual([dir.split('/')[0]]);
      });

      it('an interrupted init: finish it or take it back', async () => {
        writeFileSync(join(root, MARKER), '{}');
        expect(await refused()).toBe(
          `An init was interrupted in ${realpathSync(root)}. Nothing was written. In this folder, run 'omcustom init' to install again, or 'omcustom init --rollback' to get the old state back.`
        );
      });

      it('nobody can tell who: the text of the CLI', async () => {
        await initI18n('en');
        const elsewhere = {
          schemaVersion: 1,
          runId: '01234567-89ab-cdef-0123-456789abcdef',
          pid: 7,
          host: 'another-computer',
          space: '',
          startedAt: '2026-12-31T00:00:00.000Z',
          command: 'update',
        };
        // A run that has ended, and one that was killed while it took the lock over
        const ended = {
          ...elsewhere,
          host: hostname(),
          space: pidSpace(),
          pid: spawnSync(process.execPath, ['--version']).pid,
        };
        const after = `${LOCK}.after-${ended.runId}`;
        const lock = join(realpathSync(root), LOCK);
        for (const [records, reason, stuck] of [
          [{ [LOCK]: '{}' }, 'its file cannot be read', lock],
          [{ [LOCK]: JSON.stringify(elsewhere) }, "'update' on another-computer, process 7", lock],
          [
            { [LOCK]: JSON.stringify(ended), [after]: '{}' },
            'another run is taking over the lock',
            `${lock} ${join(realpathSync(root), after)}`,
          ],
        ] as const) {
          for (const [name, text] of Object.entries(records)) writeFileSync(join(root, name), text);
          const error = await refused();
          const busy = await withProjectLock(root, 'web', async () => undefined).catch(
            (err) => err
          );
          expect(error).toBe(lockErrorText(busy).replace(/\n {2}- /g, ' '));
          expect(error).toContain(`(${reason}`);
          expect(error).toContain('Make sure that no omcustom command runs in this project');
          expect(error).toEndWith(`Then delete: ${stuck}`);
          expect(error).not.toContain('rollback');
        }
      });
    });

    it('is refused with the reason when the project cannot be locked', async () => {
      const full = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      const write = spyOn(files, 'writeFile').mockRejectedValue(full);
      try {
        const { status, data } = await save();
        expect(status).toBe(409);
        expect(data.error).toContain('cannot be locked: no space left on device');
      } finally {
        write.mockRestore();
      }
      expect(readdirSync(root)).toEqual([]);
    });

    if (file.includes('/')) {
      it('leaves a file alone that somebody else put into the new folder', async () => {
        const full = Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
        const theirs = join(root, dir, 'new-one/notes.md');
        const write = failingWrite(full, () => writeFileSync(theirs, 'theirs'));
        try {
          await expect(save()).rejects.toBe(full);
        } finally {
          write.mockRestore();
        }
        expect(readdirSync(dirname(theirs))).toEqual(['notes.md']);
        expect(readFileSync(theirs, 'utf8')).toBe('theirs');
      });
    }
  });
}

it('the pages know the definitions that exist, under the name that counts there', async () => {
  put(join(root, '.claude/skills/review/SKILL.md'), '---\nname: omcustom:review\n---\nText');
  put(join(root, 'guides/go/README.md'), '# Go');
  put(join(root, '.claude/agents/reviewer.md'), '---\nname: another-name\n---\nText');
  const load = async (route: string) =>
    (await import(join(ROUTES, route, 'create/+page.server.ts'))).load({
      url: new URL('http://localhost/'),
    });
  // An agent refers to a skill by its name; a new agent needs a free file, the others a free folder.
  expect((await load('agents')).agentNames).toEqual(['reviewer']);
  expect((await load('agents')).skillNames).toEqual(['omcustom:review']);
  expect((await load('skills')).skillFolders).toEqual(['review']);
  expect((await load('guides')).guideNames).toEqual(['go']);
});
