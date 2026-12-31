/**
 * Replacing a file that holds text of the user: whatever happens in between, a kill, an error or an
 * edit, the old text is in its place or in the backup, and the new one is complete.
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import { execFileSync } from 'node:child_process';
import * as fsp from 'node:fs/promises';
import {
  chmod,
  link,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureBackupGitignore } from '../../../src/core/backup-layout.js';
import { getDefaultConfig, loadConfig, readConfig, saveConfig } from '../../../src/core/config.js';
import { ReplaceGuard, RunBackup } from '../../../src/core/replace-guard.js';
import { putBackOriginals, replaceUserFile } from '../../../src/core/user-file.js';
import { envWithoutGit } from '../../helpers/git-env.js';
import { atEveryFileOp, runWithPlan } from '../../helpers/kill-at.js';
import { contentsBelow } from '../../helpers/loss-lab.js';

const CHILD = join(import.meta.dir, '../../fixtures/user-file-child.ts');
const SLOW_TEST_MS = 120_000;
const isRoot = process.getuid?.() === 0;
const OLD = 'my text\n';
const NEW = 'my text, and the new one\n';
const NAME = 'notes.json';

let root: string;
let project: string;
let file: string;
let backup: RunBackup;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-user-file-')));
  project = join(root, 'project');
  file = join(project, NAME);
  await mkdir(project);
  await writeFile(file, OLD);
  backup = new RunBackup(project, '.omcustom-backup-');
});

afterEach(async () => {
  await chmod(project, 0o755).catch(() => undefined);
  await rm(root, { recursive: true, force: true });
});

const text = (path: string): Promise<string> => readFile(path, 'utf-8');
const modeOf = async (path: string): Promise<number> => (await stat(path)).mode & 0o777;
/** Replace the file as a caller does that has read OLD */
const replace = (changes: Partial<Parameters<typeof replaceUserFile>[2]> = {}, path = file) =>
  replaceUserFile(project, path, { read: Buffer.from(OLD), next: NEW, ...changes }, backup);
const outcome = (run: Promise<unknown>): Promise<string> =>
  run.then(
    () => 'done',
    (err: Error) => err.message
  );
const names = async (dir = project): Promise<string[]> => (await readdir(dir)).sort();
const CHANGED = 'it changed during this run. Run the command again';

/** Run `action` right before the first call of `name` that names the file itself or a file beside it */
function before(name: 'link' | 'rename' | 'chmod' | 'writeFile', action: () => Promise<unknown>) {
  const original = Reflect.get(fsp, name) as (...args: unknown[]) => Promise<unknown>;
  let isDone = false;
  return spyOn(fsp, name as 'rename').mockImplementation((async (...args: unknown[]) => {
    if (!isDone) {
      isDone = true;
      await action();
    }
    return original(...args);
  }) as typeof fsp.rename);
}

