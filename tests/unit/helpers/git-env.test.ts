import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { defined, envWithoutGit, scrubProcessGitEnv } from '../../helpers/git-env.js';

/**
 * Unit tests for the shared test helper tests/helpers/git-env.ts (#2020 item 8).
 *
 * The pure functions are driven through `source`, so they do not depend on whatever GIT_* the
 * suite itself inherited. The process-level helper plants and restores its own variables.
 */

const SOURCE: NodeJS.ProcessEnv = {
  PATH: '/usr/bin:/bin',
  HOME: '/home/someone',
  GIT_DIR: '/elsewhere/.git',
  GIT_INDEX_FILE: '/elsewhere/.git/index',
  GIT_WORK_TREE: '/elsewhere',
  GIT_CONFIG_PARAMETERS: "'core.hooksPath'='/x'",
  GIT_CONFIG_COUNT: '1',
  GIT_CONFIG_GLOBAL: '/home/someone/.gitconfig',
  GIT_AUTHOR_NAME: 'Author',
  GIT_DIRX: 'prefix-match',
  MY_GIT_DIR: 'kept',
  XGIT_: 'kept',
  git_dir: 'lowercase-kept',
  BASH_ENV: '/tmp/rc',
  ENV: '/tmp/rc2',
  BASH_FUNC_foo: '() { :; }',
  OMCUSTOM_STATE_DIR: '/state',
  OMCUSTOM_X: 'x',
  CLAUDE_PROJECT_DIR: '/proj',
};

const GIT_KEYS = Object.keys(SOURCE).filter((key) => key.startsWith('GIT_'));

describe('envWithoutGit: GIT_ stripping (shape B)', () => {
  it('removes every GIT_-prefixed key, including names that merely extend a git name', () => {
    const env = envWithoutGit({ source: SOURCE });
    for (const key of GIT_KEYS) {
      expect(key in env).toBe(false);
    }
    expect(GIT_KEYS).toContain('GIT_DIRX');
    expect(Object.keys(env).some((key) => key.startsWith('GIT_'))).toBe(false);
  });

  it('keeps every key that is not GIT_-prefixed, with its value', () => {
    const env = envWithoutGit({ source: SOURCE });
    const expected = Object.fromEntries(
      Object.entries(SOURCE).filter(([key]) => !key.startsWith('GIT_'))
    );
    expect(env).toEqual(expected);
    expect(env.MY_GIT_DIR).toBe('kept');
    expect(env.XGIT_).toBe('kept');
    expect(env.git_dir).toBe('lowercase-kept');
    expect(env.PATH).toBe('/usr/bin:/bin');
  });

  it('does not set the config pins unless asked', () => {
    const env = envWithoutGit({ source: SOURCE });
    expect('GIT_CONFIG_GLOBAL' in env).toBe(false);
    expect('GIT_CONFIG_NOSYSTEM' in env).toBe(false);
  });

  it('reads process.env when no source is given', () => {
    const key = 'OMCUSTOM_TEST_HELPER_PROBE';
    const saved = process.env[key];
    process.env[key] = 'probe';
    try {
      expect(envWithoutGit()[key]).toBe('probe');
    } finally {
      if (saved === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = saved;
      }
    }
  });

  it('returns a new object and leaves the source untouched', () => {
    const source: NodeJS.ProcessEnv = { ...SOURCE };
    const before = JSON.stringify(source);
    const env = envWithoutGit({
      source,
      pinConfig: true,
      alsoDrop: ['BASH_ENV'],
      dropPrefixes: ['OMCUSTOM_'],
    });
    expect(env).not.toBe(source);
    expect(JSON.stringify(source)).toBe(before);
    expect(source.GIT_DIR).toBe('/elsewhere/.git');
    expect(source.BASH_ENV).toBe('/tmp/rc');
    env.PATH = 'mutated';
    expect(source.PATH).toBe('/usr/bin:/bin');
  });
});

