/**
 * Notices of SessionStart and Stop hooks: who gets them, and how often.
 *
 * Measured on Claude Code 2.1.358: stderr of a hook that exits 0 is shown to nobody, `systemMessage`
 * at SessionStart is shown to the person. So a finding for the person is ONE JSON object with
 * `systemMessage`, said once, and a hook without a finding prints nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { envWithoutGit } from '../../helpers/git-env.js';

const REPO = resolve(import.meta.dir, '../../..');
const HOOKS = join(REPO, 'templates/.claude/hooks/scripts');

interface Result {
  code: number | null;
  stdout: string;
  stderr: string;
}

let box: string;
let home: string;
let project: string;
let state: string;

beforeEach(() => {
  box = mkdtempSync(join(tmpdir(), 'hook-notice-'));
  home = join(box, 'home');
  project = join(box, 'project');
  state = join(box, 'state');
  for (const dir of [home, project, state, join(box, 'bin')]) {
    mkdirSync(dir, { mode: 0o700 });
  }
});

afterEach(() => {
  rmSync(box, { recursive: true, force: true });
});

function put(file: string, text: string, mode = 0o644): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text, { mode });
}

/** A hook as Claude Code starts it: in a session of its own, so without a controlling terminal. */
function command(name: string, payload: object, env: Record<string, string>) {
  const cmd: string[] = ['bash', join(HOOKS, name)];
  return {
    cmd,
    cwd: project,
    stdin: new TextEncoder().encode(JSON.stringify(payload)),
    stdout: 'pipe' as const,
    stderr: 'pipe' as const,
    timeout: 20_000,
    detached: true,
    env: {
      ...envWithoutGit({ pinConfig: true, dropPrefixes: ['OMCUSTOM_', 'CLAUDE_'] }),
      PATH: `${join(box, 'bin')}:${process.env.PATH}`,
      HOME: home,
      CLAUDE_PROJECT_DIR: project,
      OMCUSTOM_STATE_DIR: state,
      ...env,
    },
  };
}

function run(name: string, payload: object, env: Record<string, string> = {}): Result {
  const r = Bun.spawnSync(command(name, payload, env));
  return { code: r.exitCode, stdout: r.stdout.toString(), stderr: r.stderr.toString() };
}

/** How many of two sessions that start at the same moment get a notice. */
async function noticesOfPair(name: string, sessions: readonly [string, string]): Promise<number> {
  const texts = await Promise.all(
    sessions.map((id) =>
      new Response(Bun.spawn(command(name, start('startup', id), {})).stdout).text()
    )
  );
  return texts.filter((text) => text !== '').length;
}

/** A `jq` that fails only where a hook builds its final JSON (`jq -cn`). */
function breakFinalJson(): string {
  const shim = join(box, 'bin/jq');
  put(shim, `#!/bin/sh\n[ "$1" = -cn ] && exit 5\nexec '${Bun.which('jq')}' "$@"\n`, 0o755);
  return shim;
}

const SILENT: Result = { code: 0, stdout: '', stderr: '' };

/** The text for the person; fails unless stdout is one JSON object with nothing but that text. */
function personText(r: Result): string {
  expect(r.code).toBe(0);
  expect(r.stderr).toBe('');
  const parsed: unknown = JSON.parse(r.stdout);
  expect(Object.keys(parsed as object)).toEqual(['systemMessage']);
  return (parsed as { systemMessage: string }).systemMessage;
}

function start(source: string, session = 'session-1'): object {
  return { session_id: session, cwd: project, hook_event_name: 'SessionStart', source };
}