describe('replacing the file', () => {
  it('keeps the original in the backup, as the same file', async () => {
    const { ino } = await stat(file);
    const result = await replace();

    expect(result).toEqual({ changed: true, kept: join(backup.dir, NAME) });
    expect(await text(file)).toBe(NEW);
    expect(await text(join(backup.dir, NAME))).toBe(OLD);
    expect((await stat(join(backup.dir, NAME))).ino).toBe(ino);
    expect(await names()).toEqual([backup.root.slice(project.length + 1), NAME]);
    expect(await modeOf(backup.root)).toBe(0o700);
  });

  it('does nothing for the same bytes and mode, also in a read-only file', async () => {
    await chmod(file, 0o444);
    expect(await replace({ next: OLD })).toEqual({ changed: false });
    expect(await names()).toEqual([NAME]);
  });

  it('keeps the mode, and an exact new one is never wider', async () => {
    await chmod(file, 0o640);
    await replace();
    expect(await modeOf(file)).toBe(0o640);
    expect(await modeOf(join(backup.dir, NAME))).toBe(0o640);

    const read = Buffer.from(NEW);
    expect((await replace({ read, next: NEW, mode: 0o600 })).changed).toBe(true);
    expect(await modeOf(file)).toBe(0o600);
    await replace({ read, next: OLD, mode: 0o644 });
    expect(await modeOf(file)).toBe(0o600);
  });

  it('keeps a mode that the umask would narrow', async () => {
    await chmod(file, 0o666);
    const old = process.umask(0o077);
    try {
      await replace();
    } finally {
      process.umask(old);
    }
    expect(await modeOf(file)).toBe(0o666);
  });

  it('gives each kept file a name of its own', async () => {
    const kept = new Set<string | undefined>();
    for (const [read, next] of [
      [OLD, NEW],
      [NEW, 'three'],
      ['three', OLD],
    ] as const) {
      kept.add((await replace({ read: Buffer.from(read), next })).kept);
    }
    expect(kept.size).toBe(3);
    expect(await Promise.all([...kept].map((path) => text(path ?? '')))).toEqual([
      OLD,
      NEW,
      'three',
    ]);
  });

  it('makes a new file with the mode for new ones, and its folder', async () => {
    const path = join(project, '.claude/settings.json');
    const old = process.umask(0o022);
    try {
      expect(await replace({ read: null, createMode: 0o666 }, path)).toEqual({ changed: true });
      expect(await modeOf(path)).toBe(0o644);
      const other = join(project, 'private.json');
      await replace({ read: null, mode: 0o600 }, other);
      expect(await modeOf(other)).toBe(0o600);
    } finally {
      process.umask(old);
    }
    expect(await text(path)).toBe(NEW);
    expect((await names()).filter((name) => name.startsWith('.omcustom-backup-'))).toEqual([]);
  });

  it.skipIf(isRoot)('refuses a read-only file', async () => {
    await chmod(file, 0o444);
    expect(await outcome(replace())).toContain('EACCES');
    expect(await text(file)).toBe(OLD);
    expect(await names()).toEqual([NAME]);
  });

  it.skipIf(isRoot)('changes nothing when the original cannot be kept', async () => {
    const inner = join(project, 'conf');
    await mkdir(inner);
    await writeFile(join(inner, NAME), OLD);
    await chmod(project, 0o555);
    expect(await outcome(replace({}, join(inner, NAME)))).toContain('EACCES');
    expect(await contentsBelow(inner)).toEqual(new Map([[NAME, OLD]]));
  });

  it('a preview says the same and writes nothing', async () => {
    const all = await contentsBelow(project);
    expect(await replace({ preview: true })).toEqual({
      changed: true,
      kept: join(backup.dir, NAME),
    });
    expect(await replace({ preview: true, next: OLD })).toEqual({ changed: false });
    expect(await contentsBelow(project)).toEqual(all);
    expect(await names()).toEqual([NAME]);
  });
});

describe('links', () => {
  it('a link that stays in the project stays, and the file behind it is replaced', async () => {
    const path = join(project, 'link.json');
    await symlink(NAME, path);
    const { kept } = await replace({}, path);
    expect(await readlink(path)).toBe(NAME);
    expect(await text(file)).toBe(NEW);
    expect(await text(kept ?? '')).toBe(OLD);
  });

  it('a link to a file that does not exist yet makes that file', async () => {
    const path = join(project, 'link.json');
    await symlink('conf/new.json', path);
    expect(await replace({ read: null }, path)).toEqual({ changed: true });
    expect(await text(join(project, 'conf/new.json'))).toBe(NEW);
  });

  it('a link that leads outside gives way, and that file is not touched', async () => {
    const outside = join(root, 'outside.json');
    await writeFile(outside, OLD);
    await chmod(outside, 0o400);
    const path = join(project, 'link.json');
    await symlink('../outside.json', path);

    expect(await replace({}, path)).toEqual({ changed: true, replacedLink: '../outside.json' });

    expect((await lstat(path)).isFile()).toBe(true);
    expect(await text(path)).toBe(NEW);
    expect(await modeOf(path)).toBe(0o600);
    expect([await text(outside), await modeOf(outside)]).toEqual([OLD, 0o400]);
  });

  it('a link that leads outside and is replaced meanwhile stays what it is then', async () => {
    const path = join(project, 'link.json');
    await symlink('../outside.json', path);
    const spy = before('writeFile', async () => {
      await rm(path);
      await writeFile(path, 'an edit');
    });
    const said = await outcome(replace({ read: null }, path)).finally(() => spy.mockRestore());
    expect(said).toBe(CHANGED);
    expect(await text(path)).toBe('an edit');
  });
});

