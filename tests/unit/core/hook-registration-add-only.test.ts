/**
 * The add-only merge behind `omcustom update` and `omcustom doctor --fix` (#2117): whatever a
 * settings file holds, registering missing hooks removes, replaces and reorders nothing.
 */

import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  addUnregisteredHooks,
  findUnregisteredHooks,
  LEGACY_SUCCESSORS,
} from '../../../src/core/hook-group-merge.js';
import {
  convertHooksJson,
  type RawHooksJson,
  type SettingsHookCommand,
  type SettingsHookEntry,
} from '../../../src/core/hooks-settings.js';
import { resolveTemplatePath } from '../../../src/utils/fs.js';

/** Group descriptions of past releases. */
const OLD_DESCRIPTIONS = [
  ...Object.keys(LEGACY_SUCCESSORS),
  // SubagentStop, v1.1.53..v1.1.55
  'Record agent outcomes + auto-continue workflow + R007/R008 drift advisory on subagent completion (autonomous-loop re-entry, #1545)',
  // FileChanged, until v2.0.8
  'Validate externally modified files — advisory staleness warning (v2.1.83+)',
];

const generated = convertHooksJson(
  JSON.parse(readFileSync(resolveTemplatePath('.claude/hooks/hooks.json'), 'utf-8')) as RawHooksJson
).hooks;

// biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell variable, not a template
const ANCHOR = '${CLAUDE_PROJECT_DIR:-.}';
const command = (text: string) => ({ type: 'command', command: text });
const script = (name: string, args = '') =>
  command(`bash "${ANCHOR}/.claude/hooks/scripts/${name}"${args}`);

const pair = {
  matcher: 'Bash',
  description: 'pair',
  hooks: [script('a.sh'), script('b.sh', ' run')],
};
const single = {
  matcher: 'Write',
  description: 'inline',
  hooks: [command('input=$(cat)\nprintf generated >&2')],
};
const block = { PreToolUse: [pair, single] };

/** The shipped hooks plus the hook types and shapes a customized hooks.json can hold. */
const extended: Record<string, SettingsHookEntry[]> = {
  ...generated,
  PreToolUse: [
    ...(generated.PreToolUse ?? []),
    {
      matcher: 'Bash|Read',
      description: 'web',
      hooks: [{ type: 'http', url: 'https://a.test/1' }],
    },
    { matcher: 'Bash', hooks: [{ type: 'http', url: 'https://a.test/2', headers: { b: '1' } }] },
    { matcher: 'Read', description: 'multi 1', hooks: [script('multi.sh', ' one')] },
    { matcher: 'Glob', description: 'multi 2', hooks: [script('multi.sh', ' two')] },
    { matcher: 'Grep', description: 'multi 3', hooks: [script('multi.sh', ' three')] },
  ],
  Stop: [...(generated.Stop ?? []), { description: 'empty', hooks: [command('')] }],
};