describe('plugin-cache-check.sh', () => {
  const HOOK = 'plugin-cache-check.sh';
  const DEPENDENT = '{"dependencies":{"zod":"^4.3.6"}}';

  /** Installs `market/plugin/1.0.0` with the given package.json and returns its folder. */
  function plugin(market: string, name: string, manifest = DEPENDENT, root = 'plugins'): string {
    const dir = join(home, '.claude', root, 'cache', market, name, '1.0.0');
    put(join(dir, 'package.json'), manifest);
    return dir;
  }

  it('tells the person which plugin lacks its dependencies, once per session', () => {
    const dir = plugin('market', 'broken');

    const text = personText(run(HOOK, start('startup')));
    expect(text).toContain(dir);
    expect(text).toContain('bun install');

    for (const source of ['startup', 'resume', 'clear', 'compact']) {
      expect(run(HOOK, start(source))).toEqual(SILENT);
    }
    expect(personText(run(HOOK, start('startup', 'session-2')))).toContain(dir);
  });

  it('is silent after /clear and compaction, which get no new notice in the same terminal', () => {
    plugin('market', 'broken');
    expect(run(HOOK, start('clear', 'session-2'))).toEqual(SILENT);
    expect(run(HOOK, start('compact', 'session-3'))).toEqual(SILENT);
  });

  it('is silent when nothing is missing', () => {
    expect(run(HOOK, start('startup'))).toEqual(SILENT); // no cache at all

    const healthy = plugin('market', 'healthy');
    // A package inside node_modules has dependencies and no node_modules of its own.
    put(join(healthy, 'node_modules', 'zod', 'package.json'), DEPENDENT);
    plugin('market', 'no-dependencies', '{"name":"x"}');
    plugin('market', 'empty-dependencies', '{"dependencies":{}}');
    plugin('market', 'unreadable-manifest', '{');
    expect(run(HOOK, start('startup'))).toEqual(SILENT);
  });

  it('is silent about versions and plugins that are not in use', () => {
    put(join(plugin('market', 'old'), '.orphaned_at'), '1798636026814');
    plugin('temp_git_1798636026815_ppwi9z', 'packages');
    plugin('market', 'off');
    plugin('market', 'off-here');
    put(
      join(home, '.claude/settings.json'),
      '{"enabledPlugins":{"off@market":false,"off-here@market":true}}'
    );
    put(
      join(project, '.claude/settings.local.json'),
      '{"enabledPlugins":{"off-here@market":false}}'
    );
    expect(run(HOOK, start('startup'))).toEqual(SILENT);

    // Control: the same plugin is reported where no setting turns it off.
    rmSync(join(project, '.claude'), { recursive: true });
    const text = personText(run(HOOK, start('startup')));
    expect(text).toContain('/off-here/');
    expect(text).not.toContain('/off/');
  });

  it('follows a linked plugins folder and names a plugin of both cache folders once', () => {
    plugin('market', 'broken', DEPENDENT, 'shared-plugins');
    symlinkSync(join(home, '.claude/shared-plugins'), join(home, '.claude/plugins'));
    const text = personText(run(HOOK, start('startup')));
    expect(text.split('/broken/')).toHaveLength(2);
  });

  it('stays valid JSON for quotes and Unicode, and shows a line break in a name as ?', () => {
    plugin('market', 'a "b" \\ 한글');
    plugin('market', 'line\nbreak');
    const text = personText(run(HOOK, start('startup')));
    expect(text).toContain('/a "b" \\ 한글/');
    expect(text).toContain('/line?break/');
  });

  it('names five plugins at most and counts the others', () => {
    for (const n of [1, 2, 3, 4, 5, 6, 7]) plugin('market', `broken-${n}`);
    const text = personText(run(HOOK, start('startup')));
    expect(text.match(/broken-/g)).toHaveLength(5);
    expect(text).toContain('2 more');
  });

  it('without a usable state directory it speaks at startup only', () => {
    plugin('market', 'broken');
    const env = { OMCUSTOM_STATE_DIR: join(box, 'missing') };
    expect(run(HOOK, start('resume'), env)).toEqual(SILENT);
    expect(personText(run(HOOK, start('startup'), env))).toContain('/broken/');
  });

  it('honours a valid settings file next to a broken one', () => {
    plugin('market', 'off');
    put(join(home, '.claude/settings.json'), '{"enabledPlugins":{"off@market":false}}');
    for (const broken of ['{', '[]', '{"enabledPlugins":"x"}', '']) {
      put(join(project, '.claude/settings.json'), broken);
      expect(run(HOOK, start('startup'))).toEqual(SILENT);
    }
  });

  it('counts dependencies only when they are an object', () => {
    plugin('market', 'text', '{"dependencies":"zod"}');
    plugin('market', 'list', '{"dependencies":["zod"]}');
    expect(run(HOOK, start('startup'))).toEqual(SILENT);
  });

  it('says it once for a session id of any characters and length', () => {
    plugin('market', 'broken');
    for (const id of ['a.b', '../x/y', '한글 "id"', 'x'.repeat(400)]) {
      expect(personText(run(HOOK, start('startup', id)))).toContain('/broken/');
      expect(run(HOOK, start('startup', id))).toEqual(SILENT);
    }
    expect(existsSync(join(box, 'x'))).toBe(false);
  });

  it('does not use the notice up when its JSON could not be made', () => {
    plugin('market', 'broken');
    const shim = breakFinalJson();
    expect(run(HOOK, start('startup'))).toEqual(SILENT);
    rmSync(shim);
    expect(personText(run(HOOK, start('startup')))).toContain('/broken/');
  });

  it('gives one notice when the same session starts it twice at the same moment', async () => {
    plugin('market', 'broken');
    // As uutils on Ubuntu 26.04 (#2115): exit 0 also for a folder that another caller made.
    put(
      join(box, 'bin/mkdir'),
      '#!/bin/sh\n/bin/mkdir "$@" 2>/dev/null && exit 0\nfor last; do :; done\n[ -d "$last" ]\n',
      0o755
    );
    for (let pair = 0; pair < 10; pair++) {
      expect(await noticesOfPair(HOOK, [`s${pair}`, `s${pair}`])).toBe(1);
    }
  });

  it('ends with 0 and says nothing on input that is no JSON object, or without HOME', () => {
    plugin('market', 'broken');
    for (const input of ['x', []]) {
      expect(run(HOOK, input as object).code).toBe(0);
    }
    expect(run(HOOK, start('startup', 's-home'), { HOME: '' })).toEqual(SILENT);
  });
});

