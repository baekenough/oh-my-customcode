/**
 * A small made-up release of omcustom and projects that an older one installed, for the tests of
 * retired and replaced hooks (#2143). None of the hooks exists in the real package, so these tests do
 * not depend on which hooks a release drops.
 *
 * The packaged templates are replaced by the made-up release for the time of a test: every command
 * then installs, updates and retires what is described here. The registry (`retired-hooks.json`) is
 * made by this file with its own implementation of the identity of a hook, not by the code under
 * test.
 */

import { spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import packageJson from '../../package.json';
import { type CheckResult, checkHooks, fixIssues } from '../../src/cli/doctor.js';
import { printUpdateResults, reportProjectUpdateResult } from '../../src/cli/update.js';
import * as codexInstaller from '../../src/core/codex-installer.js';
import { getDefaultConfig, getDefaultPreferences } from '../../src/core/config.js';
import { type InstallOptions, type InstallResult, install } from '../../src/core/installer.js';
import { generateLockfileForDir } from '../../src/core/lockfile.js';
import { type UpdateOptions, type UpdateResult, update } from '../../src/core/updater.js';
import { initI18n } from '../../src/i18n/index.js';
import * as fsUtils from '../../src/utils/fs.js';
import { overwriteConfig } from './config-file.js';
import { putLockfile } from './lockfile-file.js';

export const SHARED = '.claude/settings.json';
export const LOCAL = '.claude/settings.local.json';
export const HOOKS_JSON = '.claude/hooks/hooks.json';
export const HOOKS_DIR = '.claude/hooks';

export interface Hook extends Record<string, unknown> {
  type: string;
  command?: string;
  prompt?: string;
}
export interface Group {
  matcher?: string;
  hooks: Hook[];
  description?: string;
}
export type Hooks = Record<string, Group[]>;

/** One hook with the group it is in. */
export interface LabHook {
  event: string;
  matcher: string;
  description: string;
  hook: Hook;
}

/** Scripts of the old release that the new one does not ship, by project path. */
export const SCRIPT = {
  collector: `${HOOKS_DIR}/scripts/lab-collector.sh`,
  injector: `${HOOKS_DIR}/scripts/lab-injector.sh`,
  escalation: `${HOOKS_DIR}/scripts/lab-escalation.sh`,
  /** Not in scripts/ */
  reminder: `${HOOKS_DIR}/lab-reminder.sh`,
  /** The one whose registration goes even when the user edited the file */
  costCap: `${HOOKS_DIR}/scripts/cost-cap-advisor.sh`,
  /** Replaced by another script */
  advisor: `${HOOKS_DIR}/scripts/lab-old-advisor.sh`,
} as const;
const SHIPPED_SCRIPTS = [
  'delegation',
  'teams',
  'audit',
  'budget',
  'edit-checks',
  'new-advisor',
].map((name) => `${HOOKS_DIR}/scripts/lab-${name}.sh`);

// biome-ignore lint/suspicious/noTemplateCurlyInString: literal shell variable, not a template
const PROJECT = '${CLAUDE_PROJECT_DIR:-.}';
/** The call of a hook script as omcustom writes it. */
export const call = (path: string, args = ''): string => `bash "${PROJECT}/${path}"${args}`;
export const command = (text: string): Hook => ({ type: 'command', command: text });
const shipped = (name: string): Hook => command(call(`${HOOKS_DIR}/scripts/lab-${name}.sh`));

/** What the converter writes for a hook with a condition on the tool input; frozen on purpose. */
export function guarded(field: string, pattern: string, body: string): string {
  const condition = `((.tool_input.${field} // "") | test(${JSON.stringify(pattern)}))`;
  return [
    'input=$(cat)',
    `if printf '%s' "$input" | jq -e '${condition}' >/dev/null 2>&1; then`,
    '  printf \'%s\' "$input" | (',
    body,
    '  )',
    'else',
    '  printf \'%s\' "$input"',
    'fi',
  ].join('\n');
}

export const SPAWN = 'Lab: checks before a spawn';
export const MERGED = 'Lab: check the edited file';
export const EDITS = ['alpha', 'beta', 'gamma'] as const;
export type EditName = (typeof EDITS)[number];
export const editDescription = (name: EditName): string => `Lab: ${name} after edits`;

export const PAUSE_BODY = "echo '[Lab] pause before a push' >&2\ncat";
const editBody = (name: EditName): string => `echo '[Lab] ${name} the edited file' >&2\ncat`;
const editPattern = (name: EditName): string => `\\.(${name})$`;
const editHook = (name: EditName): LabHook => ({
  event: 'PostToolUse',
  matcher: 'Edit',
  description: editDescription(name),
  hook: {
    ...command(guarded('file_path', editPattern(name), editBody(name))),
    continueOnBlock: true,
  },
});

/** Hooks of the old release that the new one no longer has in this form, as settings hold them. */
export const OLD = {
  /** Retired inline hook with a guard */
  pause: {
    event: 'PreToolUse',
    matcher: 'Bash',
    description: 'Lab: pause before a push',
    hook: command(guarded('command', 'git push', PAUSE_BODY)),
  },
  /** Retired prompt hook */
  prompt: {
    event: 'PostCompact',
    matcher: '*',
    description: 'Lab: rules after a compaction',
    hook: { type: 'prompt', prompt: 'Lab: read the rules again. $ARGUMENTS' },
  },
  /** Retired inline hook of a group whose other hooks stay */
  spawnLine: {
    event: 'PreToolUse',
    matcher: 'Task|Agent',
    description: SPAWN,
    hook: command("echo '[Lab] spawn' >&2\ncat"),
  },
  /** Retired script of the same group */
  escalation: {
    event: 'PreToolUse',
    matcher: 'Task|Agent',
    description: SPAWN,
    hook: command(call(SCRIPT.escalation)),
  },
  /** Retired script with a group of its own */
  collector: {
    event: 'Stop',
    matcher: '*',
    description: 'Lab: collect failures',
    hook: command(call(SCRIPT.collector)),
  },
  /** Retired script that omcustom calls with an argument and a timeout */
  injector: {
    event: 'SessionStart',
    matcher: '*',
    description: 'Lab: inject a pack',
    hook: { ...command(call(SCRIPT.injector, ' delegation')), timeout: 5 },
  },
  /** Retired script outside scripts/ */
  reminder: {
    event: 'PostToolUse',
    matcher: 'Edit|Write',
    description: 'Lab: remind of the counts',
    hook: { ...command(call(SCRIPT.reminder)), continueOnBlock: true },
  },
  costCap: {
    event: 'PostToolUse',
    matcher: 'Bash|Edit',
    description: 'Lab: cost cap',
    hook: { ...command(call(SCRIPT.costCap)), continueOnBlock: true },
  },
  /** Three guarded inline hooks that one script replaces */
  alpha: editHook('alpha'),
  beta: editHook('beta'),
  gamma: editHook('gamma'),
  /** Same description, other text */
  notify: {
    event: 'Notification',
    matcher: '*',
    description: 'Lab: say that something is done',
    hook: command("echo '[Lab] done' >&2"),
  },
  /** Same script, narrower matcher */
  budget: {
    event: 'PostToolUse',
    matcher: 'Bash|Edit|Read|Write',
    description: 'Lab: watch the budget',
    hook: shipped('budget'),
  },
  /** A script that another one replaces; its file is no longer shipped */
  advisor: {
    event: 'UserPromptSubmit',
    matcher: '*',
    description: 'Lab: advise on a prompt',
    hook: command(call(SCRIPT.advisor)),
  },
} satisfies Record<string, LabHook>;
export type OldName = keyof typeof OLD;
const OLD_NAMES = Object.keys(OLD) as OldName[];

/** Hooks that both releases ship. */
export const SAME = {
  delegation: { ...OLD.escalation, hook: shipped('delegation') },
  teams: { ...OLD.escalation, hook: shipped('teams') },
  audit: { event: 'Stop', matcher: '*', description: 'Lab: audit', hook: shipped('audit') },
  /** In the group of a hook that changed */
  sound: { ...OLD.notify, hook: command("printf '\\a' >&2") },
} satisfies Record<string, LabHook>;

/** What the new release has in place of old hooks. */
export const NEW = {
  merged: {
    event: 'PostToolUse',
    matcher: 'Edit',
    description: MERGED,
    hook: { ...shipped('edit-checks'), continueOnBlock: true },
  },
  notify: { ...OLD.notify, hook: command("echo '[Lab] done, reworded' >&2") },
  budget: { ...OLD.budget, matcher: 'Bash' },
  advisor: { ...OLD.advisor, hook: shipped('new-advisor') },
} satisfies Record<string, LabHook>;

const SUCCESSOR: Partial<Record<OldName, keyof typeof NEW>> = {
  alpha: 'merged',
  beta: 'merged',
  gamma: 'merged',
  notify: 'notify',
  budget: 'budget',
  advisor: 'advisor',
};
/** Old hooks with and without a successor. */
export const REPLACED = OLD_NAMES.filter((name) => name in SUCCESSOR);
export const RETIRED = OLD_NAMES.filter((name) => !(name in SUCCESSOR));

export const OLD_HOOKS: readonly LabHook[] = [...Object.values(SAME), ...Object.values(OLD)];
export const NEW_HOOKS: readonly LabHook[] = [...Object.values(SAME), ...Object.values(NEW)];

export const scriptBody = (path: string): string => `#!/bin/bash\n# ${path}\ncat\n`;
export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
const pretty = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1));
  return Object.fromEntries(entries.map(([key, item]) => [key, sorted(item)]));
}