describe('an edit in between', () => {
  const EDIT = 'my text, edited\n';
  const inPlace = (): Promise<void> => writeFile(file, EDIT);
  const byRename = async (): Promise<void> => {
    await writeFile(join(project, 'editor.tmp'), EDIT);
    await rename(join(project, 'editor.tmp'), file);
  };

  it.each([
    ['in place', inPlace],
    ['by a new file', byRename],
    ['that removes it', () => rm(file)],
  ] as const)('before the original is kept, %s: nothing is replaced', async (_name, edit) => {
    for (const step of ['writeFile', 'link'] as const) {
      await writeFile(file, OLD);
      const spy = before(step, edit);
      const said = await outcome(replace()).finally(() => spy.mockRestore());
      expect(said).toBe(CHANGED);
      expect(await text(file).catch(() => 'gone')).toBe(
        _name === 'that removes it' ? 'gone' : EDIT
      );
      expect((await names()).filter((name) => name !== NAME)).toEqual([]);
    }
  });

  it('by a new file after the original was kept: nothing is replaced, and that stays', async () => {
    const original = fsp.link;
    const spy = spyOn(fsp, 'link').mockImplementation(async (from, to) => {
      await original(from, to);
      await byRename();
    });
    const said = await outcome(replace()).finally(() => spy.mockRestore());
    expect(said).toStartWith(CHANGED);
    expect(await text(file)).toBe(EDIT);
    // A program can still have the old file open
    expect(said).toContain(join(backup.dir, NAME));
    expect(await text(join(backup.dir, NAME))).toBe(OLD);
  });

  it('in place right before the new file takes over: it is in the backup, and is named', async () => {
    const spy = before('rename', inPlace);
    const result = await replace().finally(() => spy.mockRestore());
    expect(result).toEqual({ changed: true, kept: join(backup.dir, NAME), editedMeanwhile: true });
    expect(await text(file)).toBe(NEW);
    expect(await text(result.kept ?? '')).toBe(EDIT);
  });

  it('that makes the file which was not there: it stays', async () => {
    await rm(file);
    const spy = before('link', inPlace);
    const said = await outcome(replace({ read: null })).finally(() => spy.mockRestore());
    expect(said).toBe(CHANGED);
    expect(await text(file)).toBe(EDIT);
    expect(await names()).toEqual([NAME]);
  });

  it('that was there before the call is found too', async () => {
    await inPlace();
    expect(await outcome(replace())).toBe(CHANGED);
    expect(await outcome(replace({ read: null }))).toBe(CHANGED);
    expect(await text(file)).toBe(EDIT);
    expect(await names()).toEqual([NAME]);
  });
});