describe('omcustom-auto-update.sh without a terminal to ask on', () => {
  const HOOK = 'omcustom-auto-update.sh';
  const cache = (): string => join(home, '.oh-my-customcode');

  function versions(installed: string, latest: string): void {
    put(join(project, '.omcustomrc.json'), JSON.stringify({ version: installed }));
    put(
      join(cache(), 'self-update-cache.json'),
      `{ "version": ${JSON.stringify(latest)}, "timestamp": ${Math.floor(Date.now() / 1000)} }\n`
    );
  }

  beforeEach(() => {
    // Nothing may be installed and nothing may reach the network.
    put(join(box, 'bin/npm'), `#!/bin/sh\necho "$*" >> '${box}/npm.log'\nexit 1\n`, 0o755);
  });

  const npmCalls = (): string =>
    existsSync(join(box, 'npm.log')) ? readFileSync(join(box, 'npm.log'), 'utf8') : '';

  afterEach(() => {
    expect(npmCalls()).not.toContain('install');
  });

  it('tells the person about a new version once, in whichever session', () => {
    versions('1.0.0', '9.9.9');
    const text = personText(run(HOOK, start('startup')));
    expect(text).toContain('v9.9.9');
    expect(text).toContain('v1.0.0');
    expect(text).toContain('omcustom update');

    expect(run(HOOK, start('compact'))).toEqual(SILENT);
    expect(run(HOOK, start('startup', 'session-2'))).toEqual(SILENT);

    versions('1.0.0', '10.0.0');
    expect(personText(run(HOOK, start('startup')))).toContain('v10.0.0');
  });

  it('is silent when the installed version is the latest, and when switched off', () => {
    versions('9.9.9', '9.9.9');
    expect(run(HOOK, start('startup'))).toEqual(SILENT);
    versions('1.0.0', '9.9.9');
    expect(run(HOOK, start('startup'), { OMCUSTOM_SKIP_AUTO_UPDATE: 'true' })).toEqual(SILENT);
  });

  it('a session without a screen neither gets the notice nor uses it up', () => {
    versions('1.0.0', '9.9.9');
    expect(run(HOOK, start('startup'), { CLAUDE_CODE_ENTRYPOINT: 'sdk-cli' })).toEqual(SILENT);
    expect(personText(run(HOOK, start('startup'), { CLAUDE_CODE_ENTRYPOINT: 'cli' }))).toContain(
      '9.9.9'
    );
  });

  it('is silent in the repository of the package itself', () => {
    versions('0.45.1', '9.9.9');
    const own = readFileSync(join(REPO, 'package.json'), 'utf8');
    for (const text of [own, JSON.stringify(JSON.parse(own))]) {
      put(join(project, 'package.json'), text);
      expect(run(HOOK, start('startup'))).toEqual(SILENT);
    }
    // Control: a project that only depends on the package gets the notice.
    put(
      join(project, 'package.json'),
      JSON.stringify({ name: 'app', dependencies: { 'oh-my-customcode': '*' } }, null, 2)
    );
    expect(personText(run(HOOK, start('startup')))).toContain('v9.9.9');
  });

  it('is silent when it cannot remember that it spoke', () => {
    versions('1.0.0', '9.9.9');
    put(join(cache(), 'update-notice-9.9.9'), '');
    expect(run(HOOK, start('startup'))).toEqual(SILENT);
  });

  it('remembers every version it told about, not only the last one', () => {
    const told = ['2.0.1', '2.0.2', '2.0.1'].map((latest) => {
      versions('1.0.0', latest);
      return run(HOOK, start('startup')).stdout !== '';
    });
    expect(told).toEqual([true, true, false]);
  });

  it('gives one notice to two sessions that start at the same moment', async () => {
    for (let pair = 0; pair < 10; pair++) {
      versions('1.0.0', `9.9.${pair}`);
      expect(await noticesOfPair(HOOK, [`a${pair}`, `b${pair}`])).toBe(1);
    }
  });

  it('does not use the notice up when its JSON could not be made', () => {
    versions('1.0.0', '9.9.9');
    const shim = breakFinalJson();
    expect(run(HOOK, start('startup'))).toEqual(SILENT);
    rmSync(shim);
    expect(personText(run(HOOK, start('startup')))).toContain('v9.9.9');
  });

  it('compares only what is a version on both sides', () => {
    for (const text of [
      'latest',
      '9.9',
      '9.9.9.9',
      'v9.9.9',
      '9.9.9-beta.1',
      '9.9.9 \\ 한글',
      '09.9.9',
      '',
    ]) {
      versions('1.0.0', text);
      expect({ text, ...run(HOOK, start('startup')) }).toEqual({ text, ...SILENT });
      versions(text, '9.9.9');
      expect({ text, ...run(HOOK, start('startup')) }).toEqual({ text, ...SILENT });
    }
  });

  it('takes no version from a broken cache or a broken project setting', () => {
    const now = Math.floor(Date.now() / 1000);
    for (const broken of [
      `{ "version": "9.9.9", "timestamp": ${now}`,
      `{ "version": "9.9.9", "timestamp": ${now} } x`,
      `[{ "version": "9.9.9", "timestamp": ${now} }]`,
      `{ "version": "9.9.9", "timestamp": ${now} } {}`,
      '{ "version": "9.9.9", "timestamp": "soon" }',
    ]) {
      versions('1.0.0', '9.9.9');
      put(join(cache(), 'self-update-cache.json'), broken);
      expect({ broken, ...run(HOOK, start('startup')) }).toEqual({ broken, ...SILENT });
    }
    // A cache it cannot use makes the hook ask npm, which is the stub here.
    expect(npmCalls()).toMatch(/^(view oh-my-customcode version\n)+$/);

    for (const broken of ['{ "version": "1.0.0"', '{ "nested": { "version": "1.0.0" } }']) {
      versions('1.0.0', '9.9.9');
      put(join(project, '.omcustomrc.json'), broken);
      expect({ broken, ...run(HOOK, start('startup')) }).toEqual({ broken, ...SILENT });
    }
  });
});

describe('hooks whose notice is not worth interrupting anybody', () => {
  it('eval-core-batch-save.sh collects without a word', () => {
    put(
      join(box, 'bin/eval-core'),
      `#!/bin/sh\necho "$*" > '${box}/eval.log'\necho saved\n`,
      0o755
    );
    const outcomes = join(state, 'outcomes');
    put(outcomes, '{"outcome":"success"}\n', 0o600);
    const env = { OMCUSTOM_TASK_OUTCOMES_FILE: outcomes };
    expect(run('eval-core-batch-save.sh', { hook_event_name: 'Stop' }, env)).toEqual(SILENT);
    expect(readFileSync(join(box, 'eval.log'), 'utf8')).toStartWith('collect --ppid ');
  });
});

it('the copies in .claude and templates are the same', () => {
  for (const name of [
    'plugin-cache-check.sh',
    'omcustom-auto-update.sh',
    'eval-core-batch-save.sh',
  ]) {
    expect(readFileSync(join(REPO, '.claude/hooks/scripts', name), 'utf8')).toBe(
      readFileSync(join(HOOKS, name), 'utf8')
    );
  }
});
