/**
 * Shared test helper: a child-process environment (or a scrubbed `process.env`) that a parent git
 * context cannot redirect.
 *
 * Tests that run git, or a script that runs git, must not inherit `GIT_DIR`, `GIT_INDEX_FILE`,
 * `GIT_WORK_TREE`, injected `GIT_CONFIG_*` and the like: when the suite itself runs inside a git
 * hook or a worktree, those variables point at another repository. The rule is the same one every
 * copy of this logic used before: a key is removed when it starts with `GIT_` (case-sensitive, so
 * `MY_GIT_DIR` and `git_dir` are kept).
 *
 * Not a test file (no `.test.ts` suffix), so `bun test` does not collect it.
 */

/** Options for {@link envWithoutGit}. */
export interface EnvWithoutGitOptions {
  /**
   * Set `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1` after the strip, so the user's
   * and the system's git config cannot leak into fixtures. Default false.
   */
  readonly pinConfig?: boolean;
  /** Exact extra names to drop (for example `BASH_ENV`, `ENV`, `SHELLOPTS`). */
  readonly alsoDrop?: readonly string[];
  /** Extra name prefixes to drop (for example `BASH_FUNC_`, `OMCUSTOM_`). */
  readonly dropPrefixes?: readonly string[];
  /** Environment to copy from. Never mutated. Default `process.env`. */
  readonly source?: NodeJS.ProcessEnv;
}

/** Every variable of `GIT_*` is dropped; this is the prefix all copies of the old helper used. */
const GIT_PREFIX = 'GIT_';

/** Pinned values for fixtures that must not read the user's or the system's git config. */
const PINNED_CONFIG: Readonly<Record<string, string>> = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
};

/**
 * A fresh copy of `source` (default `process.env`) without any `GIT_*` variable.
 *
 * Values are copied as they are, including an `undefined` value if the source has one; use
 * {@link defined} to get a `Record<string, string>` for APIs that require it. With
 * `pinConfig: true` the two config variables are set after the strip, so they win even if
 * `alsoDrop` or `dropPrefixes` names them.
 */
export function envWithoutGit(opts: EnvWithoutGitOptions = {}): NodeJS.ProcessEnv {
  const source = opts.source ?? process.env;
  const alsoDrop = opts.alsoDrop ?? [];
  const dropPrefixes = opts.dropPrefixes ?? [];
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (key.startsWith(GIT_PREFIX) || alsoDrop.includes(key)) {
      continue;
    }
    if (dropPrefixes.some((prefix) => key.startsWith(prefix))) {
      continue;
    }
    env[key] = value;
  }
  if (opts.pinConfig === true) {
    Object.assign(env, PINNED_CONFIG);
  }
  return env;
}

/** Keep only the entries whose value is defined: what a child process actually receives. */
export function defined(env: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Delete every `GIT_*` variable from `process.env` (and optionally pin the two config variables),
 * and return a function that puts the `GIT_*` part of `process.env` back exactly as it was:
 * variables that existed are restored with their old value, variables that were absent (including
 * ones the test set after this call) are removed again. Variables outside `GIT_*` are not touched,
 * so a test that also changes `HOME` or `XDG_CONFIG_HOME` restores those itself.
 */
export function scrubProcessGitEnv(opts: { readonly pinConfig?: boolean } = {}): () => void {
  const saved = new Map<string, string>();
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith(GIT_PREFIX) && value !== undefined) {
      saved.set(key, value);
    }
  }
  const removeGitKeys = (): void => {
    for (const key of Object.keys(process.env)) {
      if (key.startsWith(GIT_PREFIX)) {
        delete process.env[key];
      }
    }
  };
  removeGitKeys();
  if (opts.pinConfig === true) {
    Object.assign(process.env, PINNED_CONFIG);
  }
  return () => {
    removeGitKeys();
    for (const [key, value] of saved) {
      process.env[key] = value;
    }
  };
}