describe('without hard links', () => {
  /** `link` fails as on a file system that has none */
  function noLinks(code: string): { mockRestore(): void } {
    return spyOn(fsp, 'link').mockRejectedValue(Object.assign(new Error(code), { code }));
  }

  it.each(['ENOTSUP', 'EPERM', 'EXDEV', 'EMLINK'])('the original is copied (%s)', async (code) => {
    await chmod(file, 0o600);
    const spy = noLinks(code);
    const result = await replace().finally(() => spy.mockRestore());
    expect(result).toEqual({ changed: true, kept: join(backup.dir, NAME) });
    expect([await text(file), await text(result.kept ?? '')]).toEqual([NEW, OLD]);
    expect(await modeOf(result.kept ?? '')).toBe(0o600);
  });

  it('a new file never replaces one that appeared', async () => {
    await rm(file);
    const spy = noLinks('EXDEV');
    try {
      const mode = 0o600;
      expect(await replace({ read: null, mode })).toEqual({ changed: true });
      expect([await text(file), await modeOf(file)]).toEqual([NEW, 0o600]);
      expect(await outcome(replace({ read: null, next: 'other' }))).toBe(CHANGED);
      expect(await text(file)).toBe(NEW);
      expect(await names()).toEqual([NAME]);
    } finally {
      spy.mockRestore();
    }
  });

  it('an edit between the copy and the new file stops it', async () => {
    const spies = [noLinks('EXDEV')];
    const original = fsp.writeFile;
    spies.push(
      spyOn(fsp, 'writeFile').mockImplementation((async (path: string, ...rest: never[]) => {
        await (original as (...args: unknown[]) => Promise<void>)(path, ...rest);
        if (path.startsWith(backup.root)) await original(file, 'an edit');
      }) as typeof fsp.writeFile)
    );
    const said = await outcome(replace());
    for (const spy of spies) spy.mockRestore();
    expect(said).toBe(CHANGED);
    expect(await text(file)).toBe('an edit');
    expect(await names()).toEqual([NAME]);
  });

  /** Calls `action(n)` before the n-th `rename`; returns how many there were */
  function beforeRenames(action: (n: number, from: string, to: string) => Promise<unknown>) {
    const original = fsp.rename;
    let count = 0;
    const spy = spyOn(fsp, 'rename').mockImplementation((async (from: string, to: string) => {
      await action(++count, from, to);
      return original(from, to);
    }) as typeof fsp.rename);
    return { count: () => count, mockRestore: () => spy.mockRestore() };
  }

  /** Replace the file while an editor that has it open writes before the rename `at`, or at the end */
  async function replaceDuringEdit(at: number, late: string) {
    await writeFile(file, OLD);
    const editor = await fsp.open(file, 'r+');
    const links = noLinks('ENOTSUP');
    const renames = beforeRenames(async (n) => n === at && editor.write(late, 0));
    const run = new RunBackup(project, `.omcustom-backup-${at}-`);
    const read = Buffer.from(OLD);
    const result = await replaceUserFile(project, file, { read, next: NEW }, run).catch(
      (err: Error) => err.message
    );
    const isAfter = at > renames.count();
    if (isAfter) await editor.write(late, 0);
    renames.mockRestore();
    links.mockRestore();
    await editor.close();
    return { result, isAfter };
  }

  it('an editor that has the file open loses nothing, whenever it writes', async () => {
    const ends: string[] = [];
    for (let at = 1, isAfter = false; !isAfter; at++) {
      const late = `late edit ${at}\n`;
      const run = await replaceDuringEdit(at, late);
      isAfter = run.isAfter;
      const { result } = run;
      if (typeof result === 'string') {
        expect([at, result, await text(file)]).toEqual([at, CHANGED, late]);
        expect((await names()).filter((name) => name.includes(`-${at}-`))).toEqual([]);
        ends.push('stopped');
      } else {
        expect([at, await text(file), await text(result.kept ?? '')]).toEqual([at, NEW, late]);
        ends.push(result.editedMeanwhile ? 'named' : 'silent');
      }
    }
    // What is written when all is over is not named, but it is in the backup too
    expect(ends).toEqual(['stopped', 'named', 'named', 'silent']);
  });

  it('the new file does not take the place of one that appears', async () => {
    const spies = [noLinks('ENOTSUP')];
    const renames = beforeRenames(async () => undefined);
    const lstatOf = fsp.lstat;
    // As soon as the place is empty
    spies.push(
      spyOn(fsp, 'lstat').mockImplementation((async (path: string, ...rest: never[]) => {
        if (path === file && renames.count() === 1) {
          await writeFile(file, 'saved as a new file', { flag: 'wx' }).catch(() => undefined);
        }
        return lstatOf(path, ...rest);
      }) as typeof fsp.lstat)
    );
    const said = await outcome(replace());
    for (const spy of [renames, ...spies]) spy.mockRestore();
    expect(said).toContain(CHANGED);
    expect(await text(file)).toBe('saved as a new file');
    // Two texts of the user and one place: the other one is named
    const place = said.split(' is in ').at(-1) ?? '';
    expect(await text(place)).toBe(OLD);
  });

  it('a new file that cannot be put in place: the original is there again', async () => {
    const spies = [noLinks('ENOTSUP')];
    const renames = beforeRenames(async (n) => {
      if (n === 2) throw new Error('EIO: planned');
    });
    const said = await outcome(replace());
    for (const spy of [renames, ...spies]) spy.mockRestore();
    expect(said).toBe('EIO: planned');
    expect([await text(file), await names()]).toEqual([OLD, [NAME]]);
  });

  it('a backup on another file system: the original stays beside the file, and is named', async () => {
    const { ino } = await stat(file);
    const spies = [noLinks('EXDEV')];
    const renames = beforeRenames(async (_n, from, to) => {
      const isAcross = to.startsWith(backup.root) !== from.startsWith(backup.root);
      if (isAcross) throw Object.assign(new Error('EXDEV'), { code: 'EXDEV' });
    });
    const guard = new ReplaceGuard(project, backup);
    await guard.replaceText(file, { read: Buffer.from(OLD), next: NEW });
    for (const spy of [renames, ...spies]) spy.mockRestore();
    const [entry] = guard.replaced?.files ?? [];
    const kept = join(guard.replaced?.folder ?? '', entry?.backup ?? '');
    expect((await stat(kept)).ino).toBe(ino);
    expect([await text(file), await text(kept)]).toEqual([NEW, OLD]);
    // Nobody knows whether the run could still say so: the next command does, once
    const [left, ...more] = await putBackOriginals(project);
    expect([left?.path, more]).toEqual([kept, []]);
    await left?.told();
    expect(await putBackOriginals(project)).toEqual([]);
    expect(await text(kept)).toBe(OLD);
  });
});

