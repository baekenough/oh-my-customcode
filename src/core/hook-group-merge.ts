/**
 * User-hook-preserving merge of generated omcustom hook blocks (#1768).
 *
 * `mergeHooksIntoSettings` used to replace the whole `hooks` value, which deleted hooks the
 * user had added to settings. {@link mergeHookBlocks} instead rebuilds the block as
 * "generated omcustom groups + whatever the user owns". It is pure (no I/O, no mutation) and
 * lives in its own module so callers can import it without pulling in hooks-settings.ts.
 *
 * Ownership rules. Something is omcustom-owned (and therefore replaced by the freshly
 * generated groups) only when it is positively recognized:
 *   1. A matcher group with an array-valued `hooks` whose `description` equals a generated
 *      group description or a retired one ({@link LEGACY_OMCUSTOM_DESCRIPTIONS}). This is the
 *      only way prompt/agent hooks are recognized. The whole owned group is replaced, including
 *      any user commands appended inside it, without a per-command warning (#1784 A-M2).
 *      Keep personal hooks in a separate unowned group instead of editing an owned group.
 *   2. A single `command` hook that, under the SAME event AND inside a group with the SAME
 *      `matcher` (absent and `''` count as the same), either equals a generated command string
 *      or is a standalone call of a script the generated groups of that event+matcher ship
 *      (`[bash ]<anchored|./|bare>.claude/hooks/<script>.sh`, quotes balanced). Both the old
 *      cwd-relative and the `${CLAUDE_PROJECT_DIR:-.}`-anchored forms are accepted. A user
 *      group reusing a shipped script under another matcher is the user's own wiring and kept.
 *   3. Retired RTK standalone commands are removed only under PreToolUse/Bash. The old
 *      RTK description never owns a whole group: user-added sibling hooks survive retirement.
 * Shape limits (#1784 A-L3): a non-object top-level `hooks` value and a non-array value on a
 * generated event are replaced by the generated blocks. Non-array values on other events and
 * unknown matcher-group shapes are retained. Within event arrays, groups and hooks that are
 * not positively recognized as owned are kept; ownership is never inferred from an odd shape.
 */

/**
 * Descriptions of omcustom groups that were generated in past releases and no longer are.
 * Append-only: a retired group stays recognizable so upgrades do not leave it behind as a
 * "user" hook next to its replacement.
 *
 * Found with (41 tags v1.1.53..v1.1.93; v1.1.53 is the first release that wrote hooks into
 * settings.local.json, #1623): for every tag, `git show <tag>:templates/.claude/hooks/hooks.json`,
 * collect group descriptions and keep those absent from `HEAD`. The SubagentStop prompt hook
 * came from `git log --oneline -S'auto-continue workflow' -- templates/.claude/hooks/hooks.json`
 * (11e33c3e, #556).
 */
export const LEGACY_OMCUSTOM_DESCRIPTIONS: readonly string[] = [
  // SubagentStop incl. the auto-continue `prompt` hook; present in v1.1.53..v1.1.55.
  'Record agent outcomes + auto-continue workflow + R007/R008 drift advisory on subagent completion (autonomous-loop re-entry, #1545)',
  // SessionStart re-inject group; present in v1.1.53..v1.1.56, superseded by a reworded one.
  'Re-inject project CLAUDE.md into model context on session start/resume/clear and compact re-entry — matcher "*" covers all SessionStart sources including "compact" (#1617)',
  // PreToolUse dev-server group; description reworded in v2.0.8 (#1856, now a non-blocking advisory: always exit 0, additionalContext only).
  'Block dev servers outside tmux - ensures you can access logs',
  // PreToolUse .md/.txt group; description reworded in v2.0.8 (#1856, honest non-blocking notice).
  'Block creation of random .md files - keeps docs consolidated',
  // SubagentStop group; description reworded in v2.0.8 (#1880): auto-continue/failure advisory wording dropped, failure advisor moved to PostToolUseFailure.
  'Record agent outcomes + auto-continue workflow + R007/R008 drift advisory + failure advisory on subagent completion (autonomous-loop re-entry, #1545; #1631 replaced the self-referential prompt-type judge hook with an advisory-only command hook)',
  // FileChanged group; description reworded in v2.0.8 (#1775) together with its matcher ("*" registered a literal file named "*").
  'Validate externally modified files — advisory staleness warning (v2.1.83+)',
  // PreToolUse .md/.txt group; description reworded in v2.0.32 (#2009): exit 1 -> exit 0 with additionalContext.
  'Non-blocking notice on new .md/.txt files (exit 1) - keeps docs consolidated',
];

