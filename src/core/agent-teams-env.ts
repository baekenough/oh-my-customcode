/**
 * Agent Teams env opt-in for `omcustom init` (#1934).
 *
 * Claude Code only activates Agent Teams when `CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS=1` is in
 * the environment. Claude Code also reads an `env` object from the project `settings.json`, so
 * init records the flag there. This is separate from `.omcustomrc.json` `teamMode`.
 */

import type { SettingsFile } from './settings-file.js';

/** Environment variable that enables Claude Code Agent Teams. */
export const AGENT_TEAMS_ENV_KEY = 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS';

/** Value written for {@link AGENT_TEAMS_ENV_KEY}. */
export const AGENT_TEAMS_ENV_VALUE = '1';

export interface AgentTeamsEnvResult {
  /**
   * - `added`: the key is in the planned content now
   * - `unchanged`: the key was there already, with any value
   * - `skipped`: it could not be added; see `warning`
   */
  status: 'added' | 'unchanged' | 'skipped';
  /** Human-readable reason, set only when `status` is `skipped`. */
  warning?: string;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Put `env.CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS` into the planned content of settings.json. An
 * existing key with any value (e.g. "0") is respected, and an `env` that is no object is left alone.
 * A file that is refused is named by the session, not here.
 */
export function ensureAgentTeamsEnv(file: SettingsFile): AgentTeamsEnvResult {
  if (file.state === 'refused') return { status: 'skipped' };
  const { env = {} } = file.planned;
  if (!isPlainObject(env)) {
    const warning = `Agent Teams env not enabled in ${file.path}: "env" is not an object. It was left as it is.`;
    return { status: 'skipped', warning };
  }
  if (Object.hasOwn(env, AGENT_TEAMS_ENV_KEY)) return { status: 'unchanged' };
  const added = { ...env, [AGENT_TEAMS_ENV_KEY]: AGENT_TEAMS_ENV_VALUE };
  file.planned = { ...file.planned, env: added };
  return { status: 'added' };
}