describe('what a killed run left beside the file', () => {
  it('goes with the next write, and nothing that only looks like it', async () => {
    const ours = `${NAME}.omcustom-123-0123456789ab.tmp`;
    const others = [
      `${NAME}.omcustom-123-0123456789ab.tmp.txt`,
      `${NAME}.omcustom-124-0123456789AB.tmp`,
      `${NAME}.omcustom-x-0123456789ab.tmp`,
      `x${NAME}.omcustom-123-0123456789ab.tmp`,
    ];
    for (const name of [ours, ...others]) await writeFile(join(project, name), 'x');
    const folder = `${NAME}.omcustom-9-0123456789ab.tmp`;
    await mkdir(join(project, folder));

    await replace();

    const left = (await names()).filter((name) => name.includes('.omcustom-') && name[0] !== '.');
    expect(left).toEqual([...others, folder].sort());
  });
});

describe('a kill or an error at every file operation', () => {
  /** Everything that holds OLD or NEW, wherever it is */
  async function look(dir: string): Promise<{ current: string | undefined; texts: string[] }> {
    const all = await contentsBelow(dir);
    return { current: all.get(NAME), texts: [...all.values()] };
  }

  async function newProject(name: string, content: string | null): Promise<string> {
    const dir = join(root, name);
    await mkdir(dir);
    if (content !== null) await writeFile(join(dir, NAME), content);
    return dir;
  }

  it.each([['hard links'], ['no-links']])(
    'leaves the old file or the new one, and the next run ends as without it (%s)',
    async (links) => {
      const missing: number[] = [];
      const operations = await atEveryFileOp(async (n) => {
        const dir = await newProject(`kill-${n}-${links}`, OLD);
        const child = await runWithPlan([CHILD, dir, NAME, NEW, links], { at: n });
        const { current, texts } = await look(dir);
        if (current === undefined) missing.push(n);
        else expect([OLD, NEW]).toContain(current);
        expect(texts).toContain(OLD);
        if (!child.killed) {
          expect([child.exitCode, child.output, current]).toEqual([0, '', NEW]);
          return false;
        }
        await putBackOriginals(dir);
        expect([OLD, NEW]).toContain((await look(dir)).current ?? 'missing');

        expect((await runWithPlan([CHILD, dir, NAME, `${NEW}!`, links], {})).exitCode).toBe(0);
        const after = await look(dir);
        expect(after.current).toBe(`${NEW}!`);
        expect(after.texts).toContain(OLD);
        expect(await names(dir)).not.toContainEqual(expect.stringMatching(/\.tmp$/));
        return true;
      });
      // Folder, new file, its mode, folder of the backup, second name, take over
      expect(operations).toBeGreaterThanOrEqual(5);
      // Without hard links there is one moment without the file: between the two renames
      expect(missing).toHaveLength(links === 'no-links' ? 1 : 0);
    },
    SLOW_TEST_MS
  );

  it('an original that a killed run left beside a file is named and stays', async () => {
    const names = ['aside', 'original'].map((end) => `${NAME}.omcustom-12-0123456789ab.${end}`);
    const places: [string, string] = [names[0] ?? '', names[1] ?? ''];
    const aside = join(project, places[0]);
    await writeFile(aside, 'the original');
    await backup.note({ kind: 'moved', file: NAME, places });
    for (const _run of [1, 2]) {
      const left = await putBackOriginals(project);
      expect(left.map(({ path }) => path)).toEqual([aside]);
      await left[0]?.told();
      expect([await text(file), await text(aside)]).toEqual([OLD, 'the original']);
    }
    await rm(file);
    expect(await putBackOriginals(project)).toEqual([]);
    expect(await text(file)).toBe('the original');
  });

  it.each<[string, object | string]>([
    ['is cut short', '{"kind": "moved"'],
    ['names a place outside', { file: '../x', places: ['../x.aside', '../x.original'] }],
    ['names a file that is none of ours', { file: NAME, places: ['other', 'other2'] }],
    [
      'names another folder',
      {
        file: NAME,
        places: ['aside', 'original'].map((end) => `a/${NAME}.omcustom-1-0123456789ab.${end}`),
      },
    ],
  ])('a note that %s moves nothing', async (_name, note) => {
    await mkdir(join(project, 'a'));
    for (const at of ['other', `a/${NAME}.omcustom-1-0123456789ab.aside`]) {
      await writeFile(join(project, at), 'x');
    }
    await rm(file);
    const content = typeof note === 'string' ? note : JSON.stringify({ kind: 'moved', ...note });
    const folder = await backup.claim();
    await writeFile(join(folder, 'note-0123456789ab.json'), content);
    const before = [...(await contentsBelow(project))].filter(([path]) => !path.includes('note-'));
    expect(await putBackOriginals(project)).toEqual([]);
    const after = [...(await contentsBelow(project))].filter(([path]) => !path.includes('note-'));
    expect(after).toEqual(before);
  });

  it(
    'of a new file leaves nothing or the complete file',
    async () => {
      await atEveryFileOp(async (n) => {
        const dir = await newProject(`new-${n}`, null);
        const child = await runWithPlan([CHILD, dir, NAME, NEW], { at: n });
        expect([NEW, undefined]).toContain((await look(dir)).current as string);
        if (!child.killed) return false;
        expect((await runWithPlan([CHILD, dir, NAME, `${NEW}!`], {})).exitCode).toBe(0);
        expect((await look(dir)).current).toBe(`${NEW}!`);
        return true;
      });
    },
    SLOW_TEST_MS
  );

  it(
    'with an error leaves the old file and no trace, or the new one',
    async () => {
      for (const [code, links] of [
        ['ENOSPC', ''],
        ['EIO', ''],
        ['EIO', 'no-links'],
      ] as const) {
        for (let n = 1; n <= 10; n++) {
          const dir = await newProject(`${code}-${links}-${n}`, OLD);
          const argv = [CHILD, dir, NAME, NEW, links];
          const child = await runWithPlan(argv, { at: n, error: code });
          const { current, texts } = await look(dir);
          expect(texts).toContain(OLD);
          if (child.exitCode === 0) expect(current).toBe(NEW);
          else expect([current, await names(dir)]).toEqual([OLD, [NAME]]);
        }
      }
    },
    SLOW_TEST_MS
  );
});