/** The identity that the design defines (section 3.2), as the tests understand it. */
export function identityOf({ event, matcher, hook }: LabHook): string {
  const names = [...new Set(matcher.split('|').map((name) => name.trim()))].sort().join('|');
  const { continueOnBlock, ...rest } = hook;
  const known = continueOnBlock === true ? rest : hook;
  return sha256(JSON.stringify([event, names === '*' ? '' : names, sorted(known)]));
}

/** A `hooks` block: one group for each event, matcher and description. */
export function toHooks(list: readonly LabHook[]): Hooks {
  const hooks: Hooks = {};
  for (const { event, matcher, description, hook } of list) {
    const groups = hooks[event] ?? [];
    hooks[event] = groups;
    const group = groups.find((g) => g.matcher === matcher && g.description === description);
    if (group) group.hooks.push(structuredClone(hook));
    else groups.push({ matcher, hooks: [structuredClone(hook)], description });
  }
  return hooks;
}

/** The hooks of a block with where they are, for comparisons that ignore the order. */
export function listHooks(hooks: Hooks): LabHook[] {
  return Object.entries(hooks).flatMap(([event, groups]) =>
    groups.flatMap(({ matcher = '*', description = '', hooks: found }) =>
      found.map((hook) => ({ event, matcher, description, hook }))
    )
  );
}