/**
 * Full-string match of a standalone omcustom script call with balanced quotes. Group 1 is
 * the script for the quoted form, group 2 for the unquoted form (`./` or bare relative only).
 * Anchoring on both ends keeps pipelines, arguments, other interpreters and absolute paths out.
 */
const STANDALONE_SCRIPT_COMMAND =
  /^(?:bash )?(?:"(?:\$\{CLAUDE_PROJECT_DIR:-\.\}\/|\.\/)?\.claude\/hooks\/((?:scripts\/)?[A-Za-z0-9._-]+\.sh)"|(?:\.\/)?\.claude\/hooks\/((?:scripts\/)?[A-Za-z0-9._-]+\.sh))$/;

/** Finds every shipped script referenced anywhere inside a generated command string. */
const SCRIPT_REFERENCE = /\.claude\/hooks\/((?:scripts\/)?[A-Za-z0-9._-]+\.sh)/g;

const RETIRED_RTK_DESCRIPTION =
  'RTK auto-intercept — transparently rewrites CLI commands through RTK proxy when available (R013 advisory)';

interface MatcherOwnership {
  /** Exact generated command strings of the event+matcher. */
  commands: Set<string>;
  /** Scripts (`scripts/x.sh`) referenced by the generated commands of the event+matcher. */
  scripts: Set<string>;
}

/** Generated command ownership of one event, keyed by {@link matcherKey}. */
type EventOwnership = Map<string, MatcherOwnership>;

interface Ownership {
  /** Generated group descriptions plus {@link LEGACY_OMCUSTOM_DESCRIPTIONS}. */
  descriptions: Set<string>;
  events: Map<string, EventOwnership>;
}