describe('the config file', () => {
  const CONFIG = '.omcustomrc.json';
  const at = (): string => join(project, CONFIG);
  const backups = async (): Promise<string[]> =>
    [...(await contentsBelow(project))]
      .filter(([path]) => path.startsWith('.omcustom-backup-'))
      .map(([, content]) => content);

  it('keeps the original, with a big integer and a double key in it', async () => {
    const original = `{"configVersion": 1, "version": "1.0.0", "mine": 12345678901234567890, "language": "en", "language": "ko"}`;
    await writeFile(at(), original);
    const config = await loadConfig(project);
    config.version = '2.0.0';
    await saveConfig(project, config);
    expect(await backups()).toEqual([original]);
    expect(JSON.parse(await text(at()))).toMatchObject({ version: '2.0.0', language: 'ko' });
  });

  it('is not written when only the time would change', async () => {
    await saveConfig(project, getDefaultConfig());
    // As the user formats it, with a number that JSON cannot hold
    const content = (await text(at()))
      .replace(/\n */g, ' ')
      .replace('"teamMode"', '"mine": 12345678901234567890, "teamMode"');
    await writeFile(at(), content);
    const config = await loadConfig(project);
    const { lastUpdated } = config;
    await Bun.sleep(2);

    await saveConfig(project, config);

    expect(await text(at())).toBe(content);
    expect(config.lastUpdated).toBe(lastUpdated);
    expect(await backups()).toEqual([]);
  });

  it('is not written over an edit that was made since it was loaded', async () => {
    await saveConfig(project, getDefaultConfig());
    const config = await loadConfig(project);
    const edited = (await text(at())).replace('"en"', '"ko"');
    await writeFile(at(), edited);

    config.version = '9.0.0';
    expect(await outcome(saveConfig(project, config))).toContain(CHANGED);
    expect(await text(at())).toBe(edited);
  });

  it('can be saved again and again', async () => {
    const config = await loadConfig(project);
    for (const version of ['1.0.0', '2.0.0', '3.0.0']) {
      config.version = version;
      await saveConfig(project, config);
      expect((await loadConfig(project)).version).toBe(version);
    }
  });

  it('goes into the backup of the run that saves it', async () => {
    await saveConfig(project, getDefaultConfig());
    const guard = new ReplaceGuard(project, backup);
    const { version: read } = await readConfig(project);
    await saveConfig(
      project,
      { ...getDefaultConfig(), version: '2.0.0' },
      { version: read, guard }
    );
    expect(guard.replaced).toEqual({
      folder: backup.dir,
      files: [{ path: CONFIG, backup: 'omcustomrc.json' }],
      links: [],
    });
  });
});

