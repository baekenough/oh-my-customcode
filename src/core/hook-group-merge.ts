/**
 * What omcustom changes in the `hooks` of a settings file, as pure functions.
 *
 * `init`, `update`, `doctor --fix` and `sync:hooks --local`: {@link refreshHooks} takes out
 * omcustom's own outdated registrations and puts in their successors, {@link addUnregisteredHooks}
 * adds what is missing. Everything the user wrote stays, also inside a group of omcustom's.
 */

import { isDeepStrictEqual } from 'node:util';
import {
  type HookRetirement,
  hookIdentity,
  normalizeMatcher,
  type RetiredHook,
} from './retired-hooks.js';

/** Normalizes a group `matcher` so a missing matcher and `''` compare equal. */
function matcherKey(group: Record<string, unknown>): string {
  return typeof group.matcher === 'string' ? group.matcher : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export const RTK_SCRIPT = '.claude/hooks/scripts/rtk-intercept.sh';
const PROJECT_DIR_VARIABLE = '\\$\\{CLAUDE_PROJECT_DIR(?::-\\.)?\\}|\\$CLAUDE_PROJECT_DIR';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The regex source of a path to a project script: the project-relative path, optionally behind
 * `./`, `$CLAUDE_PROJECT_DIR` (also braced, `:-.`, quoted) or one of the absolute project
 * directories. Quotes around the variable and the path are tolerated.
 */
function projectScriptSource(script: string, projectDirs: readonly string[]): string {
  return `(?:(?:${projectPrefixes(projectDirs)})"?\\/|\\.\\/)?${escapeRegExp(script)}`;
}

function projectPrefixes(projectDirs: readonly string[]): string {
  return [
    PROJECT_DIR_VARIABLE,
    ...projectDirs.map((dir) => escapeRegExp(dir.replace(/\/+$/, ''))),
  ].join('|');
}

/**
 * The regex source of a whole command that runs only the project script. Quotes must pair:
 * unquoted, the whole path quoted (`"$DIR/x"`), or only the directory part quoted (`"$DIR"/x`).
 * A lone quote is a broken command and is not the script's wiring. In single quotes the shell
 * expands no variable, so only a relative path or the project folder itself can lead to the script.
 */
function projectCommandSource(script: string, projectDirs: readonly string[]): string {
  const prefixes = projectPrefixes(projectDirs);
  const tail = escapeRegExp(script);
  const bare = `(?:(?:${prefixes})\\/|\\.\\/)?${tail}`;
  const literal = projectDirs.map((dir) => escapeRegExp(dir.replace(/\/+$/, '')));
  const quoted = `'(?:(?:${[...literal, '\\.'].join('|')})\\/)?${tail}'`;
  return `(?:"${bare}"|"(?:${prefixes})"\\/${tail}|${quoted}|${bare})`;
}

/**
 * Whether a hook runs only the project script (optionally `bash `-prefixed, quoted, behind
 * `./`, `$CLAUDE_PROJECT_DIR` or the absolute project directory): no other command, argument,
 * pipe or assignment.
 */
function isProjectScriptCommand(
  hook: unknown,
  script: string,
  projectDirs: readonly string[]
): boolean {
  if (!isRecord(hook) || hook.type !== 'command' || typeof hook.command !== 'string') {
    return false;
  }
  return new RegExp(`^(?:bash )?${projectCommandSource(script, projectDirs)}$`).test(hook.command);
}

/**
 * A `hooks` value without the hooks `keep` refuses; a group that loses its last one goes too, and so
 * does an event that loses its last group. Pure and idempotent; unknown shapes and untouched values keep their references.
 */
function filterHooks(
  existing: unknown,
  keep: (event: string, group: Record<string, unknown>, hook: unknown) => boolean
): unknown {
  if (!isRecord(existing)) {
    return existing;
  }
  const result: Record<string, unknown> = { ...existing };
  let isChanged = false;
  for (const [event, value] of Object.entries(existing)) {
    if (!Array.isArray(value)) {
      continue;
    }
    const residual = value.flatMap((group): unknown[] => {
      if (!isRecord(group) || !Array.isArray(group.hooks)) {
        return [group];
      }
      const remaining = group.hooks.filter((hook) => keep(event, group, hook));
      if (remaining.length === group.hooks.length) {
        return [group];
      }
      return remaining.length === 0 ? [] : [{ ...group, hooks: remaining }];
    });
    if (residual.length !== value.length || residual.some((g, i) => g !== value[i])) {
      isChanged = true;
      if (residual.length > 0) result[event] = residual;
      else delete result[event];
    }
  }
  return isChanged ? result : existing;
}

/**
 * Removes every command hook that runs only the retired RTK script (see
 * {@link isProjectScriptCommand}), whatever its event or matcher. Commands that do anything else as
 * well, and scripts elsewhere, are the user's and stay; see {@link findRtkInterceptMentions}.
 * `onRemoved` is told the event of each.
 */
export function stripRtkInterceptHooks(
  existing: unknown,
  projectDirs: readonly string[] = [],
  onRemoved?: (event: string) => void
): unknown {
  return filterHooks(existing, (event, _group, hook) => {
    const isRtk = isProjectScriptCommand(hook, RTK_SCRIPT, projectDirs);
    if (isRtk) onRemoved?.(event);
    return !isRtk;
  });
}

/** Whether the hook's command runs one of the project scripts in any form. */
function runsScript(
  hook: unknown,
  scripts: readonly string[],
  projectDirs: readonly string[]
): boolean {
  if (!isRecord(hook) || typeof hook.command !== 'string') {
    return false;
  }
  const { command } = hook;
  return scripts.some((script) => mentionOf(command, script, projectDirs)?.projectScript === true);
}

/** Names a hook in messages; never its command, which can carry secrets. */
export interface HookName {
  event: string;
  /** Path of the script the hook runs, else the group description. */
  label: string;
}

/** {@link HookName} with the settings file that the hook is in. */
export interface HookLabel extends HookName {
  file: keyof SettingsHooks;
}

/** The hooks a settings refresh is about, by settings file. */
export interface SettingsHooks {
  shared: unknown;
  local: unknown;
}

export interface RefreshedHooks extends SettingsHooks {
  /** Outdated hooks that were taken out and have no successor. */
  unregistered: HookLabel[];
  /** Outdated hooks that gave way to the current one. */
  replaced: HookLabel[];
  /** Hooks that stayed although there is a newer version, or their script is retired. */
  kept: KeptHook[];
}

/**
 * Why a hook stayed: `edited-script`, the user edited or pinned its script; `outdated`, there is a
 * newer version but `replace` is off; `own`, a hook of the user's in a group omcustom no longer
 * ships, `beside` naming the current hook of that group when it runs as well.
 */
export interface KeptHook extends HookLabel {
  reason: 'edited-script' | 'outdated' | 'own';
  beside?: string;
}

const labelOf = ({ description }: Record<string, unknown>, shippedWith?: string): string =>
  typeof description === 'string' && description.trim() !== ''
    ? description
    : (shippedWith ?? 'inline hook without a description');

/** One registered or generated hook with the group it is in. */
interface PlacedHook {
  event: string;
  group: Record<string, unknown>;
  hook: Record<string, unknown>;
}

/** Every hook of a `hooks` value; anything that is not in the shape of one is left out. */
function* placedHooks(hooks: unknown): Generator<PlacedHook> {
  for (const [event, groups] of isRecord(hooks) ? Object.entries(hooks) : []) {
    for (const group of Array.isArray(groups) ? groups.filter(isRecord) : []) {
      for (const hook of Array.isArray(group.hooks) ? group.hooks.filter(isRecord) : []) {
        yield { event, group, hook };
      }
    }
  }
}

/** {@link placedHooks} by identity. */
function indexHooks(hooks: unknown): Map<string, PlacedHook> {
  return new Map(
    [...placedHooks(hooks)].map((placed) => [
      hookIdentity(placed.event, placed.group.matcher, placed.hook),
      placed,
    ])
  );
}

/** The name of a hook that omcustom generated. */
function nameOf({ event, group, hook }: PlacedHook): HookName {
  const [script] = toHookRecord(group, hook).scripts;
  return { event, label: script === undefined ? labelOf(group) : `.claude/hooks/${script}` };
}

/** Every hook that calls a retired script, also inside a longer command, by that script. */
export function findRetiredCalls(
  settings: SettingsHooks,
  { scripts, projectDirs }: Pick<HookRetirement, 'scripts' | 'projectDirs'>
): HookLabel[] {
  return (['shared', 'local'] as const).flatMap((file) =>
    [...placedHooks(settings[file])].flatMap(({ event, hook }) => {
      const label = scripts.find((script) => runsScript(hook, [script], projectDirs));
      return label === undefined ? [] : [{ file, event, label }];
    })
  );
}

/** What happens to one registered hook. */
type Verdict = 'stay' | 'unregister' | 'replace' | 'edited-script' | 'outdated';

function judge(
  script: string | undefined,
  retired: RetiredHook | undefined,
  hasSuccessor: boolean,
  { keptScripts, goneScripts }: HookRetirement
): Verdict {
  if (script !== undefined && keptScripts.has(script)) return 'edited-script';
  if (retired?.replacedBy !== undefined) return hasSuccessor ? 'replace' : 'outdated';
  if (retired !== undefined) return 'unregister';
  // Another spelling or matcher is the user's wiring of a script that has a successor
  return script !== undefined && goneScripts.includes(script) ? 'unregister' : 'stay';
}

/**
 * Takes omcustom's own outdated registrations out of both settings files, and puts what they were
 * replaced by into the file the old one was in, unless one of the files has it already. Without
 * `replace` (registration is off, or a file or hooks.json cannot be read) only hooks without a
 * successor go. `generated` decides what a successor is: a hooks.json the user keeps may lack it.
 */
export function refreshHooks(
  existing: SettingsHooks,
  generated: GeneratedHooks,
  retirement: HookRetirement,
  { replace }: { replace: boolean }
): RefreshedHooks {
  const { hooks: retiredHooks, scripts, projectDirs } = retirement;
  const current = indexHooks(generated);
  const result: RefreshedHooks = { ...existing, unregistered: [], replaced: [], kept: [] };
  const wanted = { shared: new Set<string>(), local: new Set<string>() };

  const isKept = (
    file: keyof SettingsHooks,
    event: string,
    group: Record<string, unknown>,
    hook: Record<string, unknown>
  ): boolean => {
    const retired = retiredHooks.get(hookIdentity(event, group.matcher, hook));
    const script =
      retired?.script ?? scripts.find((path) => isProjectScriptCommand(hook, path, projectDirs));
    const successor = retired?.replacedBy ?? '';
    const verdict = judge(script, retired, replace && current.has(successor), retirement);
    const label = { file, event, label: script ?? labelOf(group, retired?.description) };
    if (verdict === 'unregister') {
      result.unregistered.push(label);
      return false;
    }
    if (verdict === 'replace') {
      result.replaced.push(label);
      wanted[file].add(successor);
      return false;
    }
    if (verdict !== 'stay') result.kept.push({ ...label, reason: verdict });
    return true;
  };
  for (const file of ['shared', 'local'] as const) {
    result[file] = filterHooks(
      existing[file],
      (event, group, hook) => !isRecord(hook) || isKept(file, event, group, hook)
    );
  }

  const registered = new Set(
    [...indexHooks(result.shared), ...indexHooks(result.local)].map(first)
  );
  for (const file of ['shared', 'local'] as const) {
    for (const identity of wanted[file]) {
      const successor = current.get(identity);
      if (successor === undefined || registered.has(identity)) continue;
      const { event, group, hook } = successor;
      result[file] = appendHooks(result[file], event, group, [hook]);
      registered.add(identity);
    }
  }
  return result;
}

const first = ([key]: [string, PlacedHook]): string => key;

/**
 * `local` without the generated hooks that `shared` registers as well: Claude Code loads both files.
 * For the settings of this repository, whose settings.json is generated. `dropped` names them.
 */
export function dropSharedHooks(
  { shared, local }: SettingsHooks,
  generated: GeneratedHooks
): { hooks: unknown; dropped: HookName[] } {
  const [current, registered] = [indexHooks(generated), indexHooks(shared)];
  const dropped: HookName[] = [];
  const hooks = filterHooks(local, (event, group, hook) => {
    if (!isRecord(hook)) return true;
    const identity = hookIdentity(event, group.matcher, hook);
    const isShared = current.has(identity) && registered.has(identity);
    if (isShared) dropped.push(nameOf({ event, group, hook }));
    return !isShared;
  });
  return { hooks, dropped };
}

/**
 * Hooks of the user's in groups whose description omcustom shipped once for that event and no longer
 * does. `shipped` is what the package has, whatever hooks.json the project keeps; `settings` is what
 * the files hold, so that `beside` names only a hook that is registered.
 */
export function findOwnHooks(
  settings: SettingsHooks,
  shipped: GeneratedHooks,
  { hooks, scripts, projectDirs }: HookRetirement
): KeptHook[] {
  const current = indexHooks(shipped);
  const keyOf = (event: string, description: unknown): string => `${event}\n${description}`;
  const former = new Map<string, string | undefined>();
  for (const { event, description, replacedBy } of hooks.values()) {
    if (description === undefined) continue;
    const key = keyOf(event, description);
    former.set(key, former.get(key) ?? replacedBy);
  }
  for (const { event, group } of current.values()) former.delete(keyOf(event, group.description));
  const placed = (['shared', 'local'] as const).flatMap((file) =>
    [...indexHooks(settings[file])].map(([identity, found]) => ({ file, identity, ...found }))
  );
  const active = new Set(placed.map(({ identity }) => identity));
  // One that calls a retired script is named with that script instead
  const isOwn = ({ identity, event, group, hook }: (typeof placed)[number]): boolean =>
    typeof group.description === 'string' &&
    former.has(keyOf(event, group.description)) &&
    !current.has(identity) &&
    !hooks.has(identity) &&
    !runsScript(hook, scripts, projectDirs);

  return placed.filter(isOwn).map(({ file, event, group }) => {
    const successor = former.get(keyOf(event, group.description)) ?? '';
    const beside = active.has(successor) ? current.get(successor)?.group : undefined;
    return {
      file,
      event,
      label: labelOf(group),
      reason: 'own',
      ...(beside ? { beside: labelOf(beside) } : {}),
    };
  });
}

/**
 * The hooks of a hooks.json without those that must not be registered from it: retired ones, and
 * whatever runs a retired script. A replaced one stays, unless its successor is declared as well: the
 * file is what the user keeps. `onDropped` is told the name of each.
 */
export function dropRetiredDeclarations(
  declared: unknown,
  retirement: HookRetirement,
  onDropped?: (name: HookName, hook: unknown) => void
): unknown {
  const { hooks, keptScripts, goneScripts, projectDirs } = retirement;
  const present = indexHooks(declared);
  return filterHooks(declared, (event, group, hook) => {
    const retired = isRecord(hook)
      ? hooks.get(hookIdentity(event, group.matcher, hook))
      : undefined;
    if (retired?.script !== undefined && keptScripts.has(retired.script)) return true;
    const isRetired =
      retired !== undefined &&
      (retired.replacedBy === undefined || present.has(retired.replacedBy));
    const isDropped = isRetired || runsScript(hook, goneScripts, projectDirs);
    if (isDropped && isRecord(hook)) onDropped?.(nameOf({ event, group, hook }), hook);
    return !isDropped;
  });
}

/** What is known about the content of a settings file after a run. */
export type SettingsContent =
  | { path: string; settings: unknown }
  /**
   * Not usable as JSON: the text, or null when it cannot be read at all. Then everything may be
   * named there, or with the scope `hooks` every hook script
   */
  | { path: string; text: string | null; scope?: 'all' | 'hooks' };

/**
 * The files that a settings file still names, with the settings files: such a file must not be moved
 * away. Looks at every text in there, not only at hooks. Settings that are not JSON name what their
 * text contains; ones that cannot be read may name every hook script. A hook script is recognized by
 * its file name, whatever path is before it: a file that stays for nothing does no harm. Another file
 * only by its whole path.
 */
export function findScriptsInUse(
  files: readonly SettingsContent[],
  scripts: readonly string[]
): Map<string, string[]> {
  const inUse = new Map<string, string[]>();
  for (const file of files) {
    const isNamed = namesIn(file);
    for (const script of scripts.filter(isNamed)) {
      inUse.set(script, [...(inUse.get(script) ?? []), file.path]);
    }
  }
  return inUse;
}

/** Tells which paths a settings file names, see {@link findScriptsInUse}. */
function namesIn(file: SettingsContent): (path: string) => boolean {
  const isHookFile = (path: string): boolean => path.startsWith('.claude/hooks/');
  if ('text' in file && file.text === null) return isHookFile;
  const texts =
    'text' in file ? [(file.text ?? '').replace(/\\[nrt]/g, ' ')] : textsOf(file.settings);
  return (path) => {
    const name = isHookFile(path) ? path.slice(path.lastIndexOf('/') + 1) : path;
    const word = new RegExp(`(?<![A-Za-z0-9._-])${escapeRegExp(name)}${WORD_END}`);
    return texts.some((text) => word.test(text));
  };
}

/**
 * Project scripts of hooks and skills that a registered command calls first, with or without
 * arguments; not a path that `..` leads away from.
 */
export function findCalledScripts(
  { shared, local }: SettingsHooks,
  projectDirs: readonly string[]
): string[] {
  const path = '\\.claude\\/(?:hooks|skills)\\/[A-Za-z0-9._/-]+\\.sh';
  const call = new RegExp(
    `^(?:bash )?["']?(?:(?:${projectPrefixes(projectDirs)})"?\\/|\\.\\/)?(${path})(?=["'\\s]|$)`
  );
  const found = [...indexHooks(shared).values(), ...indexHooks(local).values()].flatMap(
    ({ hook }) => (typeof hook.command === 'string' ? (call.exec(hook.command)?.[1] ?? []) : [])
  );
  return [...new Set(found)].filter((script) => !script.split('/').includes('..'));
}

function textsOf(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (typeof value !== 'object' || value === null) return [];
  return Object.values(value).flatMap(textsOf);
}

/** One hook that still mentions a retired script after stripping; the command is not kept. */
export interface ScriptMention {
  event: string;
  matcher: string;
  /** A script path as written (no arguments, no inline `NAME=value` assignments). */
  script: string;
  /** Whether the command runs the project script update retires (in any spelling). */
  projectScript: boolean;
}

/** The name of a script ends here: `x.sh.local` and `x.sh-v2` are other files. */
const WORD_END = '(?![A-Za-z0-9._/-])';

/** The script path of a command that mentions the script, or null; classifies every match. */
function mentionOf(
  command: string,
  script: string,
  projectDirs: readonly string[]
): { script: string; projectScript: boolean } | null {
  // The path must start a word or follow a shell separator (`;|&(`): `/opt/x/.claude/hooks/...`
  // is another project's script.
  const project = new RegExp(
    `(?<![^\\s"';|&(])${projectScriptSource(script, projectDirs)}${WORD_END}`
  ).exec(command);
  if (project) {
    return { script: project[0], projectScript: true };
  }
  const name = escapeRegExp(script.slice(script.lastIndexOf('/') + 1));
  const other = new RegExp(`[^\\s"';|&()=]*${name}${WORD_END}`).exec(command);
  return other ? { script: other[0], projectScript: false } : null;
}

/**
 * Hooks that still mention the script after stripping (user-owned wiring). A command that
 * contains the project script anywhere counts as running it. Only a script path is returned,
 * never the rest of the command: it can carry inline secrets.
 */
function findScriptMentions(
  hooks: unknown,
  script: string,
  projectDirs: readonly string[]
): ScriptMention[] {
  if (!isRecord(hooks)) {
    return [];
  }
  return Object.entries(hooks).flatMap(([event, value]) =>
    (Array.isArray(value) ? value : []).flatMap((group) =>
      (isRecord(group) && Array.isArray(group.hooks) ? group.hooks : []).flatMap((hook) => {
        const command = isRecord(hook) && typeof hook.command === 'string' ? hook.command : '';
        const found = mentionOf(command, script, projectDirs);
        return found ? [{ event, matcher: matcherKey(group), ...found }] : [];
      })
    )
  );
}

/** {@link findScriptMentions} for the retired RTK script. */
export function findRtkInterceptMentions(
  hooks: unknown,
  projectDirs: readonly string[] = []
): ScriptMention[] {
  return findScriptMentions(hooks, RTK_SCRIPT, projectDirs);
}

// ---------------------------------------------------------------------------
// Adding missing registrations (#2117): `update` and `doctor --fix`. This only ever adds: nobody
// asked for the settings to be rebuilt.
//
// A generated hook counts as registered when, under the same event (in either settings file):
//   a. Script call: a command mentions the same `.claude/hooks/….sh` path, however it is spelled,
//      in a group with the same description or an equivalent matcher. A mention that belongs to no
//      generated group is that hook under a matcher the user chose.
//   b. Any other hook: an equal hook exists (same command text, or deep equality for other types),
//      or a group with the same description holds a hook of the same type that is not a generated
//      one: an older version, or the user's replacement.
//   c. Any hook of a group whose content was replaced: a group with the same description that holds
//      hooks but none of the generated ones is the user's, whatever it contains.
// One registered hook stands for one generated hook (per script), so a script that several groups
// use is still found missing when only some of them are there.
//
// Where this is wrong, it leaves the settings alone rather than run a hook twice: an unrelated
// command in place of an omcustom hook passes for its replacement (b, c). Deleting that group and
// running `update` brings the omcustom hooks back. The one known case the other way: a non-script
// hook whose description was removed AND whose content was edited cannot be recognized, so it is
// added again (once).
// ---------------------------------------------------------------------------

type GeneratedHooks = Record<string, unknown[]>;

/**
 * Legacy group descriptions whose hook does the job of a current group that has another
 * description, matcher or text; they count as the same description. The SubagentStop ones need no
 * entry (their scripts are recognized). A test checks that every value is the description of a
 * current group.
 */
export const LEGACY_SUCCESSORS: Readonly<Record<string, string>> = {
  'Re-inject project CLAUDE.md into model context on session start/resume/clear and compact re-entry — matcher "*" covers all SessionStart sources including "compact" (#1617)':
    'After compaction only: point the model to the task state saved by PreCompact, and list the herdr terminals of this folder inside a herdr terminal (#2048, #2065). The CLAUDE.md text is left out unless OMCUSTOM_CLAUDEMD_REINJECT is 1 or on, because Claude Code reloads CLAUDE.md itself (#1617, #1626, #2133)',
  'Re-inject project CLAUDE.md into model context on compact re-entry only — CC already natively auto-loads CLAUDE.md on startup/resume/clear, so re-injecting there is pure duplication (~13.8KB/session); matcher narrowed to "compact" to keep the original #1617 purpose (post-compact amnesia defense) without the startup double-injection (#1626)':
    'After compaction only: point the model to the task state saved by PreCompact, and list the herdr terminals of this folder inside a herdr terminal (#2048, #2065). The CLAUDE.md text is left out unless OMCUSTOM_CLAUDEMD_REINJECT is 1 or on, because Claude Code reloads CLAUDE.md itself (#1617, #1626, #2133)',
  'Block dev servers outside tmux - ensures you can access logs':
    'Advise (additionalContext, never blocks) when a foreground dev server starts outside tmux/run_in_background - keeps logs accessible',
  'Block creation of random .md files - keeps docs consolidated':
    'Non-blocking notice on new .md/.txt files (exit 0, additionalContext) - keeps docs consolidated',
  'Non-blocking notice on new .md/.txt files (exit 1) - keeps docs consolidated':
    'Non-blocking notice on new .md/.txt files (exit 0, additionalContext) - keeps docs consolidated',
  'Auto-format JS/TS files with Prettier after edits': 'Format and check the edited file',
  'TypeScript check after editing .ts/.tsx files': 'Format and check the edited file',
  'Warn about console.log statements after edits': 'Format and check the edited file',
  'Auto-format Go files with gofmt after edits': 'Format and check the edited file',
  'Auto-format and lint Python files with ruff after edits': 'Format and check the edited file',
  'Type check Python files with ty after edits': 'Format and check the edited file',
};

/** The legacy FileChanged group: with matcher `*` it only watched a file named `*` (#1775). */
const INERT_LEGACY_DESCRIPTION =
  'Validate externally modified files — advisory staleness warning (v2.1.83+)';

/** One generated hook that no settings file registers. */
export interface UnregisteredHook {
  event: string;
  /** The generated `matcher` as written (`''` when absent). */
  matcher: string;
  /** Path of the script the hook runs, else the group description. Never the command text. */
  label: string;
}

/** A hook, generated or registered, with what identifies it. */
interface HookRecord {
  group: Record<string, unknown>;
  hook: Record<string, unknown>;
  /** Command text without quotes, `\` as `/`; empty for other hook types. */
  text: string;
  /** Hook scripts the command mentions (`scripts/x.sh`). */
  scripts: string[];
}

/** A shipped or project hook script anywhere in a normalized command, behind any directory. */
const SCRIPT_MENTION = /\.claude\/hooks\/([A-Za-z0-9._/-]+\.sh)(?![\w-]|\.\w)/g;

function toHookRecord(group: Record<string, unknown>, hook: Record<string, unknown>): HookRecord {
  const args = Array.isArray(hook.args) ? hook.args : [];
  const text =
    hook.type === 'command'
      ? [hook.command, ...args]
          .filter((part) => typeof part === 'string')
          .join(' ')
          .replace(/\\?["']/g, '')
          .replaceAll('\\', '/')
      : '';
  const scripts = [...text.matchAll(SCRIPT_MENTION)].map((match) => match[1] as string);
  return { group, hook, text, scripts };
}

/** The hooks of one event; the inert legacy group and unknown shapes hold none. */
function hookRecords(event: string, groups: unknown): HookRecord[] {
  if (!Array.isArray(groups)) return [];
  return groups.filter(isRecord).flatMap((group) => {
    const inert =
      event === 'FileChanged' &&
      group.description === INERT_LEGACY_DESCRIPTION &&
      group.matcher === '*';
    if (inert || !Array.isArray(group.hooks)) return [];
    return group.hooks.filter(isRecord).map((hook) => toHookRecord(group, hook));
  });
}

/** Whether two matchers select the same tools. */
function isEquivalentMatcher(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  return normalizeMatcher(a.matcher) === normalizeMatcher(b.matcher);
}

/** Whether a registered group has the description of a generated one, or of its predecessor. */
function hasSameDescription(
  registered: Record<string, unknown>,
  generated: Record<string, unknown>
): boolean {
  const { description } = registered;
  if (typeof description !== 'string') return false;
  return (
    description === generated.description ||
    (Object.hasOwn(LEGACY_SUCCESSORS, description) &&
      LEGACY_SUCCESSORS[description] === generated.description)
  );
}

function isRelatedGroup(
  registered: Record<string, unknown>,
  generated: Record<string, unknown>
): boolean {
  return hasSameDescription(registered, generated) || isEquivalentMatcher(registered, generated);
}

/** Same command text, or deep equality for every other hook type. */
function isEqualHook(a: HookRecord, b: HookRecord): boolean {
  if (a.hook.type === 'command' && b.hook.type === 'command') return a.text === b.text;
  return isDeepStrictEqual(a.hook, b.hook);
}

/** What follows the script path in the command, e.g. the arguments. */
function argumentsAfter(record: HookRecord, script: string): string {
  const path = `.claude/hooks/${script}`;
  return record.text.slice(record.text.indexOf(path) + path.length).trim();
}

/** The generated hooks of one event that none of its registered hooks stands for. */
function findMissing(wanted: HookRecord[], registered: HookRecord[]): Set<HookRecord> {
  const open = new Set(wanted);
  // What each registered hook already stands for: a script, or '' for the hook as a whole.
  const taken = new Map<HookRecord, Set<string>>(registered.map((r) => [r, new Set()]));
  const claim = (accepts: (want: HookRecord, has: HookRecord, script?: string) => boolean) => {
    for (const want of open) {
      const script = want.scripts[0];
      const match = registered.find(
        (has) => !taken.get(has)?.has(script ?? '') && accepts(want, has, script)
      );
      if (match) {
        taken.get(match)?.add(script ?? '');
        open.delete(want);
      }
    }
  };
  const mentions = (has: HookRecord, script?: string): script is string =>
    script !== undefined && has.scripts.includes(script);
  const sameCall = (want: HookRecord, has: HookRecord, script: string) =>
    argumentsAfter(want, script) === argumentsAfter(has, script);
  const underChosenMatcher = (has: HookRecord, script: string) =>
    !wanted.some((want) => want.scripts[0] === script && isRelatedGroup(has.group, want.group));
  const isGenerated = (has: HookRecord) =>
    wanted.some((want) =>
      want.scripts.length > 0 ? mentions(has, want.scripts[0]) : isEqualHook(want, has)
    );

  // Most specific first, so that a hook is never taken away from its exact counterpart.
  claim(
    (want, has) =>
      isEqualHook(want, has) &&
      hasSameDescription(has.group, want.group) &&
      isEquivalentMatcher(has.group, want.group)
  );
  claim((want, has, script) =>
    mentions(has, script)
      ? isRelatedGroup(has.group, want.group) && sameCall(want, has, script)
      : isEqualHook(want, has) && isRelatedGroup(has.group, want.group)
  );
  claim((want, has, script) =>
    mentions(has, script) ? isRelatedGroup(has.group, want.group) : isEqualHook(want, has)
  );
  claim(
    (want, has, script) =>
      mentions(has, script) && underChosenMatcher(has, script) && sameCall(want, has, script)
  );
  claim((_want, has, script) => mentions(has, script) && underChosenMatcher(has, script));
  // An older version or a replacement of a non-script hook.
  claim(
    (want, has, script) =>
      script === undefined &&
      has.scripts.length === 0 &&
      has.hook.type === want.hook.type &&
      hasSameDescription(has.group, want.group) &&
      !isGenerated(has)
  );

  // Groups that hold hooks, none of them generated.
  const generatedIn = new Set(registered.filter(isGenerated).map((has) => has.group));
  const replaced = registered.map((has) => has.group).filter((group) => !generatedIn.has(group));
  for (const want of open) {
    if (replaced.some((group) => hasSameDescription(group, want.group))) open.delete(want);
  }
  return open;
}

type RetiredScripts = Pick<HookRetirement, 'goneScripts' | 'projectDirs'>;
const NOTHING_RETIRED: RetiredScripts = { goneScripts: [], projectDirs: [] };

interface IncompleteGroup {
  event: string;
  group: Record<string, unknown>;
  /** The hooks of `group` that neither file registers. */
  missing: HookRecord[];
}

function findIncompleteGroups(
  generated: GeneratedHooks,
  existing: unknown,
  elsewhere: unknown,
  { goneScripts, projectDirs }: RetiredScripts
): IncompleteGroup[] {
  const eventOf = (hooks: unknown, event: string): unknown =>
    isRecord(hooks) && Object.hasOwn(hooks, event) ? hooks[event] : undefined;
  return Object.entries(generated).flatMap(([event, groups]) => {
    // A registration of a retired script stands for nothing: matching ignores the directory
    // a script sits in, so it would otherwise pass for a user's command of the same file name
    const registered = [existing, elsewhere]
      .flatMap((hooks) => hookRecords(event, eventOf(hooks, event)))
      .filter(({ hook }) => !runsScript(hook, goneScripts, projectDirs));
    const byGroup = new Map<Record<string, unknown>, HookRecord[]>();
    for (const want of findMissing(hookRecords(event, groups), registered)) {
      byGroup.set(want.group, [...(byGroup.get(want.group) ?? []), want]);
    }
    return [...byGroup].map(([group, missing]) => ({ event, group, missing }));
  });
}

/**
 * The generated hooks registered neither in `existing` (the `hooks` value of the file omcustom
 * writes) nor in `elsewhere` (the `hooks` value of another settings file Claude Code loads).
 */
export function findUnregisteredHooks(
  generated: GeneratedHooks,
  existing: unknown,
  elsewhere: unknown,
  retired: RetiredScripts = NOTHING_RETIRED
): UnregisteredHook[] {
  return findIncompleteGroups(generated, existing, elsewhere, retired).flatMap(
    ({ event, group, missing }) => {
      const fallback =
        typeof group.description === 'string'
          ? group.description
          : 'inline hook without a description';
      return missing.map(({ scripts }) => ({
        event,
        matcher: matcherKey(group),
        label: scripts[0] ?? fallback,
      }));
    }
  );
}

/**
 * Adds the hooks {@link findUnregisteredHooks} reports to `existing`: appended to the group with
 * the same description and an equivalent matcher, else as a new group at the end of the event.
 * Nothing is removed, replaced or reordered, whoever wrote it. A value that is not in the shape of
 * a `hooks` block or of an event is left alone, so its hooks stay unregistered. Pure and
 * idempotent; returns `existing` itself when nothing is added.
 */
export function addUnregisteredHooks(
  existing: unknown,
  generated: GeneratedHooks,
  elsewhere: unknown,
  retired: RetiredScripts = NOTHING_RETIRED
): unknown {
  const incomplete = findIncompleteGroups(generated, existing, elsewhere, retired);
  if (incomplete.length === 0 || (existing !== undefined && !isRecord(existing))) {
    return existing;
  }
  return incomplete.reduce<unknown>(
    (hooks, { event, group, missing }) =>
      appendHooks(
        hooks,
        event,
        group,
        missing.map(({ hook }) => hook)
      ),
    existing
  );
}

/** Add hooks to the group with the same description and an equivalent matcher, else as a new one. */
function appendHooks(
  existing: unknown,
  event: string,
  group: Record<string, unknown>,
  hooks: readonly unknown[]
): unknown {
  const result: Record<string, unknown> = isRecord(existing) ? { ...existing } : {};
  const current = Object.hasOwn(result, event) ? result[event] : [];
  if (!Array.isArray(current)) return existing;
  const index = current.findIndex(
    (other) =>
      isRecord(other) &&
      Array.isArray(other.hooks) &&
      typeof other.description === 'string' &&
      other.description === group.description &&
      isEquivalentMatcher(other, group)
  );
  result[event] =
    index === -1
      ? [...current, { ...group, hooks: [...hooks] }]
      : current.map((other, i) =>
          i === index ? { ...other, hooks: [...other.hooks, ...hooks] } : other
        );
  return result;
}