/** Deterministic pseudo-random numbers (mulberry32), so a failing seed can be repeated. */
function random(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ownHook = (next: () => number) => command(`printf own-${Math.floor(next() * 1e6)}`);

/** The same script call the way a user, `/hooks` or an older release could have written it. */
function respelled(hook: SettingsHookCommand, next: () => number): unknown {
  const match = /^(?:bash )?"[^"]*(\.claude\/hooks\/[^"]+)"(.*)$/.exec(hook.command ?? '');
  if (!match) return hook;
  const [, path, args] = match;
  const spellings = [
    `bash ${path}${args}`,
    `./${path}${args}`,
    `bash "$CLAUDE_PROJECT_DIR/${path}"${args}`,
    `bash "$CLAUDE_PROJECT_DIR"/${path}${args}`,
    `bash "\${CLAUDE_PROJECT_DIR}/${path}"${args}`,
    `sh '/home/me/project/${path}'${args}`,
    `bash "$(git rev-parse --show-toplevel)/${path}"${args}`,
  ];
  return { ...hook, command: spellings[Math.floor(next() * spellings.length)] };
}

/** A generated group after a user (or an older release) changed it. */
function randomGroup(
  group: SettingsHookEntry,
  chance: (p: number) => boolean,
  next: () => number
): unknown {
  const changed: Record<string, unknown> = {
    ...group,
    hooks: group.hooks
      .filter(() => chance(0.8))
      .map((hook) => (chance(0.4) ? respelled(hook, next) : hook))
      .flatMap((hook) => (chance(0.2) ? [ownHook(next), hook] : [hook])),
  };
  if (chance(0.3) && group.matcher) {
    changed.matcher = shuffled(group.matcher.split('|'), next).join('|');
  }
  if (chance(0.15)) changed.userNote = { keep: [1, 2] };
  if (chance(0.1)) changed.matcher = 'UserChosen';
  if (chance(0.1)) delete changed.description;
  if (chance(0.1)) {
    changed.description = OLD_DESCRIPTIONS[Math.floor(next() * OLD_DESCRIPTIONS.length)];
  }
  return changed;
}

/** Fisher-Yates. */
function shuffled(items: unknown[], next: () => number): unknown[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/** Settings a user could have: owned groups cut, reordered, renamed, and mixed with own hooks. */
function randomHooks(next: () => number): Record<string, unknown> {
  const chance = (p: number) => next() < p;
  const result: Record<string, unknown> = {};
  for (const [event, groups] of Object.entries(structuredClone(extended))) {
    if (chance(0.15)) continue;
    if (chance(0.05)) {
      result[event] = chance(0.5) ? 'not an array' : { odd: true };
      continue;
    }
    const kept = groups.filter(() => chance(0.7)).map((group) => randomGroup(group, chance, next));
    if (chance(0.3)) kept.push({ matcher: 'Bash', hooks: [ownHook(next)] });
    if (chance(0.1)) kept.push(null, 'odd', { hooks: 'odd' });
    result[event] = shuffled(kept, next);
  }
  if (chance(0.5)) result.UnknownEvent = chance(0.5) ? [{ hooks: [ownHook(next)] }] : 7;
  return result;
}

const hooksOf = (group: unknown): unknown[] => {
  const hooks = (group as { hooks?: unknown } | null)?.hooks;
  return Array.isArray(hooks) ? hooks : [];
};

const countHooks = (hooks: Record<string, unknown>): number =>
  Object.values(hooks)
    .flatMap((value) => (Array.isArray(value) ? value : []))
    .flatMap(hooksOf).length;

/** Every old value is still there, unchanged and in order; new hooks and groups only follow. */
function expectOnlyAdditions(
  before: Record<string, unknown>,
  after: Record<string, unknown>
): void {
  expect(Object.keys(after).slice(0, Object.keys(before).length)).toEqual(Object.keys(before));
  for (const [event, value] of Object.entries(before)) {
    const now = after[event];
    if (!Array.isArray(value) || !Array.isArray(now)) {
      expect(now).toEqual(value);
      continue;
    }
    for (const [i, group] of value.entries()) {
      const kept = hooksOf(group).length;
      const trimmed =
        hooksOf(now[i]).length > kept ? { ...now[i], hooks: now[i].hooks.slice(0, kept) } : now[i];
      expect(trimmed).toEqual(group);
    }
  }
}

/** How often each script call and each other hook runs, per event and tool name. */
function runsPerTool(...settings: Array<Record<string, unknown> | undefined>): Map<string, number> {
  const namesOf = (group: unknown): string[] =>
    ((group as { matcher?: string } | null)?.matcher || '*').split('|');
  const groups = settings
    .flatMap((hooks) => Object.entries(hooks ?? {}))
    .flatMap(([event, value]) => (Array.isArray(value) ? value.map((g) => ({ event, g })) : []));
  const tools = new Set(Object.values(extended).flat().flatMap(namesOf));
  tools.add('UserChosen');
  const runs = new Map<string, number>();
  for (const { event, g } of groups) {
    const names = namesOf(g);
    for (const hook of hooksOf(g) as SettingsHookCommand[]) {
      const call = /hooks\/(\S+\.sh)["']?(.*)$/.exec(hook.command ?? '');
      const what = call ? `${call[1]}${call[2]}` : JSON.stringify(hook);
      for (const tool of names.includes('*') ? tools : names) {
        const key = `${event} ${tool} ${what}`;
        runs.set(key, (runs.get(key) ?? 0) + 1);
      }
    }
  }
  return runs;
}

describe('addUnregisteredHooks only adds', () => {
  // 1000 random settings; in four parts so that a busy machine keeps each inside the test timeout.
  it.each([
    1, 251, 501, 751,
  ])('keeps what is there, is idempotent and never doubles a hook (250 random settings from seed %i)', (firstSeed) => {
    let added = 0;
    for (let seed = firstSeed; seed < firstSeed + 250; seed++) {
      const next = random(seed);
      const before = randomHooks(next);
      const elsewhere = seed % 3 === 0 ? randomHooks(next) : undefined;
      const snapshot = structuredClone(before);
      const missing = findUnregisteredHooks(extended, before, elsewhere).filter(
        ({ event }) => before[event] === undefined || Array.isArray(before[event])
      );

      const after = addUnregisteredHooks(before, extended, elsewhere) as Record<string, unknown>;

      expect(before).toEqual(snapshot);
      expectOnlyAdditions(before, after);
      expect(countHooks(after) - countHooks(before)).toBe(missing.length);
      expect(addUnregisteredHooks(after, extended, elsewhere)).toEqual(after);
      const left = findUnregisteredHooks(extended, after, elsewhere);
      expect(left.filter(({ event }) => Array.isArray(after[event]))).toEqual([]);
      const runsBefore = runsPerTool(before, elsewhere);
      const doubled = [...runsPerTool(after, elsewhere)].filter(
        ([key, count]) => runsBefore.get(key) === 1 && count > 1
      );
      expect({ seed, doubled }).toEqual({ seed, doubled: [] });
      added += missing.length;
    }
    expect(added).toBeGreaterThan(1250);
  });

  it('adds to the group with the same description and matcher, keeping a user command in it', () => {
    const owned = { note: 'mine', ...pair, hooks: [command('printf mine'), script('a.sh')] };

    expect(addUnregisteredHooks({ PreToolUse: [owned] }, block, undefined)).toEqual({
      PreToolUse: [{ ...owned, hooks: [...owned.hooks, script('b.sh', ' run')] }, single],
    });
  });

  it('leaves a group alone whose content the user replaced', () => {
    for (const hooks of [
      [command('printf mine')],
      [script('mine.sh')],
      [{ type: 'http', url: 'u' }],
    ]) {
      const existing = { PreToolUse: [{ ...pair, hooks }, single] };
      expect(addUnregisteredHooks(existing, block, undefined)).toBe(existing);
    }
    // An emptied group holds no replacement.
    expect(
      addUnregisteredHooks({ PreToolUse: [{ ...pair, hooks: [] }] }, block, undefined)
    ).toEqual(block);
  });

  it('leaves values that are not in the shape of a hooks block alone', () => {
    for (const odd of [null, 5, 'x', []]) {
      expect(addUnregisteredHooks(odd, block, undefined)).toBe(odd);
    }
    expect(addUnregisteredHooks({ PreToolUse: 'nope' }, block, undefined)).toEqual({
      PreToolUse: 'nope',
    });
  });

  it('leaves a legacy group alone and does not add its successor next to it', () => {
    for (const [legacy, successor] of Object.entries(LEGACY_SUCCESSORS)) {
      const [event, group] =
        Object.entries(generated)
          .flatMap(([name, groups]) => groups.map((g) => [name, g] as const))
          .find(([, g]) => g.description === successor) ?? [];
      // hooks.json reworded the successor: update LEGACY_SUCCESSORS in the same change.
      if (!event || !group) throw new Error(`no current group is described as: ${successor}`);
      const isScript = group.hooks[0]?.command?.startsWith('bash ') === true;
      const existing = {
        [event]: [
          {
            ...group,
            description: legacy,
            matcher: isScript ? '*' : group.matcher,
            hooks: isScript ? group.hooks : [command('echo an old text')],
          },
        ],
      };

      expect(addUnregisteredHooks(existing, { [event]: [group] }, undefined)).toBe(existing);
    }
  });
});

describe('findUnregisteredHooks', () => {
  it('names scripts and descriptions, never inline command text', () => {
    expect(findUnregisteredHooks(block, undefined, undefined)).toEqual([
      { event: 'PreToolUse', matcher: 'Bash', label: 'scripts/a.sh' },
      { event: 'PreToolUse', matcher: 'Bash', label: 'scripts/b.sh' },
      { event: 'PreToolUse', matcher: 'Write', label: 'inline' },
    ]);
    expect(findUnregisteredHooks({ Stop: [{ hooks: [command('s')] }] }, {}, {})[0]?.label).toBe(
      'inline hook without a description'
    );
  });

  it('needs the same event', () => {
    const labels = (event: string) =>
      findUnregisteredHooks(block, { [event]: [{ ...pair, description: undefined }] }, {}).map(
        ({ label }) => label
      );

    expect(labels('PreToolUse')).toEqual(['inline']);
    expect(labels('PostToolUse')).toEqual(['scripts/a.sh', 'scripts/b.sh', 'inline']);
  });

  it('recognizes a script call in any spelling, but not another script', () => {
    const path = '.claude/hooks/scripts/a.sh';
    const missing = (hook: Record<string, unknown>) =>
      findUnregisteredHooks(
        { Stop: [{ hooks: [script('a.sh')] }] },
        { Stop: [{ hooks: [{ type: 'command', ...hook }] }] },
        undefined
      ).length;

    for (const text of [
      path,
      `./${path} --flag`,
      `bash "$CLAUDE_PROJECT_DIR/${path}"`,
      `bash "$CLAUDE_PROJECT_DIR"/${path}`,
      `sh -c "\\"$CLAUDE_PROJECT_DIR\\"/${path} | tee log"`,
      `cd /srv/app && /srv/app/${path}`,
      'bash .claude\\hooks\\scripts\\a.sh',
    ]) {
      expect({ text, missing: missing({ command: text }) }).toEqual({ text, missing: 0 });
    }
    expect(missing({ command: 'bash', args: [`$CLAUDE_PROJECT_DIR/${path}`] })).toBe(0);
    for (const text of [
      'bash .claude/hooks/scripts/aa.sh',
      `cat ${path}.bak`,
      'bash scripts/a.sh',
    ]) {
      expect({ text, missing: missing({ command: text }) }).toEqual({ text, missing: 1 });
    }
  });

  it('takes a script under an unknown matcher for a user choice, once', () => {
    const uses = (matcher: string, args: string) => ({ matcher, hooks: [script('a.sh', args)] });
    const now = { PreToolUse: [uses('Bash', ' one'), uses('Agent', ' two')] };
    const missing = (...groups: unknown[]) =>
      findUnregisteredHooks(now, { PreToolUse: groups }, {}).map(({ matcher }) => matcher);

    expect(missing(uses('Edit', ' two'))).toEqual(['Bash']);
    expect(missing(uses('Edit', ' three'))).toEqual(['Agent']);
    expect(missing(uses('Edit', ' one'), uses('Read', ' two'))).toEqual([]);
    // This one belongs to the Bash group, so it does not stand for the other.
    expect(missing(uses('Bash', ' one'))).toEqual(['Agent']);
    expect(missing(uses('Bash', ' one'), uses('Bash', ' one'))).toEqual(['Agent']);
  });

  it('compares other hook types by value', () => {
    const http = { type: 'http', url: 'https://a.test', headers: { a: '1', b: '2' } };
    const reordered = { headers: { b: '2', a: '1' }, url: 'https://a.test', type: 'http' };
    const missing = (hook: unknown) =>
      findUnregisteredHooks({ Stop: [{ hooks: [http] }] }, { Stop: [{ hooks: [hook] }] }, {});

    expect(missing(reordered)).toEqual([]);
    expect(missing({ ...http, url: 'https://b.test' })).toHaveLength(1);
  });

  it('compares matchers as unordered sets', () => {
    const now = { PreToolUse: [{ matcher: 'Write|Edit', hooks: [script('a.sh')] }] };
    const uses = (matcher: string) => ({ PreToolUse: [{ matcher, hooks: [script('a.sh')] }] });
    const two = { PreToolUse: [...uses('Bash').PreToolUse, ...now.PreToolUse] };

    expect(findUnregisteredHooks(two, uses('Edit | Write'), {}).map((m) => m.matcher)).toEqual([
      'Bash',
    ]);
  });

  it("treats a missing matcher, '' and '*' as the same", () => {
    const stop = { Stop: [{ matcher: '*', hooks: [script('a.sh')] }] };
    for (const matcher of [undefined, '', '*']) {
      expect(findUnregisteredHooks(stop, { Stop: [{ ...stop.Stop[0], matcher }] }, {})).toEqual([]);
    }
  });

  it('counts edited inline text and a changed matcher in the same group as registered', () => {
    const existing = {
      PreToolUse: [
        { ...pair, matcher: 'Bash|Edit' },
        { ...single, hooks: [command('input=$(cat)\nprintf edited >&2'), command('printf mine')] },
      ],
    };

    expect(findUnregisteredHooks(block, existing, undefined)).toEqual([]);
    expect(addUnregisteredHooks(existing, block, undefined)).toBe(existing);
  });

  it('takes one unknown inline hook of the same group for one missing inline hook', () => {
    const group = {
      description: 'd',
      hooks: [command('echo 1'), command('echo 2'), script('a.sh')],
    };
    const missing = (...hooks: unknown[]) =>
      findUnregisteredHooks({ Stop: [group] }, { Stop: [{ ...group, hooks }] }, {}).length;

    expect(missing(script('a.sh'))).toBe(2);
    expect(missing(script('a.sh'), command('echo mine'))).toBe(1);
    // A second copy of a generated text is no replacement.
    expect(missing(script('a.sh'), command('echo 1'), command('echo 1'))).toBe(1);
    expect(missing(command('echo 1'), command('echo mine'))).toBe(1);
    expect(missing(command('echo mine'), command('echo 2'), script('a.sh'))).toBe(0);
  });

  it('adds the literal FileChanged list next to the inert legacy group', () => {
    const legacy = {
      matcher: '*',
      description: 'Validate externally modified files — advisory staleness warning (v2.1.83+)',
      hooks: [script('file-change-validator.sh')],
    };
    // As v2.0.8 to v2.0.50 shipped it; a protected hooks.json may still hold it.
    const now = {
      FileChanged: [{ ...legacy, matcher: 'CLAUDE.md|bun.lock', description: 'Warn on changes' }],
    };

    expect(addUnregisteredHooks({ FileChanged: [legacy] }, now, undefined)).toEqual({
      FileChanged: [legacy, ...now.FileChanged],
    });
  });

  it('ignores malformed groups', () => {
    const existing = { PreToolUse: 'nope', Stop: [null, 5, { hooks: 'x' }] };
    expect(findUnregisteredHooks({ Stop: [null, 5, { hooks: 'x' }] }, existing, [])).toEqual([]);
    expect(findUnregisteredHooks(block, existing, [])).toHaveLength(3);
  });
});