describe('.gitignore, which only gets lines at its end', () => {
  const at = (): string => join(project, '.gitignore');
  // Not UTF-8
  const mine = Buffer.concat([Buffer.from('caf'), Buffer.from([0xe9]), Buffer.from('/\n')]);

  beforeEach(async () => {
    await writeFile(at(), mine);
    await mkdir(join(project, '.omcustom-backup-old'));
    execFileSync('git', ['init', '-q'], { cwd: project, env: envWithoutGit({ pinConfig: true }) });
  });

  it('keeps every byte that was in it', async () => {
    expect(await ensureBackupGitignore(project)).toBe(true);
    const now = await readFile(at());
    expect(now.subarray(0, mine.length).equals(mine)).toBe(true);
    expect(now.toString('latin1')).toContain('\n.omcustom-backup-*/\n');
  });

  it('is not written over an edit that was made since it was read', async () => {
    const reasons: string[] = [];
    const spy = before('writeFile', () => writeFile(at(), 'an edit\n'));
    const isChanged = await ensureBackupGitignore(project, {
      onFailure: (reason) => reasons.push(reason),
    }).finally(() => spy.mockRestore());
    expect(isChanged).toBe(false);
    expect(reasons).toEqual([CHANGED]);
    expect(await text(at())).toBe('an edit\n');
  });
});

