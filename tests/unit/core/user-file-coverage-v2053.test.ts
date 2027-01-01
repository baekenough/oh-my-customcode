/**
 * Replacing a file of the user when one of the operations around it fails: the old text stays where
 * somebody can find it, and the caller learns where that is.
 */

import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { appendFileSync } from 'node:fs';
import * as fsp from 'node:fs/promises';
import {
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { RunBackup } from '../../../src/core/run-backup.js';
import {
  ChangedMeanwhileError,
  LateEditError,
  makeNewFile,
  makeNewLink,
  makeSecondName,
  putBackOriginals,
  removeLeftovers,
  replaceUserFile,
  writeProjectFile,
} from '../../../src/core/user-file.js';

const OLD = 'my text\n';
const NEW = 'my text, and the new one\n';
const NAME = 'notes.json';
const BACKUPS = '.omcustom-backup-';
const ASIDE = `${NAME}.omcustom-1-aaaaaaaaaaaa.aside`;
const ORIGINAL = `${NAME}.omcustom-1-aaaaaaaaaaaa.original`;

let root: string;
let project: string;
let file: string;
let backup: RunBackup;
let savedHome: string | undefined;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-user-file-v2053-')));
  savedHome = process.env.HOME;
  process.env.HOME = join(root, 'home');
  project = join(root, 'project');
  file = join(project, NAME);
  await mkdir(project);
  await writeFile(file, OLD);
  backup = new RunBackup(project, BACKUPS);
});

afterEach(async () => {
  mock.restore();
  if (savedHome === undefined) delete process.env.HOME;
  else process.env.HOME = savedHome;
  await rm(root, { recursive: true, force: true });
});

const text = (path: string): Promise<string> => readFile(path, 'utf-8');
const names = async (dir = project): Promise<string[]> => (await readdir(dir)).sort();
const inode = async (path: string): Promise<number> => (await stat(path)).ino;
const errorOf = (code: string): Error => Object.assign(new Error(code), { code });
const failure = (run: Promise<unknown>): Promise<unknown> =>
  run.then(
    () => null,
    (err: unknown) => err
  );
const replace = (otherNames: string[] = []) =>
  replaceUserFile(project, file, { read: Buffer.from(OLD), next: NEW, otherNames }, backup);

type Operation = 'link' | 'lstat' | 'readFile' | 'rename' | 'unlink' | 'writeFile';
type Call = (...args: unknown[]) => Promise<unknown>;

/** Put `stand` in place of a file operation; it gets the real one and the arguments of the call. */
function intercept(name: Operation, stand: (real: Call, args: unknown[]) => Promise<unknown>) {
  const real = Reflect.get(fsp, name) as Call;
  spyOn(fsp, name as 'rename').mockImplementation((async (...args: unknown[]) =>
    stand(real, args)) as typeof fsp.rename);
}

/** Let the calls for which `when` is true fail with `code`. */
const fail = (name: Operation, code: string, when: (args: string[]) => boolean): void =>
  intercept(name, (real, args) => {
    if (when(args.map(String))) return Promise.reject(errorOf(code));
    return real(...args);
  });

const noHardLinks = (): void => fail('link', 'ENOTSUP', () => true);