describe('envWithoutGit: pinConfig (shape A)', () => {
  it('sets GIT_CONFIG_GLOBAL=/dev/null and GIT_CONFIG_NOSYSTEM=1, replacing inherited values', () => {
    const env = envWithoutGit({ source: SOURCE, pinConfig: true });
    expect(env.GIT_CONFIG_GLOBAL).toBe('/dev/null');
    expect(env.GIT_CONFIG_NOSYSTEM).toBe('1');
  });

  it('still strips every other GIT_ key', () => {
    const env = envWithoutGit({ source: SOURCE, pinConfig: true });
    const gitKeys = Object.keys(env).filter((key) => key.startsWith('GIT_'));
    expect(gitKeys.sort()).toEqual(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']);
  });

  it('pins win even when alsoDrop or dropPrefixes name them', () => {
    const env = envWithoutGit({
      source: SOURCE,
      pinConfig: true,
      alsoDrop: ['GIT_CONFIG_GLOBAL'],
      dropPrefixes: ['GIT_CONFIG_'],
    });
    expect(env.GIT_CONFIG_GLOBAL).toBe('/dev/null');
    expect(env.GIT_CONFIG_NOSYSTEM).toBe('1');
  });

  it('pinConfig: false behaves like the default', () => {
    expect(envWithoutGit({ source: SOURCE, pinConfig: false })).toEqual(
      envWithoutGit({ source: SOURCE })
    );
  });
});

describe('envWithoutGit: extra drops (shape C)', () => {
  it('alsoDrop removes exactly the named keys, not prefix or substring matches', () => {
    const env = envWithoutGit({ source: SOURCE, alsoDrop: ['BASH_ENV', 'ENV'] });
    expect('BASH_ENV' in env).toBe(false);
    expect('ENV' in env).toBe(false);
    expect(env.BASH_FUNC_foo).toBe('() { :; }');
    expect(env.CLAUDE_PROJECT_DIR).toBe('/proj');
  });

  it('alsoDrop of a name that is absent is a no-op', () => {
    expect(envWithoutGit({ source: SOURCE, alsoDrop: ['NOT_THERE'] })).toEqual(
      envWithoutGit({ source: SOURCE })
    );
  });

  it('dropPrefixes removes every key with that prefix and only those', () => {
    const env = envWithoutGit({ source: SOURCE, dropPrefixes: ['BASH_FUNC_', 'OMCUSTOM_'] });
    expect('BASH_FUNC_foo' in env).toBe(false);
    expect('OMCUSTOM_STATE_DIR' in env).toBe(false);
    expect('OMCUSTOM_X' in env).toBe(false);
    expect(env.BASH_ENV).toBe('/tmp/rc');
    expect(env.CLAUDE_PROJECT_DIR).toBe('/proj');
  });

  it('a prefix is not a substring match', () => {
    const env = envWithoutGit({
      source: { A_OMCUSTOM_X: '1', OMCUSTOM_Y: '2' },
      dropPrefixes: ['OMCUSTOM_'],
    });
    expect(env).toEqual({ A_OMCUSTOM_X: '1' });
  });

  it('combines with the GIT_ strip and the pins', () => {
    const env = defined(
      envWithoutGit({
        source: SOURCE,
        pinConfig: true,
        alsoDrop: ['BASH_ENV', 'ENV', 'CLAUDE_PROJECT_DIR'],
        dropPrefixes: ['BASH_FUNC_', 'OMCUSTOM_'],
      })
    );
    expect(env).toEqual({
      PATH: '/usr/bin:/bin',
      HOME: '/home/someone',
      MY_GIT_DIR: 'kept',
      XGIT_: 'kept',
      git_dir: 'lowercase-kept',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    });
  });

  it('empty alsoDrop and dropPrefixes drop nothing extra', () => {
    expect(envWithoutGit({ source: SOURCE, alsoDrop: [], dropPrefixes: [] })).toEqual(
      envWithoutGit({ source: SOURCE })
    );
  });
});

describe('defined', () => {
  it('drops undefined values and keeps the rest, empty strings included', () => {
    const env: NodeJS.ProcessEnv = { A: 'a', B: undefined, C: '', D: '0' };
    expect(defined(env)).toEqual({ A: 'a', C: '', D: '0' });
    expect('B' in defined(env)).toBe(false);
  });

  it('returns a new object and does not mutate its input', () => {
    const env: NodeJS.ProcessEnv = { A: 'a', B: undefined };
    const out = defined(env);
    expect(out).not.toBe(env);
    expect('B' in env).toBe(true);
  });

  it('composes with envWithoutGit when the source holds an undefined value', () => {
    const env = envWithoutGit({ source: { A: 'a', B: undefined, GIT_DIR: 'x' } });
    expect('B' in env).toBe(true);
    expect(defined(env)).toEqual({ A: 'a' });
  });

  it('an empty env gives an empty record', () => {
    expect(defined({})).toEqual({});
  });
});

describe('scrubProcessGitEnv (shape D)', () => {
  let snapshot: Array<[string, string | undefined]>;
  const PLANTED = [
    'GIT_DIR',
    'GIT_INDEX_FILE',
    'GIT_CONFIG_GLOBAL',
    'GIT_CONFIG_NOSYSTEM',
    'GIT_TEST_HELPER_ABSENT',
  ];

  beforeEach(() => {
    // Record and clear the names this suite plants, so each test starts from a known state.
    snapshot = PLANTED.map((key) => [key, process.env[key]]);
    for (const key of PLANTED) {
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const [key, value] of snapshot) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  function gitKeys(): string[] {
    return Object.keys(process.env)
      .filter((key) => key.startsWith('GIT_'))
      .sort();
  }

  it('removes every GIT_ variable from process.env, leaves others alone', () => {
    process.env.GIT_DIR = '/elsewhere/.git';
    process.env.GIT_INDEX_FILE = '/elsewhere/.git/index';
    process.env.MY_GIT_DIR = 'kept';
    try {
      const restore = scrubProcessGitEnv();
      expect(gitKeys()).toEqual([]);
      expect(process.env.MY_GIT_DIR).toBe('kept');
      restore();
    } finally {
      delete process.env.MY_GIT_DIR;
    }
  });

  it('restore puts back the previous values exactly', () => {
    process.env.GIT_DIR = '/elsewhere/.git';
    process.env.GIT_CONFIG_GLOBAL = '/home/someone/.gitconfig';
    const before = gitKeys();
    const restore = scrubProcessGitEnv();
    restore();
    expect(gitKeys()).toEqual(before);
    expect(process.env.GIT_DIR).toBe('/elsewhere/.git');
    expect(process.env.GIT_CONFIG_GLOBAL).toBe('/home/someone/.gitconfig');
  });

  it('restore removes keys that were absent before, including ones set after the scrub', () => {
    process.env.GIT_DIR = '/elsewhere/.git';
    const restore = scrubProcessGitEnv();
    process.env.GIT_TEST_HELPER_ABSENT = 'set-after';
    process.env.GIT_INDEX_FILE = 'set-after-too';
    restore();
    expect('GIT_TEST_HELPER_ABSENT' in process.env).toBe(false);
    expect('GIT_INDEX_FILE' in process.env).toBe(false);
    expect(process.env.GIT_DIR).toBe('/elsewhere/.git');
  });

  it('restore overwrites a value the test changed after the scrub', () => {
    process.env.GIT_CONFIG_GLOBAL = '/home/someone/.gitconfig';
    const restore = scrubProcessGitEnv();
    process.env.GIT_CONFIG_GLOBAL = '/dev/null';
    restore();
    expect(process.env.GIT_CONFIG_GLOBAL).toBe('/home/someone/.gitconfig');
  });

  it('with nothing planted, scrub and restore leave no GIT_ keys behind', () => {
    const before = gitKeys();
    const restore = scrubProcessGitEnv();
    expect(gitKeys()).toEqual([]);
    restore();
    expect(gitKeys()).toEqual(before);
  });

  it('pinConfig sets both config variables for the duration and restore removes them', () => {
    process.env.GIT_DIR = '/elsewhere/.git';
    process.env.GIT_CONFIG_GLOBAL = '/home/someone/.gitconfig';
    const restore = scrubProcessGitEnv({ pinConfig: true });
    expect(gitKeys()).toEqual(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_NOSYSTEM']);
    expect(process.env.GIT_CONFIG_GLOBAL).toBe('/dev/null');
    expect(process.env.GIT_CONFIG_NOSYSTEM).toBe('1');
    restore();
    expect(process.env.GIT_CONFIG_GLOBAL).toBe('/home/someone/.gitconfig');
    expect(process.env.GIT_DIR).toBe('/elsewhere/.git');
    expect('GIT_CONFIG_NOSYSTEM' in process.env).toBe(false);
  });

  it('without pinConfig the config variables stay unset after the scrub', () => {
    process.env.GIT_CONFIG_GLOBAL = '/home/someone/.gitconfig';
    const restore = scrubProcessGitEnv();
    expect('GIT_CONFIG_GLOBAL' in process.env).toBe(false);
    expect('GIT_CONFIG_NOSYSTEM' in process.env).toBe(false);
    restore();
  });

  it('restore called twice is harmless', () => {
    process.env.GIT_DIR = '/elsewhere/.git';
    const restore = scrubProcessGitEnv();
    restore();
    restore();
    expect(process.env.GIT_DIR).toBe('/elsewhere/.git');
  });

  it('nested scrubs unwind in reverse order', () => {
    process.env.GIT_DIR = '/outer';
    const outer = scrubProcessGitEnv();
    process.env.GIT_DIR = '/inner';
    const inner = scrubProcessGitEnv();
    expect('GIT_DIR' in process.env).toBe(false);
    inner();
    expect(process.env.GIT_DIR).toBe('/inner');
    outer();
    expect(process.env.GIT_DIR).toBe('/outer');
  });
});
