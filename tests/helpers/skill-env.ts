import { defined, envWithoutGit } from './git-env.js';

/**
 * Shared test helper: the environment for a herdr-delegate script, without any value of the host
 * that changes what the script does. A runner sets what its lab needs on top.
 *
 * GitHub's runners export `XDG_CONFIG_HOME`, for example, so the scripts looked for hc's templates
 * outside the lab there and nowhere else (PR #2125). A variable that a script starts to read
 * belongs in this list.
 *
 * Not a test file (no `.test.ts` suffix), so `bun test` does not collect it.
 */
export function skillEnv(): Record<string, string> {
  return defined(
    envWithoutGit({
      alsoDrop: ['HC', 'HERDR_CORE', 'BASH_ENV', 'ENV', 'CDPATH', 'SHELLOPTS', 'BASHOPTS'],
      dropPrefixes: [
        'HC_',
        'HD_',
        'HERDR_DELEGATE_',
        'OMCUSTOM_',
        'AGY_',
        'CODEX_',
        'XDG_',
        'UV_',
        'BASH_FUNC_',
      ],
    })
  );
}