describe('a file operation beside the replacement fails', () => {
  it('a leftover that cannot be removed does not stop the removal of the next one', async () => {
    const leftovers = ['aaaaaaaaaaaa', 'bbbbbbbbbbbb'].map((id) => `${NAME}.omcustom-1-${id}.tmp`);
    for (const name of leftovers) await writeFile(join(project, name), 'half');
    let calls = 0;
    fail('unlink', 'EPERM', () => ++calls === 1);

    await removeLeftovers(project, NAME);

    expect(calls).toBe(2);
    const stayed = (await names()).filter((name) => name.endsWith('.tmp'));
    expect(stayed).toHaveLength(1);
    expect(await text(file)).toBe(OLD);
  });

  it('a new file is there also when its temporary name cannot be removed', async () => {
    const target = join(project, 'new.json');
    fail('unlink', 'EPERM', ([path = '']) => path.endsWith('.tmp'));

    await makeNewFile(target, (temporary) => fsp.writeFile(temporary, NEW));

    expect(await text(target)).toBe(NEW);
    mock.restore();
    expect((await names()).filter((name) => name.endsWith('.tmp'))).toHaveLength(1);
    await removeLeftovers(project, 'new.json');
    expect(await names()).toEqual(['new.json', NAME]);
  });

  it('a file that is deleted while it is replaced: the last name of its text is reported', async () => {
    intercept('link', async (real, args) => {
      await real(...args);
      // Somebody removes the file right after it got its name in the backup
      if (String(args[1]).includes(BACKUPS)) await rm(file);
    });

    const error = await failure(replace());

    expect(error).toBeInstanceOf(ChangedMeanwhileError);
    const { kept = '' } = error as ChangedMeanwhileError;
    expect(kept.startsWith(join(project, BACKUPS))).toBe(true);
    expect(await text(kept)).toBe(OLD);
    expect(await names()).toEqual([backup.root.slice(project.length + 1)]);
  });

  it('an original that can go nowhere stays where it was moved, and is named again', async () => {
    noHardLinks();
    fail('rename', 'EXDEV', ([from = '']) => from.endsWith('.aside'));

    const result = await replace();

    expect(result.changed).toBe(true);
    const kept = result.kept ?? '';
    expect(kept.endsWith('.aside')).toBe(true);
    expect(await text(kept)).toBe(OLD);
    expect(await text(file)).toBe(NEW);
    mock.restore();
    expect((await putBackOriginals(project)).map(({ path }) => path)).toEqual([kept]);
    expect(await text(file)).toBe(NEW);
  });
});

describe('without hard links, a step before the new file fails', () => {
  it.each([
    ['the note of the move cannot be written', 'writeFile', 'ENOSPC'],
    ['the original cannot be moved away', 'rename', 'EBUSY'],
  ] as const)('%s: nothing is replaced and no backup stays', async (_, operation, code) => {
    noHardLinks();
    fail(operation, code, (args) =>
      operation === 'writeFile'
        ? String(args[0]).includes(`${sep}note-`)
        : String(args[1]).endsWith('.aside')
    );

    const error = await failure(replace());

    expect((error as NodeJS.ErrnoException).code).toBe(code);
    expect(await text(file)).toBe(OLD);
    expect(await names()).toEqual([NAME]);
  });

  it('an original that cannot get its place again is in the backup, and is named', async () => {
    noHardLinks();
    // Neither the new file nor the old one can be given the name
    fail('rename', 'EACCES', ([, to = '']) => to === file);

    const error = await failure(replace());

    expect(error).toBeInstanceOf(ChangedMeanwhileError);
    const { kept = '' } = error as ChangedMeanwhileError;
    expect(kept).toBe(join(backup.dir, NAME));
    expect(await text(kept)).toBe(OLD);
    expect(await names()).toEqual([backup.root.slice(project.length + 1)]);
  });

  it('a repair that cannot look at the original keeps its note for the next run', async () => {
    const note = await backup.note({ kind: 'moved', file: NAME, places: [ASIDE, ORIGINAL] });
    await rename(file, join(project, ASIDE));
    fail('lstat', 'EACCES', ([path = '']) => path.endsWith('.aside'));

    expect(await putBackOriginals(project)).toEqual([]);
    expect(await text(note)).toContain('"moved"');

    mock.restore();
    expect(await putBackOriginals(project)).toEqual([]);
    expect(await text(file)).toBe(OLD);
    expect(await names()).toEqual([NAME]);
  });
});