const KNOWN = new Map<string, string>(
  [
    { prefix: 'same', hooks: SAME },
    { prefix: 'old', hooks: OLD },
    { prefix: 'new', hooks: NEW },
  ].flatMap(({ prefix, hooks }) =>
    Object.entries(hooks).map(([name, hook]): [string, string] => [
      identityOf(hook),
      `${prefix} ${name}`,
    ])
  )
);

/** What a block registers, sorted: known hooks by name, anything else as `user <text>`. */
export const namesOf = (hooks: Hooks): string[] =>
  listHooks(hooks)
    .map((item) => KNOWN.get(identityOf(item)) ?? `user ${item.hook.command ?? item.hook.prompt}`)
    .sort();

/** {@link namesOf} for the whole new release and `more`. */
export const allNew = (...more: string[]): string[] =>
  [...NEW_HOOKS.map((item) => KNOWN.get(identityOf(item)) as string), ...more].sort();

/** The same hooks as hooks.json declares them: conditions in the matcher, bodies without a guard. */
export function toHooksJson(list: readonly LabHook[]): { hooks: Hooks } {
  const conditions = new Map<Hook, [condition: string, body: string]>([
    [OLD.pause.hook, ['tool_input.command matches "git push"', PAUSE_BODY]],
    ...EDITS.map((name): [Hook, [string, string]] => [
      OLD[name].hook,
      [`tool_input.file_path matches "${editPattern(name).replace('\\', '\\\\')}"`, editBody(name)],
    ]),
  ]);
  return {
    hooks: toHooks(
      list.map((item) => {
        if (!item.event.endsWith('ToolUse')) return item;
        const tools = item.matcher.split('|').map((tool) => `tool == "${tool}"`);
        const [condition, body] = conditions.get(item.hook) ?? [];
        if (condition === undefined) return { ...item, matcher: tools.join(' || ') };
        const matcher = `${tools.join(' || ')} && ${condition}`;
        return { ...item, matcher, hook: { ...item.hook, command: body } };
      })
    ),
  };
}

