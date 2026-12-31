/**
 * Every hook name that `update --all` and `sync:hooks --local` print, against a fixed list for each
 * group (M04, N25). Real processes, run from a copy of the package whose list of retired hooks has
 * one more entry: which hooks a release replaces must not decide what this test shows.
 */

import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  convertHooksJson,
  type RawHooksJson,
  type SettingsHooksBlock,
} from '../../src/core/hooks-settings.js';
import { hookIdentity } from '../../src/core/retired-hooks.js';
import { copyPackage, type PackageCopy } from '../helpers/package-copy.js';

const TEST_MS = 120_000;
const SHARED = '.claude/settings.json';
const LOCAL = '.claude/settings.local.json';
const HOOKS_JSON = '.claude/hooks/hooks.json';
const SCRIPTS = '.claude/hooks/scripts';

/** Retired scripts: not there, edited by the user, called inside a longer command */
const GONE = `${SCRIPTS}/stop-console-audit.sh`;
const EDITED = `${SCRIPTS}/stale-todo-scanner.sh`;
const WRAPPED = `${SCRIPTS}/auto-dev-token-summary.sh`;
/** A script of the user that is only in a backup */
const LOST = `${SCRIPTS}/lost.sh`;
const COPY = `.claude-backup-20261201000000/claude/hooks/scripts/lost.sh`;
/** Shipped ones that stay */
const AUDIT = `${SCRIPTS}/audit-log.sh`;
const STAGES = `${SCRIPTS}/stage-blocker.sh`;
/** The group of a hook that the copy of the package calls retired and replaced by the audit log */
const FORMER = 'Fixture: an inline hook of an older version';
/** A group that is retired without a successor; none of its hooks calls a script */
const RETIRED_GROUP = 'Log PR URL and provide review command after PR creation';

interface Group {
  matcher?: string;
  description?: string;
  hooks: Record<string, unknown>[];
}
interface Placed {
  event: string;
  group: Group;
}

const command = (text: string) => ({ type: 'command', command: text });
const OLD_HOOK = command("echo 'an older version'");
const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** The lines below each header that is about hooks. */
function groupsOf(output: string): Record<string, string[]> {
  const groups: Record<string, string[]> = {};
  let current: string[] | undefined;
  for (const line of output.split('\n')) {
    if (line.startsWith('  - ')) current?.push(line.slice(4));
    else {
      current = undefined;
      if (/hook.*:$/.test(line)) {
        current = [];
        groups[line] = current;
      }
    }
  }
  return groups;
}

let copy: PackageCopy;
let generated: SettingsHooksBlock;
let audit: Placed;
let stages: Placed;

const placeOf = (script: string): Placed => {
  for (const [event, groups] of Object.entries(generated)) {
    for (const group of groups) {
      const hooks = group.hooks.filter((hook) => JSON.stringify(hook).includes(script));
      if (hooks.length > 0) return { event, group: { ...group, hooks } as Group };
    }
  }
  throw new Error(`${script} is not registered`);
};

beforeAll(async () => {
  copy = await copyPackage();
  const source = await readFile(join(copy.root, 'templates', HOOKS_JSON), 'utf-8');
  generated = convertHooksJson(JSON.parse(source) as RawHooksJson).hooks;
  [audit, stages] = [placeOf(AUDIT), placeOf(STAGES)];
  const list = join(copy.root, 'templates/retired-hooks.json');
  const retired = JSON.parse(await readFile(list, 'utf-8'));
  const { event, group } = audit;
  retired.hooks.push({
    event,
    description: FORMER,
    replacedBy: hookIdentity(event, group.matcher, group.hooks[0] ?? {}),
    hashes: [hookIdentity(event, group.matcher, OLD_HOOK)],
  });
  await writeFile(list, pretty(retired));
}, TEST_MS);
afterAll(async () => {
  await copy?.dispose();
}, TEST_MS);

async function put(folder: string, path: string, content: string): Promise<void> {
  await mkdir(dirname(join(folder, path)), { recursive: true });
  await writeFile(join(folder, path), content);
}

/** `registered` and one hook of every kind that is named; also the files they need. */
async function seedHooks(folder: string, registered: readonly Placed[]): Promise<void> {
  const { matcher } = audit.group;
  const placed: Placed[] = [
    ...registered,
    {
      event: audit.event,
      group: { matcher, description: FORMER, hooks: [OLD_HOOK, command('echo beside')] },
    },
    { event: 'Stop', group: { hooks: [command(`bash ${GONE}`), command(`bash ${EDITED}`)] } },
    { event: 'Stop', group: { hooks: [command(`cat | bash ${WRAPPED} --secret`)] } },
    { event: 'Stop', group: { hooks: [command(`bash ${LOST}`)] } },
    {
      event: 'PostToolUse',
      group: { matcher: 'Bash', description: RETIRED_GROUP, hooks: [command('echo own')] },
    },
  ];
  const hooks: Record<string, Group[]> = {};
  for (const { event, group } of placed) hooks[event] = [...(hooks[event] ?? []), group];
  await put(folder, LOCAL, pretty({ hooks }));
  await put(folder, EDITED, '#!/bin/bash\n# mine\n');
  await put(folder, COPY, '#!/bin/bash\n');
}

const MISSING =
  '1 file(s) that your hooks call are missing. Where a backup has a copy, it is named. Copy it back or remove the hook:';