describe('a file with a second name', () => {
  const second = (): string => join(project, 'second.json');
  beforeEach(() => link(file, second()));

  it('gives the second name a copy where hard links do not work', async () => {
    noHardLinks();

    const result = await replace([second()]);

    expect(result.separated).toBeUndefined();
    expect(await text(file)).toBe(NEW);
    expect(await text(second())).toBe(NEW);
    expect(await text(result.kept ?? '')).toBe(OLD);
    expect(await inode(second())).not.toBe(await inode(result.kept ?? ''));
  });

  it('reports a second name that cannot be linked, which keeps the old text', async () => {
    fail('link', 'ENOSPC', ([from = '', to = '']) => from === file && to.startsWith(second()));

    const result = await replace([second()]);

    expect(result.separated).toEqual([{ name: second(), reason: 'ENOSPC' }]);
    expect(await text(file)).toBe(NEW);
    expect(await text(second())).toBe(OLD);
    expect((await names()).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('does not make a second name again that was removed meanwhile, and reports it', async () => {
    intercept('link', async (real, args) => {
      if (String(args[1]).startsWith(second())) await rm(second());
      await real(...args);
    });

    const result = await replace([second()]);

    expect(result.separated?.map(({ name }) => name)).toEqual([second()]);
    expect(result.separated?.[0]?.reason).toContain('changed during this run');
    expect(await text(file)).toBe(NEW);
    expect(await names()).toEqual([backup.root.slice(project.length + 1), NAME]);
  });
});

describe('a name that must be free', () => {
  it('a new link never takes a place that is taken, and passes other errors on', async () => {
    expect(await failure(makeNewLink(file, 'elsewhere'))).toBeInstanceOf(ChangedMeanwhileError);
    expect(await text(file)).toBe(OLD);

    const missing = await failure(makeNewLink(join(project, 'no', 'link'), 'elsewhere'));
    expect((missing as NodeJS.ErrnoException).code).toBe('ENOENT');

    await makeNewLink(join(project, 'link'), NAME);
    expect(await text(join(project, 'link'))).toBe(OLD);
  });

  it('a second name is the same file, never one over another', async () => {
    const name = join(project, 'also.json');
    await makeSecondName(file, name);
    expect(await inode(name)).toBe(await inode(file));

    const taken = join(project, 'taken.json');
    await writeFile(taken, 'theirs\n');
    expect(await failure(makeSecondName(file, taken))).toBeInstanceOf(ChangedMeanwhileError);
    expect(await text(taken)).toBe('theirs\n');

    const source = join(project, 'gone.json');
    const missing = await failure(makeSecondName(source, join(project, 'x.json')));
    expect((missing as NodeJS.ErrnoException).code).toBe('ENOENT');
    expect(await names()).toEqual(['also.json', NAME, 'taken.json']);
  });

  it('a second name is a copy where hard links do not work, never one over another', async () => {
    noHardLinks();
    const name = join(project, 'also.json');

    await makeSecondName(file, name);

    expect(await text(name)).toBe(OLD);
    expect(await inode(name)).not.toBe(await inode(file));
    await writeFile(name, 'theirs\n');
    expect(await failure(makeSecondName(file, name))).toBeInstanceOf(Error);
    expect(await text(name)).toBe('theirs\n');
  });
});

describe('writeProjectFile with an edit while it replaces', () => {
  /** An editor that has the file open writes into it right before the new one takes its place. */
  const editLate = (after: () => void = () => undefined): void =>
    intercept('rename', async (real, args) => {
      if (args[1] !== file) return real(...args);
      appendFileSync(file, 'late\n');
      await real(...args);
      after();
    });

  it('says where the edit is', async () => {
    editLate();

    const error = await failure(writeProjectFile(project, file, NEW));

    expect(error).toBeInstanceOf(LateEditError);
    const [edit] = (error as LateEditError).edits;
    expect(edit).toMatchObject({ path: NAME, isUnread: false });
    expect(await text(edit?.kept ?? '')).toBe(`${OLD}late\n`);
    expect(await text(file)).toBe(NEW);
  });

  it('says that nobody knows of an edit when the original cannot be read any more', async () => {
    editLate(() => fail('readFile', 'EIO', ([path = '']) => path.includes(BACKUPS)));

    const error = await failure(writeProjectFile(project, file, NEW));

    expect(error).toBeInstanceOf(LateEditError);
    expect((error as LateEditError).edits).toMatchObject([{ path: NAME, isUnread: true }]);
    expect((error as LateEditError).message).toContain('its original cannot be read');
    mock.restore();
    expect(await text(file)).toBe(NEW);
  });
});