/** `templates/retired-hooks.json` of the new release. */
export function registryFile(): { schemaVersion: number; hooks: Record<string, unknown>[] } {
  const scriptOf = (text = ''): string | undefined =>
    /\.claude\/hooks\/[\w./-]+\.sh/.exec(text)?.[0];
  return {
    schemaVersion: 1,
    hooks: OLD_NAMES.map((name) => {
      const old: LabHook = OLD[name];
      const script = scriptOf(old.hook.command);
      const successor = SUCCESSOR[name];
      return {
        event: old.event,
        description: old.description,
        ...(script === undefined ? {} : { script }),
        ...(successor === undefined ? {} : { replacedBy: identityOf(NEW[successor]) }),
        hashes: [identityOf(old)],
      };
    }),
  };
}

/** The version of the made-up release: update refuses one that is newer than this CLI. */
const { version: VERSION } = packageJson;
const LAB_FILE = '---\nname: lab\ndescription: lab\n---\n';

/** The templates of the made-up release. */
function releaseFiles(): Record<string, string> {
  return {
    'manifest.json': pretty({ version: VERSION, lastUpdated: '', components: [], source: '' }),
    'CLAUDE.md.en': '# Lab\n',
    'CLAUDE.md.ko': '# Lab\n',
    '.claude/statusline.sh': '#!/bin/bash\n',
    '.claude/rules/MAY-lab.md': '# Lab\n',
    '.claude/agents/lab.md': LAB_FILE,
    '.claude/skills/lab/SKILL.md': LAB_FILE,
    '.claude/contexts/lab.md': '# Lab\n',
    'guides/lab/README.md': '# Lab\n',
    [HOOKS_JSON]: pretty(toHooksJson(NEW_HOOKS)),
    ...Object.fromEntries(SHIPPED_SCRIPTS.map((path) => [path, scriptBody(path)])),
    'deprecated-files.json': pretty({ files: [] }),
    'retired-hooks.json': pretty(registryFile()),
    'retired-template-paths.json': pretty({
      description: 'lab',
      schemaVersion: 1,
      paths: Object.values(SCRIPT).map((path) => ({ path, sha256: [sha256(scriptBody(path))] })),
    }),
  };
}

export interface SeedOptions {
  /** `older`: the update copies files; `current`: it finds nothing to copy, another code path */
  version?: 'older' | 'current';
  /** The `hooks` of settings.local.json; null for no such file */
  local?: Hooks | null;
  shared?: Hooks;
  preserveFiles?: string[];
  autoRegisterHooks?: boolean;
  /** Keep the hooks.json of the old release although nothing is to copy */
  oldHooksJson?: boolean;
}

export interface HookLab {
  project: string;
  /** The package of the made-up release: package.json and templates/ */
  release: string;
  seed(options?: SeedOptions): Promise<void>;
  update(options?: Partial<UpdateOptions>): Promise<UpdateResult>;
  init(options?: Partial<InstallOptions>): Promise<InstallResult>;
  doctor(): Promise<CheckResult>;
  /** The hook check after `doctor --fix`, with the status that is printed */
  doctorFix(): Promise<CheckResult>;
  /** What `run` prints on the console */
  output(run: () => Promise<unknown>): Promise<string>;
  text(path: string): Promise<string>;
  put(path: string, content: string): Promise<void>;
  has(path: string): Promise<boolean>;
  hooks(path: string): Promise<Hooks>;
  /** What the CLI prints about a run, for one project or for `--all` */
  printed(result: UpdateResult, all?: boolean): string;
  /** Changes the made-up release for the current test */
  putTemplate(path: string, content: string): Promise<void>;
  close(): Promise<void>;
}

/** Scripts that a settings file names and that cannot run: there must never be one. */
export async function brokenScripts(lab: HookLab): Promise<string[]> {
  const broken: string[] = [];
  for (const path of [SHARED, LOCAL]) {
    if (!(await lab.has(path))) continue;
    const named = (await lab.text(path)).match(/\.claude\/hooks\/[\w/-]+\.sh(?![\w.-])/g);
    for (const script of new Set(named ?? [])) {
      const found = await stat(join(lab.project, script)).catch(() => null);
      if (!found?.isFile()) broken.push(`${path}: ${script}`);
    }
  }
  return broken;
}

/** What an update did about outdated hooks; fails for one that did not get that far. */
export function reportOf(result: UpdateResult): NonNullable<UpdateResult['hookRetirement']> {
  if (!result.hookRetirement)
    throw new Error(`no report: ${result.error ?? 'nothing was updated'}`);
  return result.hookRetirement;
}

/** A test may have taken permissions away. */
async function makeRemovable(dir: string): Promise<void> {
  await chmod(dir, 0o755);
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) await makeRemovable(join(dir, entry.name));
  }
}