describe('ReplaceGuard.replaceText', () => {
  it('names what it kept, also what the run wrote itself and somebody can have opened', async () => {
    const guard = new ReplaceGuard(project, backup);
    await guard.replaceText(file, { read: Buffer.from(OLD), next: NEW });
    await guard.replaceText(file, { read: Buffer.from(NEW), next: 'third' });
    expect(guard.replaced?.files).toEqual([
      { path: NAME, backup: NAME },
      { path: NAME, backup: `${NAME}-1` },
    ]);
    expect(await names(backup.dir)).toEqual([NAME, `${NAME}-1`]);
    expect([...guard.changed]).toEqual([NAME]);
  });

  it('names an edit that was made meanwhile', async () => {
    const guard = new ReplaceGuard(project, backup);
    const spy = before('rename', () => writeFile(file, 'an edit'));
    await guard
      .replaceText(file, { read: Buffer.from(OLD), next: NEW })
      .finally(() => spy.mockRestore());
    expect(guard.replaced?.edited).toEqual([{ path: NAME, backup: NAME }]);
  });

  it('an edit between two writes of the run belongs to the user: it is kept and named', async () => {
    const guard = new ReplaceGuard(project, backup);
    await guard.replaceText(file, { read: Buffer.from(OLD), next: NEW });
    await writeFile(file, 'edited in between');
    await guard.replaceText(file, { read: Buffer.from('edited in between'), next: 'third' });
    await writeFile(file, 'and again');
    await guard.writeText(file, 'fourth');
    await guard.writeText(file, 'fifth');

    const { files = [], folder = '' } = guard.replaced ?? {};
    const texts = await Promise.all(files.map(({ backup }) => text(join(folder, backup))));
    expect(texts).toEqual([OLD, 'edited in between', 'and again', 'fourth']);
    expect(await text(file)).toBe('fifth');
  });

  it.each([
    1, 2,
  ])('an original that cannot be read back stays and is named (write %i)', async (at) => {
    const guard = new ReplaceGuard(project, backup);
    const original = fsp.readFile;
    let isPlaced = false;
    const writes = [OLD, NEW, 'third'];
    for (let n = 1; n <= at; n++) {
      const editor = await fsp.open(file, 'r+');
      const read = Buffer.from(writes[n - 1] ?? '');
      const spies: { mockRestore(): void }[] = [];
      if (n === at) {
        const rename = fsp.rename;
        spies.push(
          spyOn(fsp, 'rename').mockImplementation((async (from: string, to: string) => {
            await editor.write('LATE', 0);
            await rename(from, to);
            isPlaced = true;
          }) as typeof fsp.rename),
          spyOn(fsp, 'readFile').mockImplementation((async (path: string, ...rest: never[]) => {
            if (isPlaced && String(path).startsWith(backup.root)) throw new Error('EIO: planned');
            return original(path, ...rest);
          }) as typeof fsp.readFile)
        );
      }
      await guard.replaceText(file, { read, next: writes[n] ?? '' });
      for (const spy of spies) spy.mockRestore();
      await editor.close();
    }
    const [entry] = guard.replaced?.unread ?? [];
    expect(entry?.path).toBe(NAME);
    expect(await text(join(guard.replaced?.folder ?? '', entry?.backup ?? ''))).toStartWith('LATE');
    expect(guard.replaced?.files).toContainEqual(entry as never);
  });

  it('names a link that gave way', async () => {
    const guard = new ReplaceGuard(project, backup);
    await rm(file);
    await symlink('../outside.json', file);
    await guard.replaceText(file, { read: null, next: NEW });
    expect(guard.replaced?.links).toEqual([{ path: NAME, target: '../outside.json' }]);
  });

  it('leaves the names of a second file alone', async () => {
    await link(file, join(project, 'second.json'));
    await replace();
    expect(await text(join(project, 'second.json'))).toBe(OLD);
    expect(await modeOf(join(project, 'second.json'))).toBe(0o644);
  });
});