const STILL = (count: number): string =>
  `${count} hook(s) still call a retired script. The script stays as long as they do:`;
const lines = () => ({
  gone: `Stop: ${GONE}`,
  former: `${audit.event}: ${FORMER}`,
  edited: `Stop: ${EDITED}`,
  own: `PostToolUse: ${RETIRED_GROUP}`,
  beside: `${audit.event}: ${FORMER} -> ${audit.group.description}`,
  wrapped: `Stop: ${WRAPPED} (${LOCAL})`,
  lost: `${LOST} -> ${COPY}`,
});
const keptGroups = () => {
  const { edited, own, beside } = lines();
  return {
    'Kept 1 retired hook(s), because you edited or preserve the script:': [edited],
    'Kept 1 hook(s) of yours in groups that oh-my-customcode no longer ships:': [own],
    'Kept 1 hook(s) of yours that now run next to the hook that replaced their group; remove them if both do the same:':
      [beside],
  };
};

describe('update --all', () => {
  it(
    'names each hook in its group, in every project, and what is left again in the next run',
    async () => {
      const [first, second] = ['a', 'b'].map((name) => join(copy.home, name)) as [string, string];
      const rest = Object.entries(generated).flatMap(([event, groups]) =>
        groups.flatMap((group): Placed[] => {
          const hooks = group.hooks.filter((hook) => !JSON.stringify(hook).includes(AUDIT));
          return hooks.length > 0 ? [{ event, group: { ...group, hooks } as Group }] : [];
        })
      );
      for (const project of [first, second]) {
        await mkdir(project);
        const { exitCode } = await copy.omcustom(project, 'init', '--yes', '--lang', 'en');
        expect(exitCode).toBe(0);
      }
      await seedHooks(first, rest);
      const { gone, former, edited, wrapped, lost } = lines();
      const changed = {
        'Unregistered 1 hook(s) that oh-my-customcode no longer ships:': [gone],
        'Replaced 1 hook(s) of an older version by the current ones:': [former],
        ...keptGroups(),
        [STILL(1)]: [wrapped],
        [MISSING]: [lost],
      };

      const dry = await copy.omcustom(copy.home, 'update', '--all', '--dry-run');
      expect(groupsOf(dry.output)).toEqual(
        Object.fromEntries(
          Object.entries(changed).map(([header, names]) => [
            header
              .replace('Unregistered', 'Would unregister')
              .replace('Replaced 1', 'Would replace 1'),
            names,
          ])
        )
      );
      const real = await copy.omcustom(copy.home, 'update', '--all');
      expect(real.exitCode).toBe(0);
      expect(groupsOf(real.output)).toEqual(changed);

      const again = await copy.omcustom(copy.home, 'update', '--all');
      expect(groupsOf(again.output)).toEqual({
        [STILL(2)]: [`${edited} (${LOCAL})`, wrapped],
        [MISSING]: [lost],
      });
      for (const { output } of [dry, real, again]) expect(output).not.toContain('--secret');
    },
    TEST_MS
  );
});

describe('sync:hooks --local', () => {
  it(
    'names each hook in its group, with --check as well, and nothing twice',
    async () => {
      const script = 'scripts/sync-hooks-settings.ts';
      await seedHooks(copy.root, [audit, stages]);
      for (const path of [HOOKS_JSON, `templates/${HOOKS_JSON}`]) {
        const source = JSON.parse(await readFile(join(copy.root, path), 'utf-8'));
        source.hooks.Stop.push({ hooks: [command(`bash ${GONE}`)] });
        await put(copy.root, path, pretty(source));
      }
      const { gone, former, wrapped, lost } = lines();
      const changed = {
        'Unregistered 1 hook(s) that oh-my-customcode no longer ships:': [gone],
        'Replaced 1 hook(s) of an older version by the current ones:': [former],
        ...keptGroups(),
        [STILL(1)]: [wrapped],
        [MISSING]: [lost],
        'Removed 2 hook(s) from settings.local.json that settings.json registers as well:': [
          `${audit.event}: ${AUDIT}`,
          `${stages.event}: ${STAGES}`,
        ].sort(),
        'Left out 1 retired hook(s) that hooks.json still declares:': [gone],
      };
      const sorted = (groups: Record<string, string[]>) =>
        Object.fromEntries(Object.entries(groups).map(([header, names]) => [header, names.sort()]));

      const check = await copy.run(script, ['--check', '--local'], copy.root);
      expect(check.exitCode).toBe(1);
      expect(sorted(groupsOf(check.output))).toEqual(
        Object.fromEntries(
          Object.entries(changed).map(([header, names]) => [
            header
              .replace('Unregistered', 'Would unregister')
              .replace('Replaced 1', 'Would replace 1')
              .replace('Removed', 'Would remove')
              .replace('Left out', 'Would leave out'),
            names,
          ])
        )
      );
      const real = await copy.run(script, ['--local'], copy.root);
      expect(real.exitCode).toBe(0);
      expect(sorted(groupsOf(real.output))).toEqual(changed);
      expect(await readFile(join(copy.root, SHARED), 'utf-8')).not.toContain(GONE);

      const again = await copy.run(script, ['--local'], copy.root);
      expect(Object.keys(groupsOf(again.output))).toEqual([
        STILL(2),
        MISSING,
        'Left out 1 retired hook(s) that hooks.json still declares:',
      ]);
    },
    TEST_MS
  );
});