export async function openHookLab(): Promise<HookLab> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'omcustom-hook-lab-')));
  const project = join(root, 'project');
  const release = join(root, 'release');
  const write = async (path: string, content: string): Promise<void> => {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content);
  };
  await mkdir(project);
  for (const [path, content] of Object.entries(releaseFiles())) {
    await write(join(release, 'templates', path), content);
  }
  await write(join(release, 'package.json'), pretty({ name: 'lab', version: VERSION }));
  await initI18n('en');
  const formerRegistry = process.env.OMCUSTOM_REGISTRY_DIR;
  process.env.OMCUSTOM_REGISTRY_DIR = join(root, 'registry');
  const printed: string[] = [];
  const spies: Array<{ mockRestore(): void }> = [
    ...(['log', 'info', 'warn', 'error'] as const).map((method) =>
      spyOn(console, method).mockImplementation((...args: unknown[]) => {
        printed.push(args.join(' '));
      })
    ),
    spyOn(fsUtils, 'resolveTemplatePath').mockImplementation((path) =>
      join(release, 'templates', path)
    ),
    spyOn(fsUtils, 'getPackageRoot').mockReturnValue(release),
    spyOn(globalThis, 'fetch').mockRejectedValue(new Error('network forbidden')),
    spyOn(codexInstaller, 'isCodexInstalled').mockReturnValue(true),
    spyOn(codexInstaller, 'installCodex').mockReturnValue(false),
  ];

  const lab: HookLab = {
    project,
    release,
    text: (path) => readFile(join(project, path), 'utf-8'),
    put: (path, content) => write(join(project, path), content),
    putTemplate: (path, content) => write(join(release, 'templates', path), content),
    printed(result, all = false) {
      printed.length = 0;
      if (all) reportProjectUpdateResult({ name: 'lab', version: null }, result, VERSION);
      else printUpdateResults(result);
      return printed.join('\n');
    },
    async output(run) {
      printed.length = 0;
      await run();
      return printed.join('\n');
    },
    update: (options) => update({ targetDir: project, ...options }),
    init: (options) => install({ targetDir: project, language: 'en', backup: true, ...options }),
    doctor: () => checkHooks(project),

    async has(path) {
      return (await lstat(join(project, path)).catch(() => null)) !== null;
    },

    async hooks(path) {
      if (!(await lab.has(path))) return {};
      return (JSON.parse(await lab.text(path)) as { hooks?: Hooks }).hooks ?? {};
    },

    async doctorFix() {
      const [check] = await fixIssues([await checkHooks(project)], project);
      if (check === undefined) throw new Error('no result');
      return check.fixed ? { ...check, status: 'pass' } : check;
    },

    async seed({ version = 'older', local = toHooks(OLD_HOOKS), shared, ...options } = {}) {
      const config = getDefaultConfig();
      config.version = version === 'older' ? '1.2.0' : VERSION;
      config.language = 'en';
      config.preserveFiles = options.preserveFiles ?? [];
      const { autoRegisterHooks = true } = options;
      config.preferences = { ...getDefaultPreferences(), autoRegisterHooks };
      // The state is made anew, whatever an earlier one left
      await overwriteConfig(project, config);

      await cp(join(release, 'templates/.claude'), join(project, '.claude'), { recursive: true });
      await cp(join(release, 'templates/guides'), join(project, 'guides'), { recursive: true });
      const lockfile = await generateLockfileForDir(project);
      for (const path of Object.values(SCRIPT)) {
        await lab.put(path, scriptBody(path));
        lockfile.files[path] = {
          templateHash: sha256(scriptBody(path)),
          size: scriptBody(path).length,
          component: 'hooks',
        };
      }
      await putLockfile(project, lockfile);
      if (version === 'older' || options.oldHooksJson) {
        await lab.put(HOOKS_JSON, pretty(toHooksJson(OLD_HOOKS)));
      }
      const permissions = { allow: ['Bash(ls:*)'] };
      if (local !== null) await lab.put(LOCAL, pretty({ permissions, hooks: local }));
      if (shared) await lab.put(SHARED, pretty({ hooks: shared }));
    },

    async close() {
      for (const spy of spies) spy.mockRestore();
      if (formerRegistry === undefined) delete process.env.OMCUSTOM_REGISTRY_DIR;
      else process.env.OMCUSTOM_REGISTRY_DIR = formerRegistry;
      await makeRemovable(project);
      await rm(root, { recursive: true, force: true });
    },
  };
  return lab;
}