/** Normalizes a group `matcher` so a missing matcher and `''` compare equal. */
function matcherKey(group: Record<string, unknown>): string {
  return typeof group.matcher === 'string' ? group.matcher : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Records the exact command and every referenced shipped script of one generated hook. */
function addHookOwnership(hook: unknown, owned: MatcherOwnership): void {
  if (!isRecord(hook) || typeof hook.command !== 'string') {
    return;
  }
  owned.commands.add(hook.command);
  for (const match of hook.command.matchAll(SCRIPT_REFERENCE)) {
    owned.scripts.add(match[1] as string);
  }
}

/** Records the description and hooks of one generated matcher group; odd shapes own nothing. */
function addGroupOwnership(group: unknown, owned: EventOwnership, descriptions: Set<string>): void {
  if (!isRecord(group)) {
    return;
  }
  const key = matcherKey(group);
  let forMatcher = owned.get(key);
  if (forMatcher === undefined) {
    forMatcher = { commands: new Set(), scripts: new Set() };
    owned.set(key, forMatcher);
  }
  if (typeof group.description === 'string') {
    descriptions.add(group.description);
  }
  if (Array.isArray(group.hooks)) {
    for (const hook of group.hooks) {
      addHookOwnership(hook, forMatcher);
    }
  }
}

function collectOwnership(generated: Record<string, unknown[]>): Ownership {
  const descriptions = new Set<string>(LEGACY_OMCUSTOM_DESCRIPTIONS);
  const events = new Map<string, EventOwnership>();
  for (const [event, groups] of Object.entries(generated)) {
    const owned: EventOwnership = new Map();
    events.set(event, owned);
    for (const group of groups) {
      addGroupOwnership(group, owned, descriptions);
    }
  }
  return { descriptions, events };
}

function isOwnedCommand(hook: unknown, owned: MatcherOwnership | undefined): boolean {
  if (owned === undefined || !isRecord(hook) || hook.type !== 'command') {
    return false;
  }
  const command = hook.command;
  if (typeof command !== 'string') {
    return false;
  }
  if (owned.commands.has(command)) {
    return true;
  }
  const match = STANDALONE_SCRIPT_COMMAND.exec(command);
  const script = match?.[1] ?? match?.[2];
  return script !== undefined && owned.scripts.has(script);
}

/** Retired ownership stays independent of the scripts in the new generated hook set. */
function isRetiredRtkCommand(hook: unknown, event: string, matcher: string): boolean {
  if (
    event !== 'PreToolUse' ||
    matcher !== 'Bash' ||
    !isRecord(hook) ||
    hook.type !== 'command' ||
    typeof hook.command !== 'string'
  ) {
    return false;
  }
  const match = STANDALONE_SCRIPT_COMMAND.exec(hook.command);
  return (match?.[1] ?? match?.[2]) === 'scripts/rtk-intercept.sh';
}

/** Removes only retired RTK commands, retaining every other hook and group property. */
function retireRtkGroup(group: unknown, event: string): unknown[] {
  if (!isRecord(group) || !Array.isArray(group.hooks)) {
    return [group];
  }
  const remaining = group.hooks.filter(
    (hook) => !isRetiredRtkCommand(hook, event, matcherKey(group))
  );
  if (remaining.length === group.hooks.length) {
    return [group];
  }
  return remaining.length === 0 ? [] : [{ ...group, hooks: remaining }];
}

/**
 * Retires RTK wiring without applying generated or legacy ownership to unrelated groups.
 * Pure and idempotent; malformed/unknown shapes and untouched values keep their references.
 * Unlike mergeHookBlocks, this does not regenerate hooks or remove legacy description groups.
 */
export function retireRtkHookBlocks(existing: unknown): unknown {
  if (!isRecord(existing)) {
    return existing;
  }
  const updates: Record<string, unknown> = {};
  for (const [event, value] of Object.entries(existing)) {
    if (!Array.isArray(value)) {
      continue;
    }
    const residual = value.flatMap((group) => retireRtkGroup(group, event));
    if (
      residual.length !== value.length ||
      residual.some((group, index) => group !== value[index])
    ) {
      updates[event] = residual;
    }
  }
  return Object.keys(updates).length === 0 ? existing : { ...existing, ...updates };
}

const RTK_SCRIPT_TAIL = '.claude/hooks/scripts/rtk-intercept.sh';
const PROJECT_DIR_VARIABLE = '\\$\\{CLAUDE_PROJECT_DIR(?::-\\.)?\\}|\\$CLAUDE_PROJECT_DIR';

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * The regex source of a path to the project RTK script: the project-relative path, optionally
 * behind `./`, `$CLAUDE_PROJECT_DIR` (also braced, `:-.`, quoted) or one of the absolute project
 * directories. Quotes around the variable and the path are tolerated.
 */
function projectScriptSource(projectDirs: readonly string[]): string {
  return `(?:(?:${projectPrefixes(projectDirs)})"?\\/|\\.\\/)?${escapeRegExp(RTK_SCRIPT_TAIL)}`;
}

function projectPrefixes(projectDirs: readonly string[]): string {
  return [
    PROJECT_DIR_VARIABLE,
    ...projectDirs.map((dir) => escapeRegExp(dir.replace(/\/+$/, ''))),
  ].join('|');
}

/**
 * The regex source of a whole command that runs only the project RTK script. Quotes must pair:
 * unquoted, the whole path quoted (`"$DIR/x"`), or only the directory part quoted (`"$DIR"/x`).
 * A lone quote is a broken command and is not the script's wiring.
 */
function projectRtkCommandSource(projectDirs: readonly string[]): string {
  const prefixes = projectPrefixes(projectDirs);
  const tail = escapeRegExp(RTK_SCRIPT_TAIL);
  const bare = `(?:(?:${prefixes})\\/|\\.\\/)?${tail}`;
  return `(?:"${bare}"|"(?:${prefixes})"\\/${tail}|${bare})`;
}

/**
 * Whether a hook runs only the project RTK script (optionally `bash `-prefixed, quoted, behind
 * `./`, `$CLAUDE_PROJECT_DIR` or the absolute project directory): no other command, argument,
 * pipe or assignment.
 */
function isProjectRtkCommand(hook: unknown, projectDirs: readonly string[]): boolean {
  if (!isRecord(hook) || hook.type !== 'command' || typeof hook.command !== 'string') {
    return false;
  }
  return new RegExp(`^(?:bash )?${projectRtkCommandSource(projectDirs)}$`).test(hook.command);
}

/**
 * Removes every command hook that runs only the project RTK script (see
 * {@link isProjectRtkCommand}; the forms omcustom wrote plus the `$CLAUDE_PROJECT_DIR` and
 * absolute-path spellings), whatever its event or matcher: the script is deleted, so such a hook
 * would fail on every call. Commands that do anything else as well, and scripts elsewhere
 * (`$HOME/tools/hooks/scripts/rtk-intercept.sh`), are the user's and stay; see
 * {@link findRtkInterceptMentions}. Pure and idempotent; unknown shapes and untouched values
 * keep their references.
 */
export function stripRtkInterceptHooks(
  existing: unknown,
  projectDirs: readonly string[] = []
): unknown {
  if (!isRecord(existing)) {
    return existing;
  }
  const updates: Record<string, unknown> = {};
  for (const [event, value] of Object.entries(existing)) {
    if (!Array.isArray(value)) {
      continue;
    }
    const residual = value.flatMap((group): unknown[] => {
      if (!isRecord(group) || !Array.isArray(group.hooks)) {
        return [group];
      }
      const remaining = group.hooks.filter((hook) => !isProjectRtkCommand(hook, projectDirs));
      if (remaining.length === group.hooks.length) {
        return [group];
      }
      return remaining.length === 0 ? [] : [{ ...group, hooks: remaining }];
    });
    if (residual.length !== value.length || residual.some((g, i) => g !== value[i])) {
      updates[event] = residual;
    }
  }
  return Object.keys(updates).length === 0 ? existing : { ...existing, ...updates };
}

/** One hook that still mentions the RTK script after stripping; the command itself is not kept. */
export interface RtkInterceptMention {
  event: string;
  matcher: string;
  /** A script path as written (no arguments, no inline `NAME=value` assignments). */
  script: string;
  /** Whether the command runs the project script update deletes (in any spelling). */
  projectScript: boolean;
}

/** The script path of a command that mentions the RTK script, or null; classifies every match. */
function mentionOf(
  command: string,
  projectDirs: readonly string[]
): { script: string; projectScript: boolean } | null {
  // The path must start a word or follow a shell separator (`;|&(`): `/opt/x/.claude/hooks/...`
  // is another project's script.
  const project = new RegExp(`(?<![^\\s"';|&(])${projectScriptSource(projectDirs)}`).exec(command);
  if (project) {
    return { script: project[0], projectScript: true };
  }
  const other = /[^\s"';|&()=]*rtk-intercept\.sh/.exec(command);
  return other ? { script: other[0], projectScript: false } : null;
}

/**
 * Hooks that still mention the RTK script after stripping (user-owned wiring). A command that
 * contains the project script anywhere counts as running it. Only a script path is returned,
 * never the rest of the command: it can carry inline secrets.
 */
export function findRtkInterceptMentions(
  hooks: unknown,
  projectDirs: readonly string[] = []
): RtkInterceptMention[] {
  if (!isRecord(hooks)) {
    return [];
  }
  return Object.entries(hooks).flatMap(([event, value]) =>
    (Array.isArray(value) ? value : []).flatMap((group) =>
      (isRecord(group) && Array.isArray(group.hooks) ? group.hooks : []).flatMap((hook) => {
        const command = isRecord(hook) && typeof hook.command === 'string' ? hook.command : '';
        const found = mentionOf(command, projectDirs);
        return found ? [{ event, matcher: matcherKey(group), ...found }] : [];
      })
    )
  );
}

/** Returns the part of one existing group that the user owns (0 or 1 group). */
function userResidual(
  group: unknown,
  event: string,
  owned: EventOwnership | undefined,
  ownership: Ownership
): unknown[] {
  if (!isRecord(group) || !Array.isArray(group.hooks)) {
    return [group];
  }
  const matcher = matcherKey(group);
  if (group.description === RETIRED_RTK_DESCRIPTION) {
    return retireRtkGroup(group, event);
  }
  if (typeof group.description === 'string' && ownership.descriptions.has(group.description)) {
    return [];
  }
  const ownedForMatcher = owned?.get(matcher);
  const remaining = group.hooks.filter(
    (hook) => !isRetiredRtkCommand(hook, event, matcher) && !isOwnedCommand(hook, ownedForMatcher)
  );
  if (remaining.length === group.hooks.length) {
    return [group];
  }
  return remaining.length === 0 ? [] : [{ ...group, hooks: remaining }];
}

/**
 * Builds the new `hooks` value: the generated groups of every event (generated order), then
 * the user's residual groups of each existing event appended after them. Events that exist
 * only in `existing` follow the generated events. Idempotent:
 * `merge(merge(x, g), g)` equals `merge(x, g)`.
 *
 * @param existing - The current `settings.hooks` value (any JSON; non-objects are ignored)
 * @param generated - The freshly generated omcustom hooks, event -> matcher groups
 */
export function mergeHookBlocks(
  existing: unknown,
  generated: Record<string, unknown[]>
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [event, groups] of Object.entries(generated)) {
    result[event] = [...groups];
  }
  if (!isRecord(existing)) {
    return result;
  }
  const ownership = collectOwnership(generated);
  for (const [event, value] of Object.entries(existing)) {
    if (!Array.isArray(value)) {
      if (!ownership.events.has(event)) {
        result[event] = value;
      }
      continue;
    }
    const owned = ownership.events.get(event);
    const residual = value.flatMap((group) => userResidual(group, event, owned, ownership));
    if (residual.length === 0) {
      continue;
    }
    const current = result[event];
    result[event] = Array.isArray(current) ? [...current, ...residual] : residual;
  }
  return result;
}
