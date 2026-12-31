/**
 * Tests for the hooks.json -> settings.json sync generator (#1767).
 *
 * Fixtures are copies of the tracked files placed in a temp project root; the real repo
 * files are only ever read (the drift guard at the bottom runs in check mode).
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';
import * as fsp from 'node:fs/promises';
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { loadConfig, saveConfig } from '../../../src/core/config.js';
import { HooksSyncError, syncHooksSettings } from '../../../src/core/hooks-settings-sync.js';
import {
  allNew,
  brokenScripts,
  HOOKS_JSON,
  type HookLab,
  identityOf,
  type LabHook,
  listHooks,
  NEW_HOOKS,
  namesOf,
  OLD,
  OLD_HOOKS,
  openHookLab,
  SAME,
  SCRIPT,
  scriptBody,
  toHooks,
  toHooksJson,
} from '../../helpers/hook-lab.js';
import { runWithPlan } from '../../helpers/kill-at.js';

const REPO_ROOT = resolve(import.meta.dir, '../../..');

const TRACKED_FILES = [
  '.claude/hooks/hooks.json',
  '.claude/settings.json',
  'templates/.claude/hooks/hooks.json',
  'templates/.claude/settings.json',
] as const;

const ROOT_SETTINGS = '.claude/settings.json';
const TEMPLATE_SETTINGS = 'templates/.claude/settings.json';
const LOCAL_SETTINGS = '.claude/settings.local.json';

type Json = Record<string, unknown>;

let root: string;

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readText(rel: string): Promise<string> {
  return readFile(join(root, rel), 'utf-8');
}

async function readJson(rel: string): Promise<Json> {
  return JSON.parse(await readText(rel)) as Json;
}

async function writeJson(rel: string, data: unknown): Promise<void> {
  await writeFile(join(root, rel), `${JSON.stringify(data, null, 2)}\n`, 'utf-8');
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'omcustom-hookssync-'));
  for (const rel of TRACKED_FILES) {
    const dest = join(root, rel);
    await mkdir(dirname(dest), { recursive: true });
    await writeFile(dest, await readFile(join(REPO_ROOT, rel), 'utf-8'), 'utf-8');
  }
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('syncHooksSettings — no-op on in-sync fixtures', () => {
  it('leaves both settings files byte-identical and reports unchanged', async () => {
    const before = await Promise.all([readText(ROOT_SETTINGS), readText(TEMPLATE_SETTINGS)]);
    const result = await syncHooksSettings({ rootDir: root });
    expect(result.warnings).toEqual([]);
    expect(result.drifted).toEqual([]);
    expect(result.files).toEqual([
      { file: ROOT_SETTINGS, status: 'unchanged' },
      { file: TEMPLATE_SETTINGS, status: 'unchanged' },
    ]);
    expect(await readText(ROOT_SETTINGS)).toBe(before[0]);
    expect(await readText(TEMPLATE_SETTINGS)).toBe(before[1]);
  });

  it('does not touch the file (mtime unchanged) when nothing drifted', async () => {
    const before = (await stat(join(root, ROOT_SETTINGS))).mtimeMs;
    await new Promise((r) => setTimeout(r, 20));
    await syncHooksSettings({ rootDir: root });
    expect((await stat(join(root, ROOT_SETTINGS))).mtimeMs).toBe(before);
  });
});

describe('syncHooksSettings — drift detection and repair', () => {
  it('check mode reports drift without writing', async () => {
    const original = await readJson(ROOT_SETTINGS);
    await writeJson(ROOT_SETTINGS, { ...original, hooks: {} });
    const tampered = await readText(ROOT_SETTINGS);

    const result = await syncHooksSettings({ rootDir: root, check: true });
    expect(result.drifted).toEqual([ROOT_SETTINGS]);
    expect(result.files.find((f) => f.file === TEMPLATE_SETTINGS)?.status).toBe('unchanged');
    expect(await readText(ROOT_SETTINGS)).toBe(tampered);
  });

  it('write mode repairs the drift to the original bytes', async () => {
    const originalText = await readText(ROOT_SETTINGS);
    const original = JSON.parse(originalText) as Json;
    await writeJson(ROOT_SETTINGS, { ...original, hooks: {} });

    const result = await syncHooksSettings({ rootDir: root });
    expect(result.files.find((f) => f.file === ROOT_SETTINGS)?.status).toBe('updated');
    expect(result.drifted).toEqual([]);
    expect(await readText(ROOT_SETTINGS)).toBe(originalText);
  });

  it('writes nothing through a link that leads out of the root (O-05)', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'omcustom-hookssync-outside-'));
    try {
      const original = await readJson(ROOT_SETTINGS);
      const shared = `${JSON.stringify({ ...original, hooks: {} }, null, 2)}\n`;
      await writeFile(join(outside, 'settings.json'), shared);
      await rm(join(root, ROOT_SETTINGS));
      await symlink(join(outside, 'settings.json'), join(root, ROOT_SETTINGS));

      const result = await syncHooksSettings({ rootDir: root });

      expect(result.files[0]).toEqual({ file: ROOT_SETTINGS, status: 'updated' });
      expect(await readFile(join(outside, 'settings.json'), 'utf-8')).toBe(shared);
      expect((await lstat(join(root, ROOT_SETTINGS))).isFile()).toBe(true);
      expect((await readJson(ROOT_SETTINGS)).hooks).toEqual(original.hooks);
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('preserves every non-hook key and key order when regenerating', async () => {
    const original = await readJson(ROOT_SETTINGS);
    const tampered = { ...original, hooks: {}, customKey: { nested: [1, 2, 3] } };
    await writeJson(ROOT_SETTINGS, tampered);

    await syncHooksSettings({ rootDir: root });
    const after = await readJson(ROOT_SETTINGS);
    expect(Object.keys(after)).toEqual(Object.keys(tampered));
    expect(after.customKey).toEqual({ nested: [1, 2, 3] });
    expect(after.permissions).toEqual(original.permissions);
    expect(after.statusLine).toEqual(original.statusLine);
    expect(after.hooks).toEqual(original.hooks);
  });
});

describe('syncHooksSettings — the text that it replaces', () => {
  const own = { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo mine' }] };

  it('keeps the whole original of every file it writes, and names it', async () => {
    // A hook that nobody committed, a big integer and a double key, which JSON cannot carry over
    const originals = new Map<string, string>();
    for (const rel of [ROOT_SETTINGS, TEMPLATE_SETTINGS]) {
      const settings = await readJson(rel);
      const text = JSON.stringify({ ...settings, hooks: { Stop: [own] } }, null, 2).replace(
        '{',
        '{\n  "mine": 12345678901234567890,\n  "model": "a",\n  "model": "b",'
      );
      originals.set(rel, text);
      await writeFile(join(root, rel), text);
    }

    const { files, replacedFiles } = await syncHooksSettings({ rootDir: root });

    expect(files.map(({ status }) => status)).toEqual(['updated', 'updated']);
    expect(await readText(ROOT_SETTINGS)).not.toContain('echo mine');
    // No `.claude` folder in the backup, from which Claude Code would load the old settings
    expect(replacedFiles?.files).toEqual([
      { path: ROOT_SETTINGS, backup: 'claude/settings.json' },
      { path: TEMPLATE_SETTINGS, backup: 'templates/claude/settings.json' },
    ]);
    for (const { path, backup } of replacedFiles?.files ?? []) {
      const kept = await readFile(join(replacedFiles?.folder ?? '', backup), 'utf-8');
      expect(kept).toBe(originals.get(path) ?? '');
    }

    expect((await syncHooksSettings({ rootDir: root })).replacedFiles).toBeUndefined();
  });

  const OUT_OF_DATE = { hooks: {}, mine: 1 };

  it.skipIf(process.getuid?.() === 0)(
    'writes neither file when one of them cannot be written',
    async () => {
      for (const rel of [ROOT_SETTINGS, TEMPLATE_SETTINGS]) await writeJson(rel, OUT_OF_DATE);
      const before = await readText(ROOT_SETTINGS);
      await chmod(join(root, TEMPLATE_SETTINGS), 0o444);
      await expect(syncHooksSettings({ rootDir: root })).rejects.toThrow('EACCES');
      expect(await readText(ROOT_SETTINGS)).toBe(before);
      expect((await readdir(root)).sort()).toEqual(['.claude', 'templates']);
    }
  );

  it('a failure in the middle says where the original of the first file is, also as a script', async () => {
    for (const rel of [ROOT_SETTINGS, TEMPLATE_SETTINGS]) await writeJson(rel, OUT_OF_DATE);
    const before = await readText(ROOT_SETTINGS);
    const original = fsp.rename;
    const spy = spyOn(fsp, 'rename').mockImplementation((async (from: string, to: string) => {
      if (to.endsWith(TEMPLATE_SETTINGS)) throw new Error('EIO: planned');
      return original(from, to);
    }) as typeof fsp.rename);
    const err = await syncHooksSettings({ rootDir: root }).then(
      () => null,
      (reason: unknown) => reason
    );
    spy.mockRestore();
    expect(err).toBeInstanceOf(HooksSyncError);
    const { message, replacedFiles } = err as HooksSyncError;
    expect(message).toContain('EIO: planned');
    const [entry] = replacedFiles?.files ?? [];
    expect(entry?.path).toBe(ROOT_SETTINGS);
    const kept = join(replacedFiles?.folder ?? '', entry?.backup ?? '');
    expect(await readFile(kept, 'utf-8')).toBe(before);
    expect(await readJson(ROOT_SETTINGS)).not.toEqual(OUT_OF_DATE);

    // The script works in the folder above its own
    await writeJson(ROOT_SETTINGS, OUT_OF_DATE);
    await mkdir(join(root, 'scripts'));
    const script = 'scripts/sync-hooks-settings.ts';
    await writeFile(join(root, script), await readFile(join(REPO_ROOT, script)));
    await symlink(join(REPO_ROOT, 'src'), join(root, 'src'));
    // The second rename that replaces a file; the first ones are of the lock
    const run = async (at?: number) => {
      const plan = { at, error: 'EIO', below: join(await realpath(root), 'templates') };
      return runWithPlan([join(root, script)], plan);
    };
    const output = (await run(1)).output;
    expect(output).toContain('sync-hooks-settings: EIO: planned');
    expect(output).toContain('.claude/settings.json -> claude/settings.json');
  });

  it('--check makes no folder', async () => {
    await writeJson(ROOT_SETTINGS, { ...(await readJson(ROOT_SETTINGS)), hooks: { Stop: [own] } });
    const before = await readdir(root);
    const result = await syncHooksSettings({ rootDir: root, check: true });
    expect(result.drifted).toContain(ROOT_SETTINGS);
    expect(result.replacedFiles).toBeUndefined();
    expect(await readdir(root)).toEqual(before);
  });
});

describe('syncHooksSettings — missing / invalid inputs', () => {
  it('rejects with an explicit message when hooks.json is missing', async () => {
    await rm(join(root, '.claude/hooks/hooks.json'));
    await expect(syncHooksSettings({ rootDir: root })).rejects.toThrow(
      /hooks\.json.*not found|not found.*hooks\.json/
    );
  });

  it('rejects with an explicit message when a target settings file is missing, creating nothing', async () => {
    await rm(join(root, TEMPLATE_SETTINGS));
    await expect(syncHooksSettings({ rootDir: root })).rejects.toThrow(
      /settings\.json.*not found|not found.*settings\.json/
    );
    expect(await exists(join(root, TEMPLATE_SETTINGS))).toBe(false);
  });

  it('writes nothing when a later target fails validation (inputs are validated first)', async () => {
    const original = await readJson(ROOT_SETTINGS);
    await writeJson(ROOT_SETTINGS, { ...original, hooks: {} });
    const tampered = await readText(ROOT_SETTINGS);
    await rm(join(root, TEMPLATE_SETTINGS));

    await expect(syncHooksSettings({ rootDir: root })).rejects.toThrow();
    expect(await readText(ROOT_SETTINGS)).toBe(tampered);
  });

  it('rejects invalid JSON in a settings file instead of clobbering it', async () => {
    await writeFile(join(root, ROOT_SETTINGS), '{ not json', 'utf-8');
    await expect(syncHooksSettings({ rootDir: root })).rejects.toThrow(/not valid JSON/);
    expect(await readText(ROOT_SETTINGS)).toBe('{ not json');
  });
});

describe('syncHooksSettings — local option', () => {
  const localFixture = (): Json => ({
    statusLine: { type: 'command', command: '.claude/statusline.sh' },
    permissions: { defaultMode: 'bypassPermissions' },
    hooks: { Stop: [] },
    userKey: 'keep-me',
  });

  it('never creates settings.local.json when it is absent', async () => {
    const result = await syncHooksSettings({ rootDir: root, local: true });
    expect(await exists(join(root, LOCAL_SETTINGS))).toBe(false);
    expect(result.files.map((f) => f.file)).toEqual([ROOT_SETTINGS, TEMPLATE_SETTINGS]);
  });

  it('takes hooks that settings.json registers as well out of settings.local.json', async () => {
    const { hooks } = await readJson(ROOT_SETTINGS);
    await writeJson(LOCAL_SETTINGS, { ...localFixture(), hooks });

    const result = await syncHooksSettings({ rootDir: root, local: true });

    expect(result.files.find((f) => f.file === LOCAL_SETTINGS)?.status).toBe('updated');
    const local = await readJson(LOCAL_SETTINGS);
    expect(Object.values(local.hooks as Json).flat()).toEqual([]);
    expect(local.userKey).toBe('keep-me');
    expect(local.permissions).toEqual({ defaultMode: 'bypassPermissions' });
    expect(local.statusLine).toEqual({ type: 'command', command: '.claude/statusline.sh' });
    expect((await readJson(ROOT_SETTINGS)).hooks).toEqual(hooks);
  });

  it('leaves settings.local.json as it is when it has nothing of omcustom', async () => {
    await writeJson(LOCAL_SETTINGS, localFixture());
    const before = await readText(LOCAL_SETTINGS);
    const result = await syncHooksSettings({ rootDir: root, local: true });
    expect(result.files.find((f) => f.file === LOCAL_SETTINGS)?.status).toBe('unchanged');
    expect(await readText(LOCAL_SETTINGS)).toBe(before);
  });

  it('leaves settings.local.json alone when the local option is off', async () => {
    await writeJson(LOCAL_SETTINGS, localFixture());
    const before = await readText(LOCAL_SETTINGS);
    await syncHooksSettings({ rootDir: root });
    expect(await readText(LOCAL_SETTINGS)).toBe(before);
  });

  it('check + local reports a stale local file as drifted without writing', async () => {
    const { hooks } = await readJson(ROOT_SETTINGS);
    await writeJson(LOCAL_SETTINGS, { ...localFixture(), hooks });
    const before = await readText(LOCAL_SETTINGS);
    const result = await syncHooksSettings({ rootDir: root, local: true, check: true });
    expect(result.drifted).toEqual([LOCAL_SETTINGS]);
    expect(await readText(LOCAL_SETTINGS)).toBe(before);
  });
});

describe('tracked files drift guard (read-only, real repo)', () => {
  it('reports no drift between hooks.json and settings.json (root and templates)', async () => {
    const result = await syncHooksSettings({ rootDir: REPO_ROOT, check: true });
    expect(result.warnings).toEqual([]);
    expect(result.drifted).toEqual([]);
  });
});

describe('syncHooksSettings — local preservation and exact retirement', () => {
  const retiredDescription =
    'RTK auto-intercept — transparently rewrites CLI commands through RTK proxy when available (R013 advisory)';
  const generatedGroup = {
    matcher: 'Bash',
    description: 'Fixture generated audit',
    hooks: [{ type: 'command', command: 'bash .claude/hooks/scripts/fixture-audit.sh' }],
  };
  const rtkCommand = 'bash .claude/hooks/scripts/rtk-intercept.sh';
  const sibling = { type: 'command', command: 'bash ~/team/user-audit.sh --strict' };

  async function seed() {
    const hooksSource = { hooks: { PreToolUse: [generatedGroup] } };
    await writeJson('.claude/hooks/hooks.json', hooksSource);
    await writeJson('templates/.claude/hooks/hooks.json', hooksSource);
    const local = {
      customKey: { preserved: true },
      permissions: { defaultMode: 'default' },
      statusLine: { type: 'command', command: 'user-statusline' },
      hooks: {
        PreToolUse: [
          {
            matcher: 'Bash',
            description: retiredDescription,
            hooks: [{ type: 'command', command: rtkCommand }, sibling],
          },
          { matcher: 'UserTool', hooks: [{ type: 'command', command: rtkCommand }] },
          { matcher: 'Bash', hooks: 'unknown-shape' },
          null,
        ],
        UserEvent: [{ hooks: [sibling] }],
      },
    };
    await writeJson(LOCAL_SETTINGS, local);
    return local;
  }

  it('preserves local user siblings/other matcher/unknown shape/keys while replacing both tracked targets', async () => {
    const localBefore = await seed();
    const sourceBefore = await Promise.all([
      readText('.claude/hooks/hooks.json'),
      readText('templates/.claude/hooks/hooks.json'),
    ]);
    const result = await syncHooksSettings({ rootDir: root, local: true });
    expect(result.warnings).toEqual([]);
    expect(result.drifted).toEqual([]);
    expect(result.files).toEqual(
      [ROOT_SETTINGS, TEMPLATE_SETTINGS, LOCAL_SETTINGS].map((file) => ({
        file,
        status: 'updated',
      }))
    );
    for (const target of [ROOT_SETTINGS, TEMPLATE_SETTINGS]) {
      expect((await readJson(target)).hooks).toEqual({ PreToolUse: [generatedGroup] });
    }
    const local = await readJson(LOCAL_SETTINGS);
    expect(local.customKey).toEqual(localBefore.customKey);
    expect(local.permissions).toEqual(localBefore.permissions);
    expect(local.statusLine).toEqual(localBefore.statusLine);
    // The RTK script is gone, so its call goes under every matcher; settings.json has the rest
    expect(local.hooks).toEqual({
      PreToolUse: [
        { matcher: 'Bash', description: retiredDescription, hooks: [sibling] },
        ...localBefore.hooks.PreToolUse.slice(2),
      ],
      UserEvent: localBefore.hooks.UserEvent,
    });
    expect(
      await Promise.all([
        readText('.claude/hooks/hooks.json'),
        readText('templates/.claude/hooks/hooks.json'),
      ])
    ).toEqual(sourceBefore);
    const bytes = await Promise.all(
      [ROOT_SETTINGS, TEMPLATE_SETTINGS, LOCAL_SETTINGS].map(readText)
    );
    const second = await syncHooksSettings({ rootDir: root, local: true });
    expect(second.files.every((file) => file.status === 'unchanged')).toBe(true);
    expect(second.warnings).toEqual([]);
    expect(
      await Promise.all([ROOT_SETTINGS, TEMPLATE_SETTINGS, LOCAL_SETTINGS].map(readText))
    ).toEqual(bytes);
  });

  it('check reports all three drifted targets and writes none', async () => {
    await seed();
    const targets = [ROOT_SETTINGS, TEMPLATE_SETTINGS, LOCAL_SETTINGS];
    const before = await Promise.all(targets.map(readText));
    const result = await syncHooksSettings({ rootDir: root, local: true, check: true });
    expect(result.drifted).toEqual(targets);
    expect(result.warnings).toEqual([]);
    expect(await Promise.all(targets.map(readText))).toEqual(before);
  });

  it('converter warnings prevent every target write rather than partially updating', async () => {
    await seed();
    await writeJson('templates/.claude/hooks/hooks.json', {
      hooks: {
        PreToolUse: [{ matcher: '&& (', hooks: [{ type: 'command', command: 'echo fixture' }] }],
      },
    });
    const targets = [ROOT_SETTINGS, TEMPLATE_SETTINGS, LOCAL_SETTINGS];
    const before = await Promise.all(targets.map(readText));
    const result = await syncHooksSettings({ rootDir: root, local: true });
    expect(result.warnings.length).toBeGreaterThan(0);
    expect(result.warnings.some((warning) => warning.includes(TEMPLATE_SETTINGS))).toBe(true);
    expect(result.files.every((file) => file.status === 'drifted')).toBe(true);
    expect(await Promise.all(targets.map(readText))).toEqual(before);
  });

  it.each([
    '{ not json',
    '[]',
    'null',
    '{"hooks":[]}',
  ])('unusable local %j cannot cause tracked half-writes', async (text) => {
    await seed();
    await writeFile(join(root, LOCAL_SETTINGS), text, 'utf8');
    const targets = [ROOT_SETTINGS, TEMPLATE_SETTINGS, LOCAL_SETTINGS];
    const before = await Promise.all(targets.map(readText));
    await expect(syncHooksSettings({ rootDir: root, local: true })).rejects.toThrow(LOCAL_SETTINGS);
    expect(await Promise.all(targets.map(readText))).toEqual(before);
  });
});

// The settings.local.json of a maintainer: written by older releases, next to a generated settings.json
describe('syncHooksSettings — hooks that omcustom no longer ships, in settings.local.json', () => {
  let lab: HookLab;
  beforeEach(async () => {
    lab = await openHookLab();
  });
  afterEach(async () => {
    await lab.close();
  });

  /** The project gets the layout of this repository: hooks.json and settings.json twice. */
  async function seedRepository(local: readonly LabHook[]): Promise<void> {
    await lab.seed({ version: 'current', shared: toHooks(OLD_HOOKS), local: toHooks(local) });
    for (const path of Object.values(SCRIPT)) await rm(join(lab.project, path));
    await lab.put(`templates/${HOOKS_JSON}`, await lab.text(HOOKS_JSON));
    await lab.put(`templates/${ROOT_SETTINGS}`, '{}\n');
  }

  it('leaves no reference to a missing script, no duplicate, and every hook of the user', async () => {
    const own: LabHook[] = [
      { ...OLD.notify, hook: { type: 'command', command: 'bash mine.sh' } },
      { ...OLD.collector, description: 'mine', hook: { type: 'command', command: 'echo mine' } },
      { ...OLD.alpha, hook: { ...OLD.alpha.hook, command: `${OLD.alpha.hook.command}\n# mine` } },
    ];
    await seedRepository([...OLD_HOOKS, ...NEW_HOOKS, ...own]);

    const result = await syncHooksSettings({ rootDir: lab.project, local: true });

    expect(result.files.map(({ status }) => status)).toEqual(['updated', 'updated', 'updated']);
    expect(await brokenScripts(lab)).toEqual([]);
    const [shared, local] = [await lab.hooks(ROOT_SETTINGS), await lab.hooks(LOCAL_SETTINGS)];
    expect(namesOf(shared)).toEqual(allNew());
    expect(listHooks(local).map(identityOf).sort()).toEqual(own.map(identityOf).sort());

    const again = await syncHooksSettings({ rootDir: lab.project, local: true });
    expect(again.files.map(({ status }) => status)).toEqual([
      'unchanged',
      'unchanged',
      'unchanged',
    ]);
    expect(await lab.hooks(LOCAL_SETTINGS)).toEqual(local);
  });

  it('--check foretells what the run does, also with a settings.json that is out of date', async () => {
    const audit = OLD_HOOKS.filter(({ hook }) => hook.command?.includes('lab-audit.sh'));
    expect(audit).toHaveLength(1);
    for (const local of [audit, []]) {
      await seedRepository(local);
      const statuses = async (check: boolean) => {
        const { files, localChanges } = await syncHooksSettings({
          rootDir: lab.project,
          local: true,
          check,
        });
        return {
          changed: files.filter(({ status }) => status !== 'unchanged').length,
          localChanges,
        };
      };

      const planned = await statuses(true);

      expect(planned.changed).toBe(local.length === 0 ? 2 : 3);
      expect(await statuses(false)).toEqual(planned);
    }
  });

  it('leaves retired hooks that hooks.json still declares out of every file, and names them once', async () => {
    await seedRepository([OLD.collector]);
    const old = JSON.stringify(toHooksJson([...NEW_HOOKS, OLD.collector, OLD.pause]));
    for (const path of [HOOKS_JSON, `templates/${HOOKS_JSON}`]) await lab.put(path, old);
    const run = (check = false) => syncHooksSettings({ rootDir: lab.project, local: true, check });
    const names = [
      { event: 'Stop', label: SCRIPT.collector },
      { event: 'PreToolUse', label: OLD.pause.description },
    ];

    for (const { leftOut, warnings } of [await run(true), await run()]) {
      // The condition of the pause is not in the table of the converter: no matter, it is retired
      expect(warnings).toEqual([]);
      expect(leftOut).toHaveLength(2);
      expect(leftOut).toEqual(expect.arrayContaining(names));
    }

    for (const path of [ROOT_SETTINGS, TEMPLATE_SETTINGS]) {
      expect(namesOf(await lab.hooks(path))).toEqual(allNew());
    }
    expect(namesOf(await lab.hooks(LOCAL_SETTINGS))).toEqual([]);
    expect(await lab.text(HOOKS_JSON)).toBe(old);
    const { files } = await run();
    expect(files.map(({ status }) => status)).toEqual(['unchanged', 'unchanged', 'unchanged']);
  });

  it('names the hooks that settings.json registers as well, and no kept hook of settings.json', async () => {
    const own = { ...OLD.collector, hook: { type: 'command', command: 'echo mine' } };
    await seedRepository([SAME.audit, SAME.sound, own]);
    // A preserved hooks.json that keeps an old hook: it is generated, so it is nobody's own
    const old = JSON.stringify(toHooksJson([...Object.values(SAME), OLD.notify]));
    for (const path of [HOOKS_JSON, `templates/${HOOKS_JSON}`]) await lab.put(path, old);
    const audit = { event: 'Stop', label: SAME.audit.hook.command?.match(/\.claude[^"]+/)?.[0] };
    const sound = { event: 'Notification', label: SAME.sound.description };

    for (const check of [true, false]) {
      const result = await syncHooksSettings({ rootDir: lab.project, local: true, check });
      expect(result.localChanges?.dropped).toHaveLength(2);
      expect(result.localChanges?.dropped).toEqual(expect.arrayContaining([audit, sound]));
      expect(result.localChanges?.kept).toEqual([
        { file: 'local', event: 'Stop', label: own.description, reason: 'own' },
      ]);
    }
    const again = await syncHooksSettings({ rootDir: lab.project, local: true });
    expect(again.localChanges?.dropped).toEqual([]);
  });

  it('names what it took out, and keeps the call of a script that is preserved', async () => {
    await seedRepository([OLD.pause, OLD.collector]);
    const config = await loadConfig(lab.project);
    config.preserveFiles = [SCRIPT.collector];
    await saveConfig(lab.project, config);
    await lab.put(SCRIPT.collector, scriptBody(SCRIPT.collector));

    const { localChanges } = await syncHooksSettings({ rootDir: lab.project, local: true });

    expect(namesOf(await lab.hooks(LOCAL_SETTINGS))).toEqual(['old collector']);
    expect(localChanges?.unregistered.map(({ label }) => label)).toEqual([OLD.pause.description]);
  });
});
